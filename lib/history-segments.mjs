// Each pass owns its staging controller. An explicit local coordinator opts
// in. No switch in public inputs, no cache discovery, no background retries.
import { serialize } from 'node:v8'
import { isDeepStrictEqual as same } from 'node:util'
import { TOPIC } from './abi.mjs'
import { collectReadBudget } from './collect-history.mjs'
import { linkDirectCollects } from './collect.mjs'
import { ReconciliationError } from './reconcile.mjs'
import { digest, journal } from './history-journal.mjs'

const invalid = () => new ReconciliationError('Transfer reconciliation failed: unverified position history', 'HISTORY')
const check = ok => { if (!ok) throw invalid() }
const zero = '0x' + '0'.repeat(64)
const methods = ['getCode','getBlock','readContract','simulateContract','getTransaction','getTransactionReceipt']
const books = ledger => Object.fromEntries(Object.entries(ledger).filter(([,v])=>Array.isArray(v?.events))
  .map(([k,v])=>[k,{events:structuredClone(v.events)}]))

// Freeze exact receipt identity, mint locations and query semantics before
// accepting any new evidence. Different chains can have identical NFT IDs.
function plan(groups, context) {
  const inventory = groups.map(({ chain, evidence, receipts, wallets, overrides }) => {
    const mints = new Map(), eligible = new Set(), rows = []
    const slots = new Set()
    for (const [hash,tx] of Object.entries(receipts)) {
      const slot = tx.block+':'+tx.index
      check(hash===tx.hash && !slots.has(slot) && Number.isSafeInteger(tx.block) &&
        tx.block>=0 && tx.block<=evidence.through && Number.isSafeInteger(tx.index) && tx.index>=0)
      slots.add(slot)
      rows.push(digest([hash,tx]))
      let prev = -1
      for (const l of tx.logs) {
        check(Number.isSafeInteger(l.logIndex) && l.logIndex>prev)
        prev = l.logIndex
        if (!Object.hasOwn(chain.npms,l.address)) continue
        if (l.topics[0] === TOPIC.Collect && evidence.snapshots.has('0x'+l.data.slice(26,66).toLowerCase()))
          eligible.add(l.address+':'+l.topics[1].toLowerCase())
        if (l.topics[0] === TOPIC.Transfer && l.topics[1] === zero) {
          const id = l.address+':'+l.topics[3].toLowerCase()
          check(!mints.has(id))
          mints.set(id,[tx.block,hash,tx.index,l.logIndex])
        }
      }
    }
    const ids = [...eligible].sort().map(id => {
      check(mints.has(id))
      return [id,...mints.get(id)]
    })
    const heights = [...new Set([evidence.through,...ids.map(x=>x[1])])]
    check(heights.every(n=>Number.isSafeInteger(n) && n>=0 && n<=evidence.through))
    return { heights, identity:digest([chain.key,chain.id,chain.scanFromBlock,chain.npms,
      chain.rpc,chain.tokens,chain.gaugeImpls,wallets,Object.getOwnPropertyDescriptors(overrides ?? {}),rows,ids,evidence.through]) }
  })
  return { inventory, binding:digest(['collect-v1',context,inventory]) }
}

// State reads, routes and both manager indexes share a single budget. Keep
// only one active request while switching segments, including Promise.all
// callers. The relay separately meters all wire retries and batch items.
function slices(start) {
  let count = 0, left = 0, deadline, budget
  const alive = () => check(performance.now() - start < 180000)
  return {
    alive,
    async take(fn, seal) {
      alive()
      if (!left || performance.now() >= deadline - 6000) {
        if (budget) seal()
        check(++count <= 4)
        left = 256
        deadline = performance.now() + 45000
        budget = collectReadBudget()
      }
      left--
      const remaining = Math.min(start+180000,deadline) - performance.now()
      check(remaining>0)
      let timer
      try {
        const result = await Promise.race([
          budget(ms=>fn(Math.min(ms,remaining))),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(invalid()),remaining)}),
        ])
        check(performance.now()<deadline)
        alive()
        return result
      } finally { clearTimeout(timer) }
    },
  }
}

async function anchors(groups, inventory, read) {
  const result = []
  for (const [i,{evidence}] of groups.entries()) {
    const hashes = new Map()
    for (const n of inventory[i].heights) {
      const h = await read(()=>evidence.client.getBlock({blockNumber:BigInt(n)}))
      check(h.number===BigInt(n) && /^0x[0-9a-f]{64}$/.test(h.hash) && typeof h.timestamp==='bigint')
      hashes.set(n,h.hash)
    }
    result.push(hashes)
  }
  return result
}

