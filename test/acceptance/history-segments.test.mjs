import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { historyJob } from '../../lib/history-segments.mjs'
import { TOPIC } from '../../lib/abi.mjs'
import { ReconciliationError } from '../../lib/reconcile.mjs'

const hex = n => '0x'+BigInt(n).toString(16).padStart(64,'0')
const addr = n => '0x'+hex(n).slice(-40)
const [owner,pool,coin,manager] = [1,2,3,4].map(addr)
const context = {version:1, fresh:false}
function setup(t, count=530, pause=true) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(),'segment-test-'))
  const pages=[], headers=[]
  const wallet={key:'a',address:owner}
  const chain={key:'fixture',id:21,npms:{[manager]:{}},tokens:{[coin]:{}},scanFromBlock:1}
  const ledger={a:{events:[]}}
  const receipts={}
  // A separate one-block exclusion for each payment. A failed or missing
  // empty page must never be treated as proof that no Collect occurred.
  for(let n=2;n<count+2;n++) {
    receipts[hex(n)]={hash:hex(n),index:0,status:'success',block:n,from:addr(5),to:addr(6),
      logs:[{address:coin,topics:[TOPIC.Transfer,hex(2),hex(1)],logIndex:0,data:hex(7)}]}
  }
  let fork=false
  const evidence={ through:count+10, snapshots:new Map([[owner,{one:{positions:[{npm:manager,tokenId:'1',pool}]}}]]),
    client:{async getBlock({blockNumber}) {
      headers.push(Number(blockNumber))
      return {number:blockNumber, hash:hex(blockNumber+(fork?1n:0n)), timestamp:9n}
    }},
    logRequest(f) {
      assert.equal(f.address,pool)
      assert.equal(f.toBlock,f.fromBlock)
      pages.push(Number(f.toBlock))
      return []
    },
  }
  const group={chain,ledger,wallets:[wallet],receipts,evidence}
  let chunks=0
  const job=historyJob({parent,checkpoint:()=>!pause || ++chunks!==1})
  const resume=(ctx=context)=>job.run([group],ctx)
  t.after(()=>{
    job.close()
    assert.deepEqual(fs.readdirSync(parent),[])
    fs.rmdirSync(parent)
  })
  const file=(n=0)=>path.join(parent,fs.readdirSync(parent)[0],String(n))
  return {parent,group,job,resume,file,pages,headers,reorg:()=>{fork=true}}
}

test('suspend, reopen sealed prefix and finish without refetching quiet pages',async t=>{
  const x=setup(t)
  assert.equal(await x.resume(),false)
  assert.equal(x.pages.length,255)
  assert.equal(fs.statSync(x.file()).mode&0o777,0o600)
  assert.equal(await x.resume(),true)
  assert.deepEqual(x.pages,Array.from({length:530},(_,i)=>i+2))
  assert.deepEqual(x.headers,[540,540,540])
  assert.deepEqual(fs.readdirSync(path.dirname(x.file())).sort(),['0','1','2'])
  await assert.rejects(x.resume(),ReconciliationError)
})

for(const [reason,mutate] of [
  ['missing',x=>fs.unlinkSync(x.file())],
  ['truncated',x=>fs.truncateSync(x.file(),30)],
  ['altered',x=>{const b=fs.readFileSync(x.file());b[23]^=1;fs.writeFileSync(x.file(),b)}],
  ['repeated',x=>fs.copyFileSync(x.file(),x.file(1))],
  ['replaced by a different job',async (x,t)=>{
    const other=setup(t)
    assert.equal(await other.resume(),false)
    fs.copyFileSync(other.file(),x.file())
  }],
  ['reorg',x=>x.reorg()],
  ['changed chain',x=>x.group.chain.id++],
  ['changed cutoff',x=>x.group.evidence.through++],
  ['changed contract',x=>{x.group.chain.npms[manager].factory=addr(66)}],
  ['changed receipt',x=>{x.group.receipts[hex(3)].logs[0].data=hex(8)}],
  ['version',()=>({version:2,fresh:false})],
  ['fresh cannot inherit safe',()=>({version:1,fresh:true})],
]) test('discard sealed proof on '+reason,async t=>{
  const x=setup(t)
  assert.equal(await x.resume(),false)
  const ctx=await mutate(x,t)
  await assert.rejects(x.resume(ctx),ReconciliationError)
  assert.equal(x.pages.length,255)
  await assert.rejects(x.resume(),ReconciliationError)
})

