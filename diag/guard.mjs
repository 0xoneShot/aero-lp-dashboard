// Reconstruct the only two allowed requests from public protocol constants,
// never forward a URL, header, filter, RPC ID or arbitrary payload.
import {CHAINS,TOPIC} from './facts.mjs'
const check=v=>{if(!v) throw Error()}
const asHex=n=>'0x'+n.toString(16)
export function guard(start){
  const requested=new Map(), seen=[new Set(),new Set()]
  let attempts=0, receipts=0, projected=false, indexed=false, stopped=false
  return (msg,now)=>{
    try {
      check(!stopped && now>=start && now-start<170000 && ++attempts<=256 && Array.isArray(msg))
      const [k,i,kind,lo,hi]=msg
      check(typeof k==='string' && Object.hasOwn(CHAINS,k) && (i===0 || i===1))
      const c=CHAINS[k],url=c.logs[i]
      const id=JSON.stringify([k,kind,lo,hi])
      let method,params
      if(kind==='L'){
        check(!projected && msg.length===5 && Number.isSafeInteger(lo) && Number.isSafeInteger(hi) &&
          lo>0 && hi>=lo && hi-lo<1000 && hi<=0xffffffff)
        indexed=true
        method='eth_getLogs'
        params=[{fromBlock:asHex(lo),toBlock:asHex(hi),address:Object.keys(c.npms),topics:[TOPIC.Collect]}]
      } else {
        check(kind==='R' && msg.length===4 && typeof lo==='string' && /^0x[a-f0-9]{64}$/.test(lo))
        if(!indexed)projected=true
        if(!requested.has(id))check(++receipts<=(projected?1:8))
        if(indexed)check(seen[0].has(k+lo) && seen[1].has(k+lo))
        method='eth_getTransactionReceipt'
        params=[lo]
      }
      const mask=requested.get(id)??0
      check(!(mask & (1<<i)))
      requested.set(id,mask | (1<<i))
      return {url,body:{jsonrpc:'2.0',id:1,method,params},accept(result){
        if(kind==='L'){
          check(Array.isArray(result)&&result.length<1000)
          for(const l of result){
            check(l && typeof l.transactionHash==='string' && /^0x[0-9a-f]{64}$/.test(l.transactionHash) &&
              Object.hasOwn(c.npms,l.address) && l.topics[0]===TOPIC.Collect && l.removed===false &&
              Number(l.blockNumber)>=lo && Number(l.blockNumber)<=hi)
            seen[i].add(k+l.transactionHash)
          }
        } else check(result?.transactionHash===lo)
        return result
      }}
    } catch {stopped=true;throw Error()}
  }
}
