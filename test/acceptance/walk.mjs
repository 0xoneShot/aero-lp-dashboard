import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {newJobKeys,deriveView,decryptView} from '../../lib/views.mjs'
import {emptyStore} from '../../lib/requests.mjs'
import {replay,a,b} from './replay.mjs'
export async function walk(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'walk-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const file=name=>path.join(cwd,name)
  const prior=file('prior'), pub=file('public')
  fs.cpSync(replay(t,'late').build(),prior,{recursive:true})
  const group=(await deriveView([a,b])).name+'.json'
  const names=fs.readdirSync(prior+'/data')
  const originals=names.map(f=>fs.readFileSync(prior+'/data/'+f,'utf8'))
  const wallets=[a,b].map((address,i)=>({address,key:i?'b':'a',label:i?'Beta':'Alpha'}))
  const env={FULL:'false',AERO_CONFIG:JSON.stringify({wallets,startDay:'2026-01-01',scanFromBlock:1})}
  fs.mkdirSync(file('data/cache'),{recursive:true})
  fs.writeFileSync(file('data/cache/secret.json'),JSON.stringify(await newJobKeys()))
  fs.writeFileSync(file('data/cache/extras.json'),JSON.stringify({...emptyStore(),gen:2}))
  const run=(action,height=0,fault='')=>{
    const r=spawnSync(process.execPath,['--import',fileURLToPath(new URL('./walk-mock.mjs',import.meta.url)),
      fileURLToPath(new URL('../../scripts/cache-crypt.mjs',import.meta.url)),action],
      {cwd,env:{...env,HEIGHT:String(height),FAULT:fault},timeout:20000,encoding:'utf8'})
    if(action==='current')assert.equal(r.stdout+r.stderr,'')
    return r.status
  }
  for(const c of ['seal','seal-requests'])assert.equal(run(c),0)
  const kept=['requests.enc','cache.enc'].map(f=>fs.readFileSync(file(f)))
  async function read(height,fault='',success=true){
    const before=names.map(f=>fs.readFileSync(prior+'/data/'+f))
    fs.writeFileSync(file('indexes'),'')
    fs.writeFileSync(file('calls'),'')
    const code=run('current',height,fault)
    assert.equal(code,success?0:1,'height '+height+' '+fault)
    assert.deepEqual(names.map(f=>fs.readFileSync(prior+'/data/'+f)),before)
    assert.deepEqual(['requests.enc','cache.enc'].map(f=>fs.readFileSync(file(f))),kept)
    assert.equal(fs.existsSync(pub),success)
    const calls=fs.readFileSync(file('calls'),'utf8').split('\n').length-1
    const indexes=fs.readFileSync(file('indexes'),'utf8').trim().split('\n')
    assert.ok(calls<=400)
    if(!success)return {calls,indexes}
    for(const [i,f] of names.entries()){
      const {snapshot,...legacy}=JSON.parse(fs.readFileSync(pub+'/data/'+f))
      assert.ok(snapshot)
      assert.equal(JSON.stringify(legacy),originals[i])
    }
    const view=JSON.parse(fs.readFileSync(pub+'/data/'+group))
    const {current}=await decryptView([a,b],JSON.stringify(view.snapshot))
    return {calls,indexes,current}
  }
  let serial=0
  function advance(){
    fs.renameSync(prior,file('old'+serial++))
    fs.renameSync(pub,prior)
  }
  return {read,advance,prior,pub}
}
