import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {safe,filter} from './safe.mjs'
const mode=process.argv[2]
const cases={
 good:'OK',history:'MINT_STAKE L93 INDEX SCAN_ONLY_NFT',owner:'MINT_STAKE L302 SETTLE MISMATCH',
 factory:'MINT_STAKE L337 SETTLE MISMATCH','other-holder':'MINT_STAKE L93 INDEX INDEX_ONLY_NFT',
 'pool-gap':'DIFFERENT_GATE',read:'MINT_STAKE L301 SETTLE READ_FAILED',fallback:'MINT_STAKE L68 INDEX SMALL_WINDOW',
 duplicate:'MINT_STAKE L93 INDEX DUPLICATE',later:'MINT_STAKE L302 CLOSING MISMATCH',
 liquidity:'MINT_STAKE L305 SETTLE LIQUIDITY',limit:'MINT_STAKE L23 INDEX TIME'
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
 process.env.SCENARIO='direct-collect-route-batch-refund'+(['history','owner','other-holder','factory','pool-gap'].includes(mode)?'-'+mode:'')
 process.env.SEED='1'
 process.env.AERO_CONFIG=JSON.stringify({startDay:'2027-01-02',scanFromBlock:56014926,
 wallets:['a','b'].map(key=>({key,address:'0x'+key.repeat(40),label:key})),
 chains:Object.fromEntries(['eth','op','arc'].map(k=>[k,{startTs:1798819200,scanFromBlock:1000}]))})
 for(const k of ['log','error','warn'])console[k]=()=>{}
 await import('../test/acceptance/chain.mjs')
 delete process.env.SEED
 globalThis.bindHeads=async heads=>assert.deepEqual(heads,{base:56036542,eth:4599,op:22608,arc:87440})
 const {client}=await import('../lib/rpc.mjs')
 const {CHAINS}=await import('../lib/config.mjs')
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
    if(mode==='fallback')throw Error('CANARY')
    if(mode==='limit')shifted=46000
    if(mode==='duplicate'){
      const r=await (await mock(url,q)).json()
      if(r.result.length)r.result.push(r.result[0])
      return Response.json(r)
    }
   }
   return mock(url,q)
 }
 const {evidenceAtFailure}=await import('../lib/collect-history.mjs')
 const {ReconciliationError}=await import('../lib/reconcile.mjs')
 let output='OK'
 try{await import('../src/probe.mjs')}
 catch(e){
   assert.ok(e instanceof ReconciliationError)
   output=ReconciliationError.diagnostic(e)?.startsWith('HISTORY ')?filter(safe(evidenceAtFailure())):'DIFFERENT_GATE'
 }
 assert.ok(!fs.existsSync('out')||fs.readdirSync('out').length===0)
 process.stdout.write(output)
}
