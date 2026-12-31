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

test('inert shell requires the reviewed activation, exact cache and private full verdict',async()=>{
  const {spawnSync}=await import('node:child_process')
  const template=fs.readFileSync('diag/once.yml.in','utf8')
  assert.match(template,/on:\n  push:\n    branches: \[dev-paired-__ONCE__\]\n\npermissions: \{\}/)
  assert.match(template,/github.event.created && !github.event.deleted && !github.event.forced/)
  assert.match(template,/github.run_number == '1' && github.run_attempt == '1'/)
  assert.doesNotMatch(template,/workflow_dispatch|cache\/save|upload-artifact|secrets\.(?!AERO_CONFIG)/)
  assert.equal(template.match(/secrets\.AERO_CONFIG/g).length,1)
  assert.equal(template.match(/outputs.cache-matched-key == '__CACHE__'/g).length,2)
  assert.match(template,/timeout-minutes: 35[\s\S]*prep-end[\s\S]*diag\/verify-full.sh[\s\S]*timeout-minutes: 20[\s\S]*secrets\.AERO_CONFIG/)
  assert.match(template,/if: always\(\)[\s\S]*docker rm -f/)
  const normalize=template.match(/case "\$verdict" in [^\n]+ esac/)[0]
  const accept=template.match(/\[\[ "\$verdict" == ISOLATED_FULL_OK \]\]/)[0]
  for(const sample of ['ISOLATED_FULL_OK','SOURCE_REPLAY_OK','SYNTHETIC_FULL_OK','ISOLATED_FULL_OK\n',
    'BOOKS_FAILED','', '::error::injected']) {
    const r=spawnSync('bash',['-c',normalize+'\necho "$verdict"\n'+accept],{env:{verdict:filter(sample)},encoding:'utf8'})
    assert.equal(r.status,sample==='ISOLATED_FULL_OK'?0:1)
    assert.doesNotMatch(r.stdout,/SYNTHETIC|SOURCE|injected/)
  }
})

test('one hosted job, one preparation deadline, explicit swap opt-in before cache and binding', async t=>{
  const {spawnSync}=await import('node:child_process')
  const {tmpdir}=await import('node:os')
  const root=fs.mkdtempSync(tmpdir()+'/gate-')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const template=fs.readFileSync('diag/once.yml.in','utf8')
  const steps=template.split(/^      - name: /m).slice(1)
  assert.equal(template.match(/runs-on:/g).length,1)
  assert.deepEqual(steps.slice(0,9).map(x=>x.split('\n')[0]),[
    'HOST_IDENTITY','SWAP_STATE','EXACT_PARENT','OPTIONAL_AUTHORIZED_EPHEMERAL_SWAPOFF',
    'REQUIRE_NO_SWAP','NODE24_DOCKER','PINNED_BROWSER','SYNTHETIC_FULL','PRECACHE_NO_SWAP'])
  for(const step of steps.slice(1,9)) assert.match(step,/bash "\$RUNNER_TEMP\/bounded" <<'CHECK'/)
  assert.doesNotMatch(steps.slice(0,9).join(''),/secrets\.|uses:|cache\.enc|diag\/run\.sh/)
  for(const step of [steps[9],steps[10],steps[13]]) {
    assert.match(step,/steps.prepare.outcome == 'success' && steps.ready.outcome == 'success'/)
  }
  assert.match(steps[12],/^PREBIND_NO_SWAP/)
  assert.match(steps[13],/steps.prebind.outcome == 'success'[\s\S]*secrets\.AERO_CONFIG[\s\S]*swap-state[\s\S]*diag\/run\.sh/)
  assert.match(steps[3],/if: steps.swap.outputs.state == 'active' && '__SWAP_APPROVAL__' == 'allow-__ONCE__'/)
  const script=i=>steps[i].split('run: |\n')[1].replace(/^          /gm,'')
  const fixture=i=>script(i).replaceAll('/proc/uptime','clock').replaceAll('/proc/swaps','swaps')
    .replaceAll('/etc/os-release','release').replace('$(uname -sm)','"Linux x86_64"')
    .replace('/usr/bin/sudo -n -- /usr/sbin/swapoff --all','echo simulated >> called')
    .replaceAll('__ONCE__','fixture')
  function run(code,ok=true,extra={}){
    assert.doesNotMatch(code,/sudo|swapoff|git fetch|docker |npm ci|diag\/run|secrets\./)
    const r=spawnSync('bash',['-eo','pipefail','-c',code],{cwd:root,encoding:'utf8',timeout:4000,
      env:{PATH:'/usr/bin:/bin',HOST_KIND:'github-hosted',DEBUG_MODE:'',DEADLINE:String(Math.floor(Date.now()/1000)+1200),RUNNER_TEMP:root,GITHUB_OUTPUT:root+'/result',...extra}})
    assert.ifError(r.error)
    assert.equal(r.status===0,ok,r.stderr)
  }
  const file=(k,v)=>fs.writeFileSync(root+'/'+k,v+'\n')
  const header='Filename Type Size Used Priority', active=header+'\nfixture file 42 0 -2'
  file('release','ID=ubuntu\nVERSION_ID="24.04"')
  file('clock','100.25 1')
  run(fixture(0),false,{HOST_KIND:'self-hosted'})
  run(fixture(0),false,{DEBUG_MODE:'1'})
  run(fixture(0))
  for(const x of ['', 'unknown', header+'\nbad', active.replace('42 0','42 1')]){
    file('swaps',x)
    for(const i of [1,4,8,12]) run(fixture(i),false)
  }
  const optional=value=>fixture(3).replaceAll('__SWAP_APPROVAL__',value)
  file('swaps',header)
  for(const i of [1,4,8,12]) run(fixture(i))
  run(fixture(12),false,{DEADLINE:'1000000000'})
  run(optional('allow-fixture'))
  file('swaps',active)
  run(fixture(1))
  for(const value of ['deny','allow-another','']) run(optional(value),false)
  assert.ok(!fs.existsSync(root+'/called'))
  run(optional('allow-fixture'))
  assert.equal(fs.readFileSync(root+'/called','utf8'),'simulated\n')
  for(const i of [4,8,12]) run(fixture(i),false)
  file('swaps',header)
  run(fixture(4))
  file('clock','994.10 1')
  run(fixture(8))
  run('bash "$RUNNER_TEMP/bounded" <<< "sleep 3"',false)
  file('clock','995.10 1')
  run(fixture(8),false)
  file('clock','1000.00 1')
  run(fixture(1),false)
  file('clock','100.25 1')
  run('bash "$RUNNER_TEMP/bounded" <<< "echo 1001.20 1 >clock"',false)
})
