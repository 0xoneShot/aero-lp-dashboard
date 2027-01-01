// Optional Playwright driver. Uses a new browser profile and only the locally built site.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { a, b, replay } from './replay.mjs'
import { deriveView } from '../../lib/views.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const eth3600 = '0x' + ((2n ** 96n) * 60n / 1000000n).toString(16).padStart(64, '0') + '0'.repeat(64)

async function serve(t, dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' }
  const files = new Map()
  for (const name of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, name)
    if (fs.statSync(file).isFile()) files.set('/' + name, file)
  }
  const server = http.createServer((req, res) => {
    const file = files.get(req.url === '/' ? '/index.html' : req.url)
    if (!file) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.end(fs.readFileSync(file))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

async function localPage(t) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Asia/Shanghai', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(5000)
  return page
}

for (const [good, fault, owner, receiver, total = '现值 $3,507，投入 $3,500', profit = '+$6.99', earn = '$7.00'] of [
  ['route-batch-refund-index-recovered', 'route-batch-refund-index-gap', '现值 $1,198，投入 $1,193', '现值 $2,500，投入 $2,500',
    '现值 $3,698，投入 $3,693', '+$4.99', '$5.00'],
  ['route-batch-refund', 'route-batch-refund-pool-gap', '现值 $1,198，投入 $1,193', '现值 $2,500，投入 $2,500',
    '现值 $3,698，投入 $3,693', '+$4.99', '$5.00'],
  ['route-batch', 'route-batch-stake', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['route-batch', 'route-mixed-unknown', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['route-batch', 'route-batch-sweep', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['route-batch-fees', 'route-cross-marker', '现值 $1,007，投入 $1,000', '现值 $2,500，投入 $2,500'],
  ['route-self', 'route-extra', '现值 $1,007，投入 $1,000', '现值 $2,500，投入 $2,500'],
  ['route-split', 'route-fork', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['fees', 'wrong-owner', '现值 $1,000，投入 $993', '现值 $2,507，投入 $2,507'],
  ['split', 'missed-decrease', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['split', 'truncated', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
  ['partial', 'short', '现值 $1,000，投入 $993', '现值 $2,507，投入 $2,507'],
  ['split', 'conflict', '现值 $900，投入 $893', '现值 $2,607，投入 $2,607'],
]) {
  test('direct collect ' + good + ': after rejecting ' + fault + ' show the previous encrypted reports', { timeout: 60_000 }, async (t) => {
    const run = replay(t, 'direct-collect-' + good)
    run.rejectNext('direct-collect-' + fault, { hourly: true, reason: ['truncated', 'route-batch-refund-pool-gap', 'route-extra', 'route-batch-sweep', 'route-cross-marker', 'route-mixed-unknown', 'route-batch-stake'].includes(fault) ? /unverified direct collect/ : /unverified position history/ })
    const origin = await serve(t, run.build())
    const page = await localPage(t)
    await page.context().route('**/*', (route) => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ json: [] }))
    await page.clock.setFixedTime(new Date('2027-01-02T04:01:00Z'))
    await page.goto(origin)
    await page.locator('#gate-input').fill([a, b].join('\n'))
    await page.locator('#gate-go').click()
    for (const [scope, figures, pnl] of [
      [null, total, profit], ['Alpha', owner, profit], ['Beta', receiver, '$0.00'],
    ]) {
      if (scope) await page.locator('.lp-scope button').filter({ hasText: scope }).click()
      await page.locator('#k-invested').filter({ hasText: figures }).waitFor()
      assert.equal(await page.locator('#k-invested').innerText(), figures)
      assert.equal(await page.locator('#k-pnl').innerText(), pnl)
      if (scope !== 'Beta') assert.equal(await page.locator('#k-earn').innerText(), earn)
    }
  })
}

test('decrypt, change scope, lose a view, switch wallets mid-refresh and age a live quote', { timeout: 60_000 }, async (t) => {
  // A credit 10 s beyond the displayed cutoff must not show as a $98 profit.
  const run = replay(t, 'late')
  assert.ok(run.hit('op-deposit'))
  // Drop a transfer, then mix payments in both directions into swaps.
  // Only the previous accepted output may reach the real encrypted site.
  run.rejectNext('omit-deposit')
  run.rejectNext('scan-in-out')
  run.rejectNext('scan-out-in', { hourly: true, reason: /ambiguous payment alongside swap/ })
  assert.ok(run.hit('fresh-receipt') && run.hit('safe-receipt'))
  const recovered = replay(t, 'recovered')
  assert.ok(recovered.hit('retried'))
  const restored = recovered.build()
  const linked = replay(t, 'direct-collect')
  linked.rejectNext('direct-collect-extra')
  const collected = linked.build()
  const dir = run.build()
  const origin = await serve(t, dir)
  const page = await localPage(t)
  const errors = []
  page.on('pageerror', () => errors.push('page error'))
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push('console error') })
  const single = origin + '/data/' + (await deriveView([a])).name + '.json'
  const other = fs.readFileSync(path.join(dir, 'data', (await deriveView([b])).name + '.json'))
  const first = run.json('out/summary.json')[0]
  const ref = first.eth_ref_pool
  const pools = new Set([ref, first.btc_ref_pool, ...first.curve.positions.map((p) => p.pool_address)])
  let mode = 'normal', live = false
  const delayed = Promise.withResolvers()
  await page.context().route('**/*', (route) => {
    const req = route.request(), url = req.url(), body = req.postData() ?? ''
    const request = (url + body + JSON.stringify(req.headers())).toLowerCase()
    if ([a, b].some((addr) => request.includes(addr.slice(2)))) errors.push('address in request')
    if (mode === 'collect' && url.startsWith(origin + '/data/')) {
      return route.fulfill({ path: path.join(collected, 'data', path.basename(url)) })
    }
    if (url === single) {
      if (mode === 'missing') return route.fulfill({ status: 404 })
      if (mode === 'recovered') return route.fulfill({ path: path.join(restored, 'data', path.basename(single)) })
      if (mode === 'swapped') return route.fulfill({ body: other, contentType: 'application/json' })
      if (mode === 'delay') { delayed.resolve(route); return }
    }
    if (new URL(url).origin === origin) return route.continue()
    // No outbound traffic. Quote only the public reference pool; return unusable prices elsewhere.
    let calls
    try { calls = JSON.parse(body) } catch {}
    const slot = (c) => c.method === 'eth_call' && pools.has(c.params?.[0]?.to) && c.params[0].data === '0x3850c7bd'
    if (!Array.isArray(calls) || !calls.every(slot)) {
      errors.push('unexpected external request')
      return route.abort()
    }
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: calls.map((c) => ({
      id: c.id, jsonrpc: '2.0', result: live && c.params[0].to === ref ? eth3600 : '0x' + '0'.repeat(128),
    })) })
  })
  const at = (selector) => page.locator(selector)
  const see = async (selector, text) => {
    await at(selector).filter({ hasText: text }).waitFor({ state: 'visible' })
    assert.equal(await at(selector).innerText(), text)
  }
  const enter = async (input) => {
    await at('#gate-input').fill(input)
    await at('#gate-go').click()
  }
  const refresh = async () => {
    await at('#lp-refresh').click()
    await at('#lp-refresh:enabled').waitFor()
  }
  await page.clock.setFixedTime(new Date('2027-01-02T04:01:00Z'))
  await page.goto(origin)
  await enter('0x' + 'e'.repeat(40))
  await at('#gate-msg').filter({ hasText: '还没有数据' }).waitFor()
  assert.equal(await at('#dash-root').isVisible(), false)
  mode = 'swapped'
  await enter(a)
  await see('#gate-msg', '数据加载失败，请稍后再试。')
  assert.equal(await at('#dash-root').isVisible(), false)

  mode = 'normal'
  await enter([b, a, b].join('\n'))
  await see('#k-invested', '现值 $3,507，投入 $3,500')
  await at('.lp-scope button').filter({ hasText: 'Alpha' }).click()
  await see('#k-invested', '现值 $1,007，投入 $1,000')
  await see('#k-pnl', '+$7.00')
  await see('#k-earn', '$7.00')
  await at('#lp-live').filter({ hasText: '实时价格暂时取不到' }).waitFor()
  await refresh()
  await see('#k-invested', '现值 $1,007，投入 $1,000')
  await at('#lp-live').filter({ hasText: '还没有新数据' }).waitFor()
  if (process.env.AERO_CAPTURE === '1') {
    fs.mkdirSync('scratch', { recursive: true })
    await at('#earn').screenshot({ path: 'scratch/synthetic-earn.png' })
  }

  await at('#site-switch').click()
  await enter(a)
  await see('#k-invested', '现值 $1,007，投入 $1,000')
  mode = 'missing'
  await refresh()
  await at('#site-req').filter({ hasText: '这次更新没有生成' }).waitFor()
  await see('#k-pnl', '+$7.00')
  mode = 'recovered'
  await refresh()
  await at('#site-req').waitFor({ state: 'hidden' })
  await see('#k-invested', '现值 $61,007，投入 $61,000')
  await see('#k-pnl', '+$7.00')

  // Release the older response only after a different wallet is visible.
  mode = 'delay'
  const pending = page.waitForRequest(single)
  await at('#lp-refresh').click()
  await pending
  const held = await delayed.promise
  await at('#site-switch').click()
  await enter(b)
  await see('#k-invested', '现值 $2,500，投入 $2,500')
  await held.continue()
  await at('#lp-refresh:enabled').waitFor()
  await see('#k-invested', '现值 $2,500，投入 $2,500')
  assert.deepEqual(await page.evaluate(() => window.dash.scopes().map((s) => s.key)), ['b'])

  live = true
  await refresh()
  await see('#k-pnl', '+$1,100')
  await page.clock.setFixedTime(new Date('2027-01-02T07:01:00Z'))
  await refresh()
  await at('#lp-asof.lp-neg').filter({ hasText: '3 小时没更新' }).waitFor()
  await see('#k-pnl', '$0.00')
  await see('#k-invested', '现值 $2,500，投入 $2,500')

  // The pool paid B directly. A subsequent ambiguous receipt must not replace
  // any of these figures in the encrypted site.
  live = false
  mode = 'collect'
  await at('#site-switch').click()
  await enter([a, b].join('\n'))
  await see('#k-invested', '现值 $3,507，投入 $3,500')
  await see('#k-pnl', '+$6.99')
  await at('.lp-scope button').filter({ hasText: 'Alpha' }).click()
  await see('#k-invested', '现值 $900，投入 $893')
  await see('#k-pnl', '+$6.99')
  await see('#k-earn', '$7.00')
  await at('.lp-scope button').filter({ hasText: 'Beta' }).click()
  await see('#k-invested', '现值 $2,607，投入 $2,607')
  await see('#k-pnl', '$0.00')
  assert.deepEqual(errors, [])
})

test('wallet edit returns to the dashboard without changing the selection', { timeout: 45_000 }, async (t) => {
  const dir = replay(t, 'late').build()
  // Show the add controls with a synthetic public-key placeholder. This test never submits a tracking request.
  const index = path.join(dir, 'index.html')
  const slot = 'name="aero-job-key" content=""'
  const html = fs.readFileSync(index, 'utf8')
  assert.ok(html.includes(slot))
  fs.writeFileSync(index, html.replace(slot, 'name="aero-job-key" content="' + 'A'.repeat(88) + '"'))
  const origin = await serve(t, dir)
  const page = await localPage(t)
  await page.clock.setFixedTime(new Date('2027-01-02T04:01:00Z'))
  const betaView = origin + '/data/' + (await deriveView([b])).name + '.json'
  let requests = 0, betaMode = 'normal'
  const held = Promise.withResolvers()
  await page.context().route('**/*', (route) => {
    const request = route.request()
    if (request.url() === origin + '/previous') return route.fulfill({ contentType: 'text/html', body: '<title>Previous page</title>' })
    if (['fetch', 'xhr'].includes(request.resourceType())) requests++
    if (request.url() === betaView && betaMode === 'error') return route.fulfill({ status: 500 })
    if (request.url() === betaView && betaMode === 'delay') { held.resolve(route); return }
    return new URL(request.url()).origin === origin ? route.continue() : route.fulfill({ json: [] })
  })
  const at = (selector) => page.locator(selector)
  const stored = () => page.evaluate(() => Object.fromEntries(
    Object.entries(localStorage).filter(([key]) => key.startsWith('aero-'))))
  const enter = async (value) => {
    await at('#gate-input').fill(value)
    await at('#gate-go').click()
  }
  const assertAlpha = async () => {
    await at('#k-invested').filter({ hasText: '现值 $1,007，投入 $1,000' }).waitFor()
    assert.equal(await page.evaluate(() => window.dash.params().scope), 'a')
  }
  await page.goto(origin + '/previous')
  await page.goto(origin)
  await at('#gate-input').waitFor()
  assert.equal(await at('#gate-cancel').isVisible(), false)
  await enter([a, b].join('\n'))
  await at('.lp-scope button').filter({ hasText: 'Alpha' }).click()
  await assertAlpha()
  await page.waitForLoadState('networkidle')
  const original = await stored()

  for (const [width, exit] of [[1240, 'click'], [390, 'escape'], [390, 'back']]) {
    await page.setViewportSize({ width, height: 844 })
    const before = requests
    await at('#site-switch').click()
    assert.equal(await at('#gate-cancel').isVisible(), true, 'existing wallet can return from edit')
    assert.equal(await at('#gate-input').evaluate((input) => input === document.activeElement), true)
    await at('#gate-input').fill('invalid')
    await at('#gate-go').click()
    await at('#gate-msg').filter({ hasText: '42 位' }).waitFor()
    assert.deepEqual(await stored(), original)
    if (exit === 'click') await at('#gate-cancel').click()
    else if (exit === 'escape') await at('#gate-input').press('Escape')
    else await page.goBack()
    await assertAlpha()
    assert.equal(page.url(), origin + '/')
    assert.equal(await at('#site-switch').evaluate((button) => button === document.activeElement), true)
    assert.deepEqual(await stored(), original)
    assert.equal(requests, before)
  }
  await page.goForward()
  await assertAlpha()
  assert.deepEqual(await stored(), original)

  await at('#site-add-open').click()
  await at('#site-add-addr').waitFor()
  await at('#site-add-cancel').click()
  await assertAlpha()
  assert.deepEqual(await stored(), original)

  betaMode = 'error'
  await at('#site-switch').click()
  await enter(b)
  await at('#gate-msg').filter({ hasText: '数据加载失败' }).waitFor()
  assert.deepEqual(await stored(), original)
  await at('#gate-cancel').click()
  await assertAlpha()

  betaMode = 'delay'
  await at('#site-switch').click()
  await enter(b)
  const delayed = await held.promise
  await at('#gate-input').press('Escape')
  await assertAlpha()
  await delayed.continue()
  await page.waitForLoadState('networkidle')
  await assertAlpha()
  assert.deepEqual(await stored(), original)

  betaMode = 'normal'
  await at('#site-switch').click()
  await at('#gate-input').fill(b)
  assert.ok((await page.evaluate(() => history.state?.scopeIndex)) >= 0)
  await page.reload()
  await assertAlpha()
  assert.deepEqual(await stored(), original)
  await at('#site-switch').click()
  await enter(b)
  await at('#k-invested').filter({ hasText: '现值 $2,500，投入 $2,500' }).waitFor()
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('aero-addresses'))), [b])
})


