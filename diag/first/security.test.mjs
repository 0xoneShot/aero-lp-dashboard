import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {generateKeyPairSync,createHash} from 'node:crypto'
import {projectAnswer,coordinates} from './answers.mjs'
import {project,restore} from './seed.mjs'
import {seal,open,compress,pub,SIZE} from './envelope.mjs'
import {receive} from './receive.mjs'
const address='0x'+'a'.repeat(40), h='0x'+'b'.repeat(64),bad='PRIVATE_CANARY'
const injected={Authorization:bad,headers:{token:bad},stack:bad,rpc:bad,keyMaterial:h,privateKey:h}
test('only public ledger observations and fixed numeric sources survive',()=>{
  const tx=projectAnswer('getTransaction',{input:'0x12345678'+'99'.repeat(50),from:address,to:address,
    signature:bad,r:bad,s:bad,...injected})
  assert.deepEqual(tx,{from:address,to:address,input:'0x12345678'})
  const r=projectAnswer('getBlock',{number:1,hash:h,timestamp:1,transactions:[{hash:h,from:address,to:address,input:bad,...injected}],...injected})
  assert.deepEqual(r.transactions,[{hash:h,from:address,to:address}])
  assert.deepEqual(coordinates('getCode',['op',[{address,blockNumber:1,...injected}]]),['op',{address,blockNumber:1}])
  assert.throws(()=>projectAnswer('readContract',bad))
  assert.throws(()=>projectAnswer('eth_getLogs',[{address,topics:[],data:bad}]))
  assert.throws(()=>projectAnswer('getTransaction',{input:'0x3593564c00',to:'0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'}))
  assert.throws(()=>coordinates('getCode',[bad,[]]))
})
test('strict four scan projection, pseudonyms and remapped public overrides',()=>{
  const files={'secret.json':bad,'last-error.json':bad}
  for(const key of ['','-op','-eth','-arc']){
    files['scan'+key+'.json']=JSON.stringify({version:6,scannedTo:1,
      wallets:{[bad]:{address,eth:'0',openingEth:'0',openingBlock:1,nonce:0,...injected}},txs:{},...injected})
    if(key) files['seed'+key+'.json']=JSON.stringify({block:1,byWallet:{[address]:[]},...injected})
  }
  const req={code:'READY',settings:{startDay:'2026-01-01',scanFromBlock:1,wallets:[{key:bad,label:bad,address}],...injected},files}
  const overrides={public:{[bad]:'bridge'}}
  const seed=project(req,overrides)
  assert.ok(!JSON.stringify(seed).includes(bad)&&!JSON.stringify(seed).includes(h))
  assert.deepEqual(restore(seed,overrides).rules,{public:{w0:'bridge'}})
  files['snapshots.json']=JSON.stringify({[bad+':1']:{posKey:bad}})
  assert.throws(()=>project(req,overrides))
})
test('fixed ciphertext, run and recipient binding, authenticated ZIP, one admission',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'first-receive-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {privateKey,publicKey}=generateKeyPairSync('x25519')
  const expected=['a'.repeat(40),'b'.repeat(40),'123','scan-cache-52999682802-1',pub(publicKey)]
  const value={record:{rows:[['cut',1,2,3,4,5]],result:'CRASH'}}
  const wire=seal(expected,compress(value))
  assert.equal(wire.length,SIZE)
  assert.throws(()=>seal(expected,Buffer.alloc(SIZE)))
  assert.throws(()=>open(expected,privateKey,wire.subarray(1)))
  assert.throws(()=>open(expected,generateKeyPairSync('x25519').privateKey,wire))
  const run={id:123,repository:{id:2,full_name:'0xoneShot/aero-lp-dashboard'},event:'push',run_number:1,run_attempt:1,
    head_sha:expected[1],head_branch:'dev-first-fixture',conclusion:'success'}
  const r=spawnSync('python3',['-I','-c',`import io,sys,zipfile
out=io.BytesIO()
with zipfile.ZipFile(out,'w',8,compresslevel=0) as z:z.writestr('proof.bin',sys.stdin.buffer.read())
sys.stdout.buffer.write(out.getvalue())`],{input:wire,maxBuffer:SIZE+32768})
  assert.equal(r.status,0)
  const archive=r.stdout,artifact={name:'sealed-first',expired:false,workflow_run:{id:123,head_repository_id:2,head_sha:run.head_sha},
    size_in_bytes:archive.length,digest:'sha256:'+createHash('sha256').update(archive).digest('hex')}
  const input={expected,run,artifact,archive,privateKey,dir}
  assert.throws(()=>receive({...input,run:{...run,run_attempt:2}}))
  assert.throws(()=>receive({...input,artifact:{...artifact,digest:'sha256:wrong'}}))
  assert.deepEqual(receive(input),value)
  assert.throws(()=>receive(input))
  assert.deepEqual(receive(input,true),value)
  assert.throws(()=>receive({...input,artifact:{...artifact,id:99}},true))
})
test('dormant template has one artifact path and no write settings',()=>{
  const y=fs.readFileSync('diag/first/once.yml.in','utf8')
  assert.equal(y.match(/upload-artifact@/g)?.length,1)
  assert.match(y,/permissions: \{\}/)
  assert.match(y,/github.run_number == '1' && github.run_attempt == '1'/)
  assert.match(y,/retention-days: 1/)
  assert.match(y,/timeout-minutes: 35/)
  assert.doesNotMatch(y,/workflow_dispatch|sudo |cache\/save|deploy-pages|ntfy|swapoff|npm run update/)
  assert.equal(y.match(/secrets\./g)?.length,1)
  assert.match(y,/path: .*paired\/proof\.bin/)
})
test('both secret gates accept monotonic uptime seconds and reject stale or malformed values',()=>{
  const y=fs.readFileSync('diag/first/once.yml.in','utf8')
  const gates=y.match(/\[\[ "\$DEADLINE" [^\n]+\n +read -r tick _ <\/proc\/uptime\n +available=[^\n]+\n +\(\( available [^\n]+/g)
  assert.equal(gates?.length,2)
  for(const gate of gates){
    for(const [tick,deadline,ok] of [['87.35','1287',true],['87.35','1207',true],['87.35','1206',false],
        ['12345.56','13545',true],['87.35','9999999999',false],['87.35','01287',false],['87.35','bad',false]]){
      const script=gate.replace('read -r tick _ </proc/uptime','tick=$TICK')
      const r=spawnSync('bash',['-eu','-c',script],{env:{TICK:tick,DEADLINE:deadline}})
      assert.equal(r.status===0,ok)
    }
  }
})
