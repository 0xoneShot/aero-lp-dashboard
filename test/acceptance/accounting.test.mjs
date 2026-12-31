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

test('direct collect: only the LP owner earns the fee when the pool pays another wallet', (t) => {
  const { daily, summary, run } = rows(t, 'direct-collect')
  assert.ok(run.hit('logs') && run.hit('fresh-receipt'))
  for (const data of [daily, summary]) {
    const figures = (r) => [r.invested_usd, r.value_usd, r.pnl_usd]
    // A holds $500 cash and $400 LP. Only A paid $0.01 of gas.
    assert.deepEqual(figures(data.a), [893.01, 900, 6.99])
    assert.deepEqual(figures(data.b), [2607, 2607, 0])
    assert.deepEqual(figures(data.total), [3500.01, 3507, 6.99])
    assert.equal(data.a.lp_usd, 400)
  }
  assert.equal(daily.a.earn_fee_usd, 7)
  assert.equal(daily.b.earn_fee_usd, 0)
  assert.equal(summary.a.fees_unclaimed_usd, 0)
  assert.equal(summary.total.to_check_count, 0)
  const payments = run.json('out/flows.json').filter((f) => f.block === 56036502)
  assert.deepEqual(payments.map((f) => [f.scope, f.kind, f.amount, f.asset, f.cp]),
    [['a', 'between', -107, 'USDC', b], ['b', 'between', 107, 'USDC', a]])
  run.rejectNext('direct-collect-missing', { hourly: true, reason: /unverified direct collect/ })
  assert.ok(run.hit('safe-receipt'))
})

for (const [kind, lp, invested, received] of [
  ['fees', 500, 993.01, 7], ['split', 400, 893.01, 107],
  ['partial', 493, 993.01, 7], ['route-batch-partial', 493, 993.01, 7],
]) {
  test('direct collect ' + kind + ': verify fees and principal on fresh and hourly reads', (t) => {
    const scenario = 'direct-collect-' + kind
    const { run } = rows(t, scenario)
    for (const mode of ['fresh', 'safe']) {
      if (mode === 'safe') run.hourly()
      for (const marker of ['positions', 'transfers']) assert.ok(run.hit(mode + '-' + scenario + '-' + marker))
      assert.ok(run.hit('owner-before') && run.hit('owner-after'))
      for (const file of ['daily', 'summary']) {
        const data = Object.fromEntries(run.json('out/' + file + '.json').map((r) => [r.scope, r]))
        const figures = (r) => [r.invested_usd, r.value_usd, r.pnl_usd]
        const outstandingFees = kind.endsWith('partial') ? 7 : 0
        assert.deepEqual(figures(data.a), [invested, 500 + lp + outstandingFees, 6.99])
        assert.deepEqual(figures(data.b), [2500 + received, 2500 + received, 0])
        assert.deepEqual(figures(data.total), [3500.01, 3507, 6.99])
        assert.equal(data.a.lp_usd, lp)
        if (file === 'daily') assert.deepEqual([data.a.earn_fee_usd, data.a.lp_price_day_usd], [7, 0])
        else assert.deepEqual([data.a.earn_total_usd, data.a.fees_unclaimed_usd], [7, outstandingFees])
      }
    }
  })
}

