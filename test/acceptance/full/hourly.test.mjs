// Only synthetic inputs. Run from a checkout with the existing locked dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { config } from '../replay.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const dir = 'test/acceptance/full/'
const reports = ['attribution', 'daily', 'events', 'flows', 'holdings', 'positions', 'summary']
function workspace(t, scenario, deep=false) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aero-proof-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const f = name => path.join(cwd, name)
  for (const name of ['src', 'scripts', 'lib', 'diag', 'test', 'dashboard', 'site', '.github/workflows', 'package.json', 'package-lock.json']) {
    fs.cpSync(path.join(root, name), f(name), { recursive: true, filter: src => src !== path.join(root, 'test/local') })
  }
  fs.symlinkSync(path.join(root, 'node_modules'), f('node_modules'), 'dir')
  const env = {
    PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', TMPDIR: cwd, HOME: cwd, GITHUB_ACTIONS: 'true',
    AERO_CONFIG: JSON.stringify(config), SCENARIO: scenario, npm_config_offline: 'true', npm_config_audit: 'false',
    npm_config_update_notifier: 'false', NODE_OPTIONS: '--import=./' + dir + 'transport.mjs',
  }
  if(deep) {
    const move=(file,a,b)=>fs.writeFileSync(f(file),fs.readFileSync(f(file),'utf8').replace(a,b))
    move('test/acceptance/chain.mjs','base - 21500','base - 192000')
    move('test/acceptance/replay.mjs',"startDay: '2027-01-02', scanFromBlock: 56014926",
      "startDay: '2026-12-29', scanFromBlock: 55842126")
    env.AERO_CONFIG=JSON.stringify({...config,startDay:'2026-12-29',scanFromBlock:55842126})
    move('lib/collect-history.mjs','check(left-- > 0 && ms > 0)',
      "check(left-- > 0 && ms > 0); globalThis.chargeTest()")
    fs.appendFileSync(f(dir+'transport.mjs'),"\nglobalThis.chargeTest=()=>fs.appendFileSync('test-calls','1')\n")
  }
  function run(command, options = {}, failure = false) {
    const [exe, ...args] = command.split(' ')
    const result = spawnSync(exe, args, { cwd, env: { ...env, ...options }, timeout: 90000, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.equal(result.status === 0, !failure, command)
    return result
  }
  const read = name => fs.readFileSync(f(name))
  const tree = folder => Object.fromEntries(fs.readdirSync(f(folder)).map(name => [name, read(folder + '/' + name)]))
  return { f, run, read, tree }
}

function source(t,scenario) {
  const w=workspace(t,scenario)
  w.run('node test/acceptance/chain.mjs',{SEED:'1'})
  return {initial:sealed(w)}
}

const hourlyEnv = {PHASE:'safe', REFERENCE:'1', AERO_HOURLY_HISTORY:'1'}
const normal = 'range-segments'
function reopen(t,bytes) {
  const w = workspace(t,normal)
  fs.writeFileSync(w.f('cache.enc'),bytes)
  w.run('node scripts/cache-crypt.mjs open')
  return w
}
function hourly(w,failed=false,env={}) {
  const result = w.run('npm run update',{...hourlyEnv,...env},failed)
  if (failed) assert.match(result.stdout+result.stderr,/HISTORY|nothing of it is published/)
  else assert.match(result.stdout,/wrote out|the fresh pass went through/)
}
function sealed(w) {
  w.run('node scripts/cache-crypt.mjs seal')
  return w.read('cache.enc')
}
function stable(w) {
  const cache=w.tree('data/cache')
  delete cache['history-proof.json']
  delete cache['.pending']
  delete cache['.expected-proof']
  delete cache['last-error.json']
  return cache
}
function priorReports(w) {
  fs.mkdirSync(w.f('out'))
  for(const r of reports) fs.writeFileSync(w.f('out/'+r+'.json'),'["kept"]')
  for(const f of ['alerts','last-summary']) fs.writeFileSync(w.f('data/cache/'+f+'.json'),'["unchanged"]')
  return {out:w.tree('out'),cache:stable(w)}
}
test('ordinary hourly proof resumes in a new process and validates the advancing tail',t=>{
  const fixture=source(t,normal), first=reopen(t,fixture.initial)
  const old=priorReports(first)
  hourly(first,true)
  assert.deepEqual(first.tree('out'),old.out)
  assert.deepEqual(stable(first),old.cache)
  const checkpoint=sealed(first)
  const next=reopen(t,checkpoint)
  const advance=w=>{
    const f=w.f('test/acceptance/chain.mjs')
    fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('eth: 4599','eth: 4600').replace('cutoff + 37',w===next?'cutoff + 42':'cutoff + 50'))
  }
  advance(next)
  hourly(next)
  const all=[first,next].flatMap(w=>JSON.parse(w.read('safe-pages.json'))).filter(p=>!p[4])
  const seen=new Map()
  for(const [kind,from,to,ids] of all) for(const id of ids) {
    const k=kind+id
    assert.equal(from,seen.get(k) ?? 56036527-21500+140*(id-1))
    seen.set(k,to+1)
  }
  assert.equal(seen.size,34)
  assert.ok([...seen.values()].every(n=>n===56036528))
  const ref=reopen(t,fixture.initial)
  advance(ref)
  const file=ref.f('lib/collect-history.mjs')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('let left = 256','let left = Infinity'))
  ref.run('npm run update',{PHASE:'safe',REFERENCE:'1'})
  assert.deepEqual(next.tree('out'),ref.tree('out'))
  const final=reopen(t,sealed(next))
  advance(final)
  const cache=final.tree('data/cache')
  hourly(final,false,{PHASE:'fresh',AERO_FRESH:'1'})
  assert.deepEqual(final.tree('data/cache'),cache)
  ref.run('npm run update',{PHASE:'fresh',REFERENCE:'1',AERO_FRESH:'1'})
  assert.deepEqual(final.tree('out'),ref.tree('out'))
  t.diagnostic('independent scans: '+all.length+' successful pages across 34 streams; 14 identical reports')
})

