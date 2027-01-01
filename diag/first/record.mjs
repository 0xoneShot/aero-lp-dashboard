import fs from 'node:fs'
import {AsyncLocalStorage} from 'node:async_hooks'
import {ContractFunctionZeroDataError} from 'viem'
import {absent} from '../../lib/errors.mjs'
import {digest} from '../../lib/history-journal.mjs'
import {encode,decode} from '../../test/acceptance/full/wire.mjs'
import {projectAnswer,coordinates} from './answers.mjs'
import {need,num} from './seed.mjs'

// Per-process journal in private tmpfs. A dispatch stays pending until its
// projected answer is appended. Neither lines nor exceptions go to stdout.
export async function install(){
  const {CHAINS,COMPARE_CHAINS}=await import('../../lib/config.mjs')
  const {clientOf}=await import('../../lib/rpc.mjs')
  const {ReconciliationError}=await import('../../lib/reconcile.mjs')
  const replay=!!process.env.PLAY,queue=new Map(),connections=new AsyncLocalStorage()
  let seq=0,bytes=0
  const stop=kind=>{fs.writeFileSync('first.stop',kind);process.exit(93)}
  const write=row=>{
    const line=encode(row)+'\n'
    if((bytes+=Buffer.byteLength(line))>96*1024**2)stop('SPACE')
    fs.appendFileSync('first.rows',line,{mode:0o600})
  }
  const stamp=()=>Math.floor(performance.now())
  const pins=x=>['base','eth','op','arc'].map(k=>num(x[k]))
  const bound=new Map()
  const anchor=async(kind,x)=>{
    const ns=pins(x), keys=['base','eth','op','arc']
    const hashes=[]
    for(const [i,k] of keys.entries()){
      const n=BigInt(ns[i]),id=k+':'+n
      const h=await clientOf(CHAINS[k]).getBlock({blockNumber:n})
      if(h.number!==n||!/^0x[0-9a-f]{64}$/.test(h.hash)||bound.has(id)&&bound.get(id)!==h.hash)stop('FORK')
      hashes.push(h.hash)
      bound.set(id,h.hash)
    }
    write([kind,ns,hashes])
  }
  globalThis.firstHeads=h=>anchor('heads',h)
  globalThis.firstCut=async(ts,b,x)=>{
    await anchor('blocks',{base:b,eth:x.eth.through,op:x.op.through,arc:x.arc.through})
    write(['cut',num(ts),num(b),...['eth','op','arc'].map(k=>num(x[k].through))])
  }
  globalThis.firstFault=e=>{
    const gate=ReconciliationError.diagnostic(e)?.split(' ')[0]
    // Only fixed source file ordinals and line numbers. Never serialize a message.
    const names=['reconcile','run','scan','snapshot','collect','collect-history','prices','mint-stake','time','ledger','history-segments','update']
    const frames=[]
    for(const m of String(e?.stack??'').matchAll(/file:\/\/\/app\/(?:lib|src)\/([a-z-]+)\.mjs:(\d{1,5}):\d+/g)){
      const i=names.indexOf(m[1])
      if(i>=0&&frames.length<6)frames.push([i,Number(m[2])])
    }
    write(['fault',gate??'ERROR',frames])
  }
  globalThis.firstTimeout=()=>write(['timeout',stamp()])
  if(replay){
    const starts=new Map()
    for(const row of decode(fs.readFileSync('first.input'))){
      if(row[0]==='begin'){
        const [,i,k]=row
        need(!starts.has(i))
        if(!queue.has(k))queue.set(k,[])
        const holder={}
        queue.get(k).push(holder);starts.set(i,holder)
      }else if(row[0]==='end'){
        const [,i,,kind,v]=row
        need(starts.has(i)&&!starts.get(i).kind)
        Object.assign(starts.get(i),{kind,v})
      }
    }
    process.on('exit',()=>{if([...queue.values()].some(q=>q.length))fs.writeFileSync('first.left','1')})
  }
  async function observed(m,key,fn){
    const id=++seq
    if(id>32000)stop('SPACE')
    const k=digest([m,key])
    try{write(['begin',id,k,m,stamp(),coordinates(m,key)])}catch{stop('SCHEMA')}
    if(replay){
      const x=queue.get(k)?.shift()
      if(!x?.kind)stop('MISSING')
      if(x.kind==='ABSENT')throw new ContractFunctionZeroDataError({functionName:key[1]?.[0]?.functionName})
      if(x.kind!=='VALUE')throw Error('SOURCE')
      return x.v
    }
    let v
    try{v=await fn()}catch(e){
      write(['end',id,stamp(),absent(e)?'ABSENT':'SOURCE'])
      throw e
    }
    try{
      const out=projectAnswer(m,v)
      write(['end',id,stamp(),'VALUE',out])
    }catch{stop('SCHEMA')}
    return v
  }
  const offline=async()=>{throw Error('optional source unavailable')}
  const fetcher=globalThis.fetch
  globalThis.fetch=async(url,init)=>{
    if(connections.getStore()){
      if(replay)stop('MISSING')
      return fetcher(url,init)
    }
    const q=JSON.parse(init.body)
    if(!['eth_getLogs','debug_traceTransaction','debug_traceBlockByNumber'].includes(q.method))stop('SCHEMA')
    const endpoints=Object.values(CHAINS).flatMap(c=>[...c.rpc.logs,c.rpc.trace].filter(Boolean))
    const index=endpoints.indexOf(url)
    if(index<0)stop('SCHEMA')
    const value=await observed(q.method,[index,q.params],async()=>{
      const response=await fetcher(url,init)
      if(!response.ok){if([408,504].includes(response.status))globalThis.firstTimeout();throw Error('SOURCE')}
      const body=await response.json()
      if(body.error)throw Error('SOURCE')
      need(body.id===q.id&&body.jsonrpc==='2.0')
      return body.result
    })
    return Response.json({jsonrpc:'2.0',id:q.id,result:value})
  }
  for(const c of Object.values(COMPARE_CHAINS))clientOf(c).getBlockNumber=offline
  for(const c of Object.values(CHAINS)){
    const cl=clientOf(c)
    cl.multicall=offline
    for(const m of ['readContract','simulateContract','getBalance','getCode','getStorageAt','getTransaction','getTransactionCount','getBlock','getTransactionReceipt','request']){
      const orig=cl[m]
      cl[m]=(...args)=>{
        if(m==='readContract'&&['symbol','decimals','tickSpacings'].includes(args[0].functionName))return offline()
        if(m==='request'&&args[0].method!=='eth_getBlockReceipts')stop('SCHEMA')
        return observed(m,[c.key,args],()=>connections.run(true,()=>orig(...args)))
      }
    }
  }
}
