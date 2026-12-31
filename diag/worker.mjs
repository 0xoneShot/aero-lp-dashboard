import fs from 'node:fs'
import http from 'node:http'
import { filter } from './safe.mjs'
import { failure,readFailure,readReason } from './source.mjs'
if (process.argv[1]?.endsWith('/worker.mjs')) {
  for (const key of ["log","info","warn","error","debug"]) console[key] = () => {}
}
const check = ok => { if (!ok) throw Error() }
function finish(result) {
  if(process.env.PHASE) {
    fs.writeFileSync('blocked',filter(result.code))
    process.exit(97)
  }
  fs.writeSync(1,filter(result.code))
  process.exit(0)
}
export async function relay(msg,signal) {
  return new Promise((resolve,reject)=>{
    const req = http.request({socketPath:'/relay/rpc',path:'/',method:'POST',signal}, res=>{
      if (res.statusCode === 403) finish({code:'RELAY_DENIED'})
      if (res.statusCode === 401) finish({code:'ACCESS_DENIED'})
      if (res.statusCode === 413) finish({code:'JOB_CAP'})
      if (res.statusCode!==200) readFailure(readReason(res.statusCode))
      const chunks = []
      res.on('data',c=>chunks.push(c))
      res.on('end',()=>res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(Error()))
      res.on('error',reject)
    })
    req.on('error',reject)
    req.end(JSON.stringify(msg))
  })
}
export async function viaRelay(url,opts) {
  if (opts?.method !== 'POST' || typeof opts.body !== 'string') finish({code:'RPC_UNAVAILABLE'})
  const body = await relay({url:String(url),body:JSON.parse(opts.body)},opts.signal)
  const answer = JSON.parse(body.toString())
  if (answer.error) readFailure(readReason(200,answer.error.code))
  return new Response(body,{headers:{'content-type':'application/json'}})
}
async function run() {
  setTimeout(()=>finish({code:'RPC_UNAVAILABLE'}),1029000).unref()
  const req = JSON.parse(fs.readFileSync(0,'utf8'))
  if (req.code!=='READY') {
    check(Object.keys(req).length === 1)
    finish({code:req.code})
  }
  // In-memory files on tmpfs only. No raw config binding in this process.
  process.env.AERO_CONFIG = JSON.stringify(req.settings)
  process.env.AERO_PAUSE_EXTRAS = '1'
  fs.mkdirSync('data/cache',{recursive:true})
  for (const [name,data] of Object.entries(req.files)) {
    check(/^(?:snapshots|code|prices|pairs|(?:scan|timeline)(?:-eth|-op|-arc)?|seed-(?:eth|op|arc))\.json$/.test(name))
    fs.writeFileSync('data/cache/'+name,data,{flag:'wx',mode:0o600})
  }
  fs.mkdirSync('config')
  fs.copyFileSync('/app/config/overrides.json','config/overrides.json')
  const { CHAINS, BASE_WALLETS } = await import('../lib/config.mjs')
  delete process.env.AERO_CONFIG
  const load = file => JSON.parse(fs.readFileSync(file,'utf8'))
  for (const c of Object.values(CHAINS)) {
    const s = load(c.files.scan)
    if (s.version !== 6 || s.pending || s.relog?.length || !Number.isSafeInteger(s.scannedTo) ||
        BASE_WALLETS.some(w => s.wallets[w.key]?.address !== w.address || s.wallets[w.key].behind ||
          s.wallets[w.key].openingBlock !== c.scanFromBlock)) finish({code:'CHECKPOINT_UNAVAILABLE'})
    if (c.key !== 'base') {
      const seeds = load('data/cache/seed-'+c.key+'.json')
      if (seeds.block !== c.scanFromBlock || !BASE_WALLETS.every(w=>Array.isArray(seeds.byWallet?.[w.address]))) finish({code:'CHECKPOINT_UNAVAILABLE'})
    }
  }
  globalThis.fetch = viaRelay
  globalThis.restrictRelay = async phase => check((await relay({phase})).toString()==='true')
  globalThis.bindHeads = async blocks => {
    for (const c of Object.values(CHAINS)) check(blocks[c.key]>=load(c.files.scan).scannedTo)
    check((await relay({blocks})).toString()==='true')
  }
  try { finish({code:(await import('../src/probe.mjs')).verdict}) }
  catch { finish({code:failure()}) }
}
if (process.argv[1]?.endsWith('/worker.mjs')) {
  try { await run() } catch { finish({code:'UNAVAILABLE'}) }
}