// Exercise the workflow's actual restore/open, update, failure seal and
// success seal, across disposable runners. No network or external config.
function runner(t,initial,id,prev=id-1,stop=false,actual={},deep=false,quickCount=0) {
  const w=workspace(t,normal,deep)
  if(initial) fs.writeFileSync(w.f('cache.enc'),initial)
  fs.appendFileSync(w.f(dir+'transport.mjs'),`
if (script==='cache-crypt.mjs') globalThis.fetch=async(url,opts)=>{
  fs.appendFileSync('metadata-reads','1')
  if(url!=='https://api.github.com/repos/example/synthetic/actions/workflows/refresh.yml/runs?branch=main&per_page=100' ||
     opts.headers.authorization!=='Bearer synthetic' || opts.redirect!=='error') process.exit(92)
  return Response.json({workflow_runs:Array.from({length:${quickCount+2}},(_,i)=>${id}-i).map((id,i)=>({
    id, run_number:id, run_attempt:1, display_title:i>0&&i<=${quickCount}?'Quick refresh':'Refresh and publish',head_branch:'main',
    status:i?'completed':'in_progress',conclusion:i?'failure':null,
  }))})
}
`)
  const env={AERO_HOURLY_HISTORY:'1',GITHUB_RUN_ID:String(id),GITHUB_RUN_ATTEMPT:'1',
    GITHUB_REPOSITORY:'example/synthetic',GH_TOKEN:'synthetic', AERO_MATCHED_SCAN:'scan-cache-'+prev+'-1',
    GITHUB_RUN_NUMBER:String(id),FULL:'true',...actual}
  const r=w.run('node scripts/cache-crypt.mjs open',env,stop)
  if(stop) {
    assert.match(r.stderr,/checkpoint unavailable|Cannot verify the previous hourly checkpoint|Invalid hourly generation/)
    if(actual.GITHUB_RUN_ATTEMPT!==undefined){
      assert.match(r.stderr,/Invalid hourly generation/)
      assert.ok(!fs.existsSync(w.f('metadata-reads')))
      assert.ok(!fs.existsSync(w.f('charged')))
      assert.ok(!fs.existsSync(w.f('data/cache')))
      return
    }
    assert.deepEqual(w.tree('data/cache'),{})
    return
  }
  w.seal=ok=>{
    w.run('node scripts/cache-crypt.mjs seal',{...env,UPDATE_OK:String(ok)})
    return w.read('cache.enc')
  }
  const f=w.f('test/acceptance/chain.mjs')
  fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('cutoff + 37','cutoff + '+(37+(id-101)*10)))
  return w
}

test('ordinary hourly workflow rejects stale generations, restores after failed checks and seals only pending progress',t=>{
  const seed=reopen(t,source(t,normal).initial)
  const initial=priorReports(seed)
  const bytes=sealed(seed)
  const first=runner(t,bytes,101)
  hourly(first,true)
  // A hard stop could leave these new working files. Neither may travel.
  for(const f of ['scan','last-summary']) fs.writeFileSync(first.f('data/cache/'+f+'.json'),'["candidate"]')
  const pending=first.seal(false)
  runner(t,null,102,101,true) // eviction
  runner(t,bytes,102,100,true) // prefix restore selected older cache
  runner(t,pending,103,102,true) // copied to a newer key
  const second=runner(t,pending,102)
  assert.deepEqual(stable(second),initial.cache)
  const prior=second.tree('data/cache')
  hourly(second,true,{PHASE:'fresh',AERO_FRESH:'1'})
  assert.deepEqual(second.tree('data/cache'),prior)
  hourly(second)
  const expected=second.tree('out')
  // Update succeeded, but the separate npm test step failed.
  const refused=second.seal(false)
  const third=runner(t,refused,103)
  assert.deepEqual(stable(third),initial.cache)
  hourly(third,true,{PHASE:'fresh',AERO_FRESH:'1'})
  hourly(third)
  assert.deepEqual(third.tree('out'),expected)
  const trusted=runner(t,third.seal(true),104)
  assert.deepEqual(stable(trusted),stable(third))
  hourly(trusted,false,{PHASE:'fresh',AERO_FRESH:'1'})
  assert.equal(Object.keys(trusted.tree('out')).length,7)
  const path=trusted.f('test/acceptance/chain.mjs')
  fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace('eth: 4599','eth: 4600'))
  hourly(trusted)
  const tail=JSON.parse(trusted.read('safe-pages.json'))
  assert.equal(tail.length,6)
  assert.ok(tail.every(([,from,to])=>from===56036522 && to===56036527))
})

