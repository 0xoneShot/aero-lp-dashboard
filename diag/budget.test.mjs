import {test} from 'node:test'
import assert from 'node:assert/strict'
import {budget} from './budget.mjs'
import {clean,filter} from './safe.mjs'
const target={key:'base',hash:'0x'+'a'.repeat(64),block:51,through:60}
const heads={base:60}, req={method:'eth_getTransactionByHash',params:[target.hash]}
test('one target, 64 including batches and retries, 90 seconds',()=>{
  let t=0
  const b=budget(()=>t)
  b.bind(target,heads)
  assert.throws(()=>b.bind(target,heads))
  for(let i=0;i<8;i++)b.charge('base',Array(8).fill(req),heads)
  assert.throws(()=>b.charge('base',req,heads))
  const a=budget(()=>t)
  a.bind(target,heads)
  t=90000
  assert.throws(()=>a.charge('base',req,heads))
})
test('first target only at or below cutoff',()=>{
  const b=budget()
  assert.throws(()=>b.bind({...target,through:61},heads))
  b.bind(target,heads)
  assert.throws(()=>b.charge('op',req,heads))
  for(const q of [{...req,params:['0x'+'b'.repeat(64)]},{method:'eth_getCode',params:['','0x31']},
    {method:'eth_getTransactionReceipt',params:[target.hash]}])assert.throws(()=>b.charge('base',q,heads))
})
test('unknown errors and injected text are never printed',()=>{
  for(const x of ['private','LIMIT\n','::error::fake','PLAN=MINT_STAKE '+('a'.repeat(500)),'NO_MATCH\n::warning::sensitive']){
    assert.equal(filter(x),'UNAVAILABLE')
    assert.equal(clean({code:x}),'UNAVAILABLE')
  }
})
