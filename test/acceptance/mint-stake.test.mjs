import assert from 'node:assert/strict'
import test from 'node:test'
import { replay } from './replay.mjs'

const prefix = 'direct-collect-route-batch-refund'

test('mint, stake, refund and an independent same-block pool trade', t => {
  const run = replay(t, prefix)
  assert.ok(run.ok)
  const check = () => {
    const daily = run.json('out/daily.json').find(x => x.scope === 'a')
    const summary = run.json('out/summary.json').find(x => x.scope === 'a')
    // $800 opening cash plus WETH and $0.01 gas, one $200 external inflow.
    // $502 leaves for the mint and $2 returns. No fees are paid at deposit.
    for (const row of [daily, summary]) {
      assert.equal(row.wallet_usd, 500)
      assert.equal(row.invested_usd, 1192.73)
      assert.equal(row.pnl_usd, 4.99)
    }
    assert.equal(daily.earn_fee_usd, 0)
  }
  check()
  run.hourly()
  check()
})

test('a refund cannot cover missing custody, broken receipts or unrelated funds', async t => {
  const run = replay(t)
  for (const fault of ['extra', 'unknown', 'short', 'pool-gap', 'dust', 'stake', 'impostor', 'clone',
    'voter', 'units', 'order', 'owner', 'history', 'factory', 'fork', 'payment', 'side', 'duplicate',
    'other-holder', 'receipt']) await t.test(fault, () => {
    run.rejectNext(prefix + '-' + fault, { hourly: true, reason: /unverified (direct collect|position history)/ })
  })
})

test('a recovered short history window still requires complete independent evidence', async t => {
  const scenario = prefix + '-index-recovered'
  const run = replay(t, scenario)
  assert.ok(run.ok, 'fresh must recover the complete history')
  for (const mode of ['fresh-', 'safe-']) {
    if (mode === 'safe-') run.hourly()
    for (const [n, endpoint] of [0, 1, 0].entries()) assert.ok(run.hit(mode + scenario + '-attempt-' + n + '-' + endpoint))
    const row = run.json('out/daily.json').find(x => x.scope === 'a')
    assert.equal(row.wallet_usd, 500)
    assert.equal(row.invested_usd, 1192.73)
    assert.equal(row.pnl_usd, 4.99)
    assert.equal(row.earn_fee_usd, 0)
  }
  for (const suffix of ['down', 'gap']) await t.test(suffix, () => {
    const fault = prefix + '-index-' + suffix
    run.rejectNext(fault, { hourly: true, reason: /unverified position history/,
      diagnostic: 'HISTORY lib/collect-history.mjs#collectHistory' })
    for (const mode of ['fresh-', 'safe-']) {
      assert.ok(run.hit(mode + fault + '-attempt-2-0'))
      assert.ok(!run.hit(mode + fault + '-attempt-3-1'))
    }
  })
})
