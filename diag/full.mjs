// Isolated coordinator. No workflow in this patch. Raw output from every
// child stays in RAM. Browser starts only after irreversible relay closure.
import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {isDeepStrictEqual as same} from 'node:util'
import {config} from '../test/acceptance/replay.mjs'
import {filter} from './safe.mjs'
import {relay} from './worker.mjs'
import {joint,pin} from './joint.mjs'
const synthetic=process.argv[2]==='synthetic'
const end=performance.now()+1029000
const reports=['attribution','daily','events','flows','holdings','positions','summary'].map(x=>x+'.json')
const need=v=>{if(!v)throw Error()}
const read=f=>fs.readFileSync(f)
const tree=d=>Object.fromEntries(fs.readdirSync(d).sort().map(n=>[n,read(d+'/'+n)]))
let status='INSUFFICIENT'
const reject=s=>stop(typeof s==='string' && !s.endsWith('_OK')?s:'INSUFFICIENT')
const stop=s=>{fs.writeSync(1,filter(s));process.exit(0)}
const run=(cwd,env,args,guard,mayPause=false)=>{
  const ms=Math.floor(end-performance.now())
  need(ms>0)
  const r=spawnSync('/node',args,{cwd,env,timeout:ms,killSignal:'SIGKILL',maxBuffer:16*1024*1024,encoding:'utf8'})
  if(fs.existsSync(cwd+'/blocked')) reject(read(cwd+'/blocked').toString())
  if(mayPause && r.status===1 && fs.existsSync(cwd+'/paused')) {
    need(!r.error && !r.signal && /Accounting unavailable: transfer reconciliation failed/.test(r.stdout+r.stderr))
    return 1
  }
  need(!r.error && !r.signal && r.status===0 && !r.stderr && (!guard||guard(r.stdout)))
}
async function proof(){
  need(process.cwd()==='/work' && !process.env.AERO_CONFIG && fs.readdirSync('.').length===0)
  const req=JSON.parse(fs.readFileSync(0,'utf8'))
  if(req.code!=='READY') reject(req.code)
  if(synthetic) need(same(req.settings.wallets,config.wallets.map(({key,address})=>({key,address}))))
  const settings=structuredClone(req.settings)
  need(settings.wallets.length>0)
  settings.wallets.forEach((w,i)=>w.label='Wallet '+(i+1))
  const base={PATH:'/',GITHUB_ACTIONS:'true',AERO_PAUSE_EXTRAS:'1',AERO_CONFIG:JSON.stringify(settings),
    ...(synthetic?{SYNTHETIC:'1',SCENARIO:'range-segments'}:{})}
  const paths=['/work/record','/work/play']
  for(const cwd of paths) {
    fs.mkdirSync(cwd,{mode:0o700})
    for(const d of ['config','dashboard','site','node_modules','test']) fs.symlinkSync('/app/'+d,cwd+'/'+d)
  }
  {
    status='CHECKPOINT_UNAVAILABLE'
    fs.mkdirSync(paths[0]+'/data/cache',{recursive:true})
    for(const [name,v] of Object.entries(req.files)) {
      need(/^(?:snapshots|code|prices|pairs|(?:scan|timeline)(?:-eth|-op|-arc)?|seed-(?:eth|op|arc))\.json$/.test(name))
      fs.writeFileSync(paths[0]+'/data/cache/'+name,v,{flag:'wx',mode:0o600})
    }
    process.env.AERO_CONFIG=base.AERO_CONFIG
    const {CHAINS,BASE_WALLETS}=await import('../lib/config.mjs')
    delete process.env.AERO_CONFIG
    for(const c of Object.values(CHAINS)){
      const s=JSON.parse(req.files[c.files.scan.split('/').at(-1)])
      need(s.version===6 && !s.pending && !s.relog?.length && Number.isSafeInteger(s.scannedTo) &&
        BASE_WALLETS.every(w=>s.wallets[w.key]?.address===w.address && !s.wallets[w.key].behind && s.wallets[w.key].openingBlock===c.scanFromBlock))
      if(c.key!=='base'){
        const seed=JSON.parse(req.files['seed-'+c.key+'.json'])
        need(seed.block===c.scanFromBlock && BASE_WALLETS.every(w=>Array.isArray(seed.byWallet?.[w.address])))
      }
    }
  }
  fs.cpSync(paths[0]+'/data',paths[1]+'/data',{recursive:true})
  const saved={}
  let checkRecord, checkPlayback
  for (const cwd of paths) {
    const play=cwd===paths[1]
    const env={...base,TMPDIR:cwd,HOME:cwd,NODE_OPTIONS:'--import=/app/diag/preload.mjs',...(play?{PLAY:'1'}:{})}
    if(play) for (const name of fs.readdirSync(paths[0]).filter(n=>/\.(jsonl|clock)$/.test(n))) {
      fs.copyFileSync(paths[0]+'/'+name,cwd+'/'+name)
    }
    for(const phase of ['safe','fresh']){
      status=play?'REPLAY_FAILED':phase==='safe'?'HOURLY_FAILED':'FRESH_FAILED'
      const fresh=phase==='fresh', cache=cwd+'/data/cache', before=fresh?tree(cache):null
      run(cwd,{...env,PHASE:phase,...(fresh?{AERO_FRESH:'1'}:{})},['/app/src/update.mjs'],
        out=>fresh?out==='[update] the fresh pass went through\n':/^\[update\] wrote out\/ as of [0-9 :-]+ CST\n$/.test(out))
      need(read(cwd+'/'+phase+'.done').toString()==='1')
      if(fresh) need(same(before,tree(cache)))
      const cut=JSON.parse(read(cwd+'/'+phase+'.cut'))
      if(fresh) {
        need(cut.cutoff>=saved.safe.cut.cutoff)
        need(saved.safe.cut.indexed.every(k=>cut.indexed.includes(k)))
        for(const [k,v] of Object.entries(saved.safe.cut.headers)) if(k in cut.headers) need(v===cut.headers[k])
      }
      const out=tree(cwd+'/out')
      need(same(Object.keys(out),reports))
      if(play) need(same({cut,out},saved[phase]))
      else saved[phase]={cut,out}
      status=play?'REPLAY_FAILED':'TEST_FAILED'
      const tests=fs.readdirSync('/app/test').filter(n=>n.endsWith('.test.mjs')).map(n=>'/app/test/'+n)
      run(cwd,{...env,PHASE:phase+'-test'},['--test','--test-concurrency=2',...tests],
        out=>out.includes('the scan ends on the archive balance') && out.includes('the published ETH curve gives the same value'))
    }
    if(!play)need((await relay({phase:'sealed'})).toString()==='true')
    const tapes=fs.readdirSync(cwd).filter(n=>n.endsWith('.jsonl'))
    need(tapes.length===5)
    for(const name of tapes) {
      const count=read(cwd+'/'+name).toString().trim().split('\n').length
      if(play) need(read(cwd+'/'+name.replace('.jsonl','.used')).length===count)
    }
    if(play){
      checkRecord(cwd)
      checkPlayback=pin(cwd,true)
    } else checkRecord=pin(cwd)
    status='BUILD_FAILED'
    run(cwd,{...base,TMPDIR:cwd,HOME:cwd},['/app/scripts/build-site.mjs'])
  }
  status='BROWSER_FAILED'
  const {verifyPage}=await import('../test/acceptance/full/page.mjs')
  const browser=async cwd=>{
    const data=Object.fromEntries(['summary','daily'].map(k=>[k,JSON.parse(read(cwd+'/out/'+k+'.json'))]))
    await verifyPage({f:name=>cwd+'/'+name,read:name=>read(cwd+'/'+name)},data,settings.wallets)
  }
  await browser(paths[1])
  status='REPLAY_FAILED'
  const check=()=>{checkRecord(paths[0]);checkPlayback(paths[1])}
  await joint({base,seed:req.files,saved,run,reports,browser,check})
  check()
  need(performance.now()<end)
  return synthetic?'SYNTHETIC_FULL_OK':'ISOLATED_FULL_OK'
}
try {stop(await proof())} catch {stop(status)}
