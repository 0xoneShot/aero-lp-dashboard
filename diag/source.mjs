// Per-process only. The worker exits after one probe. No filesystem, RPC,
// environment, or console is needed to reconstruct the settlement proofs.
import { isDeepStrictEqual as equal } from 'node:util'
import { checkProjected,inventory,verifyReceipt } from './coverage.mjs'
import { filter } from './safe.mjs'
let first, last, target = false, offline = false
const collected = []
export const noteTarget = () => { target = true }
export const lastRead = () => last ?? 'READ_FAILED'
export function mark(site, reason) { first ??= filter(site+' '+reason) }
export function guardDebt(site, fn) {
  try { fn() } catch (e) { mark(site,'MISMATCH'); throw e }
}
export function failure() {
  if (offline) return 'REPLAY_FAILED'
  return first ?? (collected.length ? filter('ROUTE '+(last ?? 'MISMATCH')) : 'SCAN_UNAVAILABLE')
}
export function readReason(status, code) {
  if (status === 429 || code === -32005) return 'LIMIT'
  if (code === -32602 || code === -32601) return 'FILTER'
  if (status === 408 || status === 504) return 'TIMEOUT'
  if (status >= 500) return 'GATEWAY'
  return 'RPC_ERROR'
}
// Only transport metadata, never substring-match arbitrary gateway content.
export function readFailure(reason) { last = reason }
const methods = ['getCode','getBlock','readContract','simulateContract','getTransaction','getTransactionReceipt']
const books = ledger => Object.fromEntries(Object.entries(ledger).filter(([,v])=>Array.isArray(v?.events))
  .map(([k,v])=>[k,{events:structuredClone(v.events)}]))

export async function capture(link, input, origin) {
  const { chain, ledger, evidence, pairOf } = input
  const tape = [], initial = books(ledger)
  let next = 0, mismatch = false
  // Concurrent calls are recorded in invocation order. Include failed
  // attempts so a different fallback sequence cannot pass replay.
  async function call(name,args,read) {
    if (offline) {
      const row = tape[next++]
      if (!row || row.name !== name || !equal(row.args,args)) { mismatch = true; throw Error() }
      if (row.failed) throw Error()
      return structuredClone(row.result)
    }
    last = undefined
    const row = { name, args:structuredClone(args) }
    tape.push(row)
    try {
      const v = await read()
      row.result = structuredClone(name==='simulateContract' ? {result:v.result} : v)
      return v
    } catch (e) {
      last ??= e?.name === 'AbortError' ? 'TIMEOUT' : 'READ_FAILED'
      row.failed = true
      throw e
    }
  }
  const client = Object.fromEntries(methods.map(k=>[k,q=>call(k,q,()=>evidence.client[k](q))]))
  const proof = {
    ...input, pairOf: (...args)=>call('pair',args,()=>pairOf(...args)),
    evidence: { ...evidence, client, logRequest:(f,ms,alt)=>call('logs',[f,alt],()=>evidence.logRequest(f,ms,alt)) },
  }
  const group = { chain, tape, evidence:origin ?? evidence, receipts: input.receipts }
  collected.push(group)
  globalThis.joint?.enter()
  await link(proof)
  globalThis.joint?.leave(group)
  const expected = books(ledger)
  group.play = async read => {
    await link({...proof,ledger:initial,evidence:{...proof.evidence,read}})
    if (mismatch || next!==tape.length || !equal(initial,expected)) throw Error()
  }
}

// Bind every returned manager log to the archive's block at the
// same height. Also check each chain's cutoff timestamp across chains.
async function headers() {
  const {trim} = await import('../lib/scan.mjs')
  let left = 128, remaining = 128, ceiling
  for (const group of collected) {
    const {chain, evidence, receipts}=group
    checkProjected(receipts,evidence.through)
    const {heads:hashes,covered}=inventory(group)
    for(const n of globalThis.extraHeads?.(chain.key)??[]) {
      if (!Number.isSafeInteger(n)) return 'MISMATCH'
      if (!hashes.has(n)) hashes.set(n,null)
    }
    const byHeight = new Map()
    if (covered.size>remaining) return 'HEADER_CAP'
    remaining-=covered.size
    if (hashes.size>left) return 'HEADER_CAP'
    left -= hashes.size
    for (const [n,hash] of hashes) {
      const h = await evidence.client.getBlock({blockNumber:BigInt(n)})
      if (h.number!==BigInt(n) || !/^0x[0-9a-f]{64}$/.test(h.hash) ||
          typeof h.timestamp!=='bigint' || (hash && h.hash!==hash) ||
          (evidence.anchors?.has(n) && evidence.anchors.get(n)!==h.hash)) return 'FORK'
      globalThis.recordHeader?.(chain.key,n,h.hash,!!hash,n===evidence.through?Number(h.timestamp):null)
      byHeight.set(n,h)
      if (n===evidence.through) {
        if (chain.key==='base') ceiling=h.timestamp
        if (ceiling===undefined || h.timestamp>ceiling) return 'FORK'
      }
    }
    globalThis.keepEvidence?.(group,byHeight)
    for (const hash of covered) {
      const tx = receipts[hash]
      const prior = group.tape.filter(row=>row.name==='getTransactionReceipt' && row.args.hash===hash)
      const receipt = await evidence.client.getTransactionReceipt({hash})
      verifyReceipt(chain,tx,byHeight.get(tx.block),receipt,prior,trim)
    }
  }
}
export async function finishCoverage(full = false) {
  if ((!target && (!full || process.env.SYNTHETIC!=='1')) || first || collected.map(g=>g.chain.key).sort().join()!=='arc,base,eth,op') return first ?? 'NO_TARGET'
  await globalThis.restrictRelay('headers')
  let timer
  try {
    last = undefined
    const gap = await Promise.race([headers(),new Promise(resolve=>{timer=setTimeout(()=>resolve('TIME'),45000)})])
    if (gap) return filter('HEADERS '+gap)
  } catch(e) { return filter('HEADERS '+(['PAGE_GAP','MISMATCH','RECEIPT','FORK','FILTER'].includes(e.message)?e.message:lastRead())) }
  finally { clearTimeout(timer) }
  if (full) {
    if (!collected.some(g=>g.tape.some(r=>r.name==='logs' && !r.failed && g.chain.npms[r.args[0].address]))) return 'NO_TARGET'
    await globalThis.restrictRelay('reports')
    return 'COVERED'
  }
  await globalThis.restrictRelay('sealed')
  offline = true
  globalThis.fetch = () => { throw Error() }
  const {collectReadBudget} = await import('../lib/collect-history.mjs')
  const read = collectReadBudget()
  target = false
  for (const group of collected) await group.play(read)
  if (!target || first) return 'REPLAY_FAILED'
  return 'SOURCE_REPLAY_OK'
}
