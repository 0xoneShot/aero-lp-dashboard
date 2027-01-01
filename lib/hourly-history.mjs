// Reuse only independent manager indexes and immutable historical reads.
// Never reuse a valuation, closing observation, or simulated claim.
import { isDeepStrictEqual as same } from 'node:util'
import { TOPIC } from './abi.mjs'
import { history, validBlockHash } from './collect-history.mjs'
import { digest } from './history-key.mjs'
import { session, invalid, check, limit } from './hourly-proof.mjs'
import { ReconciliationError } from './reconcile.mjs'
import { serialize } from 'node:v8'

const transfer = TOPIC.Transfer
const changes = [TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect]
const zero = '0x' + '0'.repeat(64)
const slot = topics => topics[0] === transfer ? 3 : 1
const idOf = l => l.topics[slot(l.topics)].toLowerCase()
const rows = (list,from,to) => list.filter(l => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to)
const normalize = l => [Number(l.blockNumber),Number(l.transactionIndex),l.transactionHash,Number(l.logIndex),
  l.topics.map(t=>t.toLowerCase()),l.data.toLowerCase()]
const sort = (a,b) => a[0]-b[0] || a[1]-b[1] || a[3]-b[3]

// Project the scanner's complete receipt set independently from the index.
// Both index streams, including their empty ranges, must start at mint.
function inventory({chain,receipts,evidence,wallets,overrides}, through) {
  const events = new Map(), wanted = new Set(), txs = {}, manifest = []
  for (const [hashKey,tx] of Object.entries(receipts)) {
    if (tx.block > through) continue
    check(hashKey === tx.hash && Number.isSafeInteger(tx.block))
    txs[hashKey] = tx
    manifest.push(digest(tx))
    for (const l of tx.logs) {
      const kind = l.topics[0]
      if (!Object.hasOwn(chain.npms,l.address) || (kind !== transfer && !changes.includes(kind))) continue
      const key = l.address + ':' + idOf(l)
      if (kind === TOPIC.Collect && evidence.snapshots.has('0x' + l.data.slice(26,66).toLowerCase())) wanted.add(key)
      if (!events.has(key)) events.set(key,[])
      events.get(key).push(normalize({...l,blockNumber:tx.block,transactionIndex:tx.index,transactionHash:hashKey}))
    }
  }
  const managers = new Map(), heights = new Set([through])
  for (const key of wanted) {
    const [npm,id] = key.split(':')
    const records = events.get(key).sort(sort)
    check(records[0][4][0] === transfer && records[0][4][1] === zero)
    if (!managers.has(npm)) managers.set(npm,[])
    managers.get(npm).push(id)
    for (const r of records) heights.add(r[0])
  }
  const identity = digest([chain.key,chain.id,chain.scanFromBlock,chain.npms,chain.rpc,
    chain.tokens,chain.gaugeImpls,wallets,Object.getOwnPropertyDescriptors(overrides ?? {}),through,manifest.sort(),[...wanted].sort()])
  return {events,managers,heights,identity,through,txs}
}

