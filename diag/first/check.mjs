import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {generateKeyPairSync} from 'node:crypto'
import assert from 'node:assert/strict'
import {pub,open,SIZE} from './envelope.mjs'
import {encode} from '../../test/acceptance/full/wire.mjs'
const {publicKey,privateKey}=generateKeyPairSync('x25519')
const context=['1'.repeat(40),'2'.repeat(40),'1','scan-cache-52999682802-1',pub(publicKey)]
function box(args,input){
  const r=spawnSync('bash',['diag/first/box.sh',...args],{input,maxBuffer:SIZE+1024,timeout:90000})
  assert.equal(r.status,0,args[0]+' '+r.stderr.toString().slice(-500))
  return r.stdout
}
const original=box(['seed'])
const req=box(['open'],original)
assert.equal(JSON.parse(req).code,'READY')
const scenario=process.argv[3]
const bytes=box(['fixture',process.argv[2],scenario,...context],req)
assert.equal(bytes.length,SIZE)
const {seed,record}=open(context,privateKey,bytes)
console.log(scenario,record.result,record.rows.length,record.rows.find(r=>r[0]==='fault')?.[1],record.sourceTimeout,record.postDeadline)
const expected={guard:'PRE_DEADLINE',timeout:'CHILD_TIMEOUT',crash:'CRASH',post:'HOURLY_DONE',
    source:'EXCEPTION',balance:'EXCEPTION',clean:'HOURLY_DONE'}
assert.equal(record.result,expected[scenario])
assert.equal(!!record.postDeadline,scenario==='post')
assert.equal(!!record.sourceTimeout,scenario==='source')
for(const marker of ['AERO_CONFIG','Alpha','Beta','last-error','secret.json','SYNTHETIC_MUST_NOT_APPEAR','https://','http://','Authorization','privateKey','headers']){
  assert.ok(!encode({seed,record}).includes(marker),marker)
}
if(scenario==='balance'){
  assert.equal(record.rows.find(r=>r[0]==='fault')[1],'BALANCE')
  assert.equal(box(['play'],encode({seed,record})).toString(),'REPRODUCED')
  const i=record.rows.findIndex(r=>r[0]==='end')
  record.rows.splice(i,1)
  assert.equal(box(['play'],encode({seed,record})).toString(),'UNCONFIRMED')
  assert.throws(()=>open([...context.slice(0,2),'2',...context.slice(3)],privateKey,bytes))
  bytes[1234]^=1
  assert.throws(()=>open(context,privateKey,bytes))
}
