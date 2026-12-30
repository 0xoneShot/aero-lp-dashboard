import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { deriveView, decryptView } from '../../lib/views.mjs'
import { a, b, replay } from './replay.mjs'

function amounts(view, invested, value) {
  assert.equal(view.invested_usd, invested, 'net capital')
  assert.equal(view.value_usd, value, 'assets at the common cutoff')
  assert.equal(view.pnl_usd, 7, 'only the fee is profit')
}

function rows(t, scenario) {
  const run = replay(t, scenario)
  assert.ok(run.ok && run.hit('rechecked'))
  if (scenario === 'late' || scenario === 'on-time') assert.ok(run.hit('op-deposit'))
  const [daily, summary] = ['daily', 'summary'].map((name) => {
    const data = run.json('out/' + name + '.json')
    assert.deepEqual(data.map((r) => r.scope).sort(), ['a', 'b', 'total'])
    return Object.fromEntries(data.map((r) => [r.scope, r]))
  })
  assert.equal(summary.a.as_of, '2027-01-02T04:00:01.000Z')
  assert.equal(daily.a.block, 56036527)
  assert.equal(daily.a.partial, true)
  return { daily, summary, run }
}

test('opening $800 + deposit $200, $500 moved to LP, $7 fees still uncollected', (t) => {
  const { daily, summary } = rows(t, 'normal')
  for (const data of [daily, summary]) {
    amounts(data.a, 1000, 1007)
    amounts(data.total, 3500, 3507)
    assert.equal(data.a.lp_usd, 500)
    assert.equal(data.a.wallet_usd, 500)
    assert.equal(data.b.pnl_usd, 0)
  }
  assert.equal(summary.a.fees_unclaimed_usd, 7)
  assert.equal(summary.a.earn_total_usd, 7)
  assert.equal(daily.a.earn_fee_usd, 7)
  assert.equal(daily.a.pnl_day_usd, 7)
  assert.equal(daily.a.lp_price_day_usd, 0)
  assert.equal(daily.a.lp_pnl_day_usd, 7)
  assert.equal(daily.a.idle_day_usd, 0)
})

// A missing transfer in an otherwise valid scan can survive balance and curve checks.
// Use the same outside expectation even when summary and daily agree with one another.
test('reject a dropped deposit and compare the public artifacts for both histories', async (t) => {
  const good = rows(t, 'normal'), bad = rows(t, 'omit-deposit')
  assert.equal(bad.summary.a.pnl_usd, 207)
  assert.throws(() => amounts(bad.summary.a, 1000, 1007), /net capital/)

  async function published({ run, summary, daily }) {
    const root = run.build(), sizes = {}
    for (const [list, scopes] of [[[a], ['a']], [[b], ['b']], [[a, b], ['a', 'b', 'total']]]) {
      const file = (await deriveView(list)).name + '.json'
      const body = fs.readFileSync(path.join(root, 'data', file), 'utf8')
      const view = await decryptView(list, body)
      assert.deepEqual(view.summary, scopes.map((k) => summary[k]))
      assert.deepEqual(view.daily, scopes.map((k) => daily[k]))
      sizes[file] = Buffer.byteLength(body)
    }
    assert.deepEqual(fs.readdirSync(path.join(root, 'data')).sort(), Object.keys(sizes).sort())
    return sizes
  }
  assert.deepEqual(await published(good), await published(bad), 'one transfer leaked via view names or sizes')
})

for (const [scenario, marker] of [['stale', 'stale'], ['no-aero', 'no-aero'], ['reorg', 'rechecked']]) {
  test(scenario + ': reject fresh pass, suppress diagnostics and restore the safe scan', (t) => {
    const run = replay(t, scenario)
    assert.ok(run.hit(marker), 'the fault was exercised')
    assert.equal(run.ok, false)
  })
}

test('OP deposit exactly at cutoff counts as capital', (t) => {
  const { daily, summary } = rows(t, 'on-time')
  for (const data of [daily, summary]) amounts(data.a, 1091, 1098)
})

test('one cbBTC with a valid quote stays in both opening capital and assets', (t) => {
  const { daily, summary } = rows(t, 'priced')
  for (const data of [daily, summary]) amounts(data.a, 61000, 61007)
})

test('OP deposit ten seconds after cutoff must not inflate profit', (t) => {
  const { daily, summary } = rows(t, 'late')
  for (const data of [daily, summary]) amounts(data.a, 1000, 1007)
})

test('missing current cbBTC feed must not silently erase a held coin', (t) => {
  const run = replay(t, 'missing')
  assert.ok(run.hit('missing'))
  if (!run.ok) return // A rejected fresh pass is safe.
  for (const name of ['daily', 'summary']) {
    const row = run.json('out/' + name + '.json').find((r) => r.scope === 'a')
    assert.equal(row.invested_usd, 61000)
    // With no replacement quote, both numbers must be unavailable.
    assert.equal(row.pnl_usd, null, 'cannot report a numeric loss without a quote')
    assert.equal(row.value_usd, null)
  }
})