// Per-ID cursors allow later mints or a new batch order. If only part of a
// group has coverage, ask the gateway solely for the uncovered IDs.
function indexReader(input, inv, saved, anchors, read, capacity) {
  const { evidence } = input
  const entries = (npm,topics) => [topics.at(-1)].flat().map(id=>{
    const key = npm + ':' + id
    const kind = topics[0] === transfer
    const stream = key + (kind ? '/transfer' : '/change')
    const expected = inv.events.get(key)
    check(expected && (kind || same(topics[0],changes)))
    if (!saved.has(stream)) saved.set(stream,{next:expected[0][0],logs:[]})
    const page = saved.get(stream)
    return {id,kind,expected,page}
  })
  const prefix = {
    boundary(npm,topics,from) {
      const ends = entries(npm,topics).map(({page})=>{
        check(page.next >= from && page.next <= inv.through + 1)
        return page.next > from ? page.next - 1 : inv.through
      })
      return Math.min(...ends)
    },
    reader(f) {
      const from = Number(f.fromBlock), to = Number(f.toBlock)
      const streams = entries(f.address,f.topics)
      const covered = streams.filter(s=>s.page.next > to)
      const missing = streams.filter(s=>s.page.next === from).map(s=>s.id)
      check(covered.length + missing.length === streams.length && streams.length <= 8)
      const cached = covered.flatMap(s=>rows(s.page.logs,from,to))
      if (!missing.length) return async () => cached
      f.topics = [...f.topics]
      const i = slot(f.topics)
      const all = f.topics[i]
      f.topics[i] = missing.length === 1 ? missing[0] : missing
      return async fn => {
        let logs
        try { logs = await read(fn) }
        finally { f.topics[i] = all }
        check(Array.isArray(logs) && logs.length < 1000)
        try { check(logs.every(l=>missing.includes(idOf(l)))) } catch { throw invalid() }
        return cached.concat(logs)
      }
    },
    commit(f,logs) {
      const from = Number(f.fromBlock), to = Number(f.toBlock)
      let advanced = false
      for (const {id,kind,expected,page} of entries(f.address,f.topics)) {
        const part = logs.filter(l=>idOf(l) === id)
        const want = expected.filter(r=>r[0] >= from && r[0] <= to && (r[4][0] === transfer) === kind)
        // A repeated or reordered row must not be repaired by sorting the response.
        check(same(part.map(normalize),want))
        check(part.every(l=>anchors.get(Number(l.blockNumber)) === l.blockHash))
        if (page.next === from) {
          // Retain the verified projection only, never arbitrary RPC fields.
          for (const l of part) {
            const row = {address:l.address,topics:l.topics,data:l.data,removed:false,blockHash:l.blockHash,
              transactionHash:l.transactionHash,blockNumber:l.blockNumber,transactionIndex:l.transactionIndex,logIndex:l.logIndex}
            capacity(serialize(row).length + 16)
            page.logs.push(row)
          }
          page.next = to + 1
          advanced = true
        } else check(page.next > to)
      }
      if (advanced) session().advanced++
      return to + 1
    },
  }
  return {...evidence,read,prefix}
}

// The collector charges via evidence.read. A durable hit is a local
// replay, so meter the actual dispatch here instead. Manager pages have
// their own read above. Never memoize a failed request, a current-state
// call, or a route's transaction/receipt. All consumers recheck the data.
function historical(input, evidence, saved, read, capacity) {
  const {client,logRequest} = input.evidence
  const calls = saved.calls
  async function fixed(block,method,query,fetch) {
    if (!Number.isSafeInteger(block) || block >= saved.through) return read(fetch)
    const key = digest([input.chain.id,method,query])
    if (calls.has(key)) return structuredClone(calls.get(key))
    const result = await read(fetch)
    const copy = structuredClone(result)
    capacity(serialize(copy).length + 128)
    calls.set(key,copy)
    return result
  }
  const dispatch = {}
  for (const method of ['getBlock','getTransaction','getTransactionReceipt','simulateContract'])
    dispatch[method] = q=>read(()=>client[method](q))
  for (const method of ['readContract','getCode'])
    dispatch[method] = q=>fixed(Number(q.blockNumber),method,q,()=>client[method](q))
  return {...input,pairOf:(...args)=>read(()=>input.pairOf(...args)),evidence:{
    ...evidence,client:dispatch,read:fn=>fn(6000),
    logRequest:(f,ms,alt)=>{
      if (Object.hasOwn(input.chain.npms,f.address) && (f.topics[0] === transfer || same(f.topics[0],changes)))
        return logRequest(f,ms,alt)
      check(f.fromBlock === f.toBlock)
      return fixed(Number(f.fromBlock),'logs',[f,alt],timeout=>logRequest(f,timeout,alt))
    },
  }}
}

async function anchor(input,n,read) {
  const h = await read(()=>input.evidence.client.getBlock({blockNumber:BigInt(n)}))
  check(h.number === BigInt(n) && validBlockHash(h.hash) && typeof h.timestamp === 'bigint')
  return [h.hash,h.timestamp]
}