test('ordinary hourly recovery refuses substituted evidence, expired cursors, reorgs and a fifth attempt',t=>{
  const original=source(t,normal).initial
  const first=runner(t,original,101)
  hourly(first,true)
  const once=first.seal(false)
  // A changed current owner must still reject, even after prefix reuse.
  const conflict=runner(t,once,102)
  const file=conflict.f('test/acceptance/chain.mjs')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace("scenario === 'range-owner' && args[0] === 6n && n === base - 21","args[0] === 6n && n === base - 6"))
  const before=priorReports(conflict)
  hourly(conflict,true)
  assert.deepEqual(conflict.tree('out'),before.out)
  assert.deepEqual(stable(conflict),before.cache)
  const proof='data/cache/history-proof.json'
  const fork=w=>{
    const path=w.f('test/acceptance/chain.mjs')
    const before=fs.readFileSync(path,'utf8')
    assert.match(before,/hash: hex\(n \+ 1\), timestamp/)
    fs.writeFileSync(path,before.replace('hash: hex(n + 1), timestamp','hash: hex(n + (n===base-6?2:1)), timestamp'))
  }
  let previous=once
  for(let id=102;id<=104;id++) {
    const w=runner(t,previous,id)
    const old=priorReports(w)
    fork(w)
    hourly(w,true)
    assert.deepEqual(stable(w),old.cache)
    assert.deepEqual(w.tree('out'),old.out)
    assert.ok(!fs.existsSync(w.f('safe-pages.json')))
    previous=w.seal(false)
  }
  const terminal=runner(t,previous,105)
  hourly(terminal,true)
  assert.ok(!fs.existsSync(terminal.f('charged')))
  for(const fault of ['altered','missing','swapped','expired','mixed-scan','version']) {
    const w=runner(t,once,102)
    const f=w.f(proof)
    if(fault==='altered') {
      const buf=w.read(proof)
      buf[83]^=1
      fs.writeFileSync(f,buf)
    }
    if(fault==='missing') fs.unlinkSync(f)
    if(fault==='swapped') fs.copyFileSync(terminal.f(proof),f)
    if(fault==='expired') {
      const p=w.f('test/acceptance/chain.mjs')
      fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('cutoff + 47','cutoff + 14500'))
    }
    if(fault==='mixed-scan') fs.appendFileSync(w.f('data/cache/scan-op.json'),' ')
    if(fault==='version') fs.appendFileSync(w.f('lib/collect-history.mjs'),'\n')
    const old=priorReports(w)
    hourly(w,true)
    assert.ok(!fs.existsSync(w.f('charged')),fault)
    assert.deepEqual(stable(w),old.cache)
    assert.deepEqual(w.tree('out'),old.out)
  }
})

test('ordinary hourly interruption keeps the last sealed prefix and checked reports',t=>{
  const first=runner(t,source(t,normal).initial,101)
  hourly(first,true)
  const w=runner(t,first.seal(false),102)
  const old=priorReports(w)
  const p=w.f('test/acceptance/chain.mjs')
  fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('const n = Number(blockNumber ??',`
      if(fs.existsSync('data/cache/.pending')) {
        fs.writeFileSync('signalled','yes')
        process.kill(process.pid,'SIGTERM')
        await new Promise(resolve=>setTimeout(resolve,5000))
      }
      const n = Number(blockNumber ??`))
  w.run('npm run update',hourlyEnv,true)
  assert.ok(fs.existsSync(w.f('signalled')))
  assert.deepEqual(stable(w),old.cache)
  assert.deepEqual(w.tree('out'),old.out)
  const resume=runner(t,w.seal(false),103)
  hourly(resume)
  assert.equal(JSON.parse(resume.read('out/summary.json')).find(x=>x.scope==='total').pnl_usd,119)
  assert.ok(!fs.existsSync(resume.f('safe-pages.json')))
})

test('ordinary hourly time slice resumes inside an ID batch, with no repeated quiet or occupied interval',t=>{
  let checkpoint=source(t,normal).initial
  const seen=new Map()
  for(const id of [101,102,103]) {
    const w=runner(t,checkpoint,id)
    if(id===101) {
      const f=w.f('test/acceptance/chain.mjs')
      fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('    if (refused) return',`
    if (pages.filter(p=>!p[4]).length===45) {
      const clock=performance.now.bind(performance)
      Object.defineProperty(performance,'now',{value:()=>clock()+39500})
    }
    if (refused) return`))
    }
    hourly(w,id!==103)
    const pages=fs.existsSync(w.f('safe-pages.json')) ? JSON.parse(w.read('safe-pages.json')).filter(p=>!p[4]) : []
    if(id===101) assert.equal(pages.length,45)
    for(const [kind,from,to,ids] of pages) for(const token of ids) {
      const key=kind+token
      assert.equal(from,seen.get(key) ?? 56036527-21500+140*(token-1))
      seen.set(key,to+1)
    }
    if(id===103) {
      assert.equal(JSON.parse(w.read('out/summary.json')).find(x=>x.scope==='total').pnl_usd,119)
      assert.equal(seen.size,34)
      assert.ok([...seen.values()].every(n=>n===56036522))
    } else {
      assert.ok(!fs.existsSync(w.f('out/summary.json')))
      checkpoint=w.seal(false)
    }
  }
})

