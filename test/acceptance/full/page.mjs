import fs from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { a, b } from '../replay.mjs'
import { decryptView, deriveView } from '../../../lib/views.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

export async function verifyPage(w, data, wallets=[{key:'a',label:'Alpha',address:a},{key:'b',label:'Beta',address:b}]) {
  const keys=wallets.map(x=>x.key), all=wallets.map(x=>x.address)
  const sets=wallets.map(x=>[[x.address],[x.key]])
  const combined=wallets.length>1
  if(combined) sets.push([all,[...keys,'total']])
  const current=data.summary.find(x=>x.scope===(combined?'total':keys[0]))
  const files = new Map()
  for (const file of ['index.html', 'vendor/d3.min.js', 'favicon.svg', 'apple-touch-icon.png', 'manifest.webmanifest']) {
    files.set('/' + file, w.f('public/' + file))
  }
  for (const [addresses, scopes] of sets) {
    const { name } = await deriveView(addresses)
    const path = '/data/' + name + '.json'
    const body = w.read('public' + path)
    const view = await decryptView(addresses, body)
    assert.deepEqual(view.daily, data.daily.filter(r => scopes.includes(r.scope)))
    assert.deepEqual(view.summary.map(x => x.scope), data.summary.filter(r => scopes.includes(r.scope)).map(x => x.scope))
    for (const row of view.summary) {
      const orig = data.summary.find(x => x.scope === row.scope)
      assert.equal('cost_from' in row, false)
      for (const field of ['as_of', 'pnl_usd', 'invested_usd', 'value_usd', 'earn_total_usd']) assert.equal(row[field], orig[field])
    }
    files.set(path, w.f('public' + path))
  }
  assert.equal(fs.readdirSync(w.f('public/data')).length, sets.length)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking'] })
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Asia/Shanghai' })
    page.setDefaultTimeout(6000)
    const origin = 'http://127.0.0.1'
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      const path = url.origin === origin && files.get(url.pathname)
      return path ? route.fulfill({ path }) : route.abort()
    })
    await page.clock.setFixedTime(new Date(Date.parse(current.as_of)+60000))
    await page.goto(origin + '/index.html')
    await page.locator('#gate-input').fill(all.join('\n'))
    await page.locator('#gate-go').click()
    for (const [scope, label] of combined ? [['total', null],...wallets.map(x=>[x.key,x.label])] : [[keys[0],null]]) {
      if (label) await page.locator('.lp-scope button').filter({ hasText: new RegExp('^'+label+'$') }).click()
      const row = data.summary.find(x => x.scope === scope)
      const day = data.daily.findLast(x => x.scope === scope)
      for (const k of ['value_usd','invested_usd','pnl_usd']) assert.equal(row[k],day[k])
      const fmt = n => Math.round(n).toLocaleString('en-US')
      const figures = '现值 $' + fmt(row.value_usd) + '，投入 $' + fmt(row.invested_usd)
      await page.locator('#k-invested').filter({ hasText: figures }).waitFor()
      assert.equal(await page.locator('#lp-asof').innerText(), '数据截至 '+Number(row.as_of_cst.slice(5,7))+'/'+Number(row.as_of_cst.slice(8,10))+' '+row.as_of_cst.slice(11,16))
      // The display rounds magnitudes >= 100 to whole dollars. The
      // underlying encrypted view and accounting checks still use cents.
      const usd = n => {
        const digits = Math.abs(n) >= 100 ? 0 : 2
        return n.toLocaleString('en-US', { style:'currency', currency:'USD', minimumFractionDigits:digits, maximumFractionDigits:digits })
      }
      assert.equal(await page.locator('#k-pnl').innerText(), (row.pnl_usd > 0 ? '+' : '') + usd(row.pnl_usd))
      assert.equal(await page.locator('#k-earn').innerText(), usd(row.earn_total_usd))
    }
  } finally { await browser.close() }
}
