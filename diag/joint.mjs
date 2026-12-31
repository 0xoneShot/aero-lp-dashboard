import fs from 'node:fs'
import {isDeepStrictEqual as same} from 'node:util'
import {createHash} from 'node:crypto'
const need=v=>{if(!v)throw Error('REPLAY_FAILED')}
const read=f=>fs.readFileSync(f)
const sum=b=>createHash('sha256').update(b).digest('hex')
const contents=(dir,skip=[])=>Object.fromEntries(fs.readdirSync(dir).filter(n=>!skip.includes(n)).sort()
  .map(n=>[n,sum(read(dir+'/'+n))]))
const except=['history-proof.json','.expected-proof','.pending','last-error.json']
const files=['config','dashboard','site','node_modules','test']
const crypt=['/app/scripts/cache-crypt.mjs']
const update=['/app/src/update.mjs']

// Keep the trusted inventory in the coordinating process, never next
// to the material consumed by the other processes.
export function pin(dir,withEvidence=false) {
  const files=path=>fs.readdirSync(path).filter(n=>/\.(clock|jsonl)$/.test(n) ||
    (withEvidence && /\.(reference|cut)$/.test(n))).sort()
    .map(n=>[n,sum(read(path+'/'+n))])
  const snapshot=files(dir)
  need(snapshot.length===(withEvidence?14:10))
  return path=>need(same(snapshot,files(path)))
}

// The exact original bytes remain in /work/record. The reference path
// must have consumed the whole tape and passed its books and browser first.
export async function joint({base,seed,saved,run,reports,browser,check}) {
  need(JSON.parse(read('/app/package.json')).scripts.update==='node src/update.mjs')
  const root='/work/record/'
  let archive, trusted, pending=0, completed=false, floor=0, safeCalls=0
  const times={}
  for(const phase of ['safe','fresh']){
    const log=root+phase+'-update.mjs.jsonl'
    const rows=read(log).toString().trim().split('\n').map(s=>JSON.parse(s))
    need(rows.every(r=>r.phase===phase) && rows.some(r=>r.history))
    times[phase]=rows.filter(r=>!r.history).length
  }
  for(let i=1;i<=5;i++){
    check()
    const fresh=completed, phase=fresh?'fresh':'safe'
    need(fresh || i<=4)
    const cwd='/work/hourly-'+i,cache=cwd+'/data/cache',out=cwd+'/out',id=900+i
    fs.mkdirSync(cwd,{mode:0o700})
    for(const d of files) fs.symlinkSync('/app/'+d,cwd+'/'+d)
    const common={...base,TMPDIR:cwd,HOME:cwd,PLAY:'1',AERO_HOURLY_HISTORY:'1'}
    const generation={...common,GITHUB_RUN_NUMBER:String(id),FULL:'true',NODE_OPTIONS:'--import=/app/diag/witness.mjs',GITHUB_RUN_ID:String(id),
      GITHUB_RUN_ATTEMPT:'1',GITHUB_REPOSITORY:'example/isolated',GH_TOKEN:'offline',AERO_MATCHED_SCAN:'scan-cache-'+(id-1)+'-1'}
    if(!archive){
      fs.mkdirSync(cache,{recursive:true})
      for(const [name,v] of Object.entries(seed))fs.writeFileSync(cache+'/'+name,v,{flag:'wx',mode:0o600})
      for(const name of ['alerts','last-summary'])fs.writeFileSync(cache+'/'+name+'.json','["kept"]',{flag:'wx'})
      trusted=contents(cache,except)
      run(cwd,{...generation,AERO_HOURLY_HISTORY:'0'},[...crypt,'seal'])
      fs.rmSync(cache,{recursive:true})
    } else fs.renameSync(archive,cwd+'/cache.enc')
    archive=cwd+'/cache.enc'
    run(cwd,generation,[...crypt,'open'])
    need(same(contents(cache,except),trusted))
    const before=contents(cache)
    fs.mkdirSync(out)
    for(const r of reports)fs.writeFileSync(out+'/'+r,'["kept"]')
    const prior=contents(out)
    const prefix=phase+'-update.mjs'
    for(const n of [prefix+'.clock',prefix+'.jsonl',...(fresh?['safe.cut','fresh-invariants.test.mjs.clock','fresh-invariants.test.mjs.jsonl']:[])])
      fs.linkSync(root+n,cwd+'/'+n)
    const env={...common,NODE_OPTIONS:'--import=/app/diag/preload.mjs',PHASE:phase,REPLAY_FLOOR:String(floor),
      ...(fresh?{AERO_FRESH:'1'}:{})}
    const result=run(cwd,env,update,s=>fresh?s==='[update] the fresh pass went through\n':/^\[update\] wrote out\/ as of [0-9 :-]+ CST\n$/.test(s),!fresh)
    const count=read(cwd+'/hourly.calls').length
    need(count>0 && count<=256)
    if(!fresh) safeCalls+=count
    need(safeCalls<=1024)
    floor=Number(read(cwd+'/hourly.time'))
    need(Number.isSafeInteger(floor) && floor>0)
    if(result===1){
      need(!fresh && i<4 && read(cwd+'/paused').toString()==='1' && !fs.existsSync(cwd+'/safe.done'))
      need(same(prior,contents(out)) && same(trusted,contents(cache,except)))
      need(same(read(cache+'/.pending'),read(cache+'/history-proof.json')) &&
        contents(cache)['history-proof.json']!==before['history-proof.json'])
      pending++
    } else {
      need(pending>0 && (base.SYNTHETIC!=='1' || safeCalls>256) && !fs.existsSync(cwd+'/paused') && read(cwd+'/'+phase+'.done').toString()==='1')
      need(same(JSON.parse(read(cwd+'/'+phase+'.cut')),saved[phase].cut))
      need(read(cwd+'/'+prefix+'.used').length===times[phase])
      need(same(fs.readdirSync(out).sort(),reports))
      for(const name of reports)need(same(read(out+'/'+name),saved[phase].out[name]))
      if(fresh) {
        const validator='fresh-invariants.test.mjs'
        need(read(cwd+'/'+validator+'.used').length===read(root+validator+'.jsonl').toString().trim().split('\n').length)
        need(same(before,contents(cache)))
      }
      // Rerun archive and report invariants against the ordinary output.
      const test=phase+'-test-invariants.test.mjs'
      for(const n of [test+'.clock',test+'.jsonl']) fs.linkSync(root+n,cwd+'/'+n)
      run(cwd,{...env,PHASE:phase+'-test'},['--test','--test-concurrency=1','/app/test/invariants.test.mjs','/app/test/curve.test.mjs'],
        s=>s.includes('the scan ends on the archive balance') && s.includes('the published ETH curve gives the same value'))
      need(read(cwd+'/'+test+'.used').length===read(root+test+'.jsonl').toString().trim().split('\n').length)
      if(fresh){
        need(same(before,contents(cache)))
        run(cwd,{...base,TMPDIR:cwd,HOME:cwd},['/app/scripts/build-site.mjs'])
        await browser(cwd)
        return
      }
      completed=true
      trusted=contents(cache,except)
    }
    run(cwd,{...generation,UPDATE_OK:String(completed)},[...crypt,'seal'])
    // No plaintext state is handed to another invocation.
    fs.rmSync(cache,{recursive:true})
    fs.rmSync(out,{recursive:true})
  }
  throw Error('REPLAY_FAILED')
}