// One ordinary invocation has one shared budget. Reserve the final reads
// for rechecking the ends of both the frozen and the current canonical chain.
export async function settleHourly(groups, context, apply) {
  const job = session(), {state} = job
  check(job.fresh === context.fresh && groups.length === 4)
  const original = groups[0].evidence.read
  const end = performance.now() + 45000
  let available = limit - 4 - serialize(state).length
  const capacity = n => { available -= n; check(available >= 0) }
  const pins = [], work = []
  let left = 256, exhausted = false
  async function dispatch(fn) {
    const remaining = end - performance.now()
    check(remaining > 0)
    let timer
    try {
      return await Promise.race([original(ms=>fn(Math.min(ms,remaining))),
        new Promise((_,fail)=>{ timer = setTimeout(()=>fail(invalid()),remaining) })])
    } finally { clearTimeout(timer) }
  }
  const read = async fn => {
    if (left <= pins.length || performance.now() >= end - 6000) {
      exhausted = true
      throw invalid()
    }
    left--
    return dispatch(fn)
  }
  async function confirm() {
    for (const [input,n,h] of pins) {
      check(left-- > 0 && performance.now() < end)
      check(same(await anchor(input,n,dispatch),h))
    }
    check(performance.now() < end)
  }
  try {
    job.reserve()
    check(Number.isSafeInteger(context.cutoff) && (!state.cutoff || context.cutoff >= state.cutoff))
    for (const input of groups) {
      const {chain,evidence} = input, now = evidence.through
      const prior = state.chains.get(chain.key)
      const head = context.heads[chain.key]
      const target = prior?.through ?? now, frozenHead = prior?.head ?? head
      check(Number.isSafeInteger(now) && now >= target && Number.isSafeInteger(head) && head >= now && head >= frozenHead)
      const frozen = inventory(input,target)
      const current = target === now ? frozen : inventory(input,now)
      const oldHeights = new Set([...frozen.heights,frozenHead])
      current.heights.add(head)
      const saved = prior ?? {head:frozenHead,through:target,identity:frozen.identity,pages:new Map(),hashes:new Map(),calls:new Map()}
      check(saved.identity === frozen.identity)
      const hashes = new Map(), times = new Map()
      for (const n of new Set([target,now,frozenHead,head,...current.heights])) {
        const [h,ts] = await anchor(input,n,read)
        if (n === now) check(chain.key === 'base' ? ts === BigInt(context.cutoff) : ts <= BigInt(context.cutoff))
        if (prior && oldHeights.has(n)) check(prior.times.get(n) === ts)
        times.set(n,ts)
        if (prior && oldHeights.has(n)) check(prior.hashes.get(n) === h)
        hashes.set(n,h)
        if (n === target || n === now || n === frozenHead || n === head) pins.push([input,n,[h,ts]])
      }
      if (!prior) {
        saved.hashes = hashes
        saved.times = times
        state.chains.set(chain.key,saved)
      }
      const selected = values => new Map([...values].filter(([n])=>current.heights.has(n)))
      const next = {head,through:now,identity:current.identity,hashes:selected(hashes),times:selected(times)}
      work.push({input,saved,frozen,current,hashes,next})
    }
    // Freeze all four chains together. A moving tail is itself a new
    // bounded target only after all the previous indexes have closed.
    function advance() {
      state.cutoff = context.cutoff
      for (const {saved,next} of work) Object.assign(saved,next)
    }
    async function cover(which) {
      for (const item of work) {
        const {input,saved,hashes} = item, inv = item[which]
        const evidence = indexReader(input,inv,saved.pages,hashes,read,capacity)
        const options = {...evidence,chain:input.chain,receipts:inv.txs,through:inv.through}
        for (const [npm,ids] of inv.managers) {
          // Align adjacent mint dates so recent positions do not force
          // additional batches back across the whole oldest interval.
          ids.sort((a,b)=>inv.events.get(npm+':'+a)[0][0]-inv.events.get(npm+':'+b)[0][0])
          for (let i=0;i<ids.length;i+=8)
            await history(options,npm,new Set(ids.slice(i,i+8)),new Map())
        }
        check(serialize(state).length <= limit - 4)
      }
    }
    if (job.continuing) await cover('frozen')
    advance()
    if (!job.continuing || work.some(x=>x.current!==x.frozen)) await cover('current')
    for (const {input,saved,current,hashes} of work) {
      // Settlement must consume the independent coverage. Never extend it
      // on demand from a log that inventory did not identify.
      const evidence = indexReader(input,current,saved.pages,hashes,()=>{throw invalid()},capacity)
      await apply(historical(input,evidence,saved,read,capacity))
    }
    check(!exhausted)
    await confirm()
    job.validated = true
  } catch (e) {
    if (exhausted && !job.fresh && work.length === groups.length) {
      try { await confirm(); job.checkpoint() } catch { throw invalid() }
    }
    throw e instanceof ReconciliationError ? e : invalid()
  }
}
