import {test} from 'node:test'
import assert from 'node:assert/strict'
import {budget} from './budget.mjs'
import {filter} from './safe.mjs'
test('single allowance, pre-header and time bounds',()=>{
  let t=0
  const b=budget(()=>t)
  b.charge(Array(16))
  for (let i=0;i<1199;i++) b.charge(Array(20),{})
  b.charge(Array(4),{})
  assert.throws(()=>b.charge({},{}))
  const c=budget(()=>t)
  assert.throws(()=>c.charge(Array(17)))
  const d=budget(()=>t)
  t=1029999
  assert.equal(d.charge({},{}),1)
  t++
  assert.throws(()=>d.charge({},{}))
})
test('no unreviewed output',()=>{
  for(const s of ['NO_MATCH\n','L68','UNAVAILABLE CANARY','MINT_STAKE L999 INDEX READ_FAILED','DIFFERENT_GATE\n::error::CANARY']) assert.equal(filter(s),'INSUFFICIENT')
})
