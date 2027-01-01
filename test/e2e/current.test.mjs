import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { newJobKeys, decryptView } from '../../lib/views.mjs'
import { emptyStore } from '../../lib/requests.mjs'

const here = f => fileURLToPath(new URL('../../' + f, import.meta.url))
const hook = `
import fs from 'node:fs'
import net from 'node:net'
net.Socket.prototype.connect = () => process.exit(92)
const chains = new Map([['https://mainnet.base.org',8453],['https://rpc.mevblocker.io',1],
  ['https://mainnet.optimism.io',10],['https://rpc.mainnet.arc.io',5042]])
const hex = n => '0x' + n.toString(16)
const start = Number(process.env.START) || Math.floor(Date.now()/1000)
if (process.env.SLOW) chains.set('https://eth.drpc.org',1)
globalThis.fetch = async (url, opts) => {
  if (opts.redirect !== 'error' || opts.credentials !== 'omit') process.exit(93)
  const base = 'https://0xoneshot.github.io/aero-lp-dashboard/data/'
  if (url.startsWith(base)) {
    const file = 'prior/data/' + url.slice(base.length)
    return { status: fs.existsSync(file) ? 200 : 404, url, bytes: () => fs.readFileSync(file) }
  }
  if (!chains.has(url)) process.exit(94)
  const q = JSON.parse(opts.body)
  fs.appendFileSync('calls',q.method+'\\n')
  if (process.env.SLOW && chains.get(url)===1) {
    fs.appendFileSync('attempts',JSON.stringify([url,q.method,q.params])+'\\n')
    if (url==='https://rpc.mevblocker.io' && q.method==='eth_getBalance') {
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(resolve,12000)
        opts.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(opts.signal.reason)})
      })
      process.exit(95)
    }
  }
  if (process.env.FAIL) return new Response(null,{status:429})
  const n = Number(q.params[0])
  const block = Number.isInteger(n) ? n : 1234567
  const result = {
    eth_chainId: hex(chains.get(url)),
    eth_getBlockByNumber: { number:hex(block), timestamp:hex(start+block-1234567), hash:'0x'+'c'.repeat(64), transactions:[] },
    eth_getBalance: '0xde0b6b3a7640000',
    eth_call: '0x' + '0'.repeat(64),
  }[q.method]
  return Response.json({id:q.id,jsonrpc:'2.0',result})
}
`