for (const scenario of ['forward then reload', 'three idle minutes in the editor']) {
  test('wallet edit preserves the view through ' + scenario, { timeout: 35_000 }, async (t) => {
    const origin = await serve(t, replay(t, 'late').build())
    const page = await localPage(t)
    await page.clock.install({ time: new Date('2027-01-02T04:01:00Z') })
    const reads = []
    await page.context().route('**/*', (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (['fetch', 'xhr'].includes(request.resourceType())) reads.push(url.origin === origin ? 'view' : 'quote')
      return url.origin === origin ? route.continue() : route.fulfill({ json: [] })
    })
    const at = (selector) => page.locator(selector)
    const stored = () => page.evaluate(() => Object.fromEntries(
      Object.entries(localStorage).filter(([key]) => key.startsWith('aero-'))))
    await page.goto(origin)
    const wallets = [a, b].join('\n')
    await at('#gate-input').fill(wallets)
    await at('#gate-go').click()
    await at('.lp-scope button').filter({ hasText: 'Alpha' }).click()
    const alpha = at('#k-invested').filter({ hasText: '现值 $1,007，投入 $1,000' })
    await alpha.waitFor()
    await page.waitForLoadState('networkidle')
    const asOf = await at('#lp-asof').innerText()
    const before = await stored()
    const start = reads.length

    await at('#site-switch').click()
    await at('#gate-input').fill(b)
    if (scenario === 'three idle minutes in the editor') {
      await page.clock.fastForward(181_000)
      await page.waitForLoadState('networkidle')
      assert.deepEqual(reads.slice(start), [], 'idle editor should make no report or quote requests')
    }
    await at('#gate-input').press('Escape')
    await alpha.waitFor()
    await page.waitForFunction(() => !history.state?.aeroAddressEdit)
    assert.deepEqual(reads.slice(start), [], 'opening and cancelling should make no requests')
    if (scenario === 'forward then reload') {
      await page.goForward()
      await alpha.waitFor()
      await page.reload()
      await alpha.waitFor()
      assert.equal(await at('#gate-input').isVisible(), false)
    } else {
      const nextView = page.waitForRequest((request) => request.url().startsWith(origin + '/data/'))
      await page.clock.fastForward(180_000)
      await nextView
      await page.waitForLoadState('networkidle')
      await alpha.waitFor()
    }
    assert.deepEqual(await stored(), before)
    assert.equal(await at('#lp-asof').innerText(), asOf)
  })
}

