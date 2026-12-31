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
test('header stage consumes original allowance and stops at its own hard deadline',()=>{
  let t=0
  const b=budget(()=>t), c=budget(()=>t)
  b.restrict(); c.restrict()
  for(let n=0;n<256;n++)b.charge({}, {})
  assert.throws(()=>b.charge({}, {}))
  t=44999
  assert.equal(c.charge({},{}),1)
  t++
  assert.throws(()=>c.charge({},{}))
})
test('resuming reports never grants a second allowance for fresh',()=>{
 let t=0
 const b=budget(()=>t)
 b.restrict()
 for(let i=0;i<128;i++) b.charge({}, {})
 b.resume()
 t+=90000
 b.restrict()
 for(let i=0;i<128;i++) b.charge({}, {})
 assert.throws(()=>b.charge({},{}))
})

test('each audit family has a hard 128 dispatch cap across both passes',()=>{
  for(const method of ['eth_getBlockByNumber','eth_getTransactionReceipt']){
    const b=budget(()=>0)
    b.restrict()
    for(let i=0;i<6;i++) b.charge(Array(20).fill({method}),{})
    b.resume()
    b.restrict()
    b.charge(Array(8).fill({method}),{})
    assert.throws(()=>b.charge({method},{}))
  }
})
