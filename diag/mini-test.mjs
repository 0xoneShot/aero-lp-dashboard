import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {filter} from './safe.mjs'
import {failure,readFailure} from './source.mjs'
const mode=process.argv[2]
const cases={
 extra:'HEADERS RECEIPT', change:'HEADERS RECEIPT', drop:'HEADERS RECEIPT', gas:'HEADERS RECEIPT',
 settlement:'ROUTE MISMATCH', good:'SOURCE_REPLAY_OK', 'index-recovered':'SOURCE_REPLAY_OK', history:'L143 INDEX_GAP',
 owner:'L387 MISMATCH',factory:'L422 MISMATCH','other-holder':'L143 INDEX_EXTRA',
 'pool-gap':'ROUTE MISMATCH',read:'HISTORY READ_FAILED',fallback:'L102 LIMIT',
 duplicate:'L143 INDEX_EXTRA',later:'L387 MISMATCH',liquidity:'L390 MISMATCH',
 limit:'L25 TIME', fork:'HEADERS FORK', index:'HEADERS RECEIPT', log:'HEADERS RECEIPT', reverted:'HEADERS RECEIPT', quiet:'NO_TARGET', replay:'REPLAY_FAILED'
}
if(!mode){
 for(const [name,result] of Object.entries(cases)){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'aero-history-synth-'))
  try{
    const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),name],{cwd,env:{TMPDIR:cwd},encoding:'utf8',timeout:30000})
    assert.equal(r.status,0,name);assert.equal(r.stderr,'');assert.equal(r.stdout,result,name)
    console.log('PASS',name,result)
  }finally{fs.rmSync(cwd,{recursive:true,force:true})}
 }
}else{
 assert.ok(Object.hasOwn(cases,mode));assert.equal(process.cwd(),process.env.TMPDIR)
 assert.equal(fs.readdirSync('.').length,0)
 process.env.SCENARIO='direct-collect-route-batch-refund'+(['history','owner','other-holder','factory','pool-gap','index-recovered'].includes(mode)?'-'+mode:'')
 if(mode==='quiet')process.env.SCENARIO='quiet'
 process.env.SEED='1'
 process.env.AERO_CONFIG=JSON.stringify({startDay:'2027-01-02',scanFromBlock:56014926,
 wallets:['a','b'].map(key=>({key,address:'0x'+key.repeat(40),label:key})),
 chains:Object.fromEntries(['eth','op','arc'].map(k=>[k,{startTs:1798819200,scanFromBlock:1000}]))})
 for(const k of ['log','error','warn'])console[k]=()=>{}
 await import('../test/acceptance/chain.mjs')
 delete process.env.SEED
 globalThis.bindHeads=async heads=>assert.deepEqual(heads,{base:56036542,eth:4599,op:22608,arc:87440})
 const phases=[]
 globalThis.restrictRelay=async phase=>{
   phases.push(phase)
   if (phase==='sealed') {
     if (mode==='replay') {
       const copy=structuredClone
       globalThis.structuredClone=x=>{if(x?.transactionHash)throw Error('CANARY');return copy(x)}
     }
     for(const k of ['getBlock','getTransactionReceipt','getTransaction','getCode','simulateContract','readContract'])client[k]=()=>process.exit(96)
   }
 }
 const {client}=await import('../lib/rpc.mjs')
 const {CHAINS}=await import('../lib/config.mjs')
 let receipts=0
 const original=client.getTransactionReceipt
 client.getTransactionReceipt=async q=>{
   const v=await original(q)
   receipts++
   if((mode==='extra'&&receipts===3)||(mode==='settlement'&&receipts===2)){
     const refund=v.logs.at(-2)
     assert.equal(CHAINS.base.tokens[refund.address]?.symbol,'USDC')
     v.logs.push({...refund,logIndex:v.logs.at(-1).logIndex+1,data:'0x'+(1000000n).toString(16).padStart(64,'0')})
   }
   if(phases.length) {
     if(mode==='drop')v.logs.splice(-2,1)
     if(mode==='change')v.logs.at(-2).data='0x'+'0'.repeat(64)
     if(mode==='gas')v.gasUsed++
     if(mode==='index')v.transactionIndex++
     if(mode==='log')v.logs[0].blockHash='0x00'
     if(mode==='reverted')v.status='reverted'
   }
   return v
 }
 const getBlock=client.getBlock
 client.getBlock=async q=>{
   const v=await getBlock(q)
   if(mode==='fork'&&phases.length)v.hash='0x'+'1'.repeat(64)
   return v
 }
 const get=client.readContract, mock=globalThis.fetch
 let shifted=0
 const clock=performance.now.bind(performance)
 performance.now=()=>clock()+shifted
 client.readContract=async q=>{
   const v=await get(q)
   if(q.blockNumber===56036502n){
     if(mode==='read'&&q.functionName==='ownerOf')throw Error('CANARY')
     if(mode==='liquidity'&&q.functionName==='positions')v[7]++
   }
   if(mode==='later'&&q.functionName==='ownerOf'&&q.blockNumber===56036521n){
     if(globalThis.once)return '0x'+'1'.repeat(40)
     globalThis.once=true
   }
   return v
 }
 globalThis.fetch=async (url,q)=>{
   const f=JSON.parse(q.body).params[0]
   if(CHAINS.base.npms[f.address]){
    if(mode==='fallback'){readFailure('LIMIT');throw Error('CANARY')}
    if(mode==='limit')shifted=46000
    if(mode==='duplicate'){
      const r=await (await mock(url,q)).json()
      if(r.result.length)r.result.push(r.result[0])
      return Response.json(r)
    }
   }
   return mock(url,q)
 }
 let output
 try{output=(await import('../src/probe.mjs')).verdict}
 catch{output=failure()}
 if(['good','index-recovered','replay'].includes(mode)) assert.deepEqual(phases,['headers','sealed'])
 else if(['fork','index','log','reverted','extra','change','drop','gas'].includes(mode))assert.deepEqual(phases,['headers'])
 else assert.deepEqual(phases,[])
 if(['extra','change','drop','gas'].includes(mode))assert.equal(receipts,3)
 if(mode==='settlement')assert.equal(receipts,2)
 assert.ok(!fs.existsSync('out')||fs.readdirSync('out').length===0)
 process.stdout.write(filter(output))
}