test('independent snapshot after HISTORY failure, historical encrypted views unchanged', { timeout: 90000 }, async t => {
  const { stageCurrent } = await import('../../scripts/current-site.mjs')
  const { decryptView } = await import('../../lib/views.mjs')
  const { currentChain } = await import('../../lib/current.mjs')
  const run = replay(t, 'direct-collect-route-batch-refund-index-recovered')
  const site = run.build()
  run.rejectNext('direct-collect-route-batch-refund-index-gap', { hourly: true, reason: /unverified position history/ })
  const state = () => ['out', 'data/cache', 'public/data'].flatMap(d => {
    const dir = path.resolve(site, '..', d)
    return fs.readdirSync(dir).sort().map(f => [d, f, fs.readFileSync(path.join(dir, f))])
  })
  const original = state()
  assert.equal(original.filter(([d]) => d === 'out').length, 7)
  const origin = await serve(t, site), page = await localPage(t)
  await page.context().route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.fulfill({ json: [] }))
  const now = () => Date.parse('2027-01-02T07:01:00Z')
  await page.clock.install({ time: new Date(now()) })
  await page.goto(origin)
  await page.locator('#gate-input').fill([a, b].join('\n'))
  await page.locator('#gate-go').click()
  await page.locator('#k-pnl').filter({ hasText: '+$4.99' }).waitFor()
  const panel = page.locator('#lp-current')
  assert.equal(await panel.isVisible(), false)
  const [npm, factory, pool, gauge, impl, t0, t1] = '1234567'.split('').map(n => '0x' + n.repeat(40))
  const chain = { id: 8453, key: 'base', label: 'Base', safeTag: 'safe', npms: { [npm]: { factory, label: 'V3' } },
    tokens: { [t0]: { symbol: 'AAA', decimals: 6 }, [t1]: { symbol: 'USDC', decimals: 6 } }, gaugeImpls: { [impl]: true } }
  const wallets = [{ key: 'a', address: a }, { key: 'b', address: b }]
  function clientOf(c, fault = '') {
    let blocks = 0
    const height = fault === 'silent' ? 778n : 777n
    const fixed = q => assert.equal(q.blockNumber, height)
    return {
      getChainId: () => c.id,
      getBlock(q) {
        if (blocks++) fixed(q)
        return { number: height, timestamp: BigInt(now() / 1000 - (fault === 'late' ? 3600 : 2)),
          hash: '0x' + (fault === 'reorg' && blocks === 3 ? '2' : '1').repeat(64) }
      },
      getBalance(q) { fixed(q); return 0n },
      getCode(q) { fixed(q); return '0x363d3d373d3d3d363d73' + impl.slice(2) + '5af43d82803e903d91602b57fd5bf3' },
      readContract(q) {
        fixed(q)
        const { address, functionName: fn, args: [x] } = q
        if (fn === fault) throw Error('source offline')
        if (fn === 'balanceOf') return address === npm ? (x === a ? 1n : 0n) : address === t1 ? (x === a ? (fault === 'changed' ? 888000000n : 98765000000n) : 321000000n) : 0n
        if (fn === 'ownerOf') return x === 1n || fault === 'wrong-owner' ? a : gauge
        if (fn === 'stakedValues') return fault === 'absent' ? undefined : fault === 'silent' ? [] : x === a ? [2n] : []
        const values = { tokenOfOwnerByIndex: 1n, positions: [0, a, t0, t1, 10, -100, 100, 1000000000n],
          getPool: pool, slot0: [2n ** 96n, fault === 'bad-tick' ? 100 : 0], allPoolsLength: fault === 'large' ? 100n : 1n,
          factory, allPools: pool, gauge, pool, stakedContains: true }
        assert.ok(Object.hasOwn(values, fn))
        return values[fn]
      },
    }
  }
  const from = (dir, transform = b => b) => async (url, init) => {
    assert.match(url, /^https:\/\/0xoneshot\.github\.io\/aero-lp-dashboard\/data\/[0-9a-f]{32}\.json$/)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    const bytes = fs.readFileSync(path.join(dir, 'data', path.basename(url)))
    return { status: 200, url, redirected: false, bytes: () => transform(bytes) }
  }
  const args = { work: path.dirname(site), jobPublic: '', fetchView: from(site), wallets, chains: [chain], clientOf, now }
  const { encryptView } = await import('../../lib/views.mjs')
  let sources = 0
  for (const fail of ['missing', 'tampered', 'scope', 'cutoff']) {
    const fetchView = from(site, async bytes => {
      if (fail === 'tampered') return Buffer.from(bytes.toString().replace(/"ct":"./, '"ct":"!'))
      const view = await decryptView([a], bytes.toString()).catch(() => null)
      if (!view) return bytes
      if (fail === 'scope') view.summary[0].scope = 'wrong'
      if (fail === 'cutoff') view.summary[0].as_of = '2027-01-01T02:03:04Z'
      return Buffer.from((await encryptView([a], view)).body)
    })
    await assert.rejects(stageCurrent({ ...args, clientOf: () => { sources++; throw Error() },
      fetchView: fail === 'missing' ? async () => ({ status: 404 }) : fetchView }))
  }
  assert.equal(sources, 0)
  const staged = await stageCurrent(args)
  for (const set of [[a], [b], [a, b]]) {
    const { name } = await deriveView(set)
    const read = dir => fs.readFileSync(path.join(dir, 'data', name + '.json'), 'utf8')
    const { snapshot, ...legacy } = JSON.parse(read(staged))
    assert.equal(JSON.stringify(legacy), read(site))
    const { current } = await decryptView(set, JSON.stringify(snapshot))
    const historical = await decryptView(set, read(staged))
    assert.deepEqual(historical, await decryptView(set, read(site)))
    assert.deepEqual(current[0].portfolios.map(p => p.scope), set.map(x => x[2]))
    assert.ok(!read(staged).includes('98765 USDC'))
    if (set.includes(a)) assert.equal(current[0].portfolios[0].positions[0].amounts, '4.987272 AAA / 4.987272 USDC')
  }
  // Migration: B is the only configured wallet, A was added on the page.
  // The old quick publisher attached a snapshot to B only, never to A or B+A.
  const fileOf = async addresses => (await deriveView(addresses)).name + '.json'
  const extraFile = await fileOf([a]), baseFile = await fileOf([b]), combinedFile = await fileOf([a,b])
  const oldBase = from(staged, async bytes => {
    const body = JSON.parse(bytes)
    const {current, history} = await decryptView([b], JSON.stringify(body.snapshot))
    body.snapshot = JSON.parse((await encryptView([b], {history, current})).body)
    return Buffer.from(JSON.stringify(body))
  })
  const legacy = (url, init) => (url.endsWith(baseFile) ? oldBase : from(site))(url, init)
  const requested = { ...args, wallets: [wallets[1]], otherViews: [[wallets[0]], [wallets[1], wallets[0]]] }
  const reads = []
  const migrated = await stageCurrent({ ...requested, fetchView: legacy, clientOf(c) {
    const client = clientOf(c), balance = client.getBalance
    client.getBalance = q => { reads.push(q.address); return balance(q) }
    return client
  } })
  const get = (dir, file) => fs.readFileSync(path.join(dir, 'data', file), 'utf8')
  for (const [file, set] of [[baseFile, [b]], [extraFile, [a]], [combinedFile, [b,a]]]) {
    const {snapshot, ...history} = JSON.parse(get(migrated, file))
    assert.equal(JSON.stringify(history), get(site, file))
    assert.ok(snapshot, 'current snapshot missing in ' + (file === combinedFile ? 'requested group' : 'single'))
    const {current} = await decryptView(set, JSON.stringify(snapshot))
    assert.deepEqual(current[0].portfolios.map(p => p.scope), set.map(x => x[2]))
  }
  assert.deepEqual(reads, [b,a])
  const again = (fetchView, fault) => stageCurrent({ ...requested, fetchView, clientOf: c => clientOf(c, fault) })
  await again(from(migrated), '')
  for (const fault of ['changed','silent','slot0']) await assert.rejects(again(from(migrated), fault))
  for (const absent of [[combinedFile], [extraFile], [combinedFile, extraFile]]) {
    await assert.rejects(again((url, init) => from(absent.includes(path.basename(url)) ? site : migrated)(url, init), ''))
  }
  // A subsequent publication uses the original URL and active account.
  await page.context().route(origin + '/data/*.json', r => r.fulfill({
    contentType: 'application/json', body: fs.readFileSync(path.join(migrated, new URL(r.request().url()).pathname)),
  }))
  await page.clock.fastForward(181000)
  await panel.waitFor()
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const text = await panel.textContent()
    assert.match(await page.locator('#lp-asof').innerText(), /12:00:01/)
    for (const s of ['98765 USDC', 'V3 #1', 'V3 #2', '直持', '质押', '池价 1 USDC/AAA', '区间内', '区块 777', '15:00:58', '不计入现值与收益']) assert.ok(text.includes(s), s + text)
    assert.doesNotMatch(text, /快照已过期/)
    assert.ok(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1))
    assert.equal(await page.locator('#k-pnl').innerText(), '+$4.99')
    assert.equal(await page.locator('#k-invested').innerText(), '现值 $3,698，投入 $3,693')
    assert.match(await page.locator('#lp-asof.lp-neg').innerText(), /没更新/)
  }
  await page.locator('.lp-scope button').filter({ hasText: 'Alpha' }).click()
  assert.match(await panel.textContent(), /98765 USDC/)
  assert.doesNotMatch(await panel.textContent(), /321 USDC/)
  await page.locator('.lp-scope button').filter({ hasText: 'Beta' }).click()
  assert.doesNotMatch(await panel.textContent(), /98765|质押/)
  assert.match(await panel.textContent(), /321 USDC/)
  for (const [list, yes, no] of [[[a], /V3 #2/, /321 USDC/], [[b], /321 USDC/, /98765/], [[a,b], /V3 #2/, /快照已过期/]]) {
    await page.locator('#site-switch').click()
    await page.locator('#gate-input').fill(list.join('\n'))
    await page.locator('#gate-go').click()
    await panel.waitFor()
    assert.match(await panel.textContent(), yes)
    assert.doesNotMatch(await panel.textContent(), no)
  }
  await page.locator('.lp-scope button').filter({ hasText: 'Beta' }).click()
  await page.clock.fastForward(3600000)
  await page.locator('#lp-refresh').click()
  await page.locator('#lp-refresh:enabled').waitFor()
  await panel.filter({ hasText: '快照已过期' }).waitFor()
  for (const fault of ['absent', 'slot0', 'late', 'bad-tick', 'wrong-owner', 'reorg']) {
    await assert.rejects(currentChain(chain, clientOf(chain, fault), wallets, new Map(), now))
  }
  const subset = await currentChain(chain, clientOf(chain, 'large'), wallets, new Map([['a', [{ pool_address: pool }]]]), now)
  assert.ok(subset.portfolios[0].partial && subset.portfolios[0].positions[1].staked)
  const single = (await deriveView([a])).name + '.json'
  const mixed = (url, init) => from(url.endsWith(single) ? staged : site)(url, init)
  const attempt = (fetchView, fault) => stageCurrent({ ...args, fetchView, clientOf: c => clientOf(c, fault) })
  await assert.rejects(attempt(mixed, 'silent'))
  await assert.rejects(attempt(from(staged), 'changed'))
  await attempt(from(staged), '')
  const group = (await deriveView([a, b])).name + '.json'
  const broken = JSON.parse(fs.readFileSync(path.join(staged, 'data', group)))
  broken.iv += '!'
  assert.equal(await page.evaluate(iv => { try { atob(iv) } catch (e) { return e.name } }, broken.iv), 'InvalidCharacterError')
  await page.context().route(origin + '/data/' + group, r => r.fulfill({ json: broken }))
  assert.equal(await page.evaluate(() => window.dash.refresh()), false)
  broken.iv = broken.iv.slice(0, -1)
  broken.snapshot.ct += ' '
  assert.equal(await page.evaluate(() => window.dash.refresh()), false)
  assert.match(await panel.textContent(), /321 USDC/)
  assert.equal(await page.locator('#k-pnl').innerText(), '$0.00')
  const before = fs.readdirSync(path.dirname(site))
  for (const fault of ['stakedValues', 'balanceOf', 'silent']) {
    await assert.rejects(stageCurrent({ ...args, fetchView: from(staged), clientOf: c => clientOf(c, fault) }))
  }
  assert.deepEqual(fs.readdirSync(path.dirname(site)), before)
  assert.deepEqual(state(), original)
})

test('snapshot cards show each pool, price direction, freshness and only the selected accounts', { timeout: 60000 }, async t => {
  const { encryptView } = await import('../../lib/views.mjs')
  const { createHash } = await import('node:crypto')
  const dir = replay(t, 'late').build()
  // Exercise the deployed address controls without submitting requests.
  const html = path.join(dir, 'index.html')
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('name="aero-job-key" content=""',
    'name="aero-job-key" content="' + 'A'.repeat(88) + '"'))
  const origin = await serve(t, dir), page = await localPage(t)
  const file = path.join(dir, 'data', (await deriveView([a,b])).name + '.json')
  const legacy = fs.readFileSync(file, 'utf8')
  const history = createHash('sha256').update(legacy).digest('hex')
  const now = Date.parse('2027-01-02T09:30:00Z')
  const positions = [
    { manager: 'V3', id: '46', staked: true, inRange: true, units: 'WETH/USDC', low: 1/3200, spot: 1/3000, high: 1/2700,
      amounts: '1234.567891 USDC / 0.412345678901234567 WETH' },
    { manager: 'V3', id: '83', staked: false, inRange: false, units: 'USDC/cbBTC', low: 74000, spot: 71234.5, high: 79000,
      amounts: '0.02143689 cbBTC / 0 USDC' },
  ]
  const rows = ['Base','Ethereum','OP','Arc'].map((label,i) => ({
    chain: ['base','eth','op','arc'][i], label, at: now - (125 - 25*i)*1000, number: 7000+i,
    portfolios: ['a','b'].map((scope,j) => ({scope, partial: i < 2 && j === 0,
      balances: j ? ['12.345678 USDC'] : i === 3 ? [] : ['0.000000000000012345 ETH', '156.789012 USDC'],
      positions: i === 1 ? [positions[j]] : []})),
  }))
  async function publish(current) {
    current = current.map(r => ({...r, hash:'0x'+r.number.toString(16).padStart(64,'0')}))
    const snapshot = JSON.parse((await encryptView([a,b], {history, current, revision:2})).body)
    fs.writeFileSync(file, JSON.stringify({...JSON.parse(legacy), snapshot}))
  }
  await publish(rows)
  const errors = []
  let reads = 0
  page.on('pageerror', e => errors.push(e.message))
  await page.context().route('**/*', r => {
    const request = r.request()
    if (request.url() === origin + '/previous') return r.fulfill({contentType:'text/html',body:'previous'})
    if (['fetch','xhr'].includes(request.resourceType())) reads++
    return new URL(request.url()).origin === origin ? r.continue() : r.abort()
  })
  await page.clock.install({ time: new Date(now) })
  await page.goto(origin + '/previous')
  await page.goto(origin)
  const at = selector => page.locator(selector), panel = at('#lp-current')
  await at('#gate-input').fill([a,b].join('\n'))
  await at('#gate-go').click()
  await panel.waitFor()
  const cards = panel.locator('.snap-position')
  const overview = panel.locator('.snap-overview')
  assert.match(await overview.innerText(), /各链快照 01\/02 17:27:55 – 17:29:10 UTC\+8/)
  assert.match(await overview.innerText(), /历史收益暂未更新/)
  assert.doesNotMatch(await overview.innerText(), /没更新|12:00:01|已过期/)
  assert.match(await at('#lp-asof').innerText(), /历史收益核算截至/)
  assert.equal(await cards.count(), 2)
  assert.deepEqual(await cards.locator('h3').allTextContents(), ['WETH / USDC','cbBTC / USDC'])
  assert.deepEqual(await cards.locator('.snap-state').allTextContents(), ['区间内','区间外'])
  assert.match(await cards.first().innerText(), /3,000 USDC \/ WETH/)
  assert.match(await cards.first().innerText(), /下限 2,700/)
  assert.match(await cards.first().innerText(), /上限 3,200/)
  assert.equal(await cards.first().locator('i').evaluate(el => el.style.left), '60%')
  assert.match(await cards.last().innerText(), /71,234.5 USDC \/ cbBTC/)
  assert.match(await panel.innerText(), /部分覆盖/)
  assert.doesNotMatch(await panel.innerText(), /区块|412345678901|\$|快照已过期/)
  assert.match(await at('#lp-asof').innerText(), /12:00:01/)
  assert.equal(await at('#k-pnl').innerText(), '+$7.00')
  const scope = label => at('.lp-scope button').filter({hasText:label}).click()
  const saved = () => page.evaluate(() => localStorage.getItem('aero-addresses'))
  const original = await saved()
  assert.deepEqual(JSON.parse(original), [a,b])
  assert.match(await at('#range-rows').innerText(), /Beta · 核算时没有 LP 仓位/)
  assert.doesNotMatch(await at('#range').innerText(), /现在不赚利息/)
  for (const width of [390,1280]) for (const colorScheme of ['light','dark']) {
    await page.setViewportSize({width,height:width === 390 ? 844 : 900})
    await page.emulateMedia({colorScheme})
    await page.waitForTimeout(250)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(await panel.locator('summary').evaluateAll(els => els.every(el => el.offsetHeight >= 44)))
    assert.equal(await panel.locator('.snap-heading .snap-part').count(), 1)
    assert.ok(await cards.last().evaluate(e => e.getBoundingClientRect().bottom < innerHeight))
    if (width === 390) assert.ok(await at('#site-switch, .lp-scope button, #lp-refresh').evaluateAll(els => els.every(el => el.offsetHeight >= 44)))
    if (process.env.AERO_CAPTURE === '1') {
      fs.mkdirSync('scratch', { recursive:true })
      await page.screenshot({path: 'scratch/cards-' + width + '-' + colorScheme + '.png'})
    }
    await scope('Alpha')
    assert.equal(await cards.count(), 1)
    assert.match(await cards.innerText(), /Alpha/)
    await scope('Beta')
    assert.equal(await cards.count(), 1)
    assert.match(await cards.innerText(), /Beta/)
    assert.match(await at('#range-state').innerText(), /截至核算时点，没有 LP 仓位/)
    assert.match(await at('#exit-rows').textContent(), /截至核算时点，没有 LP 仓位/)
    const before = reads
    for (const add of [true,false]) for (const exit of ['back','escape','cancel']) {
      const button = at(add ? '#site-add-open' : '#site-switch')
      await button.click()
      const field = at(add ? '#site-add-addr' : '#gate-input')
      await field.fill('draft')
      if (add) await at('#site-add-name').fill('sample')
      assert.ok(await page.evaluate(() => history.state?.aeroAddressEdit))
      if (exit === 'back') await page.goBack()
      else if (exit === 'escape') await field.press('Escape')
      else await at(add ? '#site-add-cancel' : '#gate-cancel').click()
      await page.waitForFunction(() => !history.state?.aeroAddressEdit)
      assert.equal(page.url(), origin + '/')
      assert.equal(await field.isVisible(),false)
      assert.equal(await field.inputValue(),'')
      assert.equal(await at('#site-add-name').inputValue(),'')
      assert.equal(await page.evaluate(() => dash.params().scope),'b')
      assert.equal(await saved(),original)
      assert.ok(await cards.isVisible())
    }
    assert.equal(reads,before)
    await scope('合计')
    assert.equal(await cards.count(),2)
  }
  await at('#site-add-open').click()
  await at('#site-add-addr').fill('draft')
  await at('#site-switch').click()
  await page.goBack()
  await panel.waitFor()
  assert.equal(await at('#site-add').isVisible(),false)
  assert.equal(await at('#site-add-addr').inputValue(),'')
  await page.setViewportSize({width:390,height:844})
  await cards.first().locator('summary').click()
  await panel.locator('.snap-chains summary').first().click()
  await page.clock.fastForward(31000)
  assert.match(await panel.innerText(), /0.412345678901234567 WETH/)
  assert.match(await panel.innerText(), /0.000000000000012345 ETH/)
  assert.match(await panel.innerText(), /区块 7001/)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.AERO_CAPTURE === '1') await page.screenshot({path:'scratch/cards-details.png'})
  await at('.lp-scope button').filter({hasText:'Beta'}).click()
  assert.equal(await cards.count(),1)
  assert.doesNotMatch(await panel.textContent(), /Alpha|WETH|部分覆盖/)
  await at('#site-switch').click()
  await at('#gate-input').fill(a)
  await at('#gate-input').press('Escape')
  await panel.waitFor()
  await page.waitForFunction(() => !history.state?.aeroAddressEdit)
  await at('#site-switch').click()
  await page.goBack()
  await panel.waitFor()
  assert.equal(await page.evaluate(() => dash.params().scope),'b')
  // Age an unchanged block by advancing the browser clock. A previous
  // timestamp for the same block would itself be a rejected rollback.
  const advanceOther = row => row.chain === 'eth' ? row : {...row, number:row.number+1, at:row.at+3600000}
  const updateOther = () => rows.forEach((row,i)=>{rows[i]=advanceOther(row)})
  updateOther()
  await publish(rows)
  await page.clock.fastForward(3600000)
  await page.waitForFunction(()=>dash.data('current').data[0]?.number===7001)
  await cards.filter({hasText:'已过期'}).waitFor()
  assert.match(await panel.innerText(), /快照已过期/)
  assert.equal(await panel.locator('.snap-chains .lp-neg').count(),1)
  assert.match(await overview.innerText(), /Ethereum 快照已过期/)
  assert.match(await overview.innerText(), /可用链快照/)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.AERO_CAPTURE === '1') await page.screenshot({path:'scratch/cards-stale.png'})
  rows[1].number++
  rows[1].at = await page.evaluate(() => Date.now() + 60000)
  await publish(rows)
  await at('#lp-refresh').click()
  await at('#lp-refresh:enabled').waitFor()
  assert.equal(await cards.locator('.snap-state').innerText(),'时间异常')
  assert.match(await panel.locator('.snap-chains .lp-neg').innerText(), /时间异常/)
  assert.doesNotMatch(await panel.innerText(), /已过期|当时区间/)
  assert.doesNotMatch(await at('#range').innerText(), /现在没有/)
  await page.emulateMedia({colorScheme:'light'})
  if (process.env.AERO_CAPTURE === '1') {
    await page.screenshot({path:'scratch/cards-future.png'})
    await at('.snap-history').evaluate(el => el.scrollIntoView())
    await page.screenshot({path:'scratch/cards-history.png'})
    await page.evaluate(() => scrollTo(0,0))
  }
  await page.clock.fastForward(91000)
  assert.equal(await cards.locator('.snap-state').innerText(),'区间外')
  await page.clock.fastForward(3600000)
  updateOther()
  rows[0].portfolios[1].positions = [{...positions[0],spot:null,id:'92'}]
  await publish(rows)
  await at('#lp-refresh').click()
  await at('#lp-refresh:enabled').waitFor()
  assert.equal(await cards.count(),2)
  assert.match(await cards.first().innerText(), /Base.*直持|Base.*质押/)
  assert.match(await cards.first().innerText(), /池价暂不可用/)
  assert.doesNotMatch(await panel.innerText(), /Infinity|NaN|\$/)
  assert.equal(await cards.last().locator('.snap-state').innerText(),'已过期 · 当时区间外')
  assert.equal(await at('#k-pnl').innerText(), '$0.00')
  await scope('合计')
  await page.clock.fastForward(3600000)
  const past = rows
  const mixed = rows.slice(0,3).map(advanceOther)
  for (const [name, sample] of [['expired',past], ['mixed',mixed]]) {
    await publish(sample)
    await at('#lp-refresh').click()
    await at('#lp-refresh:enabled').waitFor()
    assert.match(await overview.innerText(), /历史收益暂未更新/)
    assert.equal(await at('#k-pnl').innerText(), '+$7.00')
    if (name === 'expired') {
      assert.match(await overview.innerText(), /持仓快照已过期/)
      assert.doesNotMatch(await overview.innerText(), /当前仓位|可用链快照/)
      assert.equal(await panel.locator('.snap-position.old .snap-state').count(),3)
    } else {
      assert.match(await overview.innerText(), /Arc 缺少快照/)
      assert.match(await overview.innerText(), /Ethereum 快照已过期/)
      assert.match(await overview.innerText(), /可用链快照/)
      assert.doesNotMatch(await overview.innerText(), /各链快照/)
    }
    for (const width of [390,1280]) {
      await page.setViewportSize({width,height:width === 390 ? 844 : 900})
      await page.emulateMedia({colorScheme: width === 390 ? 'light' : 'dark'})
      await page.waitForTimeout(200)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      assert.ok(await overview.evaluate(e => e.getBoundingClientRect().bottom < innerHeight/2))
      if (process.env.AERO_CAPTURE === '1') await page.screenshot({path:'scratch/cards-'+name+'-'+width+'.png'})
    }
  }
  assert.deepEqual(errors,[])
})