test('ordinary hourly retry with stale attempt metadata makes zero reads after 4 x 256',t=>{
  let previous=source(t,normal).initial
  for(let id=101;id<=104;id++){
    const w=runner(t,previous,id)
    // Count dispatches in this private copy without changing the budget.
    const file=w.f('lib/collect-history.mjs')
    fs.writeFileSync(file,"import {appendFileSync as count} from 'node:fs'\n"+
      fs.readFileSync(file,'utf8').replace('check(left-- > 0 && ms > 0)',"$&; count('logical','1')"))
    // Simulate a disk interruption after reservation. Only the reserved
    // attempt, never its incomplete work, can enter the next generation.
    fs.appendFileSync(w.f(dir+'transport.mjs'),`
if(script==='update.mjs'){
  const write=fs.writeFileSync
  let pending=0
  fs.writeFileSync=(path,...rest)=>{
    if(String(path).startsWith('data/cache/history-proof.json.') && ++pending===2)
      throw Error('synthetic interruption')
    return write(path,...rest)
  }
}
`)
    const prior=priorReports(w)
    hourly(w,true)
    assert.equal(w.read('logical').length,256)
    assert.deepEqual(stable(w),prior.cache)
    assert.deepEqual(w.tree('out'),prior.out)
    if(id!==104) previous=w.seal(false)
  }
  // Lost seal on the fourth run. The retry is given the third cache,
  // same run ID, and an API fixture that still advertises attempt 1.
  for(const attempt of ['2','', '01'])runner(t,previous,104,103,true,{GITHUB_RUN_ATTEMPT:attempt})
  runner(t,previous,104,103,true,{GITHUB_RUN_NUMBER:'103'})
  runner(t,previous,104,103,true,{FULL:'false'})
})

test('long bootstrap resumes verified pages past four hourly invocations and preserves fourteen reports',async t=>{
  const seed=workspace(t,normal,true)
  seed.run('node test/acceptance/chain.mjs',{SEED:'1'})
  const initial=sealed(seed)
  let pending=initial, done
  const seen=new Map(), charges=[]
  for(let id=101;id<=107;id++) {
    const w=runner(t,pending,id,id-1,false,{},true)
    const old=priorReports(w)
    const f=w.f('test/acceptance/chain.mjs')
    if(id>=105) fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('eth: 4599','eth: 4600'))
    const ok=id===107
    hourly(w,!ok)
    assert.ok(fs.existsSync(w.f('test-calls')), 'no dispatch on run '+id+' after '+charges.join('+'))
    charges.push(w.read('test-calls').length)
    assert.ok(charges.at(-1)<=256)
    const pages=fs.existsSync(w.f('safe-pages.json'))?JSON.parse(w.read('safe-pages.json')):[]
    for(const [kind,from,to,ids,failed] of pages) if(!failed) for(const token of ids) {
      const key=kind+token
      assert.equal(from,seen.get(key)??56036527-192000+140*(token-1))
      seen.set(key,to+1)
    }
    if(ok) {
      done=w
      break
    }
    assert.deepEqual(stable(w),old.cache)
    assert.deepEqual(w.tree('out'),old.out)
    pending=w.seal(false)
  }
  t.diagnostic('bounded hourly dispatches '+charges.join('+'))
  assert.ok(done)
  assert.equal(seen.size,34)
  assert.ok([...seen.values()].every(n=>n===56036528))
  const ref=workspace(t,normal,true)
  fs.writeFileSync(ref.f('cache.enc'),initial)
  ref.run('node scripts/cache-crypt.mjs open')
  const file=ref.f('lib/collect-history.mjs')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('let left = 256','let left = Infinity'))
  const f=ref.f('test/acceptance/chain.mjs')
  fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('eth: 4599','eth: 4600'))
  ref.run('npm run update',{PHASE:'safe',REFERENCE:'1'})
  assert.deepEqual(done.tree('out'),ref.tree('out'))
  const final=runner(t,done.seal(true),101+charges.length,100+charges.length,false,{},true)
  const path=final.f('test/acceptance/chain.mjs')
  fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace('eth: 4599','eth: 4600'))
  const old=final.tree('data/cache')
  hourly(final,false,{PHASE:'fresh',AERO_FRESH:'1'})
  assert.deepEqual(final.tree('data/cache'),old)
  ref.run('npm run update',{PHASE:'fresh',REFERENCE:'1',AERO_FRESH:'1'})
  assert.deepEqual(final.tree('out'),ref.tree('out'))
  const data=Object.fromEntries(reports.map(name=>[name,JSON.parse(final.read('out/'+name+'.json'))]))
  assert.equal(data.summary.find(r=>r.scope==='total').pnl_usd,119)
  final.run('npm run build:site')
  const { verifyPage } = await import('./page.mjs')
  await verifyPage(final,data)
})

