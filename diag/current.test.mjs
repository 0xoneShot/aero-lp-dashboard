import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { newJobKeys, decryptView } from '../lib/views.mjs'
import { emptyStore } from '../lib/requests.mjs'

const here = f => fileURLToPath(new URL('../' + f, import.meta.url))
const hook = `
import fs from 'node:fs'
import net from 'node:net'
import { counts } from "${here('scripts/check-current.mjs')}"
process.on("exit",()=>{if(process.argv[2]==="check-current")fs.writeSync(4,JSON.stringify(counts))})
net.Socket.prototype.connect = () => process.exit(92)
const chains = new Map([['https://mainnet.base.org',8453],['https://rpc.mevblocker.io',1],
  ['https://mainnet.optimism.io',10],['https://rpc.mainnet.arc.io',5042]])
const hex = n => '0x' + n.toString(16)
const start = Math.floor(Date.now()/1000)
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

test('isolated check does not publish or change either archive', async t => {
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
  const missing = file('prior/data/'+files.at(-1))
  const original = fs.readFileSync(missing)
  store.gen++
  save(); run('seal-requests')
  fs.renameSync(file('data'),file('detached'))
  function check(expected,extra={}) {
    const prior = ['cache.enc','requests.enc'].map(f=>fs.readFileSync(file(f)))
    const r=spawnSync(process.execPath,['--import',file('mock.mjs'),here('scripts/cache-crypt.mjs'),'check-current'],
      {cwd,env:{...env,...extra},encoding:'utf8',timeout:100000,stdio:['ignore','pipe','pipe','pipe','pipe']})
    assert.equal(r.stdout+r.stderr,'')
    assert.equal(r.output[3],expected)
    assert.equal(r.status,expected==='CHECKED'?0:1)
    assert.deepEqual(['cache.enc','requests.enc'].map(f=>fs.readFileSync(file(f))),prior)
    assert.ok(!fs.existsSync(file('data'))&&!fs.existsSync(file('public')))
    assert.ok(!fs.readdirSync(cwd).some(f=>f.startsWith('.snapshot-')))
    return JSON.parse(r.output[4])
  }
  function workflow(code) {
    const script=fs.readFileSync(here('diag/once.yml.in'),'utf8').split('        run: |\n').at(-1)
      .replace(/^          /gm,'').replace('node scripts/cache-crypt.mjs', 'node --import ./mock.mjs '+here('scripts/cache-crypt.mjs'))
      .replace('SECONDS+105','SECONDS+0')
    const r=spawnSync('bash',['-c',script],{cwd,env:{...env,PATH:process.env.PATH},encoding:'utf8',stdio:['ignore','pipe','pipe','ignore','pipe'],timeout:105000})
    assert.equal(r.stdout+r.stderr,'')
    assert.equal(r.status,code)
    assert.ok(!fs.existsSync(file('data'))&&!fs.existsSync(file('public')))
  }
  workflow(33)
  check('INVENTORY_MISMATCH')
  fs.renameSync(file('detached'),file('data'))
  store.gen--;save();seal()
  fs.renameSync(file('data'),file('detached'))
  fs.renameSync(missing,file('lost'))
  assert.deepEqual(check('VIEW_MISSING'),{expected:5,authenticated:4,missing:1,rejected:0})
  workflow(42)
  const bad=JSON.parse(original)
  bad.ct=(bad.ct[0]==='A'?'B':'A')+bad.ct.slice(1)
  fs.writeFileSync(missing,JSON.stringify(bad))
  workflow(44)
  assert.equal(check('VIEW_AUTH').rejected,1)
  fs.writeFileSync(missing,original)
  assert.ok(!fs.existsSync(file('calls')))
  check('SOURCE_HTTP',{FAIL:'1'})
  assert.equal(fs.readFileSync(file('calls'),'utf8'),'eth_chainId\n')
  workflow(0)
  assert.deepEqual(check('CHECKED'),{expected:5,authenticated:5,missing:0,rejected:0})
  assert.deepEqual(fs.readdirSync(file('prior/data')),files)
  assert.deepEqual(fs.readFileSync(missing),original)
})