test('coverage reasons and delayed or unavailable automatic refresh on an encrypted group', {timeout:60000}, async t=>{
  const {encryptView} = await import('../../lib/views.mjs')
  const {createHash} = await import('node:crypto')
  const dir = replay(t,'late').build(), origin = await serve(t,dir), page = await localPage(t)
  const file = 'data/'+(await deriveView([a,b])).name+'.json'
  const legacy = fs.readFileSync(path.join(dir,file),'utf8')
  const history = createHash('sha256').update(legacy).digest('hex')
  const now = Date.parse('2027-01-02T09:30:00Z')
  async function make(n) {
    const current = ['base','eth','op','arc'].map((chain,i)=>({
      chain,label:['Base','Ethereum','OP','Arc'][i],at:now-(5-n)*60000,number:n,hash:'0x'+String(n).repeat(64),
      portfolios:['a','b'].map(scope=>({scope,balances:[n+' USDC'],positions:[],partial:i<3&&scope==='a',
        ...(scope==='a' && i===0?{coverage:{limited:[{manager:'CL',checked:2,total:'85'}],unsupported:[]}}:{}),
        ...(scope==='a' && i===1?{coverage:{limited:[],unsupported:[{manager:'V3',id:'88',staked:true,tokens:['USDC',null]}]}}:{})
      }))
    }))
    const snapshot = JSON.parse((await encryptView([a,b],{history,current,revision:2})).body)
    return {...JSON.parse(legacy),snapshot}
  }
  const [old,next]=await Promise.all([make(1),make(2)])
  const prior = JSON.parse(legacy)
  let mode='old',release,started
  const pending = new Promise(r=>{started=r}), wait = new Promise(r=>{release=r})
  await page.context().route('**/*',async r=>{
    const url = r.request().url()
    if(new URL(url).origin!==origin)return r.abort()
    if(url!==origin+'/'+file)return r.continue()
    if(mode==='delay'){started();await wait;return r.fulfill({json:old})}
    if(mode==='error')return r.fulfill({status:503})
    if(mode==='history')return r.fulfill({json:prior})
    return r.fulfill({json:mode==='next'?next:old})
  })
  await page.clock.install({time:new Date(now)})
  await page.goto(origin)
  await page.locator('#gate-input').fill([a,b].join('\n'))
  await page.locator('#gate-go').click()
  const panel=page.locator('#lp-current')
  await panel.waitFor()
  mode='delay'
  const delayed=page.evaluate(()=>window.dash.refresh())
  await pending
  mode='next'
  assert.equal(await page.evaluate(()=>window.dash.refresh()),true)
  release()
  await delayed
  const height=()=>page.evaluate(()=>window.dash.data('current').data[0].number)
  assert.equal(await height(),2)
  for(const fallback of ['old','history']){
    mode=fallback
    assert.equal(await page.evaluate(()=>window.dash.refresh()),false)
    assert.equal(await height(),2)
  }
  mode='next'
  assert.equal(await page.evaluate(()=>window.dash.refresh()),true)
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:844})
    for(const el of await panel.locator('.snap-chains details').all())await el.evaluate(e=>{e.open=true})
    const chains=await panel.locator('.snap-chains details').allInnerTexts()
    assert.match(chains[0],/已查 2 个已知池.*共 85 个池/)
    assert.match(chains[1],/V3 #88.*质押.*USDC.*未配置.*未知/)
    assert.match(chains[2],/旧快照未记录/)
    assert.doesNotMatch(chains[3],/部分覆盖|未知/)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.AERO_CAPTURE==='1') {
      fs.mkdirSync('scratch',{recursive:true})
      await panel.screenshot({path:'scratch/coverage-'+width+'.png'})
    }
  }
  await page.locator('.lp-scope button').filter({hasText:'Beta'}).click()
  assert.doesNotMatch(await panel.textContent(),/未配置|已知池|#88|部分覆盖/)
  mode='error'
  await page.clock.fastForward(181000)
  await panel.filter({hasText:'本次读取失败'}).waitFor({timeout:4000})
  assert.equal(await height(),2)
  await page.clock.fastForward(19*60000)
  assert.match(await panel.innerText(),/仅供回看/)
  assert.match(await panel.innerText(),/已过期/)
  mode='next'
  assert.equal(await page.evaluate(()=>window.dash.refresh()),true)
  assert.doesNotMatch(await panel.innerText(),/本次读取失败/)
  assert.match(await panel.innerText(),/已过期/)
})