// One inventory, two independent consumers. Only the hourly runner writes a
// generation. Quick runners must preserve the exact history and resume the
// encrypted pool cursor without advancing any historical scan.
test('joint quick: authenticated pending generation, four chains, two wallets, recovery',async t=>{
  const {newJobKeys,deriveView,decryptView}=await import('../../../lib/views.mjs')
  const {emptyStore}=await import('../../../lib/requests.mjs')
  const {a,b,replay}=await import('../replay.mjs')
  const old=replay(t,'late').build()
  const pathOf=async xs=>'data/'+(await deriveView(xs)).name+'.json'
  const origin=reopen(t,source(t,normal).initial)
  priorReports(origin)
  const seed=runner(t,sealed(origin),101)
  fs.writeFileSync(seed.f('data/cache/extras.json'),JSON.stringify({...emptyStore(),gen:3}))
  fs.writeFileSync(seed.f('data/cache/secret.json'),JSON.stringify(await newJobKeys()))
  seed.run('node scripts/cache-crypt.mjs seal-requests')
  const req=seed.read('requests.enc')
  const legacyInput=workspace(t,normal)
  fs.cpSync(seed.f('data/cache'),legacyInput.f('data/cache'),{recursive:true})
  const legacyCache=sealed(legacyInput)
  const original=priorReports(seed)
  hourly(seed,true)
  const pending=seed.seal(false)
  // Substituting the inner proof is not a rollback or an authority to
  // publish history. The outer seal still names this exact inventory.
  fs.writeFileSync(seed.f('data/cache/.pending'),JSON.stringify('invalid'))
  const unreadable=seed.seal(false)
  assert.deepEqual(stable(seed),original.cache)
  assert.deepEqual(seed.tree('out'),original.out)
  function open(cache,requests,latest,issue='',run=latest+1){
    const w=workspace(t,normal)
    fs.writeFileSync(w.f('cache.enc'),cache)
    fs.writeFileSync(w.f('requests.enc'),requests)
    fs.appendFileSync(w.f(dir+'transport.mjs'),`
// Use the same synthetic epoch as chain.mjs, independently of host time.
if(script==='cache-crypt.mjs')Date.now=()=>1798862501000+(process.env.ISSUE==='expired'?86400000:0)
if(script==='cache-crypt.mjs')globalThis.fetch=async(url)=>{
  const skipped=process.env.ISSUE==='cancelled'
  fs.appendFileSync('api','1')
  if(skipped&&url==='https://api.github.com/repos/example/synthetic/actions/runs/102/jobs?filter=all&per_page=100')
    return Response.json({total_count:0,jobs:[]})
  if(!url.startsWith('https://api.github.com/repos/example/synthetic/actions/workflows/refresh.yml/')) process.exit(99)
  if(process.env.ISSUE==='metadata')throw Error('private')
  return Response.json({workflow_runs:Array.from({length:${run-latest+1}},(_,i)=>${run}-i).map((id,i)=>({
    id,run_number:id,head_branch:'main',run_attempt:1,workflow_id:5,head_sha:'a'.repeat(40),
    display_title:id===${latest}||(skipped&&id===102)?'Refresh and publish':'Quick refresh',
    status:i?'completed':'in_progress',conclusion:skipped&&id===102?'cancelled':i?'failure':null,
  }))})
}
`)
    const env={GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:String(run),GITHUB_RUN_NUMBER:String(run),
      GITHUB_REPOSITORY:'example/synthetic',GH_TOKEN:'synthetic',FULL:'false',AERO_HOURLY_HISTORY:'1',
      GITHUB_OUTPUT:w.f('result'),ISSUE:issue,AERO_MATCHED_SCAN:'scan-cache-'+latest+'-1',
      AERO_MATCHED_REQUESTS:'requests-'+(issue==='mixed'?latest-1:latest)+'-1'}
    const refused=['metadata','stale','corrupt','mixed','resealed'].includes(issue)
    w.run('node scripts/cache-crypt.mjs open',env,refused)
    assert.equal(fs.existsSync(w.f('api'))?w.read('api').length:0,issue==='stale'||issue==='corrupt'?0:issue==='cancelled'?2:1)
    if(refused)assert.deepEqual(w.tree('data/cache'),{})
    w.runId=String(run)
    return w
  }
  open(pending,req,101,'metadata')
  open(pending,req,102,'stale')
  const corrupt=Buffer.from(pending);corrupt[99]^=1
  open(corrupt,req,101,'corrupt')
  const current=(w,height,fail=false)=>{
    const saved=w.tree('data/cache')
    const r=w.run('node scripts/cache-crypt.mjs current',{FULL:'false',GITHUB_RUN_ATTEMPT:'1',
      GITHUB_RUN_ID:w.runId,HEIGHT:String(height),NODE_OPTIONS:'--import=./test/acceptance/walk-mock.mjs'},fail)
    assert.equal(r.stdout+r.stderr,'')
    assert.deepEqual(w.tree('data/cache'),saved)
    assert.equal(fs.existsSync(w.f('public')),!fail)
    if(fail)assert.ok(!fs.existsSync(w.f('calls')))
  }
  const legacy=open(legacyCache,req,101)
  assert.equal(legacy.read('result').toString(),'current_only=1\n')
  fs.cpSync(old,legacy.f('prior'),{recursive:true})
  current(legacy,100000)
  const mixed=open(pending,req,101,'mixed')
  fs.cpSync(old,mixed.f('prior'),{recursive:true})
  current(mixed,100000,true)
  const isolated=open(unreadable,req,101)
  assert.equal(isolated.read('result').toString(),'current_only=1\n')
  fs.cpSync(old,isolated.f('prior'),{recursive:true})
  current(isolated,100000)
  assert.deepEqual(isolated.read('cache.enc'),unreadable)
  // Independent branch of the replay. Missing an admission is not a
  // reason to drop a verified view or to write back a quick-only result.
  const afterCancellation=open(pending,req,101,'cancelled',103)
  assert.equal(afterCancellation.read('result').toString(),'current_only=1\n')
  fs.cpSync(old,afterCancellation.f('prior'),{recursive:true})
  current(afterCancellation,100000)
  assert.deepEqual(afterCancellation.read('cache.enc'),pending)
  assert.deepEqual(afterCancellation.read('requests.enc'),req)
  let previous=old
  for(const height of [100000,100001,100002]){
    const w=open(pending,req,101,'',102+height-100000)
    assert.equal(w.read('result').toString(),'current_only=1\n')
    assert.ok(!fs.existsSync(w.f('charged')))
    fs.cpSync(previous,w.f('prior'),{recursive:true})
    current(w,height)
    assert.deepEqual(w.read('cache.enc'),pending)
    assert.deepEqual(w.read('requests.enc'),req)
    assert.ok(w.read('calls').toString().trim().split('\n').length<=400)
    for(const xs of [[a],[b],[a,b]]){
      const f=await pathOf(xs)
      const {snapshot,...legacy}=JSON.parse(w.read('public/'+f))
      assert.equal(JSON.stringify(legacy),fs.readFileSync(path.join(old,f),'utf8'))
      const {current:rows}=await decryptView(xs,JSON.stringify(snapshot))
      assert.deepEqual(rows.map(r=>r.chain),['base','eth','op','arc'])
      for(const p of rows[1].portfolios){
        assert.equal(p.coverage.limited[0].cursor.index,32-(height-100000))
        assert.equal(p.positions.length,p.scope==='a'&&height>100000?1:0)
        assert.ok(p.partial)
      }
    }
    previous=w.f('public')
  }
  const changed=open(pending,req,101)
  fs.cpSync(old,changed.f('prior'),{recursive:true})
  seed.run('node scripts/cache-crypt.mjs seal-requests')
  const resealed=seed.read('requests.enc')
  assert.notDeepEqual(req,resealed)
  const replaced=open(pending,resealed,101,'resealed')
  fs.cpSync(old,replaced.f('prior'),{recursive:true})
  current(replaced,100000,true)
  fs.writeFileSync(changed.f('requests.enc'),resealed)
  current(changed,100000,true)
  const second=runner(t,pending,105,101,false,{},false,3)
  assert.deepEqual(stable(second),original.cache)
  fs.writeFileSync(second.f('requests.enc'),req)
  hourly(second)
  const complete=second.seal(true)
  const expired=open(complete,req,105,'expired')
  assert.equal(expired.read('result').toString(),'current_only=1\n')
  const checked=open(complete,req,105)
  const chainFile=checked.f('test/acceptance/chain.mjs')
  fs.writeFileSync(chainFile,fs.readFileSync(chainFile,'utf8').replace('cutoff + 37','cutoff + 97'))
  assert.ok(!fs.existsSync(checked.f('result')))
  const before=checked.tree('data/cache')
  hourly(checked,false,{PHASE:'fresh',AERO_FRESH:'1'})
  assert.deepEqual(checked.tree('data/cache'),before)
  assert.equal(Object.keys(checked.tree('out')).length,7)
  assert.equal(JSON.parse(checked.read('out/summary.json')).find(r=>r.scope==='total').pnl_usd,119)
  checked.run('npm run build:site')
  for(const xs of [[a],[b],[a,b]]){
    const body=checked.read('public/'+await pathOf(xs))
    assert.equal(JSON.parse(body).snapshot,undefined)
    const view=await decryptView(xs,body)
    assert.equal(view.summary.find(r=>r.scope===(xs.length===2?'total':xs[0]===a?'a':'b')).pnl_usd,
      xs.length===1&&xs[0]===b?0:119)
  }
})

