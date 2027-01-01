import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {isDeepStrictEqual as same} from 'node:util'
import {encode,decode} from '../../test/acceptance/full/wire.mjs'
import {compress,seal,SIZE} from './envelope.mjs'
import {project,restore,need} from './seed.mjs'
import {filter} from '../safe.mjs'
const start=performance.now(),end=start+980000
const [mode,arg,...identity]=process.argv.slice(2)
const fixture=mode==='fixture',play=mode==='play'
const cwd='/work/record',p=s=>cwd+'/'+s
const read=s=>fs.existsSync(p(s))?fs.readFileSync(p(s),'utf8'):''
const verdicts=new Set(['MISSING','SPACE','SCHEMA','FORK'])
function classify(result,rows){
  if(result.error?.code==='ETIMEDOUT')return 'CHILD_TIMEOUT'
  if(result.signal||result.error)return 'CRASH'
  const stop=read('first.stop')
  if(stop)return verdicts.has(stop)?stop:'UNKNOWN'
  if(read('blocked'))return filter(read('blocked'))
  if(result.status===0&&read('safe.done')==='1')return 'HOURLY_DONE'
  if(rows.some(r=>r[0]==='fault'))return 'EXCEPTION'
  return 'UNKNOWN'
}
const markers=rows=>rows.filter(r=>['heads','blocks','cut','fault'].includes(r[0]))
function child(seed,record){
  const overrides=JSON.parse(fs.readFileSync('/app/config/overrides.json'))
  const {settings,files,rules}=restore(seed,overrides)
  fs.mkdirSync(p('data/cache'),{recursive:true,mode:0o700})
  fs.mkdirSync(p('config'))
  for(const [name,v] of Object.entries(files))fs.writeFileSync(p('data/cache/'+name),v,{flag:'wx',mode:0o600})
  fs.writeFileSync(p('config/overrides.json'),JSON.stringify(rules))
  if(play){
    fs.writeFileSync(p('first.input'),encode(record.rows))
    fs.writeFileSync(p('safe-update.mjs.clock'),String(record.clock))
  }
  const env={...(play&&record.test==='balance'?{FAULT:'balance'}:{}),PATH:'/',TMPDIR:cwd,HOME:cwd,GITHUB_ACTIONS:'true',AERO_PAUSE_EXTRAS:'1',
    AERO_CONFIG:JSON.stringify(settings),PHASE:'safe',NODE_OPTIONS:'--import=/app/diag/preload.mjs',
    ...(play?{PLAY:'1'}:{}),...(fixture?{SYNTHETIC:'1',SCENARIO:'range-segments',FAULT:arg}:{})}
  let timeout=Math.floor(end-performance.now())
  if(fixture&&arg==='guard')timeout=0
  if(timeout<=0)return {result:'PRE_DEADLINE',rows:[]}
  if(fixture&&arg==='timeout')timeout=8000
  const r=spawnSync('/node',['/app/src/update.mjs'],{cwd,env,timeout,killSignal:'SIGKILL',stdio:'ignore'})
  const lines=read('first.rows').split('\n')
  const tail=lines.pop(),rows=lines.map(decode)
  const result=tail?'TRUNCATED':classify(r,rows)
  const clock=Number(read('safe-update.mjs.clock'))
  return {result,clock,rows,left:!!read('first.left'),sourceTimeout:rows.some(r=>r[0]==='timeout'),
    postDeadline:performance.now()>=end||fixture&&arg==='post',elapsed:Math.floor(performance.now()-start)}
}
function run(){
  need(process.cwd()==='/work'&&!process.env.AERO_CONFIG&&!fs.readdirSync('.').length)
  need(play||fixture||mode==='record')
  const req=play?decode(fs.readFileSync(0)):JSON.parse(fs.readFileSync(0))
  if(play){
    const {seed,record}=req
    const result=child(seed,record)
    const reproduced=!result.left&&result.result===record.result&&same(markers(result.rows),markers(record.rows))&&
      !record.postDeadline&&!record.sourceTimeout&&record.rows.some(r=>r[0]==='cut')&&
      (record.result==='EXCEPTION'&&record.rows.some(r=>r[0]==='fault'&&r[1]!=='ERROR')||
        /^L\d+ (MISMATCH|INDEX_GAP|INDEX_EXTRA|INDEX_BODY|MISSING_STATE)$/.test(record.result))
    process.stdout.write(reproduced?'REPRODUCED':'UNCONFIRMED')
    return
  }
  const overrides=JSON.parse(fs.readFileSync('/app/config/overrides.json'))
  const seed=project(req,overrides)
  need(Buffer.byteLength(encode(seed))<=128*1024**2&&compress(seed).length<SIZE-1024*1024)
  const record=child(seed)
  if(fixture && arg==='balance')record.test='balance'
  let compressed=compress({seed,record})
  if(compressed.length>SIZE-64){
    record.result='SPACE'
    // Never lose the entire prefix to a single large trailing read.
    while(compressed.length>SIZE-64&&record.rows.length){
      record.rows.length=Math.floor(record.rows.length/2)
      compressed=compress({seed,record})
    }
  }
  const output=seal(identity,compressed)
  need(output.length===SIZE)
  process.stdout.write(output)
}
try{run()}catch{process.exitCode=1}
