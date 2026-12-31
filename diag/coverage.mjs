import { isDeepStrictEqual as equal } from 'node:util'
import { TOPIC } from '../lib/abi.mjs'
const kinds = [TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, TOPIC.DecreaseLiquidity, TOPIC.Collect]
const zero = '0x' + '0'.repeat(64)
const idOf = l => l.topics[0] === TOPIC.Transfer ? l.topics[3] : kinds.includes(l.topics[0]) ? l.topics[1] : null
const key = (a,id) => a+':'+id.toLowerCase()
const need = (ok,code) => { if (!ok) throw Error(code) }

// Determine inventory from receipts, not from requests that happened to run.
// Only the manager claims to a configured recipient can enter this proof.
export function inventory({chain,receipts,evidence,tape}) {
  const eligible = new Set(), mints = new Map(), covered = new Set(), blocks = new Map()
  const heads = new Map([[evidence.through,null]])
  for (const [hash,tx] of Object.entries(receipts)) for (const l of tx.logs) {
    if (!Object.hasOwn(chain.npms,l.address)) continue
    if (l.topics[0]===TOPIC.Transfer && l.topics[1]===zero) {
      const k = key(l.address,l.topics[3])
      need(!mints.has(k),'MISMATCH')
      mints.set(k,tx.block)
    }
    if (l.topics[0]===TOPIC.Collect && evidence.snapshots.has('0x'+l.data.slice(26,66).toLowerCase())) {
      need(tx.status==='success' && tx.hash===hash,'RECEIPT')
      eligible.add(key(l.address,l.topics[1]))
    }
  }
  for (const row of tape) {
    if (row.failed || row.name!=='logs') continue
    const f=row.args[0]
    if (!Object.hasOwn(chain.npms,f.address)) continue
    const k=key(f.address,f.topics.at(-1))
    need(eligible.has(k),'MISMATCH')
    const type=f.topics.length===4?'move':'change'
    need(equal(f.topics,type==='move'?[TOPIC.Transfer,null,null,f.topics[3]]:[kinds,f.topics[1]]),'FILTER')
    const from=Number(f.fromBlock), to=Number(f.toBlock)
    const cursor=k+':'+type
    need(from===(blocks.get(cursor)??mints.get(k)) && from<=to && to<=evidence.through,'PAGE_GAP')
    blocks.set(cursor,to+1)
    for (const l of row.result) {
      const n=Number(l.blockNumber)
      need(n>=from && n<=to && k===key(l.address.toLowerCase(),idOf(l)),'PAGE_GAP')
      need(!heads.get(n) || heads.get(n)===l.blockHash,'FORK')
      heads.set(n,l.blockHash)
      covered.add(l.transactionHash)
    }
  }
  for (const k of eligible) for (const type of ['move','change']) {
    need(blocks.get(k+':'+type)===evidence.through+1,'PAGE_GAP')
  }
  for (const [hash,tx] of Object.entries(receipts)) for (const l of tx.logs) {
    if (Object.hasOwn(chain.npms,l.address) && idOf(l) && eligible.has(key(l.address,idOf(l)))) need(covered.has(hash),'PAGE_GAP')
  }
  return {heads,covered}
}

// Every manager-indexed transaction must occupy its exact slot in the archive
// block. Compare the entire settlement receipt before projecting scan logs.
export function verifyReceipt(chain, tx, h, r, prior, trim) {
  const ref = h.transactions[tx.index]
  need((ref?.hash??ref)===tx.hash && h.number===BigInt(tx.block) && h.timestamp===BigInt(tx.ts) &&
    tx.status==='success' && r.status==='success' && r.transactionHash===tx.hash && r.transactionIndex===tx.index &&
    r.blockHash===h.hash && r.blockNumber===h.number && r.from.toLowerCase()===tx.from && r.to?.toLowerCase()===tx.to,'RECEIPT')
  need(typeof r.gasUsed==='bigint' && typeof r.effectiveGasPrice==='bigint' &&
    r.gasUsed*r.effectiveGasPrice+(r.l1Fee??0n)===BigInt(tx.gasCost),'RECEIPT')
  for (const row of prior) {
    const v=row.result
    need(!row.failed && v && ['transactionHash','transactionIndex','blockHash','blockNumber','status',
      'from','to','gasUsed','effectiveGasPrice','l1Fee'].every(k=>v[k]===r[k]) && equal(v.logs,r.logs),'RECEIPT')
  }
  let prev=-1
  const logs=r.logs.map(l=>{
    need(l.removed===false && l.transactionHash===tx.hash && l.transactionIndex===tx.index && l.blockHash===h.hash &&
      l.blockNumber===h.number && Number.isSafeInteger(l.logIndex) && l.logIndex>prev,'RECEIPT')
    prev=l.logIndex
    return {address:l.address.toLowerCase(),topics:l.topics,data:l.data,logIndex:l.logIndex}
  })
  // A wallet's own transactions retain every log. For projected histories,
  // reapply exactly the pinned retention rules, including wallet transfers.
  need(equal(trim({from:tx.from,logs},chain).logs,tx.logs),'RECEIPT')
}
