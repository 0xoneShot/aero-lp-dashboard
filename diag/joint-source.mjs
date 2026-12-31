// A second, networkless consumer of the already replayed source. Only
// manager log windows may be repartitioned. No range outside proved
// coverage, no fallback to an empty result when a record is absent.
import fs from 'node:fs'
import {isDeepStrictEqual as equal} from 'node:util'
import {TOPIC} from '../lib/abi.mjs'
import {digest} from '../lib/history-journal.mjs'
import {inventory} from './coverage.mjs'
import {encode,decode} from '../test/acceptance/full/wire.mjs'

const requireRow = v=>{if(!v) throw Error('REPLAY_FAILED')}
const managerLog = (chain,r)=>r.name==='logs' && Object.hasOwn(chain.npms,r.args[0].address)
const method = topics=>topics[0]===TOPIC.Transfer ? 3 : 1
const changes=[TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect]
const logical = (chain,tape)=>digest(tape.filter(r=>!managerLog(chain,r)).map(r=>{
  if(r.name!=='getBlock') return r
  const {number,hash,timestamp}=r.result
  return {...r,result:{number,hash,timestamp}}
}))

// Called after the independent receipt and header pass. These are the
// original observed results, never generated from the requested ledger.
export function reference(group,headers) {
  const {chain,receipts,evidence,tape}=group
  return {
    key:chain.key, id:chain.id, through:evidence.through, receipts:digest(receipts),
    checks:logical(chain,tape), headers, pages:tape.filter(r=>managerLog(chain,r)),
  }
}

export function windows(group,ref) {
  const {chain,evidence,receipts}=group
  requireRow(ref.id===chain.id && ref.key===chain.key && ref.through===evidence.through &&
    ref.receipts===digest(receipts))
  const {heads}=inventory({...group,tape:ref.pages})
  const streams=new Map(), failures=new Map()
  const key=(f,id)=>f.address+':'+method(f.topics)+':'+id.toLowerCase()
  for(const [n,h] of heads) requireRow(ref.headers[n] && (!h || ref.headers[n].hash===h))
  for(const row of ref.pages){
    requireRow(managerLog(chain,row))
    const [f,alt]=row.args
    if(row.failed) {
      const k=digest([f,alt])
      failures.set(k,1+(failures.get(k)??0))
      continue
    }
    for(const id of [f.topics.at(-1)].flat()){
      const k=key(f,id)
      if(!streams.has(k))streams.set(k,[])
      const items=row.result.filter(l=>l.topics[method(f.topics)].toLowerCase()===id.toLowerCase())
      streams.get(k).push({a:Number(f.fromBlock),b:Number(f.toBlock),items})
    }
  }
  return (f,alt)=>{
    const slot=f.topics.at(-1), ids=[slot].flat()
    const i=method(f.topics)
    requireRow(equal(f.topics,i===3?[TOPIC.Transfer,null,null,slot]:[changes,slot]) &&
      ids.length>=(Array.isArray(slot)?2:1) && ids.length<=8 && new Set(ids.map(id=>id.toLowerCase())).size===ids.length)
    const start=Number(f.fromBlock), end=Number(f.toBlock)
    requireRow(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start<=end && end-start<50000 && end<=ref.through)
    const logs=[]
    for(const id of ids){
      let next=start
      for(const page of streams.get(key(f,id))??[]){
        if(page.b<start || page.a>end) continue
        requireRow(Math.max(start,page.a)===next)
        next=Math.min(end,page.b)+1
        for(const l of page.items) if(Number(l.blockNumber)>=start && Number(l.blockNumber)<=end) logs.push(l)
      }
      requireRow(next===end+1)
    }
    const k=digest([f,alt])
    if(failures.get(k)>0) {
      failures.set(k,failures.get(k)-1)
      return null
    }
    requireRow(logs.length<1000)
    return structuredClone(logs.sort((a,b)=>Number(a.blockNumber)-Number(b.blockNumber)||Number(a.logIndex)-Number(b.logIndex)))
  }
}

// Physical reads can repeat on a new process or disappear on an
// authenticated historical hit. The complete logical sequence, including
// those hits, must still match the controller at each settlement.
export function broker(phase,fail) {
  const ref=decode(fs.readFileSync('/work/play/'+phase+'.reference','utf8'))
  requireRow(ref.phase===phase && ref.chains.length===4)
  const exact=new Map(), providers=new Map(), blocks=new Map()
  let active=false, pages
  const guard=fn=>{try{return fn()}catch{fail('REPLAY_FAILED')}}
  return {
    get active(){return active},
    register(row) {
      const id=encode(row.key), previous=exact.get(id)
      requireRow(row.phase===phase && (!previous || (equal(previous.value,row.value)&&previous.error===row.error)))
      exact.set(id,row)
    },
    begin(groups,context) {
      requireRow(!active && equal(ref.context,context))
      for(const [i,input] of groups.entries()) {
        const {chain}=input, record=ref.chains[i]
        const get=windows(input,record)
        blocks.set(chain.key,record.headers)
        for(const url of ((context.fresh && chain.rpc.freshLogs)||chain.rpc.logs)) {
          const old=providers.get(url)
          requireRow(!old || old.chain===chain)
          providers.set(url,{chain,get})
        }
      }
      active=true
    },
    read(key) {
      return guard(()=>{
        const [source,name,args]=key
        if(name==='getBlock') {
          const n=Number(args[0].blockNumber), h=blocks.get(source)?.[n]
          requireRow(h && h.number===BigInt(n) && equal(args,[{blockNumber:h.number}]))
          return {value:h}
        }
        const p=providers.get(source)
        if(name==='eth_getLogs' && p && Object.hasOwn(p.chain.npms,args[0].address)){
          const logs=p.get(args[0],((phase==='fresh' && p.chain.rpc.freshLogs)||p.chain.rpc.logs)[1]===source)
          return {value:logs===null?{status:502,body:''}:{status:200,body:JSON.stringify({jsonrpc:'2.0',id:1,result:logs})}}
        }
        const row=exact.get(encode(key))
        requireRow(row)
        return structuredClone(row)
      })
    },
    enter() {requireRow(!pages);pages=[]},
    accept(f,logs) {if(pages) pages.push({name:'logs',args:[structuredClone(f),false],result:structuredClone(logs)})},
    leave(group) {
      const {chain,tape}=group
      const original=ref.chains.find(r=>r.key===chain.key)
      requireRow(pages && logical(chain,tape)===original.checks)
      // Check what the actual consumer accepted, including cached pages,
      // against every indexed receipt. Exclude prefetch and partial requests.
      group.tape=tape.filter(r=>!managerLog(chain,r)).concat(pages)
      inventory(group)
      pages=undefined
    },
    end() {requireRow(active && !pages);active=false},
  }
}