// A router is the transaction target, never the position manager. The
// beneficiary pays gas only when they sent the transaction. Returned principal
// must not turn into fees or a new deposit, even for an operator.
for (const [kind, lp, cash, invested, received, profit] of [
  ['batch-all', 0, 500, 493.01, 507, 6.99],
  ['batch', 400, 500, 893.01, 107, 6.99],
  ['batch-fees', 500, 507, 1000.01, 0, 6.99],
  ['self', 400, 607, 1000.01, 0, 6.99],
  ['fees', 500, 507, 1000.01, 0, 6.99],
  ['split', 400, 500, 893.01, 107, 6.99],
  ['delegate', 400, 500, 893, 107, 7],
]) {
  test('routed collect ' + kind + ': prove pool payment, holder and principal on both passes', (t) => {
    const scenario = 'direct-collect-route-' + kind
    const { run } = rows(t, scenario)
    for (const mode of ['fresh', 'safe']) {
      if (mode === 'safe') run.hourly()
      if (kind.startsWith('batch')) assert.ok(run.hit(mode + '-' + scenario + '-batch-proof'))
      for (const marker of ['positions', 'transfers', 'receipt-proof', 'factory']) assert.ok(run.hit(mode + '-' + scenario + '-' + marker), marker)
      for (const file of ['daily', 'summary']) {
        const data = Object.fromEntries(run.json('out/' + file + '.json').map((r) => [r.scope, r]))
        const figures = (r) => [r.invested_usd, r.value_usd, r.pnl_usd]
        assert.deepEqual(figures(data.a), [invested, cash + lp, profit])
        assert.deepEqual(figures(data.b), [2500 + received, 2500 + received, 0])
        assert.deepEqual(figures(data.total), [kind === 'delegate' ? 3500 : 3500.01, 3507, profit])
        assert.deepEqual([data.a.lp_usd, data.a.wallet_usd], [lp, cash])
        if (file === 'daily') assert.deepEqual([data.a.earn_fee_usd, data.b.earn_fee_usd, data.a.lp_price_day_usd], [7, 0, 0])
        else assert.deepEqual([data.a.earn_total_usd, data.a.fees_unclaimed_usd, data.total.to_check_count], [7, 0, 0])
      }
      const flows = run.json('out/flows.json').filter((f) => f.block === 56036502)
      assert.deepEqual(flows.map((f) => [f.scope, f.kind, f.amount, f.asset, f.cp]),
        received ? [['a', 'between', -received, 'USDC', b], ['b', 'between', received, 'USDC', a]] : [])
    }
  })
}

test('gateway 502: keep injected error details out of both public update streams and preserve reports', (t) => {
  const { run } = rows(t, 'normal')
  run.rejectGateway()
  assert.ok(run.hit('gateway-502'))
})

test('public hourly diagnostics distinguish route gates without exposing the receipt', (t) => {
  const { run } = rows(t, 'normal')
  for (const [variant, gate, detail = ''] of [
    ['unknown-log', 'EVENT_SET', ' role=OTHER family=NONE multiple=false unknown=true funds=false constraint=UNKNOWN_ONLY'],
    ['imitation', 'EVENT_SET', ' role=OTHER family=NONE multiple=false unknown=true funds=false constraint=ROLE_OR_ABI'],
    ['approval', 'EVENT_APPROVAL', ' role=MANAGER family=MANAGER_APPROVAL multiple=false unknown=false funds=false constraint=SINGLE_KNOWN'],
    ['context', 'CALL_CONTEXT'], ['cross-marker', 'EVENT_METADATA'], ['batch-duplicate', 'EVENT_BATCH'],
    ['batch-sweep', 'BATCH_PLAN'], ['batch-target', 'BATCH_PLAN'], ['batch-fork', 'BATCH_INPUT'],
  ]) {
    run.rejectNext('direct-collect-route-' + variant, {
      hourly: true, reason: /unverified direct collect/, diagnostic: gate + ' lib/collect.mjs#linkDirectCollects' + detail,
    })
  }
})

test('public hourly diagnostics separate identical mixed failures without accepting any of them', (t) => {
  const { run } = rows(t, 'normal')
  const prefix = 'EVENT_SET lib/collect.mjs#linkDirectCollects role=MIXED family=MIXED multiple=true unknown=true funds=true constraint=MIXED_UNKNOWN'
  for (const [variant, detail] of [
    ['batch-stake', 'primary=LIQUIDITY context=CL_PAIR'],
    // The same shape can coexist with an independent payment. It must
    // never confer permission to settle or reveal the other wallet.
    ['batch-stake-extra', 'primary=LIQUIDITY context=CL_PAIR'],
    ['batch-stake-unmapped', 'primary=LIQUIDITY context=CL_PARTIAL'],
    ['batch-topup', 'primary=LIQUIDITY context=POOL_MINT'],
    ['mixed-wrap', 'primary=WRAP context=UNKNOWN'],
    ['mixed-swap', 'primary=POOL_SWAP context=UNKNOWN'],
  ]) {
    const scenario = 'direct-collect-route-' + variant
    run.rejectNext(scenario, {
      hourly: true, reason: /unverified direct collect/, diagnostic: prefix + ' ' + detail,
    })
    for (const mode of ['fresh', 'safe']) {
      assert.ok(run.hit(mode + '-' + scenario + '-receipt-proof'))
      assert.ok(!run.hit(mode + '-' + scenario + '-batch-proof'))
    }
  }
})

