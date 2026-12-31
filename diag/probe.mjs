// Only the first verified failure in the configured-wallet pass. No accounting
// result, no reporting of individual events. The relay is optional and read-only.
import {clean,fail} from './allow.mjs'
import {observe,aero,slipstream,router,metadata,batch,approval,approvalAll} from './observe.mjs'
import {TOPIC,CHAINS,event} from './facts.mjs'
const keys=['base','eth','op','arc']
const cardinality=event('IncreaseObservationCardinalityNext(uint16,uint16)')
const descriptor=event('TokenDescriptorChanged(address)')
const descriptorRange=event('BatchMetadataUpdate(uint256,uint256)')
const swap=event('Swap(address,address,int256,int256,uint160,uint128,int24)')
const poolFees=event('CollectFees(address,uint128,uint128)')
const word=x=>'0x'+BigInt.asUintN(256,BigInt(x)).toString(16).padStart(64,'0')
const addr=s=>typeof s==='string' && /^0x[a-f0-9]{40}$/.test(s)
const uint=s=>typeof s==='string' && /^0x[a-f0-9]{64}$/.test(s)
const positive=v=>Number.isSafeInteger(v) && v>0
const check=v=>{if(!v) throw Error()}
const max=2n**256n-1n
function classify(rows,extra,c,npm,claim,payout,pairs){
 // Use a prior manager/factory pair only for a role match, never for settlement.
 const pair=pairs[c.key+':'+npm+':'+BigInt(claim.topics[1]).toString()]
 const pool=pair && addr(pair.pool) && pair.pool===payout.address && payout.topics.length===4 &&
   payout.topics[1]===word(npm) && payout.topics[2]===word(pair.tickLower) && payout.topics[3]===word(pair.tickUpper)
   ? pair.pool : null
 const roles=new Set(), tags=new Set(), known=new Set()
 let unknown=false,funds=false,badRole=false
 const mark=(name,tag=name)=>{tags.add(tag);known.add(name)}
 for(const {l,code} of rows){
  const [t,a,b]=l.topics, n=l.topics.length
  const role=c.npms[l.address]?'MANAGER':l.address===pool?'POOL':
    l.address===router && c.strategy[router]?'ROUTER':'OTHER'
  roles.add(role)
  if(code==='EVENT_APPROVAL'||code==='EVENT_TOKEN'&&t===approval) mark('APPROVAL',code)
  else if(code==='EVENT_POSITION'||code==='EVENT_TOKEN') {funds=true;tags.add('MOVEMENT')}
  else if(role==='MANAGER' && t===metadata && n===1 && uint(l.data)) mark('METADATA')
  else if(role==='MANAGER' && ((t===descriptor && n===2 && /^0x0{24}[0-9a-f]{40}$/.test(a) && l.data==='0x')||
           (t===descriptorRange && n===1 && l.data===word(0)+word(max).slice(2)))) mark('DESCRIPTOR')
  else if(role==='POOL' && t===cardinality && n===1 && /^0x(?:0{60}[a-f0-9]{4}){2}$/.test(l.data) &&
     BigInt('0x'+l.data.slice(2,66))<BigInt('0x'+l.data.slice(66))) mark('OBSERVATION')
  else if(role==='POOL' && ((t===swap && n===3 && [a,b].every(v=>/^0x0{24}[0-9a-f]{40}$/.test(v)) && /^0x[a-f0-9]{320}$/.test(l.data)) ||
          (t===poolFees && n===2 && /^0x0{24}[0-9a-f]{40}$/.test(a) && /^0x(?:0{32}[0-9a-f]{32}){2}$/.test(l.data)))) {
    funds=true;tags.add('MOVEMENT')
  } else {
    unknown=true;tags.add('UNRESOLVED')
    if([metadata,batch,approval,approvalAll,cardinality,descriptor,descriptorRange,swap,poolFees,TOPIC.WethDeposit,TOPIC.WethWithdrawal,
       TOPIC.IncreaseLiquidityV3,TOPIC.IncreaseLiquidity].includes(t)) badRole=true
  }
 }
 return clean({constraint:extra.size>1?'MIXED_GATES':badRole?'ROLE_OR_ABI':unknown?'UNKNOWN_EXTRA':'UNMAPPED_ABI',
   role:roles.size===1?[...roles][0]:'OTHER',family:known.size===1?[...known][0]:known.size?'MIXED':'NONE',
   multiple:tags.size>1,unknown,funds})
}
function candidate(c,r,targets,pairs){
 if(c.npms[r.to]||!r.to||r.status!=='success'||r.x) return
 const logs=r.logs
 const claims=logs.filter(l=>l.topics[0]===TOPIC.Collect)
 const ps=logs.filter(l=>l.topics[0]===TOPIC.PoolCollect)
 const m=claims.find(l=>c.npms[l.address]&&targets.has(l.data.slice(0,66).toLowerCase()))
 if(!m) return
 const npm=m.address
 check(addr(r.from)&&addr(r.to)&&logs.every(l=>addr(l.address)&&l.topics.every(uint)&&/^0x(?:[a-f0-9]{2})*$/.test(l.data)))
 check(claims.length===1&&ps.length===1&&r.to!==ps[0].address&&uint(m.topics[1]))
 check((npm===aero&&[8453,1,10,5042].includes(c.id))||(npm===slipstream&&c.id===8453))
 const {extra,rows}=observe({chain:c,npm,logs})
 if(!extra.size||extra.size===1&&!extra.has('EVENT_SET')) return
 // fullRoute can only add PoolBurn, which is outside extra. For a literal
 // complete receipt we additionally require a tracked sender and contiguous logs.
 const complete=targets.has(word(r.from)) && logs.every((l,i)=>Number.isSafeInteger(l.logIndex) && l.logIndex>=0 && l.logIndex===logs[0].logIndex+i)
 return {complete,answer:classify(rows,extra,c,npm,m,ps[0],pairs)}
}
function timelineBound(c,at,scan){
 check(scan.version===6&&!scan.pending&&!scan.relog?.length&&positive(scan.scannedTo))
 check(c.key==='base' ? positive(at.checkedTo) : at.checkedTo===-1)
 const blocks=Object.keys(at.ts).map(Number)
 check(blocks.every(b=>positive(b)&&positive(at.ts[b])))
 // All saved timestamps are from heights no higher than that chain's head.
 // For every nonformula block included in through(), ensure() retains its
 // timestamp. Previous cached entries may add candidates, never remove them.
 let lower=at.checkedTo>0?c.formulaTs(at.checkedTo):0
 const windows=new Set()
 const start=scan.scannedTo+1
 const bucket=b=>Math.floor((b-start)/1000)
 if(at.checkedTo>=start){
   check(bucket(at.checkedTo)<128)
   for(let i=0;i<=bucket(at.checkedTo);i++) windows.add(i)
 }
 let top=at.checkedTo
 for(const b of blocks){
   lower=Math.max(lower,at.ts[b]);top=Math.max(top,b)
   if(b>=start)windows.add(bucket(b))
 }
 return {lower,top,windows:[...windows].sort((a,b)=>a-b).map(i=>[start+1000*i,Math.min(top,start+1000*i+999)]),
   ts:b=>b<=at.checkedTo?c.formulaTs(b):at.ts[b]}
}
export function matchError(e,begin,end){
 check(new Date(e.at).toISOString()===e.at && Date.parse(e.at)>=begin && Date.parse(e.at)<=end)
 const s=e.text.split('\n')
 check(s[0]==='Error: Transfer reconciliation failed: unverified direct collect'&&
   /^    at check \(file:\/\/\/[^\n]+\/lib\/collect\.mjs:9:18\)$/.test(s[1])&&
   /^    at linkDirectCollects \(file:\/\/\/[^\n]+\/lib\/collect\.mjs:156:7\)$/.test(s[2])&&
   /^    at async file:\/\/\/[^\n]+\/src\/run\.mjs:499:3$/.test(s[3]))
}
export async function inspect({archive,wallets,begin,end,publicGate,relay}){
 try{
  check(publicGate==='EVENT_SET'&&wallets.length>0&&wallets.every(w=>addr(w.address)))
  const targets=new Set(wallets.map(w=>word(w.address)))
  const parse=f=>JSON.parse(archive[f])
  matchError(parse('last-error.json'),begin,end)
  const pairs=archive['pairs.json']?parse('pairs.json'):{}
  const states=keys.map(k=>{
   const c=CHAINS[k],scan=parse(c.files.scan.split('/').pop()),at=parse(c.files.timeline.split('/').pop())
   check(wallets.every(w=>scan.wallets[w.key]?.address===w.address&&!scan.wallets[w.key].behind))
   return {c,scan,at,...timelineBound(c,at,scan)}
  })
  const earliestFloor=Math.min(...states.map(s=>s.lower))
  const base=states[0]
  // Use the last proved Base second common to all four, not wall time.
  let floor=0
  for(const v of Object.values(base.at.ts))if(v<=earliestFloor) floor=Math.max(floor,v)
  if(earliestFloor>=base.c.formulaTs(1)){
   const b=Math.min(base.at.checkedTo,Math.floor((earliestFloor-base.c.formulaTs(0))/2))
   floor=Math.max(floor,base.c.formulaTs(b))
  }
  // Only the configured fallback. Preserve insertion order. Never take a
  // later chain if an earlier one has an unaccounted possible suffix.
  const pending=[]
  for(const state of states){
   const {scan,c,ts,windows}=state
   for(const [h,r] of Object.entries(scan.txs)){
    check(uint(h)&&h===r.hash&&positive(r.block)&&r.block<=scan.scannedTo)
    if(r.x)continue
    const hit=candidate(c,r,targets,pairs)
    if(!hit)continue
    check(positive(ts(r.block)) && ts(r.block)<=floor)
    if(!hit.complete){
      check(!targets.has(word(r.from)) && !pending.length && relay)
      return await recoverProjection(c,r,targets,pairs,relay)
    }
    if(pending.length)return relay ? resolveUnique(pending,targets,pairs,relay,hit.answer).catch(()=>fail) : fail
    return hit.answer
   }
   if(windows.length)pending.push(state)
  }
  if(!relay || !pending.length)return fail
  // Only a single possible matching rejection may be used when discovery
  // order / historical cutoff are missing. Never pick by block or hash.
  return await resolveUnique(pending,targets,pairs,relay)
 }catch{return fail}
}