test('rolling discovery shows a new stake only to its wallet and never claims full coverage', {timeout:90000}, async t=>{
  const {walk}=await import('./walk.mjs')
  const {read,advance,pub,prior}=await walk(t)
  await read(100000)
  advance()
  const page=await localPage(t), origin=await serve(t,prior)
  await page.context().route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await page.clock.install({time:new Date(1800100000*1000)})
  await page.goto(origin)
  await page.locator('#gate-input').fill([a,b].join('\n'))
  await page.locator('#gate-go').click()
  const panel=page.locator('#lp-current')
  await panel.waitFor()
  const cards=panel.locator('.snap-position')
  assert.equal(await cards.count(),0)
  assert.match(await panel.textContent(),/本轮抽查第 33 个池/)
  await read(100001)
  await page.clock.fastForward(1000)
  await page.context().route(origin+'/data/*.json',r=>r.fulfill({contentType:'application/json',
    body:fs.readFileSync(path.join(pub,new URL(r.request().url()).pathname))}))
  assert.equal(await page.evaluate(()=>dash.refresh()),true)
  assert.equal(await cards.count(),1)
  assert.match(await cards.innerText(),/Alpha.*以太坊.*质押/)
  assert.match(await cards.innerText(),/池价/)
  assert.match(await panel.textContent(),/本轮抽查第 32 个池/)
  assert.match(await panel.textContent(),/其余池的质押情况未知/)
  assert.match(await panel.innerText(),/部分覆盖/)
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:844})
    const eth=panel.locator('.snap-chains details').nth(1)
    await eth.evaluate(el=>{el.open=true})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.AERO_CAPTURE==='1'){
      fs.mkdirSync('scratch',{recursive:true})
      await panel.screenshot({path:'scratch/discovery-'+width+'.png'})
    }
  }
  await page.locator('.lp-scope button').filter({hasText:'Beta'}).click()
  assert.equal(await cards.count(),0)
  assert.doesNotMatch(await panel.textContent(),/Alpha|#19/)
  await page.locator('.lp-scope button').filter({hasText:'Alpha'}).click()
  assert.equal(await cards.count(),1)
  await page.clock.fastForward(19*60000)
  await panel.filter({hasText:'仅供回看'}).waitFor()
  assert.match(await cards.innerText(),/已过期/)
})

