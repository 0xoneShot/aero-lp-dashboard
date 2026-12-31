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