// A committed prefix is consumed strictly in order. A transport refusal
// reproduces the existing window reduction, never an empty success.
function reader(saved, append, take) {
  let queued = Promise.resolve(), poison, active, pending = saved.next()
  const fail = () => { poison = invalid(); throw poison }
  async function query(identity, fetch, isIndex) {
    if (poison || !active || active.called) fail()
    active.called = true
    const key = digest(identity)
    if (!pending.done) {
      const row = pending.value
      if (row.key !== key) fail()
      try { pending = saved.next() } catch { fail() }
      if (row.failed) {
        if (!isIndex) fail()
        throw Error('Index unavailable')
      }
      return row.value
    }
    if (!append) fail()
    let value
    try { value = await fetch() }
    catch (e) {
      if (!isIndex || e instanceof ReconciliationError) fail()
      append({ key, failed:true })
      throw Error('Index unavailable')
    }
    append({ key, value:structuredClone(value) })
    return value
  }
  function read(fn) {
    const work = queued.then(async () => {
      if (poison) fail()
      active = { called:false }
      const invoke = async ms => {
        const v = await fn(ms)
        if (!active?.called) fail()
        return v
      }
      try {
        return await (!pending.done || !take ? invoke(6000) : take(invoke))
      } catch (e) {
        if (e instanceof ReconciliationError || !active?.called) fail()
        throw e
      } finally { active = null }
    })
    queued = work.catch(()=>{})
    return work
  }
  function wrap(input, ledger, hashes) {
    const {chain,evidence} = input
    const call = (method,args,fetch) => query([chain.key,chain.id,evidence.through,method,args],fetch,method==='logs')
    const client = Object.fromEntries(methods.map(name=>[name,q=>call(name,q,async()=>{
      const out = await evidence.client[name](q)
      return name==='simulateContract' ? {result:out.result} : out
    })]))
    const pairOf = (...args)=>call('pair',args,()=>input.pairOf(...args))
    const logRequest = async (f,ms,alt) => {
      const logs = await call('logs',[f,alt],()=>evidence.logRequest(f,ms,alt))
      for (const l of logs) {
        const hash = hashes.get(Number(l.blockNumber))
        if (hash && hash !== l.blockHash) fail()
      }
      return logs
    }
    return {...input,ledger,pairOf,evidence:{...evidence,read,client,logRequest}}
  }
  return {wrap, finish:async()=>{ await queued; check(!poison && pending.done) }}
}

let enabled
export function enableSegments(options) {
  check(!enabled)
  enabled = options
}

export async function settle(groups, context, apply = linkDirectCollects) {
  if (!enabled) {
    if (process.env.AERO_HOURLY_HISTORY === '1') {
      const { settleHourly } = await import('./hourly-history.mjs')
      return settleHourly(groups, context, apply)
    }
    for (const input of groups) await apply(input)
    return
  }
  const options = enabled
  enabled = undefined
  const job = historyJob(options)
  try { check(await job.run(groups,context,apply)) }
  finally { job.close() }
}

// An in-memory owner may explicitly suspend at a committed boundary.
// Resume rechecks the binding and anchors and replays the prefix locally.
// No automatic recovery from a failed financial check or a changed fork.
export function historyJob({ parent, checkpoint }) {
  const budget = slices(performance.now())
  let store, binding, pinned, finished = false, running = false, paused = false
  let batch = [], size = 0
  const expiry = setTimeout(close,180000).unref()
  function close() {
    clearTimeout(expiry)
    finished = true
    try { store?.close() } catch { throw invalid() }
    store = undefined
  }
  function seal() {
    if (!batch.length) return
    store.append(batch)
    batch = []
    size = 0
    if (checkpoint?.() === false) { paused = true; throw invalid() }
  }
  function append(row) {
    size += serialize(row).length
    check(size <= 4*1024*1024)
    batch.push(row)
  }
  const take = fn=>budget.take(fn,seal)
  async function run(groups, context, apply = linkDirectCollects) {
    check(!finished && !running && groups.length>0)
    running = true
    paused = false
    try {
      budget.alive()
      const p = plan(groups,context)
      if (store) check(binding===p.binding)
      const hashes = await anchors(groups,p.inventory,take)
      if (!store) {
        binding = p.binding
        pinned = hashes
        store = journal(parent,digest([binding,hashes]))
      } else check(same(hashes,pinned))
      const first = reader(store.rows(),append,take)
      const expected = books(groups[0].ledger)
      for (const [i,input] of groups.entries()) {
        check(input.ledger===groups[0].ledger)
        await linkDirectCollects(first.wrap(input,expected,pinned[i]))
      }
      await first.finish()
      seal()
      check(same(await anchors(groups,p.inventory,take),pinned))
      check(plan(groups,context).binding===binding)
      const replay = reader(store.rows())
      for (const [i,input] of groups.entries()) {
        await apply(replay.wrap(input,input.ledger,pinned[i]),{...input.evidence,anchors:pinned[i]})
      }
      await replay.finish()
      check(same(books(groups[0].ledger),expected))
      budget.alive()
      finished = true
      return true
    } catch (e) {
      if (paused) return false
      finished = true
      throw e instanceof ReconciliationError ? e : invalid()
    } finally { running = false }
  }
  return {run,close}
}
