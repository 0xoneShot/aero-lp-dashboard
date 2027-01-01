// Capacity and expiry at the real index / encrypted proof boundary. No
// ledger verdict here. The separate full preflight tests the actual books.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TOPIC } from '../../lib/abi.mjs'
import { startProof } from '../../lib/hourly-proof.mjs'
import { settleHourly } from '../../lib/hourly-history.mjs'
import { collectReadBudget } from '../../lib/collect-history.mjs'

const hex = n=>'0x'+BigInt(n).toString(16).padStart(64,'0')
const addr = n=>'0x'+hex(n).slice(-40)
const id=hex(1), manager=addr(1), owner=addr(2)
const logs=[
  {logIndex:0,address:manager,topics:[TOPIC.Transfer,hex(0),hex(2),id],data:'0x'},
  {logIndex:1,address:manager,topics:[TOPIC.Collect,id],data:hex(2)+'0'.repeat(128)},
]

function fixture(t,pages, fault) {
  const input = fault ? [...logs,{...logs[1],logIndex:2}] : logs
  const cwd=process.cwd(), root=fs.mkdtempSync(path.join(os.tmpdir(),'hourly-cap-'))
  const old=process.env.AERO_CONFIG
  process.chdir(root)
  process.env.AERO_CONFIG='synthetic'
  t.after(()=>{
    process.chdir(cwd)
    if(old===undefined) delete process.env.AERO_CONFIG
    else process.env.AERO_CONFIG=old
    fs.rmSync(root,{recursive:true,force:true})
  })
  fs.mkdirSync('data/cache',{recursive:true})
  const through=1+pages*10000
  const heads={base:through,eth:through,op:through,arc:through}
  const chains=Object.fromEntries(Object.keys(heads).map((key,i)=>{
    const scan='data/cache/'+key+'.json'
    fs.writeFileSync(scan,'{}')
    return [key,{key,id:i+1,npms:{[manager]:{}},scanFromBlock:1,files:{scan}}]
  }))
  const next=[2,2], charges=[]
  let calls, fork=false, completed=false
  const step=async()=>{
    const job=startProof(chains,false)
    calls=0
    const budget=collectReadBudget()
    const groups=Object.values(chains).map(chain=>({
      chain,receipts:chain.key==='base'?{[hex(1)]:{block:2,status:'success',index:0,hash:hex(1),logs:input}}:{},
      evidence:{through,snapshots:new Map([[owner,{}]]),read:fn=>{calls++;return budget(fn)},
        client:{getBlock:({blockNumber:n})=>({number:n,hash:hex(n),timestamp:n+(fork&&n===2n?1n:0n)})},
        logRequest: f=>{
          const from=Number(f.fromBlock), to=Number(f.toBlock)
          if(to-from>=10000) throw Error('range')
          const k=f.topics.length===4?0:1
          assert.equal(from,next[k])
          next[k]=to+1
          const page=from===2?input.filter(l=>(l.logIndex>0)===Boolean(k)).map(l=>({...l,
            blockHash:hex(2),transactionHash:hex(1),blockNumber:'0x2',
            transactionIndex:'0x0',logIndex:'0x'+l.logIndex,removed:false})):[]
          return fault && k===1 ? fault(page) : page
        }},
    }))
    try {
      await settleHourly(groups,{fresh:false,heads,cutoff:through},async()=>{
        assert.deepEqual(next,[through+1,through+1])
      })
      assert.equal(job.validated,true)
      job.finish()
      completed=true
    } finally {
      charges.push(calls)
      assert.ok(calls>0 && calls<=256)
    }
  }
  return {step,charges,next,complete:()=>completed,fork:()=>{fork=true}}
}

test('more than ten thousand necessary pages resume at the exact first uncovered interval',async t=>{
  const x=fixture(t,5500)
  const start=Date.now()
  t.mock.method(Date,'now',()=>start+3600000*x.charges.length)
  for(let i=0;i<80&&!x.complete();i++) {
    try { await x.step() } catch(e) { assert.match(e.message,/unverified position history/) }
  }
  assert.equal(x.complete(),true)
  assert.deepEqual(x.next,[55000002,55000002])
  t.diagnostic('11000 pages, '+x.charges.length+' invocations, '+x.charges.reduce((a,b)=>a+b)+' dispatches')
})

test('a contradicted timestamp cannot advance or keep an extended recovery alive',async t=>{
  const x=fixture(t,5500)
  for(let i=0;i<2;i++) await assert.rejects(x.step(),/unverified position history/)
  x.fork()
  const before=[...x.next]
  for(let i=0;i<5;i++) await assert.rejects(x.step(),/unverified position history/)
  assert.equal(x.charges.length,6)
  assert.deepEqual(x.next,before)
})

test('even a productive bootstrap cannot reserve invocation 81',async t=>{
  const x=fixture(t,11000)
  for(let i=0;i<81;i++) await assert.rejects(x.step(),/unverified position history/)
  assert.equal(x.charges.length,80)
  assert.equal(x.complete(),false)
})