test('public hourly diagnostics distinguish mixed extra families and preserve every report', (t) => {
  const { run } = rows(t, 'normal')
  for (const [variant, gate, detail] of [
    ['mixed-known', 'EVENT_SET', 'role=MIXED family=MIXED multiple=true unknown=false funds=false constraint=MIXED_KNOWN'],
    ['mixed-unknown', 'EVENT_SET', 'role=MIXED family=MANAGER_APPROVAL multiple=true unknown=true funds=false constraint=MIXED_UNKNOWN'],
    ['mixed-funds', 'EVENT_SET', 'role=MIXED family=MIXED multiple=true unknown=false funds=true constraint=MIXED_KNOWN'],
    ['same-gate', 'EVENT_TOKEN', 'role=OTHER family=MIXED multiple=true unknown=false funds=true constraint=MIXED_KNOWN'],
    ['injected-log', 'EVENT_SET', 'role=OTHER family=NONE multiple=false unknown=true funds=false constraint=UNKNOWN_ONLY'],
  ]) {
    const scenario = 'direct-collect-route-' + variant
    run.rejectNext(scenario, {
      hourly: true, reason: /unverified direct collect/, diagnostic: gate + ' lib/collect.mjs#linkDirectCollects ' + detail,
    })
    for (const mode of ['fresh', 'safe']) assert.ok(run.hit(mode + '-' + scenario + '-receipt-proof'))
  }
})

for (const [faults, reason] of [
  [['no-marker', 'double-marker', 'batch-extra'], /unverified direct collect/],
  [['extra', 'outgoing', 'hidden', 'masked', 'unavailable'], /unverified direct collect/],
  [['entry', 'manager', 'pool', 'ticks', 'recipient', 'tokens'], /unverified direct collect/],
  [['id', 'duplicate', 'missing', 'burn', 'truncated', 'delegate-truncated'], /unverified direct collect/],
  [['batch-not-empty', 'batch-cap'], /unverified position history/],
  [['owner', 'factory', 'fork'], /unverified position history/],
]) {
  test('routed collect preserves the prior results for ' + faults.join(', '), (t) => {
    const { run } = rows(t, 'normal')
    for (const fault of faults) {
      const scenario = 'direct-collect-route-' + fault
      run.rejectNext(scenario, { hourly: true, reason })
      if (['masked', 'unavailable', 'delegate-truncated'].includes(fault)) {
        for (const mode of ['fresh', 'safe']) assert.ok(run.hit(mode + '-' + scenario + '-pool-check'))
      }
    }
  })
}

for (const fault of ['wrong-owner', 'missed-decrease', 'truncated', 'short', 'short-fees', 'falling-debt', 'conflict']) {
  test('direct collect ' + fault + ': refuse both passes and keep every previous report', (t) => {
    const { run } = rows(t, 'normal')
    const scenario = 'direct-collect-' + fault
    run.rejectNext(scenario, { hourly: true, reason: fault === 'truncated' ? /unverified direct collect/ : /unverified position history/ })
    for (const mode of ['fresh', 'safe']) {
      assert.ok(run.hit(mode + '-receipt'))
      if (fault === 'conflict') assert.ok(run.hit(mode + '-conflict'))
      if (fault !== 'truncated') assert.ok(run.hit(mode + '-' + scenario + '-transfers') && run.hit(mode + '-' + scenario + '-positions'))
    }
    amounts(run.json('out/summary.json').find((r) => r.scope === 'total'), 3500, 3507)
  })
}

