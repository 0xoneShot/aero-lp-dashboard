// Import the real pricing module only in this test process's scratch directory.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const cwd = process.cwd(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aero-quotes-'))
test.after(() => {
  process.chdir(cwd)
  fs.rmSync(tmp, { recursive: true, force: true })
})
process.chdir(tmp)
process.env.AERO_CONFIG = '{"wallets":[]}'
globalThis.fetch = async () => { throw new Error('unexpected network request') }

const { BTC_FEED, TOKENS, WETH, AERO, PRICE, ALL_TOKENS } = await import('../../lib/config.mjs')
const { client } = await import('../../lib/rpc.mjs')
const { usdOf, pricedUsd } = await import('../../lib/prices.mjs')
const btc = Object.keys(TOKENS).find((k) => TOKENS[k].symbol === 'cbBTC')

const block = 56014926
const feeds = [...new Set(Object.values(ALL_TOKENS).map((x) => x.price).filter((p) => p.startsWith('feed:')))]
const sources = JSON.stringify([PRICE, feeds])
fs.mkdirSync('data/cache', { recursive: true })

test('only unsupported tokens may have nonzero units with no valuation', () => {
  for (const [token, key] of [['ETH', 'eth'], [WETH, 'eth'], [AERO, 'aero'], [btc, BTC_FEED]]) {
    for (const quote of [undefined, null, 0, -1, NaN, Infinity, -Infinity, '60000']) {
      assert.equal(usdOf(token, 0n, { [key]: quote }), 0)
      for (const raw of [-1n, 1n]) assert.throws(() => usdOf(token, raw, { [key]: quote }), /required price/)
    }
  }
  assert.equal(usdOf('unsupported', 1n, {}), null)
  assert.equal(usdOf(btc, -100000n, { [BTC_FEED]: 60000 }), -60)
  assert.throws(() => pricedUsd(2, Number.MAX_VALUE), /invalid dollar value/)
  assert.throws(() => pricedUsd(1e-8, Number.MIN_VALUE), /invalid dollar value/)
})

test('bad historic quotes are retried individually, coalesced and kept once recovered', async () => {
  const row = { block, eth: 2500, usd: 1, aero: 1, ...Object.fromEntries(feeds.map((k) => [k, 60000])) }
  let calls = 0, answer = 0n
  client.readContract = async ({ address, functionName, blockNumber }) => {
    assert.equal(functionName, 'latestRoundData')
    assert.equal('feed:' + address, BTC_FEED)
    assert.equal(blockNumber, BigInt(block))
    calls++
    return [1n, answer]
  }
  for (const [i, bad] of [null, 0, -5, '50000', 1e307, Number.MIN_VALUE].entries()) {
    const prices = { [block]: { ...row, [BTC_FEED]: bad } }
    fs.writeFileSync('data/cache/prices.json', JSON.stringify({ sources, prices }))
    const { pricesAt, savePrices } = await import(`../../lib/prices.mjs?bad=${i}`)
    calls = 0
    for (answer of [0n, -1n, NaN, Infinity]) {
      const p = await pricesAt(block)
      assert.equal(p[BTC_FEED], null)
      assert.throws(() => usdOf(btc, 1n, p), /required price/)
    }
    answer = 60000_00000000n
    const reads = await Promise.all([pricesAt(block), pricesAt(block)])
    assert.deepEqual(reads, [row, row])
    assert.equal(calls, 5)
    await savePrices(block)
    const restarted = await import(`../../lib/prices.mjs?good=${i}`)
    assert.deepEqual(await restarted.pricesAt(block), row)
    assert.equal(calls, 5)
  }
})

test('impossible cached pool prices trigger fresh pool reads before valuing holdings', async () => {
  let rereads = 0
  client.readContract = async ({ address, functionName }) => {
    if (functionName === 'latestRoundData') return [1n, 60000_00000000n]
    if (functionName === 'getReserves') return [10n ** 18n, 1_000000n]
    assert.equal(functionName, 'slot0')
    if (address !== PRICE.ethPool) return [0n]
    rereads++
    return [2n ** 96n / 20000n]
  }
  for (const key of ['eth', 'aero']) {
    for (const bad of [null, 0, -1, 1e307, Number.MIN_VALUE]) {
      const prices = { [block]: { block, usd: 1, eth: 2500, aero: 1, [key]: bad } }
      fs.writeFileSync('data/cache/prices.json', JSON.stringify({ sources, prices }))
      const { pricesAt } = await import(`../../lib/prices.mjs?pool=${key}-${bad}`)
      rereads = 0
      const p = await pricesAt(block)
      assert.equal(rereads, 1)
      assert.equal(usdOf(AERO, 10n ** 18n, p), 1)
      assert.equal(usdOf('ETH', 10n ** 18n, p), 2500)
    }
  }
})