// A queued full refresh can be displaced by a scheduled run while a push
// still owns the lock. A subsequent failure at open cannot seal either file.
test('cancelled before admission: resume the bound prefix after a UI push, never skip a possible writer',t=>{
  const input=reopen(t,source(t,normal).initial)
  const before=priorReports(input)
  const seed=sealed(input)
  const first=runner(t,seed,101)
  priorReports(first)
  hourly(first,true,{GITHUB_SHA:'a'.repeat(40)})
  const pending=first.seal(false)
  const proof=first.read('data/cache/.pending')
  const full='Refresh and publish', quick='Quick refresh'
  function gap(mode,blocked=false){
    const w=workspace(t,normal)
    fs.writeFileSync(w.f('cache.enc'),pending)
    const id=mode==='cancelled'?103:105
    const runs=Array.from({length:id-100},(_,i)=>({
      id:id-i,run_number:id-i,head_branch:'main',run_attempt:1,workflow_id:5,
      head_sha:(i?'a':'b').repeat(40),display_title:id-i===104?quick:full,
      status:i?'completed':'in_progress',conclusion:i?(id-i===102?'cancelled':'failure'):null,
    }))
    const job=failedOpen(103,'a'.repeat(40))
    if(mode==='wrote')job.steps.find(s=>s.number===20).conclusion='success'
    if(mode==='started')job.steps.find(s=>s.number===9).conclusion='success'
    if(mode==='missing')job.steps.pop()
    if(mode==='swapped')job.run_id=102
    if(mode==='attempt')runs.find(r=>r.id===102).run_attempt=2
    if(mode==='gap')runs.splice(1,1)
    if(mode==='other')runs.find(r=>r.id===102).workflow_id++
    if(mode==='success')runs.find(r=>r.id===103).conclusion='success'
    fs.appendFileSync(w.f(dir+'transport.mjs'),`
if(script==='cache-crypt.mjs')globalThis.fetch=async(url,opts)=>{
  fs.appendFileSync('reads','1')
  const base='https://api.github.com/repos/example/synthetic/actions/'
  if(opts.redirect!=='error'||opts.headers.authorization!=='Bearer synthetic')process.exit(94)
  if(url===base+'workflows/refresh.yml/runs?branch=main&per_page=100')return Response.json({workflow_runs:${JSON.stringify(runs)}})
  if(url===base+'runs/102/jobs?filter=all&per_page=100'){
    if('${mode}'==='unavailable')return new Response(null,{status:403})
    if('${mode}'==='admitted')return Response.json({total_count:1,jobs:[{}]})
    if('${mode}'==='incomplete')return Response.json({total_count:1,jobs:[]})
    return Response.json({total_count:0,jobs:[]})
  }
  if(url===base+'runs/103/jobs?filter=all&per_page=100')return Response.json({total_count:1,jobs:[${JSON.stringify(job)}]})
  process.exit(95)
}
`)
    const env={AERO_HOURLY_HISTORY:'1',GITHUB_RUN_ID:String(id),GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'b'.repeat(40),
      GITHUB_REPOSITORY:'example/synthetic',GH_TOKEN:'synthetic',AERO_MATCHED_SCAN:'scan-cache-101-1',
      GITHUB_RUN_NUMBER:String(id),FULL:'true'}
    const r=w.run('node scripts/cache-crypt.mjs open',env,blocked)
    assert.deepEqual(w.read('cache.enc'),pending)
    assert.ok(!fs.existsSync(w.f('charged')))
    if(blocked){
      assert.match(r.stderr,/Cannot verify the previous hourly checkpoint/)
      assert.deepEqual(w.tree('data/cache'),{})
    }else{
      assert.equal(w.read('reads').length,id===103?2:3)
      assert.deepEqual(w.read('data/cache/history-proof.json'),proof)
      assert.deepEqual(stable(w),before.cache)
    }
    return w
  }
  gap('cancelled')
  for(const mode of ['wrote','started','missing','swapped','attempt','gap','other','success','unavailable','admitted','incomplete'])gap(mode,true)
  const advance=w=>{
    const path=w.f('test/acceptance/chain.mjs')
    fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace('eth: 4599','eth: 4600').replace('cutoff + 37','cutoff + 42'))
  }
  const next=gap('failed-open')
  advance(next)
  hourly(next,false,{GITHUB_SHA:'b'.repeat(40)})
  const pages=[first,next].flatMap(w=>fs.existsSync(w.f('safe-pages.json'))?JSON.parse(w.read('safe-pages.json')):[]).filter(p=>!p[4])
  const cursors=new Map()
  for(const [kind,from,to,ids] of pages)for(const id of ids){
    const k=kind+id
    assert.equal(from,cursors.get(k)??56036527-21500+140*(id-1))
    cursors.set(k,to+1)
  }
  assert.equal(cursors.size,34)
  assert.ok([...cursors.values()].every(n=>n===56036528))
  const ref=reopen(t,seed)
  advance(ref)
  const file=ref.f('lib/collect-history.mjs')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('let left = 256','let left = Infinity'))
  ref.run('npm run update',{PHASE:'safe',REFERENCE:'1'})
  assert.equal(Object.keys(next.tree('out')).length,7)
  assert.deepEqual(next.tree('out'),ref.tree('out'))
  t.diagnostic(pages.length+' consecutive pages across 34 streams, seven identical reports')
})

