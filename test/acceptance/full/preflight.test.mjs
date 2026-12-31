// Only synthetic inputs. Run from a checkout with the existing locked dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { config } from '../replay.mjs'
import { encode, decode, sourceBudget } from './wire.mjs'
import { coverage, audit } from './audit.mjs'
import { verifyPage } from './page.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const dir = 'test/acceptance/full/'
const reports = ['attribution', 'daily', 'events', 'flows', 'holdings', 'positions', 'summary']
function workspace(t, scenario) {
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

function source(t, scenario) {
  const { run, read } = workspace(t, scenario)
  run('node ' + dir + 'source.mjs', { SEED: '1' })
  const evidence = decode(read('source.json'))
  coverage(evidence)
  run('node scripts/cache-crypt.mjs seal')
  return { initial: read('cache.enc'), evidence }
}

function processPass(w, phase, play, fixture, full) {
  const { run, read, tree } = w
  const fresh = phase === 'fresh'
  const env = { PHASE: phase, ...(play ? { PLAY: '1' } : {}), ...(fresh ? { AERO_FRESH: '1' } : {}) }
  const keep = tree('data/cache')
  const r = run('npm run update', env)
  assert.equal(r.stderr, '')
  assert.match(r.stdout, fresh ? /the fresh pass went through/ : /wrote out\/ as of/)
  if (fresh) assert.deepEqual(tree('data/cache'), keep)
  const out = tree('out')
  assert.deepEqual(Object.keys(out).sort(), reports.map(x => x + '.json'))
  const data = Object.fromEntries(reports.map(x => [x, JSON.parse(out[x + '.json'])]))
  const reads = read(phase + '-update.mjs.jsonl').toString().trim().split('\n').map(decode)
  const evidenceReads = fresh ? [...read('safe-update.mjs.jsonl').toString().trim().split('\n').map(decode), ...reads] : reads
  audit(fixture.evidence, phase, data, evidenceReads)
  const args = full ? 'npm test' : 'node --test test/invariants.test.mjs test/curve.test.mjs'
  const check = run(args, { PHASE: phase + '-test', ...(play ? { PLAY: '1' } : {}) })
  assert.match(check.stdout, /the scan ends on the archive balance/)
  assert.match(check.stdout, /the published ETH curve gives the same value/)
  if (!fresh) run('node scripts/cache-crypt.mjs seal')
  return { data, reads: evidenceReads, out }
}

function steps(t, scenario, fixture, full, record) {
  const w = workspace(t, scenario), { f, run, read } = w
  coverage(fixture.evidence)
  fs.writeFileSync(f('cache.enc'), fixture.initial)
  run('node scripts/cache-crypt.mjs open')
  if (record) for (const [name, bytes] of Object.entries(record.files)) fs.writeFileSync(f(name), bytes)
  if (!record) fs.writeFileSync(f('charged'), '1'.repeat(fixture.evidence.calls))
  const phases = {}
  for (const phase of ['safe', 'fresh']) {
    phases[phase] = processPass(w, phase, !!record, fixture, full)
    if (record) assert.deepEqual(phases[phase].out, record.phases[phase].out)
  }
  const files = {}
  let calls = 0
  for (const name of fs.readdirSync(f('.')).filter(x => x.endsWith('.jsonl'))) {
    files[name] = read(name)
    const n = files[name].toString().trim().split('\n').length
    calls += n
    if (record) assert.equal(read(name.replace('.jsonl', '.used')).length, n, 'unused responses')
  }
  calls += fixture.evidence.calls
  assert.ok(calls > 0 && calls <= 24000)
  if (!record) assert.equal(read('charged').length, calls)
  assert.ok(!fs.existsSync(f('blocked')))
  run('npm run build:site')
  return { files, phases, w, calls }
}

// Simulate a job-local sealed bundle. Separate disposable root, never the
// application's cache. No export path or mechanism to supply outside inputs.
function roundTrip(t, scenario, fixture, record, negative) {
  const { f, run, read } = workspace(t, scenario)
  const bundle = {
    scenario, evidence: fixture.evidence, seed: fixture.initial.toString('base64'),
    files: Object.fromEntries(Object.entries(record.files).map(([k, v]) => [k, v.toString('utf8')])),
  }
  const file = f('data/cache/bundle.json')
  fs.mkdirSync(f('data/cache'), { recursive: true })
  fs.writeFileSync(file, encode(bundle), { mode: 0o600 })
  run('node scripts/cache-crypt.mjs seal')
  fs.unlinkSync(file)
  const encrypted = read('cache.enc')
  if (negative) {
    const damaged = Buffer.from(encrypted)
    damaged[damaged.length - 1] ^= 1
    fs.writeFileSync(f('cache.enc'), damaged)
    const failed = run('node scripts/cache-crypt.mjs open', {}, true)
    assert.equal(failed.status, 1)
    assert.ok(!fs.existsSync(file))
    fs.writeFileSync(f('cache.enc'), encrypted)
  }
  run('node scripts/cache-crypt.mjs open')
  const saved = decode(read('data/cache/bundle.json'))
  assert.deepEqual(saved, bundle)
  return [{ initial: Buffer.from(saved.seed, 'base64'), evidence: saved.evidence },
    { files: saved.files, phases: record.phases }]
}

function counterexamples(w, source, pass) {
  const { f, tree, run, read } = w
  const { data, reads } = pass
  for (const [code, mutate] of [
    ['TOKEN_BALANCE', (_, rows) => { rows.find(r => r.key[2][0]?.functionName === 'balanceOf' &&
      r.key[2][0].address === source.USDC && r.key[2][0].args[0] === config.wallets[0].address &&
      Number(r.key[2][0].blockNumber) === source.cuts.fresh).value++ }],
    ['RECEIPT', (_, rows) => { rows.find(r => r.key[1] === 'getTransactionReceipt').value.logs.pop() }],
    ['RECEIPT', (_, rows) => { rows.find(r => r.key[1] === 'getTransactionReceipt').value.transactionIndex++ }],
    ['RECEIPT', (_, rows) => { rows.find(r => r.key[1] === 'getTransactionReceipt').value.logs[0].blockHash = '0x00' }],
    ['PHASE_MISSING', (_, rows) => {
      for(const r of rows) if(r.phase==='fresh' && r.key[1]==='eth_getLogs' && r.key[2][0].address===source.npm) r.phase='safe'
    }],
    ['SCOPE_TOTALS', d => { d.daily.find(r=>r.scope==='b').invested_usd+=999 }],
    ['SCOPE_TOTALS', d => { d.summary.find(r=>r.scope==='b').invested_usd+=999 }],
    ['GAUGE', (_, rows) => { rows.find(r => r.key[2][0]?.functionName === 'earned' &&
      Number(r.key[2][0].blockNumber) === source.cuts.fresh).value++ }],
    ['POSITION', d => { d.positions[0].fees_usd = 2 }],
    ['ATTRIBUTION', d => { d.attribution[2].usd++ }],
    ['EVENTS', d => { d.events.push({ scope: 'a', kind: '资金转入', usd: 2 }) }],
    ['NET_FLOWS', d => { d.flows.find(x => x.kind === 'transfer').usd-- }],
    ['REPORT_TOTALS', d => { for (const r of d.summary.filter(x => x.scope !== 'b')) { r.invested_usd -= 200; r.pnl_usd += 200 } }],
  ]) {
    const changed = structuredClone(data), rows = structuredClone(reads)
    mutate(changed, rows)
    assert.throws(() => audit(source, 'fresh', changed, rows), { message: code })
  }
  // Capture every rejected gateway response before the accounting catch.
  assert.deepEqual(reads.filter(r => r.value?.status === 502).map(r => r.key[1]), Array(4).fill('eth_getLogs'))
  const old = tree('out'), before = tree('data/cache'), previous = tree('public/data')
  const tape = 'fresh-update.mjs.jsonl'
  const incomplete = read(tape).toString().trim().split('\n').filter(line => decode(line).key[1] !== 'getTransactionReceipt')
  fs.writeFileSync(f(tape), incomplete.join('\n') + '\n')
  const fail = run('npm run update', { PLAY: '1', PHASE: 'fresh', AERO_FRESH: '1' }, true)
  assert.equal(read('blocked').toString(), 'UNRECORDED')
  assert.match(fail.stdout, /nothing of it is published/)
  assert.equal(fail.stderr, '')
  assert.deepEqual(tree('out'), old)
  assert.deepEqual(tree('data/cache'), before)
  assert.deepEqual(tree('public/data'), previous)
}

for (const scenario of ['range-limit', 'direct-collect-route-batch-refund-index-recovered', 'direct-collect-split', 'bridge-settled']) {
  test(scenario, async t => {
    const fixture = source(t, scenario)
    const full = scenario.endsWith('recovered') || scenario==='range-limit'
    const recording = steps(t, scenario, fixture, full)
    const [input, replay] = roundTrip(t, scenario, fixture, recording, full)
    const playback = steps(t, scenario, input, full, replay)
    if (scenario.endsWith('recovered')) counterexamples(playback.w, input.evidence, playback.phases.fresh)
    if (scenario === 'bridge-settled') {
      const { data, reads } = playback.phases.safe
      const wrong = structuredClone(data)
      wrong.holdings.find(x => x.place === '挂单或跨链途中').place = '钱包'
      assert.throws(() => audit(input.evidence, 'safe', wrong, reads), /HOLDINGS/)
    }
    await verifyPage(playback.w, playback.phases.fresh.data)
    t.diagnostic('synthetic logical calls ' + playback.calls)
  })
}

test('source must be complete before the first update, including quiet pages', t => {
  const { evidence } = source(t, 'direct-collect-route-batch-refund')
  for (const [code, breakIt] of [
    ['SOURCE_BUDGET', s => { s.calls = 257 }],
    ['CUTOFF', s => { s.cuts.fresh-- }],
    ['HEADER', s => { s.headers[s.cuts.safe].timestamp++ }],
    ['SOURCE_RECEIPT', s => { s.receipts[0].transactionIndex = 9 }],
    ['SOURCE_LOG', s => { s.receipts[0].logs[0].blockHash = '0x00' }],
    ['PAGE_GAP', s => { s.pages.splice(1, 1); s.calls-- }],
    ['PAGE_OVERLAP', s => { s.pages.push(s.pages[0]); s.calls++ }],
    ['PAGE_LIMIT', s => { s.pages[0].rows = Array(1000).fill(s.pages[0].rows[0]) }],
    ['PAGE_FORK', s => { s.pages[0].rows[0].removed = true }],
    ['INDEX_RECEIPT', s => { s.pages[0].rows.pop() }],
    ['INDEX_DUPLICATE', s => { s.pages[0].rows.push(s.pages[0].rows[0]) }],
    ['NFT_INVENTORY', s => { s.receipts[1].logs.find(l => l.address === s.npm && l.topics[0] === s.transfer).topics[3] = '0x02' }],
  ]) {
    const s = structuredClone(evidence)
    breakIt(s)
    assert.throws(() => coverage(s), { message: code })
  }
  // Second synthetic ID, same manager and block. Each needs its own two
  // filters, even for the quiet tail following the final observed operation.
  const pair = structuredClone(evidence)
  const first = pair.pages[0].topics[3], second = first.slice(0, -1) + '2'
  const other = structuredClone(pair.pages)
  const rekey = l => {
    l.topics[l.topics.length - 1] = second
    l.logIndex = Number(l.logIndex) + 200
  }
  for (const p of other) {
    p.topics[p.topics.length - 1] = second
    for (const l of p.rows) rekey(l)
  }
  for (const r of pair.receipts) for (const l of [...r.logs]) {
    if (l.address !== pair.npm || l.topics.at(-1) !== first) continue
    const extra = structuredClone(l)
    rekey(extra)
    r.logs.push(extra)
  }
  pair.pages.push(...other)
  pair.calls += other.length
  coverage(pair, [first, second])
  pair.pages.pop()
  pair.calls--
  assert.throws(() => coverage(pair, [first, second]), /PAGE_GAP/)
  let time = 0
  const tick = sourceBudget(() => time)
  tick()
  time = 45000
  assert.throws(tick, /SOURCE_TIME/)
  const calls = sourceBudget(() => 0)
  for (let i = 0; i < 256; i++) calls()
  assert.throws(calls, /SOURCE_CALLS/)
})

// Mutate only temporary copies, then use the actual source and update
// commands. A successful child exit alone cannot satisfy acceptance.
test('reverted destination receipt is rejected before update', t => {
  const w = workspace(t,'bridge-settled')
  const f = w.f(dir+'source.mjs')
  fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace("const ids =", "op[0].status='reverted'; const ids ="))
  w.run('node '+dir+'source.mjs',{SEED:'1'})
  assert.throws(()=>coverage(decode(w.read('source.json'))), /SOURCE_RECEIPT/)
  assert.ok(!fs.existsSync(w.f('out')))
})

