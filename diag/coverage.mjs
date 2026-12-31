import { isDeepStrictEqual as equal } from 'node:util'
import { TOPIC } from '../lib/abi.mjs'
const kinds = [TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, TOPIC.DecreaseLiquidity, TOPIC.Collect]
const zero = '0x' + '0'.repeat(64)
const idOf = l => l.topics[0] === TOPIC.Transfer ? l.topics[3] : kinds.includes(l.topics[0]) ? l.topics[1] : null
const key = (a,id) => a+':'+id.toLowerCase()
const need = (ok,code) => { if (!ok) throw Error(code) }

// A failed transaction can consume gas. It cannot establish a payment,
// including a bridge receipt independent of a manager settlement.
export function checkProjected(receipts,through) {
  const occupied=new Set()
  for(const [hash,tx] of Object.entries(receipts)) {
    const slot=tx.block+':'+tx.index
    need(tx.hash===hash && /^0x[0-9a-f]{64}$/.test(hash) && !occupied.has(slot) &&
      Number.isSafeInteger(tx.index) && tx.index>=0 && Number.isSafeInteger(tx.block) &&
      tx.block>0 && tx.block<=through && Array.isArray(tx.logs),'RECEIPT')
    occupied.add(slot)
    need(tx.status==='success' || tx.status==='reverted' && !tx.logs.length &&
      Object.values(tx.eth??{}).every(v=>v.legs.length===0),'RECEIPT')
    let prev=-1
    for(const l of tx.logs) {
      need(Number.isSafeInteger(l.logIndex) && l.logIndex>prev && l.removed!==true &&
        (l.transactionHash===undefined || l.transactionHash===hash) &&
        (l.transactionIndex===undefined || l.transactionIndex===tx.index) &&
        (l.blockNumber===undefined || Number(l.blockNumber)===tx.block),'RECEIPT')
      prev=l.logIndex
    }
  }
}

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
  // Track individual manager events, not just transaction hashes. Several
  // positions can change in a single receipt. A sibling cannot fill a hole.
  const expected = new Map()
  for (const [hash,tx] of Object.entries(receipts)) for (const l of tx.logs) {
    if (!Object.hasOwn(chain.npms,l.address) || !idOf(l) || !eligible.has(key(l.address,idOf(l)))) continue
    const slot = tx.block+':'+l.logIndex
    need(!expected.has(slot) && tx.status==='success' && tx.hash===hash &&
      Number.isSafeInteger(tx.index) && tx.index>=0 && Number.isSafeInteger(l.logIndex) && l.logIndex>=0,'RECEIPT')
    expected.set(slot,{hash, index:tx.index, address:l.address, topics:l.topics, data:l.data})
  }
  for (const row of tape) {
    if (row.name!=='logs') continue
    const f=row.args[0]
    if (!Object.hasOwn(chain.npms,f.address)) continue
    const slot=f.topics.at(-1), ids=Array.isArray(slot)?slot:[slot]
    const type=f.topics.length===4?'move':'change'
    need(equal(f.topics,type==='move'?[TOPIC.Transfer,null,null,slot]:[kinds,slot]) &&
      ids.length>=(Array.isArray(slot)?2:1) && ids.length<=8 &&
      ids.every(id=>typeof id==='string' && /^0x[0-9a-f]{64}$/i.test(id)), 'FILTER')
    const keys=new Set(ids.map(id=>key(f.address,id)))
    need(keys.size===ids.length,'FILTER')
    const from=Number(f.fromBlock), to=Number(f.toBlock)
    need(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from>=0 && from<=to &&
      to-from<50000 && to<=evidence.through,'PAGE_GAP')
    for (const k of keys) {
      need(eligible.has(k),'MISMATCH')
      const cursor=k+':'+type
      need(from===(blocks.get(cursor)??mints.get(k)),'PAGE_GAP')
      if (!row.failed) blocks.set(cursor,to+1)
    }
    if (row.failed) continue
    need(Array.isArray(row.result) && row.result.length<1000,'PAGE_GAP')
    for (const l of row.result) {
      need([l.blockNumber,l.transactionIndex,l.logIndex].every(v=>
        Number.isSafeInteger(v) ? v>=0 : typeof v==='string' && /^0x[0-9a-f]+$/i.test(v) && Number.isSafeInteger(Number(v))),'RECEIPT')
      const n=Number(l.blockNumber)
      need(n>=from && n<=to && l.removed===false && l.address.toLowerCase()===f.address &&
        (type==='move'?l.topics[0]===TOPIC.Transfer:kinds.includes(l.topics[0])) &&
        keys.has(key(f.address,idOf(l))),'PAGE_GAP')
      need(/^0x[0-9a-f]{64}$/.test(l.blockHash) && (!heads.get(n) || heads.get(n)===l.blockHash),'FORK')
      const pos=n+':'+Number(l.logIndex)
      need(equal(expected.get(pos),{hash:l.transactionHash,index:Number(l.transactionIndex),
        address:f.address,topics:l.topics,data:l.data}),'RECEIPT')
      expected.delete(pos)
      heads.set(n,l.blockHash)
      covered.add(l.transactionHash)
    }
  }
  need(expected.size===0,'PAGE_GAP')
  for (const k of eligible) for (const type of ['move','change']) {
    need(blocks.get(k+':'+type)===evidence.through+1,'PAGE_GAP')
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