// Full public runner shape, including the gap before the post-job steps.
function failedOpen(run_id,head_sha) {
  const layout=JSON.parse(fs.readFileSync(new URL('./open-steps.json',import.meta.url)))
  return {run_id,run_attempt:1,head_sha,name:'refresh',status:'completed',conclusion:'failure',
    steps:layout.map(([number,name,conclusion])=>({number,name,status:'completed',conclusion}))}
}

test('both open modes require complete job pages and the exact non-writer layout',async t=>{
  const {newJobKeys}=await import('../../../lib/views.mjs')
  const {emptyStore}=await import('../../../lib/requests.mjs')
  const seed=runner(t,source(t,normal).initial,101)
  fs.writeFileSync(seed.f('data/cache/extras.json'),JSON.stringify({...emptyStore(),gen:3}))
  fs.writeFileSync(seed.f('data/cache/secret.json'),JSON.stringify(await newJobKeys()))
  seed.run('node scripts/cache-crypt.mjs seal-requests')
  const requests=seed.read('requests.enc'),cache=seed.seal(false)
  const sha='a'.repeat(40),results=[]
  const cases=['valid','cancel-link','extra-save','other-link','range','partial','count','more','rename','replace','unknown','duplicate','reorder','incomplete','runs-link']
  for(const quick of [false,true])for(const mode of cases){
    const w=workspace(t,normal)
    fs.writeFileSync(w.f('cache.enc'),cache)
    fs.writeFileSync(w.f('requests.enc'),requests)
    const runs=[104,103,102,101].map((id,i)=>({
      id,run_number:id,run_attempt:1,workflow_id:5,head_branch:'main',head_sha:sha,
      display_title:quick&&!i?'Quick refresh':'Refresh and publish',
      status:i?'completed':'in_progress',conclusion:i?(id===102?'cancelled':'failure'):null,
    }))
    const job=failedOpen(103,sha),steps=job.steps
    if(mode==='extra-save')steps.push({...steps[19],number:76,conclusion:'success'})
    if(mode==='unknown')steps.push({...steps[0],number:76,name:'additional operation'})
    if(mode==='rename')steps[4].name='write checkpoint'
    if(mode==='replace')steps[4].name=steps[19].name
    if(mode==='duplicate')steps[10]=steps[9]
    if(mode==='reorder')[steps[5],steps[6]]=[steps[6],steps[5]]
    if(mode==='incomplete')steps.pop()
    fs.appendFileSync(w.f(dir+'transport.mjs'),`
if(script==='cache-crypt.mjs'){
  const mode='${mode}',base='https://api.github.com/repos/example/synthetic/actions/'
  const link={headers:{LiNk:'<https://example.invalid/page2>; rel="next"'}}
  let signal
  globalThis.fetch=async(url,opts)=>{
    if(!url.startsWith(base)||opts.redirect!=='error'||!opts.signal||(signal&&signal!==opts.signal))process.exit(94)
    signal=opts.signal
    fs.appendFileSync('reads','1')
    if(url===base+'workflows/refresh.yml/runs?branch=main&per_page=100')
      return Response.json({workflow_runs:${JSON.stringify(runs)},total_count:4},mode==='runs-link'?link:{})
    if(url===base+'runs/102/jobs?filter=all&per_page=100'){
      const options=mode==='cancel-link'?link:mode==='partial'?{status:206}:
        mode==='range'?{headers:{'Content-Range':'items 0-0/2'}}:{}
      return Response.json({total_count:0,jobs:[]},options)
    }
    if(url===base+'runs/103/jobs?filter=all&per_page=100')
      return Response.json({total_count:mode==='count'?2:1,jobs:[${JSON.stringify(job)}],incomplete_results:mode==='more'},
        mode==='other-link'?link:{})
    process.exit(95)
  }
}
`)
    const env={AERO_HOURLY_HISTORY:'1',GITHUB_RUN_ID:'104',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_NUMBER:'104',
      GITHUB_REPOSITORY:'example/synthetic',GH_TOKEN:'synthetic',FULL:String(!quick),GITHUB_OUTPUT:w.f('result'),
      AERO_MATCHED_SCAN:'scan-cache-101-1',AERO_MATCHED_REQUESTS:'requests-101-1'}
    const blocked=mode!=='valid'
    const r=w.run('node scripts/cache-crypt.mjs open',env,blocked)
    assert.deepEqual(w.read('cache.enc'),cache)
    assert.deepEqual(w.read('requests.enc'),requests)
    assert.ok(w.read('reads').length<=3&&!fs.existsSync(w.f('charged')))
    if(blocked){
      assert.match(r.stderr,/Cannot verify the previous hourly checkpoint/)
      assert.deepEqual(w.tree('data/cache'),{})
      assert.ok(!fs.existsSync(w.f('result')))
    }else{
      assert.equal(w.read('reads').length,3)
      if(quick)assert.equal(w.read('result').toString(),'current_only=1\n')
    }
    results.push([quick?'quick':'full',mode,blocked?'reject':'admit'])
  }
  t.diagnostic(JSON.stringify(results))
})