test('an unrelated external payment of the same 107 to B is capital on both passes', (t) => {
  const { run } = rows(t, 'external-incoming')
  for (const mode of ['fresh', 'safe']) {
    if (mode === 'safe') run.hourly()
    const summary = Object.fromEntries(run.json('out/summary.json').map((r) => [r.scope, r]))
    amounts(summary.total, 3607, 3614)
    assert.deepEqual([summary.b.invested_usd, summary.b.value_usd, summary.b.pnl_usd], [2607, 2607, 0])
    const payments = run.json('out/flows.json').filter((f) => f.block === 56036502)
    assert.deepEqual(payments.map((f) => [f.scope, f.kind, f.amount, f.asset]), [['b', 'transfer', 107, 'USDC']])
  }
})

test('a dropped deposit cannot replace the last good output or advance the hourly scan', (t) => {
  const good = rows(t, 'normal')
  good.run.rejectNext('omit-deposit', { hourly: true, diagnostic: 'BALANCE lib/reconcile.mjs#reconcileBalances' })
  amounts(good.run.json('out/summary.json').find((r) => r.scope === 'a'), 1000, 1007)
  // Even a self-consistent old result is wrong if capital is understated.
  const wrong = { ...good.summary.a, invested_usd: good.summary.a.invested_usd - 200 }
  wrong.pnl_usd = wrong.value_usd - wrong.invested_usd
  assert.equal(wrong.pnl_usd, 207)
  assert.throws(() => amounts(wrong, 1000, 1007), /net capital/)
})

test('one more legitimate transfer does not change public artifacts or view isolation', async (t) => {
  const good = rows(t, 'normal'), more = rows(t, 'withdraw')
  amounts(more.summary.a, 875, 882)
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
  assert.deepEqual(await published(good), await published(more), 'one transfer leaked via view names or sizes')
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
  const { daily, summary, run } = rows(t, 'priced')
  assert.equal(summary.a.btc_pool_compare.pools[0].tvl_usd, 62500)
  // A later failed recheck happens after the pipeline wrote a new candidate.
  run.rejectNext('reorg')
  amounts(run.json('out/summary.json').find((r) => r.scope === 'a'), 61000, 61007)
  for (const data of [daily, summary]) amounts(data.a, 61000, 61007)
})

test('OP deposit ten seconds after cutoff must not inflate profit', (t) => {
  const { daily, summary } = rows(t, 'late')
  for (const data of [daily, summary]) amounts(data.a, 1000, 1007)
})

for (const [scenario, marker] of [
  ['missing', 'missing'], ['zero-quote', 'missing'], ['negative', 'missing'], ['nonfinite', 'missing'],
  ['fees-missing', 'missing-wbtc'], ['lp-wbtc-missing', 'missing-wbtc'], ['opening', 'retried'],
]) {
  test(scenario + ': unusable required quote stops the pass before writing any accounting output', (t) => {
    const run = replay(t, scenario)
    assert.ok(run.hit(marker), 'the faulty source was exercised')
    assert.equal(run.ok, false)
    assert.equal(run.hit('out/summary.json'), false)
    assert.equal(run.hit('out/daily.json'), false)
  })
}

test('a historical null is retried and the recovered price values opening capital', (t) => {
  const { summary, daily, run } = rows(t, 'recovered')
  assert.ok(run.hit('retried'))
  for (const data of [daily, summary]) amounts(data.a, 61000, 61007)
})

test('missing BTC with zero wallet units leaves pool TVL unavailable and wallet figures valid', (t) => {
  const { summary, run } = rows(t, 'unused')
  assert.ok(run.hit('missing') && run.hit('missing-wbtc'))
  amounts(summary.a, 1000, 1007)
  assert.equal(summary.a.btc_usd, null)
  assert.equal(summary.a.btc_pool_compare.pools[0].tvl_usd, null)
})