test('encrypted full report cannot rewind to an older snapshot or report on refresh or navigation', {timeout:90000}, async t=>{
  const {encryptView,decryptView}=await import('../../lib/views.mjs')
  const {createHash}=await import('node:crypto')
  const dir=replay(t,'late').build(), origin=await serve(t,dir), page=await localPage(t)
  const group=[a,b], file='/data/'+(await deriveView(group)).name+'.json'
  const seed=await decryptView(group,fs.readFileSync(path.join(dir,file),'utf8'))
  const ms=time=>Date.parse('2027-01-02T'+time+':00+08:00')
  const make=async(time,pnl,at,n=100,edit=()=>{})=>{
    const view=structuredClone(seed)
    for(const row of view.summary){
      row.as_of=new Date(ms(time)).toISOString()
      row.as_of_cst='2027-01-02 '+time
      row.pnl_usd=row.scope==='b'?0:pnl
      row.value_usd=row.invested_usd+row.pnl_usd
    }
    const rows=at && ['base','eth','op','arc'].map((chain,i)=>({
      chain,label:['Base','Ethereum','OP','Arc'][i],at:ms(at)+i*1000,number:n,hash:'0x'+n.toString(16).padStart(64,'0'),
      portfolios:['a','b'].map(scope=>({scope,positions:[],balances:[n+' USDC'],partial:true}))
    }))
    edit(view,rows)
    const {body}=await encryptView(group,view)
    if(!rows)return JSON.parse(body)
    const history=createHash('sha256').update(body).digest('hex')
    const snap=await encryptView(group,{current:rows,history,revision:2,walk:1})
    return {...JSON.parse(body),snapshot:JSON.parse(snap.body)}
  }
  const full=await make('11:45',119), old=await make('05:48',7,'05:48',100,(_,r)=>r.forEach(c=>c.at+=10000))
  const staleFull=await make('05:48',7)
  const missing=await make('11:46',7,null,0,v=>delete v.summary[0].as_of)
  let body=full,reads=0
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.context().route('**/*',r=>{
    const url=new URL(r.request().url())
    if(url.origin!==origin)return r.fulfill({json:[]})
    if(url.pathname===file){reads++;return r.fulfill({json:body})}
    if(url.pathname==='/other')return r.fulfill({contentType:'text/html',body:'other'})
    return r.continue()
  })
  await page.clock.install({time:new Date(ms('15:00'))})
  const at=s=>page.locator(s)
  const submit=async list=>{
    await at('#gate-input').fill(list.join('\n'))
    await at('#gate-go').click()
  }
  const check=async(time,pnl,height)=>{
    await at('#k-pnl').filter({hasText:'+$'+pnl}).waitFor()
    assert.deepEqual(await page.evaluate(()=>[dash.data('summary').data.map(s=>[Date.parse(s.as_of),s.pnl_usd]),
      dash.data('current').data.map(s=>s.number)]),[seed.summary.map(s=>[ms(time),s.scope==='b'?0:pnl]),height?Array(4).fill(height):[]])
    assert.equal(await at('#lp-current').isVisible(),!!height)
  }
  await page.goto(origin)
  await submit(group)
  await check('11:45',119)
  body=old
  await at('#lp-refresh').click()
  await at('#lp-refresh:enabled').waitFor()
  assert.equal(await at('#k-pnl').innerText(),'+$119')
  assert.ok(await page.evaluate(()=>dash.readFailed()))
  await check('11:45',119)
  if(process.env.AERO_CAPTURE==='1'){
    fs.mkdirSync('scratch/guard',{recursive:true})
    await at('#k-pnl').scrollIntoViewIfNeeded()
    await page.screenshot({path:'scratch/guard/rejected-390.png'})
    await page.evaluate(()=>scrollTo(0,0))
  }
  for(body of [staleFull,missing,await make('11:46',7,null,0,v=>v.summary.at(-1).as_of=v.summary[0].as_of.replace('46','41')),
    await make('11:45',119,'11:44'),await make('11:45',119,'14:58',101,(_,r)=>delete r[1].at),
    await make('11:46',119,'14:58',101,(_,r)=>r.splice(0)),await make('11:46',119,'14:58',101,(_,r)=>r.push(r[0]))]){
    assert.equal(await page.evaluate(()=>dash.refresh()),false)
    await check('11:45',119)
  }
  body=await make('11:45',119,'14:58',102)
  await page.clock.fastForward(181000)
  await at('#lp-current').waitFor()
  await check('11:45',119,102)
  assert.match(await at('#lp-asof').innerText(),/历史收益核算截至.*11:45/)
  assert.match(await at('#lp-current').innerText(),/14:58:00/)
  const capture=async width=>{
    await page.setViewportSize({width,height:width===390?844:900})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.AERO_CAPTURE==='1'){
      fs.mkdirSync('scratch/guard',{recursive:true})
      await page.screenshot({path:'scratch/guard/verified-'+width+'.png'})
    }
  }
  await capture(390)
  await capture(1280)
  for(body of [old,staleFull,full,await make('11:45',119,'14:57',103),await make('11:45',119,'14:59',101),
    await make('11:45',119,'14:58',102,(_,r)=>r[0].hash='0x'+'f'.repeat(64))]){
    assert.equal(await page.evaluate(()=>dash.refresh()),false)
    await check('11:45',119,102)
  }
  body=await make('11:45',119,'14:59',103)
  assert.equal(await page.evaluate(()=>dash.refresh()),true)
  await check('11:45',119,103)
  body=await make('15:00',121)
  assert.equal(await page.evaluate(()=>dash.refresh()),true)
  await check('15:00',121)
  body=old
  const before=reads
  await page.reload()
  await at('#gate-msg').filter({hasText:'时间'}).waitFor()
  assert.equal(reads,before+1)
  assert.ok(await at('#dash-root').isHidden())
  assert.ok(await at('#gate-track').isHidden())
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('aero-addresses'))),group)
  body=await make('15:01',122)
  await submit(group)
  await check('15:01',122)
  assert.ok(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('aero-time-v1:'))
    .every(k=>!/(pnl_usd|balances|0x[a-b]{40}|USDC|Alpha|Beta)/.test(k+sessionStorage[k]))))
  await page.goto(origin+'/other')
  body=staleFull
  await page.goBack()
  await at('#gate-msg').filter({hasText:'时间'}).waitFor()
  assert.ok(await at('#dash-root').isHidden())
  await submit([a])
  await at('#k-pnl').filter({hasText:'+$7.00'}).waitFor()
  await at('#site-switch').click()
  await submit([b,a])
  await at('#gate-msg').filter({hasText:'时间'}).waitFor()
  await at('#gate-cancel').click()
  await at('#k-pnl').filter({hasText:'+$7.00'}).waitFor()
  assert.deepEqual(await page.evaluate(()=>dash.current()),[a])
  assert.deepEqual(errors,[])
})