test('a long recovery cannot restart after its absolute expiry',async t=>{
  const x=fixture(t,5500)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(let i=0;i<2;i++) await assert.rejects(x.step(),/unverified position history/)
  now+=96*3600000
  await assert.rejects(x.step(),/unverified position history/)
  assert.equal(x.charges.length,2)
})

for(const [name,fault] of Object.entries({
  reordered: rows=>rows.reverse(),
  duplicate: rows=>[rows[0],rows[0]],
  omitted: rows=>rows.slice(1),
  fork: rows=>rows.map(l=>({...l,blockHash:hex(3)})),
})) test('refuse '+name+' page before saving continuation',async t=>{
  const x=fixture(t,1,fault)
  await assert.rejects(x.step(),/unverified position history/)
  assert.equal(x.complete(),false)
  assert.equal(startProof(Object.fromEntries(['base','eth','op','arc'].map(key=>
    [key,{key,files:{scan:'data/cache/'+key+'.json'}}])),false).state.chains.size,0)
})

// Shape-only stress test. Contract stubs count distinct fixed reads and
// cannot establish receipt economics. The full npm entry covers that.
test('43 positions across 50 event heights resume both streams and historical state',async t=>{
  const cwd=process.cwd(), root=fs.mkdtempSync(path.join(os.tmpdir(),'aero-scale-'))
  const old=process.env.AERO_CONFIG
  process.chdir(root)
  process.env.AERO_CONFIG='synthetic-only'
  t.after(()=>{
    process.chdir(cwd)
    if(old===undefined) delete process.env.AERO_CONFIG
    else process.env.AERO_CONFIG=old
    fs.rmSync(root,{recursive:true,force:true})
  })
  fs.mkdirSync('data/cache',{recursive:true})
  const through=8530001
  const heads={base:through,eth:through,op:through,arc:through}
  const chains=Object.fromEntries(Object.keys(heads).map((key,i)=>{
   const scan='data/cache/'+key+'.json'
   fs.writeFileSync(scan,'{}')
   return [key,{key,id:i+1,npms:{[manager]:{}},scanFromBlock:1,files:{scan}}]
  }))
  const rows=[],txs={},cursors=new Map()
  for(let i=0;i<43;i++){
   const id=hex(i+1)
   for(let j=0;j<2;j++){
   const hash=hex(i*2+j+1),block=j?through-20+i%7:2+i+(i>=40?10000:0)
   const l={address:manager,topics:j?[TOPIC.Collect,id]:[TOPIC.Transfer,hex(0),hex(2),id],data:j?hex(2)+'0'.repeat(128):'0x',logIndex:i}
   rows.push({...l,blockNumber:hex(block),blockHash:hex(block),transactionHash:hash,transactionIndex:hex(i),logIndex:hex(i),removed:false})
   txs[hash]={hash,block,index:i,status:'success',logs:[l]}
   if(!j)for(const type of [2,4])cursors.set(id+type,block)
   }}
  rows.sort((a,b)=>Number(a.blockNumber)-Number(b.blockNumber)||Number(a.logIndex)-Number(b.logIndex))
  const start=Date.now(),seen=new Set()
  let i=0,pages=0,states=0,complete=false,charged=0
  t.mock.method(Date,'now',()=>start+i*3600000)
  for(;i<80&&!complete;i++){
   const job=startProof(chains,false),budget=collectReadBudget()
   let count=0
   const groups=Object.values(chains).map(chain=>({chain,receipts:chain.key==='base'?txs:{},evidence:{
   through,snapshots:new Map([[owner,{}]]),read:fn=>{count++;return budget(fn)},
   client:{getBlock:({blockNumber:n})=>({number:n,hash:hex(n),timestamp:n}),readContract:({args:[n]})=>{assert.ok(!seen.has(n));seen.add(n);states++;return n}},
   logRequest:f=>{
   const a=Number(f.fromBlock),b=Number(f.toBlock)
   if(b-a>=10000)throw Error('range')
   const ids=[f.topics.at(-1)].flat(),type=f.topics.length
   for(const id of ids){assert.equal(cursors.get(id+type),a);cursors.set(id+type,b+1)}
   pages++
   return rows.filter(l=>l.topics.length===type&&ids.includes(l.topics.at(-1))&&Number(l.blockNumber)>=a&&Number(l.blockNumber)<=b)
   }
   }}))
   try{
   await settleHourly(groups,{fresh:false,cutoff:through,heads},async ({chain,evidence})=>{
   if(chain.key!=='base')return
   for(let n=0;n<270;n++)assert.equal(await evidence.client.readContract({address:manager,blockNumber:2n,args:[n]}),n)
   })
   assert.ok(job.validated);job.finish();complete=true
   }catch(e){assert.match(e.message,/unverified position history/)}
   charged+=count
   assert.ok(count<=256)
  }
  t.diagnostic(JSON.stringify({cycles:i,charged,pages,states,complete,covered:[...cursors.values()].filter(n=>n===through+1).length}))
  assert.ok(complete&&pages===10308&&states===270&&[...cursors.values()].every(n=>n===through+1))
})
