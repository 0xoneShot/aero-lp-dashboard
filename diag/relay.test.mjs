// Exercise the real viem client, worker transport and Unix relay. Only the
// upstream is synthetic. No credentials, production config or network.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const driver = `
import fs from 'node:fs'
import net from 'node:net'
const socket = process.argv[2], mode = process.argv[5]
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function(...args) {
  if ((args[0]?.[0] ?? args[0])?.path !== socket) process.exit(91)
  return connect.apply(this,args)
}
await import('./diag/relay.mjs')
while (!fs.existsSync('ready')) await new Promise(r=>setTimeout(r,5))
const {viaRelay}=await import('./diag/transport.mjs')
const {clientOf}=await import('./lib/rpc.mjs')
const {CHAINS}=await import('./lib/config.mjs')
let calls=0
globalThis.fetch=async (url,opts)=>{
  if (opts.redirect !== 'error') return viaRelay(url,opts)
  const body=JSON.parse(opts.body), rows=[body].flat()
  fs.appendFileSync('sends',JSON.stringify(rows.map(x=>x.id))+'\\n')
  calls++
  if (mode==='transient' && calls===1) return new Response(null,{status:502})
  const out=rows.map(({id})=>({id,jsonrpc:'2.0',result:{number:'0x7',timestamp:'0x1',transactions:[]}}))
  if (calls===1) {
    if(mode==='wrong') out[0].id=123456
    if(mode==='missing') out.pop()
    if(mode==='duplicate') out[1].id=out[0].id
    if(mode==='reverse') out.reverse()
  }
  return Response.json(Array.isArray(body)?out:out[0])
}
const cl=clientOf(CHAINS.eth)
const q=[cl.getBlock({blockTag:'safe'})]
if (['duplicate','missing','reverse'].includes(mode)) q.push(cl.getBlock({blockNumber:7n}))
const result=await Promise.all(q)
fs.writeSync(1,result.every(h=>h.number===7n)?'SERVED':'FAILED')
process.exit(0)
`

test('viem over Unix: mismatched or incomplete identity is terminal, transport 502 can recover',t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'aero-relay-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  for(const d of ['lib','diag']) fs.cpSync(d,path.join(cwd,d),{recursive:true})
  fs.symlinkSync(path.resolve('node_modules'),path.join(cwd,'node_modules'),'dir')
  const socket=path.join(cwd,'rpc')
  const src=fs.readFileSync('diag/worker.mjs','utf8').split('async function run()')[0]
  assert.ok(src.includes("socketPath:'/relay/rpc'"))
  fs.writeFileSync(path.join(cwd,'diag/transport.mjs'),src.replace("'/relay/rpc'","process.argv[2]"))
  for(const mode of ['wrong','missing','duplicate','reverse','transient']){
    for(const name of ['rpc','ready','sends']) fs.rmSync(path.join(cwd,name),{force:true})
    const r=spawnSync(process.execPath,['--input-type=module','-',socket,'ready','read',mode],
      {cwd,input:driver,env:{TMPDIR:cwd},encoding:'utf8',timeout:12000})
    assert.equal(r.status,0,r.stderr||mode)
    assert.equal(r.stderr,'')
    const sends=fs.readFileSync(path.join(cwd,'sends'),'utf8').trim().split('\n').map(x=>JSON.parse(x))
    assert.deepEqual(sends[0],['wrong','transient'].includes(mode)?[0]:[0,1])
    assert.equal(r.stdout,['reverse','transient'].includes(mode)?'SERVED':'RELAY_DENIED',mode)
    assert.equal(sends.length,mode==='transient'?2:1,mode)
  }
})