test('portfolio journey: find exposure, wallet balances and dated earnings on the built page', {timeout:90000}, async t => {
  const { encryptView, decryptView } = await import('../../lib/views.mjs')
  const { createHash } = await import('node:crypto')
  const dir = replay(t, 'late').build(), origin = await serve(t, dir), page = await localPage(t)
  const html = path.join(dir, 'index.html')
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('name="aero-job-key" content=""',
    'name="aero-job-key" content="' + 'A'.repeat(88) + '"'))
  const file = path.join(dir, 'data', (await deriveView([a, b])).name + '.json')
  const original = fs.readFileSync(file, 'utf8')
  const now = Date.parse('2027-01-03T09:30:00Z')
  const wallets = ['a','b']
  const position = (id, inside) => ({
    id:String(id), staked:inside, manager:'V3', inRange:inside,
    ...(inside ? {units:'WETH/USDC', spot:1/3084.52, low:1/3400, high:1/2600,
      amounts:'856.38571 USDC / 0.842729883672142 WETH'} :
      {units:'USDC/cbBTC', spot:78500, low:68000, high:75700, amounts:'0 cbBTC / 2355.778963 USDC'})
  })
  const sample = count => ['Base','Ethereum','OP','Arc'].map((label,i)=>({
    chain:['base','eth','op','arc'][i], label, number:1000+count, at:now-100000+count*3000+i*9000,
    hash:'0x'+(1000+count).toString(16).padStart(64,'0'),
    portfolios:wallets.map((scope,j)=>({
      scope,partial:i<2,balances:i>1?[]:[(j?'0.025623242':'0.007673191')+' ETH',(j?'120':'235.367389')+' USDC'],
      positions:i===1?Array.from({length:count},(_,k)=>position(50+k,k%3!==1)).filter((_,k)=>k%2===j):[],
      coverage:{limited:i<2?[{manager:'CL',checked:2,total:'65'}]:[],unsupported:[]}
    }))
  }))
  async function publish(rows,body=original) {
    const history = createHash('sha256').update(body).digest('hex')
    const snap = await encryptView([a,b],{current:rows,history,revision:2})
    fs.writeFileSync(file, JSON.stringify({...JSON.parse(body),snapshot:JSON.parse(snap.body)}))
  }
  const stage=process.env.AERO_UX_CAPTURE
  async function shot(label,fullPage=true){
    if(!['before','after'].includes(stage))return
    fs.mkdirSync('scratch/'+stage,{recursive:true})
    await page.screenshot({path:'scratch/'+stage+'/'+label+'.png',fullPage})
  }
  const errors=[],requests=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.context().route('**/*',r=>{
    const url=new URL(r.request().url())
    if(url.origin!==origin){errors.push('unexpected outbound request');return r.abort()}
    if(url.pathname.startsWith('/data/'))requests.push(url.pathname)
    return r.continue()
  })
  await page.clock.install({time:new Date(now)})
  await publish(sample(2))
  await page.goto(origin)
  const at=s=>page.locator(s)
  await at('#gate-input').fill([a,b].join('\n'))
  await at('#gate-go').click()
  await at('.snap-position').first().waitFor()
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  for(const [width,colorScheme] of [[390,'light'],[1280,'dark'],[390,'dark'],[1280,'light']]){
    await page.setViewportSize({width,height:width===390?844:900})
    await page.emulateMedia({colorScheme})
    await page.waitForTimeout(200)
    await fits()
    await shot(width+'-'+colorScheme)
    await shot(width+'-'+colorScheme+'-first',false)
  }
  // Run the same synthetic deployment against the parent for visual comparison.
  if(stage==='before'){
    assert.equal(await at('#portfolio-nav').count(),0,'before capture requires the parent dashboard and shell')
    await page.clock.fastForward(21*60000)
    await at('.snap-overview').filter({hasText:'持仓快照已过期'}).waitFor()
    for(const width of [390,1280])for(const colorScheme of ['light','dark']){
      await page.setViewportSize({width,height:width===390?844:900})
      await page.emulateMedia({colorScheme})
      await fits()
      await shot(width+'-'+colorScheme+'-expired',false)
    }
    return
  }
  const jump = async name => {
    const button = at('#portfolio-nav button[data-jump="'+name+'"]').first()
    await button.click()
    assert.equal(await button.getAttribute('aria-current'),'location')
    if (name==='top') assert.equal(await page.evaluate(()=>scrollY),0)
    else assert.ok(await at('#'+name).evaluate(e=>e.getBoundingClientRect().top>=44 && e.getBoundingClientRect().top<innerHeight))
  }
  const scope = label => at('.lp-scope button').filter({hasText:label}).click()
  const refresh = async () => {
    await at('#lp-refresh').click()
    await at('#lp-refresh:enabled').waitFor()
  }
  const cards=at('.snap-position:visible')
  const snapshotReads=requests.length
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:width===390?844:900})
    await page.emulateMedia({colorScheme:width===390?'light':'dark'})
    assert.ok(await cards.last().evaluate(e=>e.getBoundingClientRect().bottom<innerHeight))
    await at('#risk-only').click()
    assert.equal(await cards.count(),1)
    assert.match(await cards.innerText(),/cbBTC.*USDC/)
    await at('#risk-only').click()
    await scope('Alpha')
    assert.equal(await cards.count(),1)
    assert.match(await cards.innerText(),/3,084.52 USDC \/ WETH/)
    assert.doesNotMatch(await at('#lp-current').textContent(),/Beta|cbBTC/)
    await at('.snap-heading .snap-part').click()
    assert.ok(await at('#balances').evaluate(e=>e.getBoundingClientRect().top>=44 && e.getBoundingClientRect().top<innerHeight))
    const eth=at('.snap-chains details').nth(1)
    await eth.locator('summary').click()
    assert.match(await eth.innerText(),/0.007673191 ETH/)
    assert.doesNotMatch(await eth.innerText(),/120 USDC/)
    await fits()
    await shot(width+'-balances',false)
    await jump('top')
    await scope('Beta')
    assert.equal(await cards.count(),1)
    assert.match(await cards.innerText(),/区间外/)
    await scope('合计')
    await at('.jump-history').click()
    assert.ok(await at('#lp-asof').evaluate(e=>e.getBoundingClientRect().top>=44 && e.getBoundingClientRect().top<innerHeight))
    assert.match(await at('#lp-asof').innerText(),/2027.1.2.*12:00:01.*没更新/)
    assert.equal(await at('#k-pnl').innerText(),'+$7.00')
    assert.equal(await at('#k-hodl').isVisible(),false)
    await at('#benchmarks summary').click()
    assert.ok(await at('#k-hodl').isVisible())
    await fits()
    await shot(width+'-history',false)
    await at('#benchmarks summary').click()
    if(width===390){
      assert.ok(await at('#booked-body').isHidden())
      await at('#booked-toggle').click()
      assert.match(await at('#booked-body').innerText(),/Beta · 核算时没有 LP 仓位/)
      await at('#booked-toggle').click()
    }
    await at('#f-earn > summary').click()
    await at('#pnl-bench [data-bench="eth"]').click()
    await at('#pnl-chart svg').waitFor()
    await fits()
    await at('#pnl-bench [data-bench="usdc"]').click()
    await at('#f-earn > summary').click()
    await jump('tools')
    await jump('top')
    await jump('history')
    await at('#portfolio-nav .back-top').click()
    assert.equal(await page.evaluate(()=>scrollY),0)
  }
  assert.equal(requests.length,snapshotReads)
  await refresh()
  assert.match(await at('#read-notice').innerText(),/暂无新发布/)
  await page.clock.fastForward(21*60000)
  await at('.snap-overview').filter({hasText:'请勿据此做当前决策'}).waitFor()
  assert.equal((await at('#lp-current').innerText()).match(/已过期/g)?.length,1)
  assert.match(await at('.snap-clock').innerText(),/上次快照 01\/03 17:28:26/)
  assert.equal(await at('#risk-only').count(),0)
  assert.deepEqual(await cards.locator('.snap-state').allTextContents(),['当时区间内','当时区间外'])
  for(const width of [390,1280])for(const colorScheme of ['light','dark']){
    await page.setViewportSize({width,height:width===390?844:900})
    await page.emulateMedia({colorScheme})
    await fits()
    await shot(width+'-'+colorScheme+'-expired',false)
  }
  const newer = count => sample(count).map(row=>({...row,at:row.at+21*60000}))
  await publish(newer(12))
  await refresh()
  assert.equal(await cards.count(),12)
  await at('#risk-only').click()
  assert.equal(await cards.count(),4)
  await page.setViewportSize({width:390,height:844})
  await fits()
  await shot('390-filter')
  await jump('history')
  await jump('top')
  await at('#risk-only').click()
  await jump('balances')
  await jump('top')
  const empty = newer(13)
  for(const row of empty)for(const p of row.portfolios)p.positions=[]
  const seed = await decryptView([a,b],original)
  for(const row of seed.summary)row.unpriced=[{symbol:'TEST',held:true}]
  await publish(empty,(await encryptView([a,b],seed)).body)
  await refresh()
  assert.match(await at('.empty-state').innerText(),/无法确认是否空仓/)
  assert.equal(await at('#k-invested').isVisible(),false)
  assert.equal(await at('#k-pnl').isVisible(),false)
  assert.equal(await at('#performance-detail').isVisible(),false)
  assert.match(await at('#earn-title').innerText(),/暂不可用/)
  await fits()
  await shot('390-unpriced')
  const knownEmpty=newer(14)
  for(const row of knownEmpty)for(const p of row.portfolios){
    p.positions=[]
    p.partial=false
    p.coverage={limited:[],unsupported:[]}
  }
  const restored=await decryptView([a,b],original)
  for(const row of restored.summary){
    row.as_of='2027-01-03T09:40:00.000Z'
    row.as_of_cst='2027-01-03 17:40'
  }
  await publish(knownEmpty,(await encryptView([a,b],restored)).body)
  await refresh()
  assert.match(await at('.empty-state').innerText(),/没有活跃的 LP 仓位/)
  assert.doesNotMatch(await at('.snap-overview').innerText(),/暂未更新|无法确认|部分覆盖/)
  assert.equal(await at('#k-pnl').innerText(),'+$7.00')
  assert.ok(await at('#k-pnl').isVisible())
  await shot('390-empty')
  await fits()
  assert.deepEqual(errors,[])
})