test('one WBTC moves from opening balance into the LP at $60,000 without creating profit', (t) => {
  const { daily, summary } = rows(t, 'lp-wbtc-priced')
  for (const data of [daily, summary]) {
    amounts(data.a, 61000, 61007)
    assert.equal(data.a.lp_usd, 60000)
    assert.equal(data.a.wallet_usd, 1000)
  }
})

test('uncollected fees include 0.001 WBTC at $60,000 and 7 USDC', (t) => {
  const { summary, daily } = rows(t, 'fees-priced')
  assert.equal(daily.a.earn_fee_usd, 67)
  assert.equal(summary.a.fees_unclaimed_usd, 67)
  assert.equal(summary.a.value_usd, 1067)
})

test('on a slower Base tip a future OP withdrawal affects neither assets nor capital', (t) => {
  const run = replay(t, 'outgoing')
  assert.ok(run.ok && run.hit('rechecked'))
  const summary = run.json('out/summary.json').find((s) => s.scope === 'a')
  assert.equal(summary.as_of, '2027-01-02T03:59:59.000Z')
  amounts(summary, 1091, 1098)
  assert.equal(run.json('out/events.json').some((e) => e.chain === 'op'), false)
})

test('when the earliest tip falls between Base blocks, the displayed Base time wins', (t) => {
  const { summary, run } = rows(t, 'off-grid')
  assert.ok(run.hit('op-deposit') && run.hit('last-at-cutoff'))
  amounts(summary.a, 1000, 1007)
})

test('a midnight deposit belongs to the new Beijing day even between Base blocks', (t) => {
  const run = replay(t, 'midnight')
  assert.ok(run.ok && run.hit('op-deposit'))
  const days = run.json('out/daily.json').filter((d) => d.scope === 'a')
  assert.deepEqual(days.map((d) => [d.day, d.invested_usd, d.value_usd, d.pnl_day_usd]), [
    ['2027-01-01', 800, 800, 0], ['2027-01-02', 1091, 1098, 7],
  ])
})

for (const settled of [false, true]) {
  test(settled ? 'bridge arrival: charge only the $1 fee' : 'Base slowest: leave the full $100 in transit', (t) => {
    const run = replay(t, settled ? 'bridge-settled' : 'bridge-pending')
    assert.ok(run.ok && run.hit('rechecked'))
    const day = run.json('out/daily.json').find((r) => r.scope === 'a')
    assert.equal(day.lp_pnl_day_usd, 7)
    assert.equal(day.wallet_usd, settled ? 499 : 500)
    assert.equal(day.invested_usd, 1000)
    assert.equal(day.value_usd, settled ? 1006 : 1007)
    assert.equal(day.pnl_usd, settled ? 6 : 7)
    const events = run.json('out/events.json').filter((e) => e.kind.startsWith('跨链'))
    assert.deepEqual(events.map((e) => e.kind), settled ? ['跨链转入', '跨链转出'] : ['跨链转出'])
    const transit = run.json('out/holdings.json').filter((r) => r.place === '挂单或跨链途中')
    assert.deepEqual(transit.map((r) => r.value_usd), settled ? [] : [100])
  })
}

for (const [scenario, reason] of Object.entries({
  'omit-deposit': 'wallet balance', 'omit-withdraw': 'wallet balance', 'omit-op': 'wallet balance',
  'offset-days': 'wallet balance', partial: 'incomplete wallet scan',
  // A direct manager call now fails before per-event reconciliation.
  // The same payment through a router must still fail at the original gate.
  'mixed-lp': 'unverified direct collect', 'mixed-lp-router': 'one-sided internal',
  'mixed-swap': 'ambiguous payment', 'routed-swap': 'ambiguous payment', 'mixed-dust': 'ambiguous payment',
  'direct-collect-extra': 'unverified direct collect',
  'direct-collect-no-decrease': 'unverified direct collect', 'direct-collect-no-manager': 'unverified direct collect',
  'direct-collect-wrong-id': 'unverified direct collect',
  'direct-collect-owner-conflict': 'unverified position history', 'direct-collect-bad-liquidity': 'unverified position history',
})) {
  test(scenario + ': incomplete or ambiguous evidence must not produce an accounting result', (t) => {
    const run = replay(t, scenario)
    assert.equal(run.ok, false)
    for (const name of ['summary', 'daily', 'attribution', 'positions', 'holdings', 'events', 'flows']) {
      assert.equal(run.hit('out/' + name + '.json'), false)
    }
    assert.throws(() => run.build(), /never build a failed pass/)
    run.rejectedFor(reason)
  })
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(signal + ' during invariant validation preserves every report and cache until successful retry', async (t) => {
    const { run } = rows(t, 'normal')
    await run.interruptNext(signal)
  })
}