// The wire reader accepts standard hex quantities as well as the fixture's
// normalized success marker. Compare the fields used, not JSON key order.
const quantity=n=>'0x'+n.toString(16)
function number(v) {
 check(typeof v==='number'||(typeof v==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(v)))
 const n=Number(v)
 check(Number.isSafeInteger(n)&&n>=0)
 return n
}
function row(l){
 check(addr(l.address)&&uint(l.transactionHash)&&uint(l.blockHash)&&l.removed===false&&
       Array.isArray(l.topics)&&l.topics.length<=4&&l.topics.every(uint)&&/^0x(?:[0-9a-f]{2})*$/.test(l.data))
 return {transactionHash:l.transactionHash,blockHash:l.blockHash,transactionIndex:number(l.transactionIndex),
         blockNumber:number(l.blockNumber),logIndex:number(l.logIndex),address:l.address,topics:l.topics,data:l.data,removed:false}
}
function receipt(r){
 check((r.status==='0x1'||r.status==='success')&&addr(r.from)&&addr(r.to)&&
       uint(r.transactionHash)&&uint(r.blockHash)&&Array.isArray(r.logs)&&r.logs.length>0&&r.logs.length<1000)
 const logs=r.logs.map(row)
 check(logs.every((x,i)=>x.transactionHash===r.transactionHash&&x.blockHash===r.blockHash&&
       x.blockNumber===number(r.blockNumber)&&x.transactionIndex===number(r.transactionIndex)&&x.logIndex===logs[0].logIndex+i))
 return {transactionHash:r.transactionHash,blockHash:r.blockHash,transactionIndex:number(r.transactionIndex),
         blockNumber:number(r.blockNumber),from:r.from,to:r.to,status:'success',logs}
}
async function twoReads(c,method,params,relay){
 const [a,b]=await Promise.all([0,1].map(async i=>{
   const result=await relay(c.key,i,method,params)
   if(method==='eth_getTransactionReceipt')return receipt(result)
   check(method==='eth_getLogs'&&Array.isArray(result)&&result.length<1000)
   return result.map(row)
 }))
 check(JSON.stringify(a)===JSON.stringify(b))
 return a
}
async function recoverProjection(c,stored,targets,pairs,relay){
 const rc=await twoReads(c,'eth_getTransactionReceipt',[stored.hash],relay)
 check(rc.transactionHash===stored.hash&&rc.blockNumber===stored.block&&rc.transactionIndex===stored.index&&
       rc.from===stored.from&&rc.to===stored.to&&rc.status===stored.status)
 let cursor=0
 for(const l of rc.logs){
   const x=stored.logs[cursor]
   if(x?.logIndex!==l.logIndex){ check(l.topics[0]===TOPIC.PoolBurn); continue }
   check(l.address===x.address&&x.data===l.data&&JSON.stringify(l.topics)===JSON.stringify(x.topics))
   cursor++
 }
 check(cursor===stored.logs.length)
 return candidate(c,rc,targets,pairs).answer
}

