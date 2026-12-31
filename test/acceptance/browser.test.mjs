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