for (const [path, from, to, code] of [
  ['lib/collect.mjs', '    await verify({ receipt, npm, tokenId, owner: owner.address, event: e, pair, route,',
    '    if (false) await verify({ receipt, npm, tokenId, owner: owner.address, event: e, pair, route,', 'PHASE_MISSING'],
  ['src/run.mjs', "writeJson(path.join(OUT, 'daily.json'), daily)",
    "daily.find(r=>r.scope==='b').invested_usd+=999; writeJson(path.join(OUT, 'daily.json'), daily)", 'SCOPE_TOTALS'],
]) test('reject actual update mutation '+code, t => {
  const scenario='direct-collect-split', fixture=source(t,scenario), w=workspace(t,scenario)
  fs.writeFileSync(w.f('cache.enc'),fixture.initial)
  w.run('node scripts/cache-crypt.mjs open')
  const target=w.f(path), text=fs.readFileSync(target,'utf8')
  assert.equal(text.split(from).length,2)
  fs.writeFileSync(target,text.replace(from,to))
  assert.throws(()=>processPass(w,'safe',false,fixture,false),{message:code})
})

test('grouped source rejects partial membership, conflicting receipts and manufactured quiet coverage', t=>{
  const {evidence}=source(t,'range-limit')
  for(const mutate of [
    s=>{s.pages.find(p=>Array.isArray(p.f.topics.at(-1))).f.topics.at(-1).pop()},
    s=>{const ids=s.pages.find(p=>p.f.topics.at(-1).length===4).f.topics.at(-1); ids[1]=ids[0]},
    s=>{s.pages.find(p=>p.result.length>0).result.pop()},
    s=>{s.pages.find(p=>p.result.length>0).result[0].transactionIndex='0x2'},
    s=>{const p=s.pages.find(p=>!p.result.length); p.f.toBlock= p.f.fromBlock},
    s=>{Object.values(s.raw)[0].logs[0].data='0x00'},
    s=>{Object.values(s.raw)[1].logs.pop()},
    s=>{Object.values(s.raw)[2].transactionIndex=1},
    s=>{Object.values(s.raw)[3].status='reverted'},
    s=>{Object.values(s.raw)[4].logs[0].blockHash='0x00'},
    s=>{Object.values(s.raw)[5].logs.push(Object.values(s.raw)[5].logs.at(-1))},
    s=>{s.headers[56015027].transactions=[]},
  ]) {
    const changed=structuredClone(evidence)
    mutate(changed)
    assert.throws(()=>coverage(changed))
  }
})