test('aggregate cap stops before a fifth slice',async t=>{
  const x=setup(t,1200)
  assert.equal(await x.resume(),false)
  await assert.rejects(x.resume(),ReconciliationError)
  assert.equal(x.pages.length+x.headers.length,1024)
})

test('a changed final anchor or failed request cannot complete',async t=>{
  for(const bad of ['changed','unavailable']){
    const x=setup(t)
    assert.equal(await x.resume(),false)
    const old=x.group.evidence.logRequest
    x.group.evidence.logRequest=f=>{
      if(bad==='unavailable') throw Error('synthetic provider')
      x.reorg()
      return old(f)
    }
    await assert.rejects(x.resume(),ReconciliationError)
  }
})

test('deadline is monotonic across a pause and a slow read cannot seal a slice',async t=>{
  let now = 0
  t.mock.method(performance,'now',()=>now)
  const x=setup(t)
  assert.equal(await x.resume(),false)
  now=180000
  await assert.rejects(x.resume(),ReconciliationError)
  assert.equal(x.headers.length,1)
  const y=setup(t)
  y.group.evidence.logRequest=()=>{now+=45000;return []}
  await assert.rejects(y.resume(),ReconciliationError)
  assert.equal(fs.readdirSync(path.dirname(y.file())).length,0)
})

test('checkpoint file order and exclusive replay remain bound to the trusted controller',async t=>{
  const x=setup(t)
  assert.equal(await x.resume(),false)
  const original=x.group.evidence.logRequest
  x.group.evidence.logRequest=f=>{
    if(x.pages.length===511) fs.copyFileSync(x.file(0),x.file(1))
    return original(f)
  }
  await assert.rejects(x.resume(),ReconciliationError)
  assert.equal(x.pages.length,530)
})

test('untrusted or mismatched mint anchors cannot replace the required manager index',async t=>{
  const x=setup(t,0)
  const r={hash:hex(3),block:3,index:0,status:'success',from:owner,to:manager,logs:[
    {address:manager,topics:[TOPIC.Transfer,hex(0),hex(1),hex(7)],data:'0x',logIndex:0},
    {address:manager,topics:[TOPIC.Collect,hex(7)],data:hex(1)+hex(0).slice(2).repeat(2),logIndex:1},
  ]}
  x.group.receipts[r.hash]=r
  x.group.evidence.client.getBlock=async({blockNumber})=>{
    x.headers.push(Number(blockNumber))
    return {number:blockNumber,hash:blockNumber===3n?'invalid':hex(4),timestamp:4n}
  }
  await assert.rejects(x.resume(),ReconciliationError)
  assert.deepEqual(x.headers,[10,3])
})

test('logical identity is stable for 24 paused and 24 uninterrupted exact-limit runs',async t=>{
  for(let n=0;n<24;n++) for(const pause of [true,false]) {
    const x=setup(t,pause?1021:1022,pause)
    if(pause) assert.equal(await x.resume(),false)
    assert.equal(await x.resume(),true)
    assert.equal(x.pages.length+x.headers.length,1024)
    assert.equal(new Set(x.pages).size,x.pages.length)
    x.job.close()
  }
})

test('canonical binding preserves identity across equivalent collection layouts only',async()=>{
  const {digest}=await import('../../lib/history-journal.mjs')
  const xs=Array.from(new Set()), ys=[]
  const a={nested:[xs,{a:1,b:undefined}],values:new Set([2n,3n]),byId:new Map([[2,4],[3,5]])}
  const b={byId:new Map([[3,5],[2,4]]),values:new Set([3n,2n]),nested:[ys,{b:undefined,a:1}]}
  assert.equal(digest(a),digest(b))
  for(const change of [
    {nested:[[],{a:1}]},{nested:[[],{a:1,b:null}]},{nested:[[],{a:'1',b:undefined}]},
    {values:new Set([2,3])},{values:[2n,3n]},{byId:new Map([[3,4],[2,5]])},
  ]) assert.notEqual(digest(a),digest({...b,...change}))
  assert.notEqual(digest([,]),digest([undefined]))
  assert.notEqual(digest([1,2]),digest([2,1]))
})