for (const payment of ['in', 'out']) for (const dust of ['in', 'out']) {
  test('scan: third-party payment ' + payment + ', unconfigured token ' + dust + ' cannot excuse it', (t) => {
    const { run } = rows(t, 'normal')
    run.rejectNext('scan-' + payment + '-' + dust, { hourly: true, reason: /ambiguous payment alongside swap/ })
    assert.ok(run.hit('logs') && run.hit('fresh-receipt') && run.hit('safe-receipt'))
    amounts(run.json('out/summary.json').find((r) => r.scope === 'a'), 1000, 1007)
  })
}

test('scan: split fills by the same pool still earn $7 less $0.01 gas', (t) => {
  const { run, daily, summary } = rows(t, 'scan-split-in')
  assert.ok(run.hit('logs') && run.hit('fresh-receipt'))
  for (const r of [daily.a, summary.a]) assert.deepEqual([r.invested_usd, r.value_usd, r.pnl_usd], [3500.01, 3507, 6.99])
  assert.equal(summary.a.to_check_count, 0)
})

test('a genuine split purchase of an unsupported token is internal and stays disclosed', (t) => {
  const { daily, summary } = rows(t, 'unpriced-fill')
  for (const r of [daily.a, summary.a]) assert.deepEqual([r.invested_usd, r.value_usd, r.pnl_usd], [1000, 882, -118])
  assert.equal(summary.a.to_check_count, 0)
  assert.deepEqual(summary.a.unpriced.map((u) => [u.symbol, u.held]), [['UNKNOWN', true]])
})

test('a payment to another tracked wallet cancels only in the combined view', (t) => {
  const { summary } = rows(t, 'between')
  amounts(summary.a, 875, 882)
  assert.equal(summary.b.invested_usd, 2625)
  assert.equal(summary.b.pnl_usd, 0)
  amounts(summary.total, 3500, 3507)
})

test('an empty wallet has a zero summary and no invented first day', (t) => {
  const run = replay(t, 'empty')
  assert.ok(run.ok && run.hit('rechecked'))
  const r = run.json('out/summary.json').find((s) => s.scope === 'a')
  assert.deepEqual([r.invested_usd, r.value_usd, r.pnl_usd, r.earn_total_usd], [0, 0, 0, 0])
  assert.equal(run.json('out/daily.json').some((s) => s.scope === 'a'), false)
})

// Independent expectations. No inference of transfers from changes in NAV.
for (const [scenario, invested, value, gain, earned] of [
  ['quiet', 800, 800, 0, 0],
  ['reward', 1000, 1012, 12, 12], ['accrued', 1000, 1005, 5, 5],
  ['rising', 61000, 63007, 2007, 7], ['swap', 3500, 3527, 27, 7],
]) {
  test(scenario + ': preserve capital, profit and income separately', (t) => {
    const { daily, summary } = rows(t, scenario)
    for (const r of [daily.a, summary.a]) assert.deepEqual([r.invested_usd, r.value_usd, r.pnl_usd], [invested, value, gain])
    assert.equal(summary.a.earn_total_usd, earned)
    if (scenario === 'accrued') {
      assert.equal(summary.a.aero_pending, 5)
      assert.equal(summary.a.fees_unclaimed_usd, 0)
    }
  })
}