// Verify the fixture-independent guard used by the isolated coordinator too.
// Only the temporary run copy gets a hook. Every mutation must first reach
// the unmodified successful comparison, then fail specifically in checkBooks.
for(const scenario of ['range-limit','direct-collect-route-batch-refund-index-recovered','direct-collect-split','bridge-settled','reward']) {
  test('private accounting guard '+scenario,t=>{
    const w=workspace(t,scenario), base=workspace(t,scenario)
    const initial=scenario==='reward'?null:source(t,scenario).initial
    for(const copy of [w,base]) {
      if(!initial) copy.run('node test/acceptance/chain.mjs',{SEED:'1'})
      else {
        fs.writeFileSync(copy.f('cache.enc'),initial)
        copy.run('node scripts/cache-crypt.mjs open')
      }
    }
    const hook=fs.readFileSync(w.f('diag/prepare.mjs'),'utf8').match(/checkBooks\(\{ [^\n]+? \}\)/)[0]
    fs.appendFileSync(w.f('src/run.mjs'),`
import { checkBooks } from '../diag/books.mjs'
import { strict as guardAssert } from 'node:assert'
const validateBooks=()=>${hook}
validateBooks()
const negative=(name,mutate)=>{
  const file=OUT+'/'+name+'.json', initial=fs.readFileSync(file), table=JSON.parse(initial)
  mutate(table)
  fs.writeFileSync(file,JSON.stringify(table))
  guardAssert.throws(validateBooks,/BOOKS/)
  fs.writeFileSync(file,initial)
}
negative('daily',rows=>{rows.find(x=>x.scope==='b').invested_usd+=999})
negative('summary',rows=>{rows[0].fees_usd++})
for(const field of ['gas_usd','gas_eth','aero_claimed','aero_pending','aero_drift_usd'])
  negative('summary',rows=>{rows.find(r=>r.scope==='total')[field]+=999})
for(const scope of ['total','a','b']) for(const step of ['market','rewards','fees','aero_drift','gas','residual'])
  negative('attribution',rows=>{rows.find(r=>r.scope===scope && r.step===step).usd+=999})
negative('attribution',rows=>rows.splice(2,0,rows[2]))
for(const kind of ['收取手续费','取回本金','开仓','撤出流动性','领取奖励']) if(events.some(x=>x.kind===kind)) {
  negative('events',rows=>rows.push(rows.find(x=>x.kind===kind)))
  negative('events',rows=>{rows.find(x=>x.kind===kind).usd+=1})
  negative('events',rows=>{rows.find(x=>x.kind===kind).detail+='1'})
}
if(process.env.SCENARIO==='reward') {
  const claimed=walletData.a.rewards
  guardAssert.equal(claimed.length,1)
  guardAssert.equal(claimed[0].amount,5n*10n**18n)
  claimed.push({...claimed[0]})
  guardAssert.throws(validateBooks,/BOOKS/)
  claimed.pop()
  claimed[0].amount++
  guardAssert.throws(validateBooks,/BOOKS/)
  claimed[0].amount--
}
if(walletData.a.fees.length) {
  const list=walletData.a.fees, old=list[0]
  list.push({...old})
  guardAssert.throws(validateBooks,/BOOKS/)
  list.pop()
  for(const field of ['hash','tokenId','chain','token1','pool','amount1']) {
    list[0]={...old,[field]:field==='amount1'?old.amount1+1n:'wrong'}
    guardAssert.throws(validateBooks,/BOOKS/)
    list[0]=old
  }
  if(list.length>1) {
    const other=list[1]
    list[1]={...old}
    guardAssert.throws(validateBooks,/BOOKS/)
    list[1]=other
  }
}
validateBooks()
negative('daily',rows=>{rows[0].earn_aero_usd++})
negative('flows',rows=>{rows.pop()})
if(positions.length) {
  for(const k of ['fees_usd','amount0','amount1','pending_aero']) negative('positions',rows=>{rows[0][k]++})
  negative('positions',rows=>{rows[0].symbol1='wrong'})
}
fs.writeFileSync('checked-'+process.env.PHASE,'OK')
`)
    for(const phase of ['safe','fresh']) {
      const options={PHASE:phase,...(phase==='fresh'?{AERO_FRESH:'1'}:{})}
      base.run('npm run update',options)
      const r=w.run('npm run update',{...options,TEST_SEGMENTS:'1'})
      assert.equal(r.stderr,'')
      assert.deepEqual(Object.keys(w.tree('out')).sort(),reports.map(k=>k+'.json'))
      assert.deepEqual(w.tree('out'),base.tree('out'))
      assert.equal(w.read('checked-'+phase).toString(),'OK')
    }
  })
}

