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
  const mint={address,topics:[TOPIC.Transfer,'0x'+'0'.repeat(64),null,id]}
  const claim={address,topics:[TOPIC.Collect,id],data:'0x'+'0'.repeat(24)+address.slice(2)}
  const receipts={tx:{hash:'tx',block:4,logs:[mint,claim],status:'success'}}
  const tape=[]
  for(const [topics,l] of [[[TOPIC.Transfer,null,null,id],mint],
    [[ [TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect],id],claim]]) {
    for(const from of [4,10]) tape.push({name:'logs',args:[{address,topics,fromBlock:from,toBlock:from+5}],
      result:from===4?[{...l,blockNumber:4,blockHash,transactionHash:'tx'}]:[]})
  }
  const check=rows=>inventory({chain,evidence,receipts,tape:rows})
  assert.equal(check(tape).covered.size,1)
  for(const t of [[],tape.slice(0,-1),tape.slice(1),[...tape,tape[3]],tape.map(x=>({...x,failed:true}))])
    assert.throws(()=>check(t),/PAGE_GAP/)
})
test('inert template and output restrictions',()=>{
  const text=fs.readFileSync('diag/source.yml.in','utf8')
  assert.match(text,/permissions: \{\}/)
  assert.match(text,/branches: \[dev-source-52999682802-once\]/)
  assert.match(text,/github\.run_number == '1' && github\.run_attempt == '1'/)
  assert.doesNotMatch(text,/upload-artifact|workflow_dispatch|actions\/cache\/save|deploy-pages|npm run update|NTFY_TOPIC/)
  assert.equal(readReason(429),'LIMIT')
  assert.equal(readReason(200,-32602),'FILTER')
  assert.equal(filter('L93 LIMIT\n::warning::payload'),'INSUFFICIENT')
})