test('quick staging uses both sealed inventories, retains requested views and rejects omissions', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'views-test-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const file = f => path.join(cwd, f)
  for (const d of ['site','dashboard','node_modules']) fs.symlinkSync(here(d), file(d), 'dir')
  fs.mkdirSync(file('data/cache'), { recursive: true })
  fs.mkdirSync(file('out'))
  fs.writeFileSync(file('mock.mjs'), hook)
  const wallets = ['a','b'].map(key => ({ key, label:key, address:'0x'+key.repeat(40) }))
  const env = { AERO_CONFIG: JSON.stringify({ wallets, scanFromBlock:1, startDay:'2026-01-01' }), FULL:'false' }
  const store = { ...emptyStore(), gen:2, extras:[{key:'x12345678',address:'0x'+'d'.repeat(40),label:'D'}],
    groups:[{key:'g1',members:['b','x12345678']},{key:'g2',members:['b','a']}] }
  const save = () => fs.writeFileSync(file('data/cache/extras.json'), JSON.stringify(store))
  save()
  fs.writeFileSync(file('data/cache/secret.json'), JSON.stringify(await newJobKeys()))
  const summary = ['a','b','x12345678','total','g1','g2'].map(scope => ({scope,as_of:'2026-01-01T00:00:00Z'}))
  for (const name of ['summary','daily']) fs.writeFileSync(file('out/'+name+'.json'), JSON.stringify(summary))
  function run(cmd, expected = 0, extra = {}) {
    const script = cmd === 'build' ? [here('scripts/build-site.mjs')] : [here('scripts/cache-crypt.mjs'), cmd]
    const r = spawnSync(process.execPath, ['--import',file('mock.mjs'), ...script], {cwd,env:{...env,...extra},encoding:'utf8',timeout:60000})
    assert.equal(r.status, expected, r.stderr)
    if (cmd === 'current') assert.equal(r.stdout + r.stderr, '')
    if (expected) assert.ok(!fs.existsSync(file('public')))
  }
  const seal = () => { run('seal'); run('seal-requests'); run('open') }
  seal()
  run('build')
  fs.renameSync(file('public'),file('prior'))
  fs.renameSync(file('out'),file('not-an-input'))
  const files = fs.readdirSync(file('prior/data'))
  assert.equal(files.length, 5)
  store.groups.push({key:'g3',members:['a','unknown']})
  save(); run('current',1)
  seal(); run('current',1)
  store.groups.pop()
  save(); seal()
  const missing = file('prior/data/'+files.at(-1))
  fs.renameSync(missing, file('missing'))
  run('current',1)
  fs.renameSync(file('missing'),missing)
  const original = fs.readFileSync(missing)
  const bad = JSON.parse(original)
  bad.iv += '!'
  fs.writeFileSync(missing, JSON.stringify(bad))
  run('current',1)
  fs.writeFileSync(missing,original)
  assert.ok(!fs.existsSync(file('calls')))
  run('current',1,{FAIL:'1'})
  assert.equal(fs.readFileSync(file('calls'),'utf8'),'eth_chainId\n')
  const preserved = () => ['cache.enc','requests.enc','data/cache/extras.json','data/cache/secret.json'].map(f=>fs.readFileSync(file(f)))
  const prior = preserved()
  env.START=String(Math.floor(Date.now()/1000))
  run('current')
  assert.deepEqual(preserved(),prior)
  assert.deepEqual(fs.readdirSync(file('public/data')), files)
  let currentCount = 0
  for (const f of files) {
    const {snapshot,...legacy} = JSON.parse(fs.readFileSync(file('public/data/'+f)))
    assert.equal(JSON.stringify(legacy),fs.readFileSync(file('prior/data/'+f),'utf8'))
    if (snapshot) currentCount++
  }
  assert.equal(currentCount,5)
  const {deriveView}=await import('../../lib/views.mjs')
  const set=wallets.map(w=>w.address)
  const {name}=await deriveView(set)
  const {snapshot}=JSON.parse(fs.readFileSync(file('public/data/'+name+'.json')))
  const {current}=await decryptView(set,JSON.stringify(snapshot))
  assert.deepEqual(current.map(r=>r.chain),['base','eth','op','arc'])
  assert.ok(current.every(r=>r.portfolios.length===2))
  const extra=store.extras[0]
  for (const members of [[extra],[wallets[1],extra]]) {
    const addresses=members.map(w=>w.address)
    const n=(await deriveView(addresses)).name
    const entry=JSON.parse(fs.readFileSync(file('public/data/'+n+'.json')))
    const view=await decryptView(addresses,JSON.stringify(entry.snapshot))
    assert.deepEqual(view.current.map(r=>r.chain),['base','eth','op','arc'])
    for (const r of view.current) assert.deepEqual(r.portfolios.map(p=>p.scope), members.map(w=>w.key))
  }
  assert.equal(fs.readFileSync(file('calls'),'utf8').split('eth_getBalance').length-1,12)
  fs.renameSync(file('public'),file('fast'))
  run('current',0,{SLOW:'1'})
  const attempts = fs.readFileSync(file('attempts'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const i = attempts.findIndex(x=>x[1]==='eth_getBalance')
  assert.ok(i>0 && attempts[i][0]==='https://rpc.mevblocker.io')
  assert.ok(attempts.slice(i+1).every(x=>x[0]==='https://eth.drpc.org'))
  assert.equal(attempts[i+1][1],'eth_chainId')
  assert.ok(attempts.slice(i+2).some(x=>x[1]==='eth_getBlockByNumber' && x[2][0]===attempts[i][2][1]))
  for (const f of files) {
    const {snapshot,...legacy}=JSON.parse(fs.readFileSync(file('public/data/'+f)))
    assert.equal(JSON.stringify(legacy),fs.readFileSync(file('prior/data/'+f),'utf8'))
    if(f===name+'.json')assert.deepEqual((await decryptView(set,JSON.stringify(snapshot))).current,current)
  }
  const calls = fs.readFileSync(file('calls'))
  fs.renameSync(file('prior'),file('legacy'))
  fs.renameSync(file('public'),file('prior'))
  const group = 'data/'+name+'.json'
  const valid = JSON.parse(fs.readFileSync(file('prior/'+group)))
  fs.copyFileSync(file('legacy/'+group),file('prior/'+group))
  run('current',1)
  valid.snapshot.ct += ' '
  fs.writeFileSync(file('prior/'+group),JSON.stringify(valid))
  run('current',1)
  assert.deepEqual(fs.readFileSync(file('calls')),calls)
  assert.deepEqual(preserved(),prior)
})