test('rejected fee, attribution and gas writes preserve all seven hourly files and encrypted views',t=>{
  const scenario='range-limit',fixture=source(t,scenario),w=workspace(t,scenario)
  fs.writeFileSync(w.f('cache.enc'),fixture.initial)
  w.run('node scripts/cache-crypt.mjs open')
  const hook=fs.readFileSync(w.f('diag/prepare.mjs'),'utf8').match(/checkBooks\(\{ [^\n]+? \}\)/)[0]
  const file=w.f('src/run.mjs')
  const sourceText=fs.readFileSync(file,'utf8')+`
import {checkBooks} from '../diag/books.mjs'
try { ${hook} } catch {fs.writeFileSync('rejected','BOOKS_FAILED'); throw Error('invalid')}
`
  fs.writeFileSync(file,sourceText)
  w.run('npm run update',{PHASE:'safe'})
  w.run('npm run build:site')
  const old=w.tree('out'),views=w.tree('public/data'),cache=w.tree('data/cache')
  assert.deepEqual(Object.keys(old).sort(),reports.map(k=>k+'.json'))
  for(const [location,mutation] of [
    ['// Cumulative figures','walletData.a.fees.push({...walletData.a.fees[0]})'],
    ["writeJson(path.join(OUT, 'attribution.json')","attribution.find(x=>x.scope==='total' && x.step==='fees').usd+=999"],
    ["writeJson(path.join(OUT, 'summary.json')","summary.find(x=>x.scope==='total').gas_usd+=999"],
  ]){
    assert.equal(sourceText.split(location).length,2)
    fs.writeFileSync(file,sourceText.replace(location,mutation+'\n'+location))
    w.run('npm run update',{PHASE:'fresh',AERO_FRESH:'1'},true)
    assert.equal(w.read('rejected').toString(),'BOOKS_FAILED')
    fs.unlinkSync(w.f('rejected'))
    assert.deepEqual(w.tree('out'),old)
    assert.deepEqual(w.tree('public/data'),views)
    assert.deepEqual(w.tree('data/cache'),cache)
  }
})