test('snapshot continuity: automatic refresh, overlapping replies and wallet isolation', {timeout:120000}, async t=>{
  const {encryptView,decryptView}=await import('../../lib/views.mjs')
  const {createHash}=await import('node:crypto')
  const dir=replay(t,'late').build(), origin=await serve(t,dir)
  const group=[a,b], other=['0x'+'c'.repeat(40),'0x'+'d'.repeat(40)]
  const file='/data/'+(await deriveView(group)).name+'.json'
  const legacy=fs.readFileSync(path.join(dir,file),'utf8')
  const now=Date.parse('2027-01-03T09:30:00Z')
  const make=async(n,addresses=group,body=legacy)=>{
    const pos=(id,manager='Aero V3')=>({manager,id:String(id),staked:n%2===0,inRange:id===44,
      units:'USDC/WETH',spot:id===44?3000:3500+n,low:2500,high:3300,amounts:'0 WETH / 201.123456789 USDC'})
    const list=n===1?[pos(42),pos(43),pos(44)]:n===4?[pos(43),pos(44),pos(42,'Slipstream v1')]:[pos(43),pos(44),pos(42)]
    const current=['base','eth','op','arc'].map((chain,i)=>({
      chain,label:['Base','Ethereum','OP','Arc'][i],number:n,hash:'0x'+String(n).padStart(64,'0'),at:now-5000+n*500,
      portfolios:['a','b'].map(scope=>({scope,balances:[n+' USDC'],partial:false,
        positions:n===7?[]:n===6?(i===0 && scope==='a'?[pos(44)]:[]):
          i===0 && scope==='a'?list:i===1 && scope==='b'?[pos(42)]:[]}))
    }))
    const history=createHash('sha256').update(body).digest('hex')
    const snapshot=JSON.parse((await encryptView(addresses,{history,current,revision:2})).body)
    return {...JSON.parse(body),snapshot}
  }
  const versions=await Promise.all([1,2,3,4,5,6,7].map(n=>make(n)))
  const alt=await encryptView(other,await decryptView(group,legacy))
  const altBody=await make(5,other,alt.body) // identical rendered rows and labels, different addresses
  for(const width of [320,1280,390])for(const colorScheme of ['dark','light']){
    await t.test(width+' '+colorScheme,async t=>{
      const page=await localPage(t),at=s=>page.locator(s)
      await page.setViewportSize({width,height:width===1280?900:844})
      await page.emulateMedia({colorScheme})
      const errors=[]
      page.on('pageerror',e=>errors.push(e.message))
      let version=1, reads=0, hold
      await page.context().route('**/*',async r=>{
        const u=new URL(r.request().url())
        if(u.origin!==origin){errors.push('unexpected outbound request');return r.abort()}
        if(u.pathname==='/data/'+alt.name+'.json')return r.fulfill({json:altBody})
        if(u.pathname!==file)return r.continue()
        reads++
        const captured=version
        if(hold){const gate=hold;hold=null;gate.started.resolve();await gate.release.promise}
        return captured?r.fulfill({json:versions[captured-1]}):r.fulfill({status:503})
      })
      await page.clock.install({time:new Date(now)})
      await page.goto(origin)
      const enter=async list=>{
        await at('#gate-input').fill(list.join('\n'))
        await at('#gate-go').click()
        await at('#lp-current').waitFor()
      }
      await enter(group)
      const risk=at('#risk-only'),wallet=at('.snap-chains details').first()
      const target=at('.snap-position').filter({hasText:'Alpha'}).filter({hasText:'Aero V3 #42'})
      const key=async node=>{await node.focus();await page.keyboard.press('Enter')}
      const act=async()=>{
        if(await risk.getAttribute('aria-pressed')!=='true')await key(risk)
        if(!await wallet.evaluate(el=>el.open))await key(wallet.locator('summary'))
        if(!await target.locator('details').evaluate(el=>el.open))await key(target.locator('summary'))
        else await target.locator('summary').focus()
      }
      const state=()=>page.evaluate(()=>[
        document.querySelector('#risk-only')?.getAttribute('aria-pressed'),
        document.querySelectorAll('.snap-position:not([hidden])').length,
        document.querySelectorAll('.snap-more[open]').length,
        document.querySelector('.snap-chains details').open,
        document.activeElement.matches('.snap-more summary') && document.activeElement.closest('article').textContent.includes('Aero V3 #42')
      ])
      const expected=['true',3,1,true,true]
      await act()
      assert.deepEqual(await state(),expected)
      version=2
      await page.clock.fastForward(181000)
      await page.waitForFunction(()=>dash.data('current').data[0].number===2)
      const success=await state()
      await act()
      version=0
      await page.clock.fastForward(181000)
      await at('.snap-overview').filter({hasText:'读取失败'}).waitFor()
      assert.deepEqual({success,failed:await state()},{success:expected,failed:expected})
      assert.equal(reads,3)
      assert.match(await target.innerText(),/区块 2/)
      assert.deepEqual(await target.locator('summary').evaluate(e=>[document.activeElement===e,document.documentElement.scrollWidth<=innerWidth]),[true,true])
      if(process.env.AERO_CAPTURE==='1'){
        fs.mkdirSync('scratch',{recursive:true})
        await page.screenshot({path:'scratch/continuity-'+width+'-'+colorScheme+'.png'})
      }
      // Keep changes the user made *during* a request. An obsolete reply cannot reset them.
      version=2
      const gate=hold={started:Promise.withResolvers(),release:Promise.withResolvers()}
      const late=page.evaluate(()=>dash.refresh())
      await gate.started.promise
      await page.keyboard.press('Space')
      assert.equal(await at('.snap-more[open]').count(),0)
      await wallet.locator('summary').focus()
      version=3
      assert.equal(await page.evaluate(()=>dash.refresh()),true)
      gate.release.resolve()
      await late
      assert.equal(await at('.snap-more[open]').count(),0)
      assert.ok(await wallet.locator('summary').evaluate(el=>document.activeElement===el && el.parentElement.open))
      assert.match(await wallet.innerText(),/3 USDC/)
      await act()
      version=4
      assert.equal(await page.evaluate(()=>dash.refresh()),true)
      assert.equal(await target.count(),0)
      assert.equal(await at('.snap-more[open]').count(),0)
      assert.ok(await risk.evaluate(el=>document.activeElement===el && el.getAttribute('aria-pressed')==='true'))
      version=5
      assert.equal(await page.evaluate(()=>dash.refresh()),true)
      assert.equal(await target.count(),1)
      assert.equal(await at('.snap-more[open]').count(),0)
      await act()
      const scope=label=>at('.lp-scope button').filter({hasText:label}).click()
      await scope('Alpha')
      assert.equal(await risk.getAttribute('aria-pressed'),'false')
      assert.equal(await at('#lp-current details[open]').count(),0)
      await scope('合计')
      assert.equal(await at('#lp-current details[open]').count(),0)
      await act()
      await at('#site-switch').click()
      await page.goBack()
      await at('#lp-current').waitFor()
      assert.equal(await risk.getAttribute('aria-pressed'),'true')
      assert.equal(await target.locator('details[open]').count(),1)
      await at('#site-switch').click()
      await enter(other)
      assert.deepEqual(await page.evaluate(()=>dash.current()),other)
      assert.equal(await risk.getAttribute('aria-pressed'),'false')
      assert.equal(await at('#lp-current details[open]').count(),0)
      await at('#site-switch').click()
      await enter(group)
      await act()
      version=6 // no remaining match, keep a visible way out of the filter
      assert.ok(await page.evaluate(()=>dash.refresh()))
      assert.ok(await risk.evaluate(el=>el===document.activeElement && el.innerText==='查看全部'))
      assert.match(await at('.snap-overview').innerText(),/已核实的仓位均在区间内/)
      assert.equal(await at('.snap-more[open]').count(),0)
      await page.keyboard.press('Enter')
      assert.equal(await at('.snap-position:visible').count(),1)
      await key(at('.snap-more summary'))
      version=7
      assert.ok(await page.evaluate(()=>dash.refresh()))
      assert.equal(await at('.snap-position').count(),0)
      assert.ok(await at('.snap-heading h2').evaluate(el=>document.activeElement===el))
      assert.equal(await at('#k-pnl').innerText(),'+$7.00')
      assert.deepEqual(errors,[])
    })
  }
})
