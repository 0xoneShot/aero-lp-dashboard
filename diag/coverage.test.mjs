import test from 'node:test'
import assert from 'node:assert/strict'
import {TOPIC} from '../lib/abi.mjs'
import {inventory} from './coverage.mjs'
import {readReason} from './source.mjs'
import {filter} from './safe.mjs'
import fs from 'node:fs'

test('no successful page, no proof, including a missing quiet tail',()=>{
  const id='0x'+'1'.repeat(64), address='0x'+'a'.repeat(40), blockHash='0x'+'b'.repeat(64)
  const chain={npms:{[address]:{}}}, evidence={through:15,snapshots:new Map([[address,{}]])}
  const mint={address,logIndex:0,data:'0x',topics:[TOPIC.Transfer,'0x'+'0'.repeat(64),null,id]}
  const claim={address,logIndex:1,topics:[TOPIC.Collect,id],data:'0x'+'0'.repeat(24)+address.slice(2)}
  const receipts={tx:{hash:'tx',index:0,block:4,logs:[mint,claim],status:'success'}}
  const tape=[]
  for(const [topics,l] of [[[TOPIC.Transfer,null,null,id],mint],
    [[ [TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect],id],claim]]) {
    for(const from of [4,10]) tape.push({name:'logs',args:[{address,topics,fromBlock:from,toBlock:from+5}],
      result:from===4?[{...l,transactionIndex:0,removed:false,blockNumber:4,blockHash,transactionHash:'tx'}]:[]})
  }
  const check=rows=>inventory({chain,evidence,receipts,tape:rows})
  assert.equal(check(tape).covered.size,1)
  for(const t of [[],tape.slice(0,-1),tape.slice(1),[...tape,tape[3]],tape.map(x=>({...x,failed:true}))])
    assert.throws(()=>check(t),/PAGE_GAP/)
})
test('paired runner has no active workflow or success by injected failure status',()=>{
  const text=fs.readFileSync('diag/run.sh','utf8')
  assert.match(text,/paired <\/dev\/null/)
  assert.match(text,/box.sh open \| bash diag\/box.sh full/)
  for (const file of fs.readdirSync('.github/workflows')) {
    assert.doesNotMatch(fs.readFileSync('.github/workflows/'+file,'utf8'),/diag\/|isolated-full/)
  }
  assert.equal(readReason(429),'LIMIT')
  assert.equal(readReason(200,-32602),'FILTER')
  assert.equal(filter('L102 LIMIT\n::warning::payload'),'INSUFFICIENT')
})

test('projected bridge payment cannot survive a failed or contradicted receipt',async()=>{
  const {checkProjected}=await import('./coverage.mjs')
  const hash='0x'+'b'.repeat(64)
  const row={hash,block:15,index:0,status:'success',logs:[{logIndex:3}]}
  const verify=v=>checkProjected({[hash]:{...row,...v}},15)
  verify({})
  verify({status:'reverted',logs:[]})
  for(const change of [{status:'reverted'},{block:16},{hash:null},{index:null},
    {logs:[{logIndex:3,transactionIndex:1}]},{logs:[{logIndex:3,removed:true}]},
    {logs:[{logIndex:3},{logIndex:3}]}]) assert.throws(()=>verify(change),/RECEIPT/)
})