test('segmented evidence exceeds one slice, preserves both seven-file outputs and replays offline', async t => {
  const scenario='range-segments', fixture=source(t,scenario)
  const ref=workspace(t,scenario)
  fs.writeFileSync(ref.f('cache.enc'),fixture.initial)
  ref.run('node scripts/cache-crypt.mjs open')
  const history=ref.f('lib/collect-history.mjs')
  const original=fs.readFileSync(history,'utf8')
  const failed=ref.run('npm run update',{PHASE:'safe',REFERENCE:'1'},true)
  assert.match(failed.stdout+failed.stderr,/HISTORY/)
  // Unrestricted, disposable synthetic reference only. Keep all evidence checks.
  fs.writeFileSync(history,original.replace('let left = 256','let left = Infinity'))
  const recording=steps(t,scenario,fixture,false)
  const playback=steps(t,scenario,fixture,false,recording)
  for(const phase of ['safe','fresh']){
    ref.run('npm run update',{PHASE:phase,REFERENCE:'1',...(phase==='fresh'?{AERO_FRESH:'1'}:{})})
    for(const copy of [recording,playback]){
      assert.deepEqual(copy.phases[phase].out,ref.tree('out'))
      assert.equal(copy.w.read(phase+'.slices').length,2)
      assert.ok(!fs.readdirSync(copy.w.f('.')).some(n=>n.startsWith('proof-')))
    }
    const pages=JSON.parse(recording.w.read(phase+'-pages.json')).filter(p=>!p[4])
    // Each ID also needs three distinct owner/positions pairs and a closing simulation.
    assert.ok(pages.length+17*7>256)
    t.diagnostic(phase+' '+pages.length+' successful pages, 17 independent positions')
  }
  await verifyPage(playback.w,playback.phases.fresh.data)
  const w=recording.w, old=w.tree('out'), views=w.tree('public/data'), prior=w.tree('data/cache')
  for(const [phase,fault] of [['safe','missing'],['fresh','tamper']]) {
    const fresh=phase==='fresh'
    const failed=w.run('npm run update',{PHASE:phase,SEGMENT_FAULT:fault,...(fresh?{AERO_FRESH:'1'}:{})},true)
    assert.match(failed.stdout+failed.stderr,fresh?/nothing of it is published/:/HISTORY/)
    assert.ok(w.read('fault-injected').length)
    fs.unlinkSync(w.f('fault-injected'))
    assert.deepEqual(w.tree('out'),old)
    assert.deepEqual(w.tree('public/data'),views)
    for(const [n,v] of Object.entries(prior)) if(/^(scan.*|snapshots)\.json$/.test(n))
      assert.deepEqual(w.read('data/cache/'+n),v)
    assert.ok(!fs.readdirSync(w.f('.')).some(n=>n.startsWith('proof-')))
  }
})

