import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileEvent } from '../lib/reconcile.mjs'
import { classify, clean, output, historyCode } from './classify.mjs'
const date = '2026-12-31T07:50:00.000Z'
const record = (text,at=date)=>JSON.stringify({at,text})+'\n'
const err = 'Error: Transfer reconciliation failed: unexplained one-sided internal movement\n    at reject (file:///t/lib/reconcile.mjs:6:10)\n    at reconcileEvent (file:///t/lib/reconcile.mjs:134:30)'
test('identify a genuine stack before attempting a replay',()=>{
  const event = {legs:[{asset:'u',amount:1n,cls:'internal',cp:'synthetic'}],rewards:[]}
  const context = {flows:[],liquidity:[],owed:[],fees:[],orders:[],wallet:{address:'w'},chain:{}}
  assert.throws(()=>reconcileEvent(event,context),e=>classify(record(e.stack))==='EVENT')
  assert.equal(classify(record(err)),'EVENT')
  assert.equal(classify(record('Error: Transfer reconciliation failed: unverified position history\n    at reject (file:///t/lib/collect-history.mjs:13:30)\n    at file:///t/lib/collect-history.mjs:287:15')),'HISTORY')
  assert.equal(historyCode(93),'HISTORY_LOG_MATCH')
})
test('fail closed for stale, missing, corrupt or untrusted evidence',()=>{
  for (const s of [record(err.replace(':134:',':133:')),record(err.replace('movement','movement!')),record(err,'2026-12-31T07:40:00.000Z'),
    record(err.replace('reconcileEvent','unrelated')), 'not JSON', record(err)+' ', '{}']) assert.throws(()=>classify(s))
})
test('fixed labels, no user strings, extra data or mixed outputs',()=>{
  const ok = clean({code:'LP_PRINCIPAL',matched:true,exact:true,anchored:true})
  assert.equal(output(ok),ok)
  for (const data of ['::warning::synthetic',ok+'\n'+ok,ok.replace('true','"true"'),ok.replace('LP_PRINCIPAL','EVENT'),
    ok.replace('LP_PRINCIPAL','LP_PRINCIPAL\n::notice::x'),ok.replace('}',',"details":"synthetic"}')]) assert.throws(()=>output(data))
})