// A missing suffix has no provable discovery order. An answer is possible
// only if the entire overestimate has exactly one matching rejection.
async function resolveUnique(pending,targets,pairs,relay,prior){
 let calls=0, receipts=0, answer=prior
 async function twice(c,method,params){
  check((calls+=2)<=256)
  return twoReads(c,method,params,relay)
 }
 check(pending.reduce((n,s)=>n+2*s.windows.length,0)<=256)
 for(const {c,windows,at} of pending){
  const hashes=new Set()
  for(const [lo,hi] of windows){
   check(positive(lo)&&hi>=lo&&hi-lo<1000)
   const filter={fromBlock:quantity(lo),toBlock:quantity(hi),address:Object.keys(c.npms),topics:[TOPIC.Collect]}
   const rows=await twice(c,'eth_getLogs',[filter])
   check(Array.isArray(rows)&&rows.length<1000)
   for(const l of rows){
    const block=Number(l.blockNumber)
    check(c.npms[l.address] && positive(block)&&block>=lo&&block<=hi &&
       l.removed===false && uint(l.transactionHash)&&uint(l.blockHash)&&
       l.topics.length===2 && l.topics[0]===TOPIC.Collect && uint(l.topics[1]) && /^0x[0-9a-f]{192}$/.test(l.data))
    if(!targets.has(l.data.slice(0,66)))continue
    if(block>at.checkedTo && !Object.hasOwn(at.ts,block))continue
    check(!hashes.has(l.transactionHash) && ++receipts<=8)
    hashes.add(l.transactionHash)
    const r=await twice(c,'eth_getTransactionReceipt',[l.transactionHash])
    check(r.transactionHash===l.transactionHash && r.blockHash===l.blockHash &&
     Number(r.blockNumber)===block && r.transactionIndex===l.transactionIndex &&
     r.status==='success' && addr(r.from) && addr(r.to) && r.logs.length>0 && r.logs.length<1000)
    check(r.logs.every((x,i)=>x.removed===false && x.transactionHash===l.transactionHash &&
      x.blockHash===l.blockHash && Number(x.blockNumber)===block && x.transactionIndex===l.transactionIndex &&
      addr(x.address) && x.topics.every(uint) && Number(x.logIndex)===Number(r.logs[0].logIndex)+i))
    check(r.logs.some(x=>x.logIndex===l.logIndex&&x.address===l.address&&x.data===l.data&&JSON.stringify(x.topics)===JSON.stringify(l.topics)))
    if(!targets.has(word(r.from)))continueIfProjectable(r,c,targets)
    const hit=candidate(c,r,targets,pairs)
    if(hit){
      check(!answer)
      answer=hit.answer
    }
   }
  }
 }
 return answer??fail
}
// Simulate configured fallback trimming. Missing data other than a pool burn
// cannot reach the EVENT_SET gate and therefore cannot identify its subject.
function continueIfProjectable(r,c,targets){
 const names=[...targets].map(x=>x.slice(-40))
 for(const l of r.logs){
  if(c.npms[l.address]||c.bridges[l.address]||c.bridgeLogs?.some(x=>x.address===l.address)||
    l.address===c.weth||c.ethflow[l.address]||l.topics[0]===TOPIC.PoolBurn||
    names.some(n=>l.data.includes(n)||l.topics.some(t=>t.includes(n))))continue
  throw Error()
 }
}