// Replace only the caller in a disposable checkout. The same collector
// must accept an explicit pause even when a retryable index refusal has
// already occurred. A restart cannot ask the provider for that prefix.
test('resume an interrupted 17-NFT update at a committed boundary',t=>{
  const scenario='range-segments', fixture=source(t,scenario)
  const w=workspace(t,scenario)
  fs.writeFileSync(w.f('cache.enc'),fixture.initial)
  w.run('node scripts/cache-crypt.mjs open')
  const file=w.f('src/run.mjs')
  const sourceText=fs.readFileSync(file,'utf8')
  const entry='await settle(collections, { heads, cutoff, fresh: FRESH })'
  assert.equal(sourceText.split(entry).length,2)
  fs.writeFileSync(file,sourceText.replace(entry, `
import { historyJob } from '../lib/history-segments.mjs'
const ctx={heads,cutoff,fresh:FRESH}
let chunks=0
const owner=historyJob({parent:process.cwd(),checkpoint:()=>++chunks!==1})
try {
  if(await owner.run(collections,ctx)!==false) throw Error('expected a pause')
  const old=JSON.parse(fs.readFileSync('safe-pages.json'))
  if(!old.some(p=>p[4]) || old.length===0) throw Error('missing prefix')
  if(!await owner.run(collections,ctx)) throw Error('incomplete')
  fs.writeFileSync('resumed','yes')
} finally { owner.close() }
`))
  const pass=processPass(w,'safe',false,fixture,false)
  assert.equal(w.read('resumed').toString(),'yes')
  const pages=JSON.parse(w.read('safe-pages.json'))
  assert.equal(pages.filter(p=>!p[4]).length,150)
  assert.equal(new Set(pages.filter(p=>!p[4]).map(p=>JSON.stringify(p))).size,150)
  assert.equal(pass.data.summary.find(x=>x.scope==='total').pnl_usd,119)
  assert.ok(!fs.readdirSync(w.f('.')).some(n=>n.startsWith('proof-')))
})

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
function runner(t,initial,id,prev=id-1,stop=false,actual={}) {
  const w=workspace(t,normal)
  if(initial) fs.writeFileSync(w.f('cache.enc'),initial)
  fs.appendFileSync(w.f(dir+'transport.mjs'),`
if (script==='cache-crypt.mjs') globalThis.fetch=async(url,opts)=>{
  fs.appendFileSync('metadata-reads','1')
  if(url!=='https://api.github.com/repos/example/synthetic/actions/workflows/refresh.yml/runs?branch=main&per_page=100' ||
     opts.headers.authorization!=='Bearer synthetic' || opts.redirect!=='error') process.exit(92)
  return Response.json({workflow_runs:[${id},${id-1}].map((id,i)=>({
    id, run_number:id, run_attempt:1, display_title:'Refresh and publish',head_branch:'main',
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
