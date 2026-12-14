// The page keeps its own copies of a few lib functions (it loads no modules): each copy sits between
// /* name:start */ and /* name:end */ markers in dashboard/index.html, and must give exactly what the lib
// function gives, so the page and the phone alerts never say different things. A rule only the page has (the
// 每日年化 axis, aprtop, and the week and month rows it reads, byperiod with parseday and periodof) sits in such
// a block too and is tested on its own. Invented figures only.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { recentre } from '../lib/curve.mjs'
import { putBackRates, putBackVerdict, breakEvenMonths, underWater, pickReenterPool, evaluate, orderKind, orderFill, ranges } from '../lib/alerts.mjs'

const page = fs.readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8')
// The function `name` that the blocks marked `markers` define, built on their own (the blocks may use
// nothing else of the page).
function pageFn(markers, name) {
  const code = [markers].flat().map((marker) => {
    const start = `/* ${marker}:start */`, end = `/* ${marker}:end */`
    const a = page.indexOf(start), b = page.indexOf(end)
    assert.ok(a >= 0 && b > a && page.indexOf(start, a + 1) < 0 && page.indexOf(end, b + 1) < 0, `one ${marker} block in the page`)
    return page.slice(a + start.length, b)
  })
  return new Function(`${code.join('\n')}; return ${name};`)()
}
// A fixed sequence of pseudo-random numbers in [0, 1), so a failure can be repeated.
function rng(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

test('the page\'s recentre is lib/curve.mjs recentre', () => {
  const mine = pageFn('recentre', 'recentre'), rand = rng(20261118)
  let n = 0
  for (const invert of [false, true]) {
    for (const spacing of [undefined, null, 0, 1, 10, 50, 100, 200]) {
      for (let k = 0; k < 200; k++) {
        const P = 900 + rand() * 6000, W = [40, 120, 300, 520, 1400][k % 5]
        const t = Math.round(Math.log(invert ? 1e12 / P : P / 1e12) / Math.log(1.0001)) + Math.round((rand() - 0.5) * 4000)
        const pos = { tick_lower: t, tick_upper: t + W, invert, low: 1000, high: 1100 }, at = P * (0.8 + rand() * 0.4)
        assert.deepEqual(mine(pos, at, spacing), recentre(pos, at, spacing), JSON.stringify({ pos, at, spacing }))
        n++
      }
    }
  }
  // Without usable ticks: the position's own width, off the grid.
  for (const pos of [{ low: 2000, high: 2240 }, { tick_lower: 5, tick_upper: 5, low: 1800, high: 1900 }, { tick_lower: 1.5, tick_upper: 300, low: 1800, high: 1900 }]) {
    assert.deepEqual(mine(pos, 2111, 50), recentre(pos, 2111, 50), JSON.stringify(pos))
    n++
  }
  assert.equal(n, 2 * 8 * 200 + 3)
})

test('the page\'s putBackRates, breakEvenMonths, putBackVerdict, underWater and pickReenterPool are lib/alerts.mjs\'s', () => {
  const mineRates = pageFn('putback', 'putBackRates')
  const mineVerdict = pageFn('putback', 'putBackVerdict')
  const mineMonths = pageFn('putback', 'breakEvenMonths')
  const mineUnder = pageFn('putback', 'underWater')
  const minePick = pageFn('putback', 'pickReenterPool')
  const rates = [undefined, null, Number.NaN, 0, 0.5, 1.2, 2.04]
  const rows = [null, undefined, {}, { fixed: null }, { fixed: {} }]
  const now = Date.UTC(2026, 11, 10, 12)
  for (const here of [undefined, null, 'staked', 'unstaked', 'other']) {
    for (const stopped of [undefined, false, true]) {
      for (const staked of rates) {
        for (const fee of rates) rows.push({ here, stopped, label: 'CL50', fixed: { staked: { median: staked, recent: 0.9 }, fee: { median: fee, recent: 1.3 },
          run: { staked: { side: 'below', since: now - 80 * 3600e3, at_least: false }, fee: { side: 'below', since: now - 24 * 3600e3, at_least: false } },
          spread_run: { staked: { side: 'above', since: now - 80 * 3600e3, at_least: false }, fee: { side: 'above', since: now - 20 * 3600e3, at_least: false } } } })
      }
    }
  }
  const lines = [null, undefined, {}, { rate: null }, { rate: Number.NaN }, { rate: 0.5, vol: 0.3 }, { rate: 1.2, vol: 0.45 }, { rate: 1.5, vol: 0.5 }]
  for (const row of rows) for (const line of lines) {
    assert.deepEqual(mineRates(row, line), putBackRates(row, line), JSON.stringify({ row, line }))
    assert.deepEqual(mineUnder(row, line, { now }), underWater(row, line, { now }), JSON.stringify({ row, line }))
    for (const side of ['above', 'below']) {
      assert.deepEqual(mineVerdict(row, line, { side, now }), putBackVerdict(row, line, { side, now }), JSON.stringify({ row, line, side }))
    }
  }
  const rand = rng(20261203), pick = (xs) => xs[Math.floor(rand() * xs.length)]
  for (let k = 0; k < 500; k++) {
    const u = rand() * 5, l = rand() * 4, v = k % 10 === 0 ? null : rand() * 1.2, ep = 500 + rand() * 3000, cp = k % 15 === 0 ? null : 500 + rand() * 4000
    assert.equal(mineMonths(u, l, v, ep, cp), breakEvenMonths(u, l, v, ep, cp), JSON.stringify({ u, l, v, ep, cp }))
  }
  for (let k = 0; k < 300; k++) {
    const line = pick([null, { rate: 1.4, vol: 0.5 }, { rate: 1.8, vol: 0.6 }])
    const mk = (chain, label, addr) => ({
      chain, label, pool_address: addr, days: pick([3, 7, 10]), missing_hours: pick([0, 0, 0, 2]), stale: pick([false, false, false, true]),
      fixed: {
        staked: { median: pick([null, 1.2, 2.0, 2.4, 2.9]), recent: pick([null, 1.2, 1.9, 2.5, 2.8]) },
        fee: { median: pick([null, 0.8, 2.5]), recent: pick([null, 0.8, 2.4]) },
        spread_run: {
          staked: pick([null, { side: 'below', since: now - 90 * 3600e3, at_least: false }, { side: 'above', since: now - 24 * 3600e3, at_least: false }, { side: 'above', since: now - 96 * 3600e3, at_least: false }]),
          fee: pick([null, { side: 'above', since: now - 80 * 3600e3, at_least: true }]),
        },
      },
    })
    const pools = [mk('arb', 'CL100', '0xa1'), mk('eth', 'CL50', '0xe1'), mk('base', 'CL100', '0xb1'), mk('op', 'CL100', '0x01'), mk('arc', 'CL50', '0xac')].slice(0, pick([0, 1, 2, 3, 4, 5]))
    const pc = { cost_line: line, pools }
    const cur = pools.length && rand() < 0.6 ? { pr: pick(pools), mode: pick(['staked', 'fee']) } : null
    assert.deepEqual(minePick(pc, { now, current: cur }), pickReenterPool(pc, { now, current: cur }), JSON.stringify({ pc, cur }))
  }
})

// A range out for a day, on the page and on the phone. Invented figures: ETH at 2,300 in two pools, two
// wallets each with a range above the price and one below it, every table drawn at random.
const P = 2300, T = Math.round(Math.log(P / 1e12) / Math.log(1.0001)), cents = (v) => Math.round(v * 100) / 100
const POOLS = ['0x00000000000000000000000000000000000000a1', '0x00000000000000000000000000000000000000b2']
const T0 = Date.UTC(2026, 10, 10), T_OUT = T0 + 25 * 3600e3
function outRange(wallet, side, k, pool) {
  const W = [200, 400, 600][k % 3], lower = side === 'below' ? T + 50 + 10 * k : T - 50 - 10 * k - W, upper = lower + W
  const low = 1e12 * 1.0001 ** lower, high = 1e12 * 1.0001 ** upper, sa = Math.sqrt(low * 1e-12), sb = Math.sqrt(high * 1e-12)
  return { wallet, low: cents(low), high: cents(high), pool: P, in_range: false, pool_address: pool, tick_lower: lower, tick_upper: upper, L: 1e15, sa, sb, chain: 'base', invert: false }
}
const tableOf = (pick) => ({ fixed_label: '±3.5%', cost_line: pick([null, { days: 7, vol: 0.5, rate: 1.1 }, { days: 7, vol: 0.5, rate: 1.1 }, { days: 7, vol: 0.5, rate: 0.9 }]),
  pools: POOLS.map((pool_address) => {
    const sr = () => pick([null, { side: 'below', since: T_OUT - 90 * 3600e3, at_least: false }, { side: 'above', since: T_OUT - 24 * 3600e3, at_least: false }, { side: 'above', since: T_OUT - 96 * 3600e3, at_least: false }])
    return { chain: 'base', pool_address, label: pick(['CL100', 'CL50', 'CL1', undefined]), here: pick([undefined, 'staked', 'unstaked']), stopped: pick([undefined, false, true]),
      fixed: { staked: { median: pick([null, 0.7, 1.3, 2.1, 2.4]), recent: pick([null, 0.7, 1.3, 2.2]) }, fee: { median: pick([null, 0.4, 1.2, 2.2]), recent: pick([null, 0.6, 1.5, 2.1]) },
        spread_run: { staked: sr(), fee: sr() } } }
  }) })
const walletRow = (scope, label, positions, pool_compare) => ({ scope, scope_label: label, eth_usd: P, now_cost_eth_price: null, curve: { eth: 0, usd: 0, positions }, pool_compare })
// The phone's day-out message for each range of the wallets, its clock started 25 hours ago.
function dayOutMessages(wallets, total) {
  const prev = { update: 'ok' }
  for (const w of wallets) {
    prev[`${w.scope}:cost`] = 'na'
    for (const p of w.curve.positions) { const k = `${w.scope}:${p.low}-${p.high}`; prev[k] = p.tick_lower > T ? 'below' : 'above'; prev[`${k}:out`] = String(T0) }
  }
  const { messages } = evaluate([...wallets, total], prev, { now: T_OUT })
  return new Map(messages.filter((m) => m.kind === 'out24').map((m) => [m.key, m.message]))
}
const dollars = (s) => Number(s.replace(/[$,]/g, ''))

test('a range out for a day is judged by its own wallet\'s table, on its own view and on the total view, as its phone alert judges it', () => {
  const outVerdict = pageFn(['putback', 'outline'], 'outVerdict'), recentreOf = pageFn('recentre', 'recentre'), rand = rng(1118)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const seen = {}
  let n = 0, viewTableDiffers = 0
  for (let c = 0; c < 600; c++) {
    const wallets = [['a', '甲'], ['b', '乙']].map(([key, label], i) => walletRow(key, label, [outRange(label, 'below', 2 * i, pick(POOLS)), outRange(label, 'above', 2 * i + 1, pick(POOLS))], tableOf(pick)))
    const total = walletRow('total', '合计', wallets.flatMap((w) => w.curve.positions.map((p) => ({ ...p }))), tableOf(pick))
    const rows = [...wallets, total], said = dayOutMessages(wallets, total)
    for (const w of wallets) {
      for (const p of w.curve.positions) {
        const m = said.get(`${w.scope}:${p.low}-${p.high}:out`) ?? assert.fail(`no day-out for ${w.scope}`)
        const mine = outVerdict(rows, w, p, T_OUT), onTotal = outVerdict(rows, total, total.curve.positions.find((q) => q.wallet === p.wallet && q.low === p.low), T_OUT)
        assert.deepEqual(onTotal, mine)
        const byViewTable = outVerdict([], { ...total, scope: 'v' }, p, T_OUT)
        if (byViewTable.kind !== mine.kind) viewTableDiffers++
        const ctx = JSON.stringify({ mine, m })
        assert.equal(m.includes('要按现价重挂'), mine.kind === 'move', ctx)
        assert.equal(m.includes('放回去不划算'), mine.kind === 'under', ctx)
        assert.equal(m.includes('质押奖励已停'), mine.kind === 'stopped', ctx)
        assert.equal(m.includes('还未满 3 天') || m.includes('不足以确认满 3 天'), mine.kind === 'wait3d', ctx)
        assert.equal(m.includes('平常'), ['move', 'under', 'thin', 'wait3d'].includes(mine.kind), ctx)
        if (['move', 'under', 'thin', 'wait3d'].includes(mine.kind)) {
          const own = putBackRates(w.pool_compare.pools.find((q) => q.pool_address === p.pool_address), w.pool_compare.cost_line)
          assert.equal(mine.usual, own.usual, ctx)
          assert.equal(mine.line, own.line, ctx)
        }
        if (mine.kind === 'move') {
          const [, a, b] = /重挂、宽度不变的话：(\$[\d,.]+) – (\$[\d,.]+)/.exec(m) ?? assert.fail(m)
          const nb = recentreOf(p, P, mine.spacing)
          assert.ok(Math.abs(dollars(a) - nb.low) <= 0.5 && Math.abs(dollars(b) - nb.high) <= 0.5, `${ctx} ${nb.low}-${nb.high}`)
        }
        seen[mine.kind] = (seen[mine.kind] ?? 0) + 1
        n++
      }
    }
  }
  assert.equal(n, 600 * 4)
  for (const kind of ['plain', 'stopped', 'under', 'thin', 'wait3d', 'move']) assert.ok(seen[kind] > 30, JSON.stringify(seen))
  // The view's own table would have said otherwise often enough for the test to tell the two apart.
  assert.ok(viewTableDiffers > 300, `${viewTableDiffers}`)
})

test('on the total view, a range is judged by nothing when its wallet cannot be told: no row of that label, or two', () => {
  const outVerdict = pageFn(['putback', 'outline'], 'outVerdict')
  const pc = { fixed_label: '±3.5%', cost_line: { rate: 1.1 }, pools: [{ chain: 'base', pool_address: POOLS[0], label: 'CL100',
    fixed: { staked: { median: 2.1, recent: 2.0 }, spread_run: { staked: { side: 'above', since: T_OUT - 96 * 3600e3, at_least: false } } } }] }
  const p = outRange('甲', 'below', 0, POOLS[0]), total = walletRow('total', '合计', [p], pc)
  assert.equal(outVerdict([walletRow('a', '甲', [p], pc), total], total, p, T_OUT).kind, 'move')
  assert.deepEqual(outVerdict([total], total, p, T_OUT), { kind: 'plain' })
  assert.deepEqual(outVerdict([walletRow('a', '甲', [p], pc), walletRow('b', '甲', [], pc), total], total, p, T_OUT), { kind: 'plain' })
  // A wallet without a label is named by its key.
  assert.equal(outVerdict([walletRow('a', undefined, [p], pc), total], total, { ...p, wallet: 'a' }, T_OUT).kind, 'move')
  // Against another coin: only the day.
  assert.deepEqual(outVerdict([walletRow('a', '甲', [p], pc), total], total, { ...p, quote: { symbol: 'cbBTC' } }, T_OUT), { kind: 'plain' })
})

// The 每日年化 axis (aprtop). Invented rates, 1 = 100% a year.
const aprRow = (i, apr_day, extra = {}) => ({ day: `2026-03-${String(i + 1).padStart(2, '0')}`, apr_day, pool_share: 1, span_days: 1, partial: false, ...extra })
const steadyRows = [0.9, 1.3, 0.4, 1.6, 0, 1.1].map((v, i) => aprRow(i, v))

test('the 每日年化 axis reaches every steady day however high, and leaves out only a part-day far above them', () => {
  const aprTop = pageFn('aprtop', 'aprTop'), aprShort = pageFn('aprtop', 'aprShort')
  // A lasting change of level, or one odd day: the axis reaches them.
  assert.equal(aprTop([...steadyRows, aprRow(6, 5.2), aprRow(7, 6.1), aprRow(8, 5.5)]), 6.1)
  assert.equal(aprTop([...steadyRows, aprRow(6, 4.2)]), 4.2)
  // Money in for part of the day (pool_share under one half): left out when more than twice the steady
  // days, reached otherwise (twice exactly too).
  assert.equal(aprShort(aprRow(6, 0.8, { pool_share: 0.49 })), true)
  assert.equal(aprShort(aprRow(6, 0.8, { pool_share: 0.5 })), false)
  assert.equal(aprTop([...steadyRows, aprRow(6, 12, { pool_share: 0.2 })]), 1.6)
  assert.equal(aprTop([...steadyRows, aprRow(6, 2.8, { pool_share: 0.3 })]), 2.8)
  assert.equal(aprTop([...steadyRows, aprRow(6, 3.2, { pool_share: 0.3 })]), 3.2)
  assert.equal(aprTop([...steadyRows, aprRow(6, 3.3, { pool_share: 0.3 })]), 1.6)
  // In and out within the day: no money at either end, so pool_share is null, yet a rate.
  assert.equal(aprShort(aprRow(6, 9, { pool_share: null })), true)
  assert.equal(aprTop([...steadyRows, aprRow(6, 9, { pool_share: null })]), 1.6)
  // No rate: never a part-day (no money that day, or today's row just after midnight, which has no pool_share).
  assert.equal(aprShort(aprRow(6, null, { pool_share: null })), false)
  assert.equal(aprShort({ day: '2026-03-07', partial: true, apr_day: null }), false)
  // A row without pool_share is not short, even with a rate (no published day row lacks it; a guard).
  assert.equal(aprShort({ day: '2026-03-07', apr_day: 0.8, span_days: 1, partial: false }), false)
  // Today's first six hours: a cent of interest reads high, so it counts only within twice the steady days.
  assert.equal(aprTop([...steadyRows, aprRow(6, 9, { partial: true, span_days: 0.01 })]), 1.6)
  assert.equal(aprTop([...steadyRows, aprRow(6, 2.5, { partial: true, span_days: 0.01 })]), 2.5)
  assert.equal(aprTop([...steadyRows, aprRow(6, 9, { partial: true, span_days: 0.4 })]), 9)
  // A row with days in place of span_days and no steady_apr is judged by its days (a guard: byPeriod writes
  // steady_apr on every week and month, and the page judges those by it).
  assert.equal(aprTop([...steadyRows, { day: '2026-03-02', apr_day: 9, pool_share: 1, partial: true, days: 0.1 }]), 1.6)
  assert.equal(aprTop([...steadyRows, { day: '2026-03-02', apr_day: 9, pool_share: 1, partial: true, days: 3 }]), 9)
  // No steady day above 0%: every day counts. Nothing above 0%: 100%.
  assert.equal(aprTop([aprRow(0, 0), aprRow(1, 0), aprRow(2, 2.5, { pool_share: 0.3 })]), 2.5)
  assert.equal(aprTop([aprRow(0, 3, { pool_share: 0.3 }), aprRow(1, 1.5, { pool_share: 0.4 })]), 3)
  assert.equal(aprTop([aprRow(0, 0), aprRow(1, 0)]), 1)
  assert.equal(aprTop([]), 1)
})

// A day row as the hourly job writes it, for byPeriod: $10,000 in the pool all day at the yearly rate apr.
const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
function dayRow(day, apr, extra = {}) {
  const r = { scope: 'a', scope_label: '甲', day, partial: false, lp_tw_usd: 10000, span_days: 1, pool_share: 1, earn_aero: 1, earn_fee_usd: 0, pnl_day_usd: 0, pnl_usd: 0, eth_usd: 2300, range_status: 'in', ...extra }
  return { ...r, earn_usd: (apr * r.lp_tw_usd * r.span_days) / 365, apr_day: apr }
}
const dayRows = (from, n, apr, extra) => Array.from({ length: n }, (_, i) => dayRow(addDay(from, i), apr, extra))

test('on the 每日年化 axis a week or month vouches only for the rate of its steady days, as its days do', () => {
  const byPeriod = pageFn(['parseday', 'periodof', 'aprtop', 'byperiod'], 'byPeriod')
  const aprTop = pageFn('aprtop', 'aprTop'), aprShort = pageFn('aprtop', 'aprShort'), aprWeight = pageFn('aprtop', 'aprWeight')
  assert.equal(aprWeight({ pool_share: null }), 0)
  assert.equal(aprWeight({ pool_share: 0.3 }), 0.3)
  assert.equal(aprWeight({}), 1)
  // $2,000 time-weighted over the day, nothing in the pool at either end.
  const inOut = { pool_share: null, lp_tw_usd: 2000 }
  // Two steady weeks (Monday 3/2 and 3/9), then a week of one such day.
  const weeks = byPeriod([...dayRows('2026-03-02', 7, 1.5), ...dayRows('2026-03-09', 7, 1.4), dayRow('2026-03-18', 9, inOut)], 'week')
  assert.deepEqual(weeks.map((w) => w.day), ['2026-03-02', '2026-03-09', '2026-03-16'])
  assert.deepEqual(weeks.map((w) => Math.round(w.apr_day * 1e6) / 1e6), [1.5, 1.4, 9])
  assert.deepEqual(weeks.map((w) => w.pool_share), [1, 1, 0])
  assert.deepEqual(weeks.map(aprShort), [false, false, true])
  assert.equal(aprTop(weeks), weeks[0].apr_day)
  // The same by month.
  const months = byPeriod([...dayRows('2026-01-05', 20, 1.5), ...dayRows('2026-02-02', 20, 1.4), dayRow('2026-03-18', 9, inOut)], 'month')
  assert.deepEqual(months.map((m) => m.day), ['2026-01', '2026-02', '2026-03'])
  assert.deepEqual(months.map((m) => m.pool_share), [1, 1, 0])
  assert.deepEqual(months.map(aprShort), [false, false, true])
  assert.equal(aprTop(months), months[0].apr_day)
  // Such a day among steady ones weighs by its money-time: the week stays steady.
  const [mixed] = byPeriod([...dayRows('2026-03-02', 6, 1.5), dayRow('2026-03-08', 9, inOut)], 'week')
  assert.ok(Math.abs(mixed.pool_share - 60000 / 62000) < 1e-12, `${mixed.pool_share}`)
  assert.equal(aprShort(mixed), false)
  // A day of money in part of it, weighed by its own share.
  const [part] = byPeriod([dayRow('2026-03-02', 1.5), dayRow('2026-03-03', 6, { pool_share: 0.2 })], 'week')
  assert.ok(Math.abs(part.pool_share - 12000 / 20000) < 1e-12, `${part.pool_share}`)
  // Today's row opening a new week, at noon: its half day weighs its money, its rate is the day's own.
  const past = [...dayRows('2026-03-02', 7, 1.5), ...dayRows('2026-03-09', 7, 1.4)]
  const noon = byPeriod([...past, dayRow('2026-03-16', 6, { partial: true, span_days: 0.5, lp_tw_usd: 4000, pool_share: 0.3 })], 'week')[2]
  assert.ok(Math.abs(noon.pool_share - 0.3) < 1e-12, `${noon.pool_share}`)
  assert.ok(Math.abs(noon.apr_day - 6) < 1e-9, `${noon.apr_day}`)
  assert.equal(aprShort(noon), true)
  // A week of steady days vouches for its own rate on the axis, so it is always reached; a week of only a
  // short day (as at noon above) vouches for none.
  assert.deepEqual(byPeriod(past, 'week').map((w) => w.steady_apr === w.apr_day), [true, true])
  assert.equal(noon.steady_apr, null)
  // At 03:00 the new week is today's first hours: partial, three hours of days, vouching for nothing, so far
  // above the steady weeks it is left out.
  const early = byPeriod([...past, dayRow('2026-03-16', 11.68, { partial: true, span_days: 0.125 })], 'week')
  assert.equal(early[2].partial, true)
  assert.ok(Math.abs(early[2].days - 0.125) < 1e-12, `${early[2].days}`)
  assert.equal(early[2].steady_apr, null)
  assert.equal(aprTop(early), early[0].apr_day)
  // Money put in at 01:00 after two days with none in the pool (rows the job still writes: no money, no rate):
  // the week rests on today's first hour as today's row does, though its days count past two, so it is left
  // out the same way. With money in on those days the week vouches for their rate and is reached.
  const empty = (day) => ({ ...dayRow(day, 0, { lp_tw_usd: 0, pool_share: null }), apr_day: null })
  const firstHour = dayRow('2026-03-18', 24, { partial: true, span_days: 1 / 24, pool_share: 0.9 })
  const back = byPeriod([...past, empty('2026-03-16'), empty('2026-03-17'), firstHour], 'week')
  assert.ok(back[2].days > 2, `${back[2].days}`)
  assert.ok(Math.abs(back[2].apr_day - 24) < 1e-9, `${back[2].apr_day}`)
  assert.equal(aprShort(back[2]), false)
  assert.equal(back[2].steady_apr, null)
  assert.equal(aprTop(back), back[0].apr_day)
  const along = byPeriod([...past, ...dayRows('2026-03-16', 2, 1.6), firstHour], 'week')
  assert.ok(Math.abs(along[2].steady_apr - 1.6) < 1e-9, `${along[2].steady_apr}`)
  assert.equal(aprTop(along), along[2].apr_day)
  // Left out only when far above, as such a day is: at 2.5, within twice the steady weeks, the axis reaches it.
  const low = byPeriod([...past, empty('2026-03-16'), empty('2026-03-17'), dayRow('2026-03-18', 2.5, { partial: true, span_days: 0.125, pool_share: 0.9 })], 'week')
  assert.equal(low[2].steady_apr, null)
  assert.ok(Math.abs(low[2].apr_day - 2.5) < 1e-9, `${low[2].apr_day}`)
  assert.equal(aprTop(low), low[2].apr_day)
  // A steady day at 1.6 and today's first three hours: the week vouches for the day's 1.6 only, so its own
  // rate counts up to twice the highest rate vouched for (3.2), however the money-time splits between them.
  const hours = (apr, lp) => byPeriod([...past, dayRow('2026-03-16', 1.6, { lp_tw_usd: lp }), dayRow('2026-03-17', apr, { partial: true, span_days: 0.125 })], 'week')
  assert.ok(Math.abs(hours(4.7, 1250)[2].steady_apr - 1.6) < 1e-9, `${hours(4.7, 1250)[2].steady_apr}`)
  assert.ok(Math.abs(hours(4.7, 1250)[2].apr_day - 3.15) < 1e-9, `${hours(4.7, 1250)[2].apr_day}`)
  assert.equal(aprTop(hours(4.7, 1250)), hours(4.7, 1250)[2].apr_day)
  assert.ok(Math.abs(hours(4.9, 1250)[2].apr_day - 3.25) < 1e-9, `${hours(4.9, 1250)[2].apr_day}`)
  assert.equal(aprTop(hours(4.9, 1250)), hours(4.9, 1250)[0].apr_day)
  assert.equal(aprTop(hours(24, 1250)), hours(24, 1250)[0].apr_day)
  assert.equal(aprTop(hours(24, 100000)), hours(24, 100000)[2].apr_day)
  // Steady days too small for a rate (under 50 dollar-days, as the week's own rate and, per day, the job's)
  // vouch for none: a day of dust beside today's first hours leaves the week vouching for nothing.
  const small = (lp) => byPeriod([...past, dayRow('2026-03-16', 3, { lp_tw_usd: lp }), dayRow('2026-03-17', 24, { partial: true, span_days: 0.125 })], 'week')[2].steady_apr
  assert.ok(Math.abs(small(50) - 3) < 1e-9, `${small(50)}`)
  assert.equal(small(49.99), null)
  const dust = byPeriod([...past, { ...dayRow('2026-03-16', 30, { lp_tw_usd: 40 }), apr_day: null }, dayRow('2026-03-17', 24, { partial: true, span_days: 0.125 })], 'week')
  assert.equal(dust[2].steady_apr, null)
  assert.equal(aprTop(dust), dust[0].apr_day)
  // A week alone, far above its own steady days and nothing else drawn above 0%: the axis goes up to the rate
  // its steady days vouch for, and the week sits on the top edge.
  const alone = byPeriod([dayRow('2026-03-16', 0.4), dayRow('2026-03-17', 30, { lp_tw_usd: 2000, pool_share: 0.2 })], 'week')
  assert.ok(alone[0].apr_day > 2 * alone[0].steady_apr, `${alone[0].apr_day}`)
  assert.equal(aprTop(alone), alone[0].steady_apr)
  // As on a day row, only today's first six hours: from 06:00 the week vouches for today's rate, not a little
  // before, and a past day that was short because the wallet was first seen late that day vouches for its own.
  const at = (span) => byPeriod([...past, empty('2026-03-16'), empty('2026-03-17'), dayRow('2026-03-18', 24, { partial: true, span_days: span, pool_share: 0.9 })], 'week')
  assert.equal(at(0.25)[2].steady_apr, at(0.25)[2].apr_day)
  assert.equal(aprTop(at(0.25)), at(0.25)[2].apr_day)
  assert.equal(at(0.249)[2].steady_apr, null)
  assert.equal(aprTop(at(0.249)), at(0.249)[0].apr_day)
  const [late] = byPeriod([dayRow('2026-03-19', 3, { span_days: 0.17 })], 'week')
  assert.equal(late.steady_apr, late.apr_day)
  // A week's steady days weigh by money-time, as its own rate does, not day by day: two whole days at 40%
  // and today's first nine hours at 150%.
  const nine = byPeriod([...past, ...dayRows('2026-03-16', 2, 0.4), dayRow('2026-03-18', 1.5, { partial: true, span_days: 0.375 })], 'week')[2]
  assert.ok(Math.abs(nine.apr_day - (0.4 * 2 + 1.5 * 0.375) / 2.375) < 1e-9, `${nine.apr_day}`)
  assert.equal(nine.steady_apr, nine.apr_day)
  // Money put in at 21:00 yesterday after a day with none (a short day: in for an eighth of it), then today's
  // first three hours, half of the week's money-time each, the week's own pool_share over one half: no day of
  // it vouches for a rate, so the week counts as they do and is left out.
  const evening = byPeriod([...past, empty('2026-03-16'), dayRow('2026-03-17', 6, { lp_tw_usd: 1250, pool_share: 0.125 }), dayRow('2026-03-18', 6, { partial: true, span_days: 0.125 })], 'week')
  assert.ok(Math.abs(evening[2].pool_share - 0.5625) < 1e-12, `${evening[2].pool_share}`)
  assert.equal(aprShort(evening[2]), false)
  assert.equal(evening[2].steady_apr, null)
  assert.equal(aprTop(evening), evening[0].apr_day)
  // A past week whose short day earned far more than its other days: it vouches for those days' 1.2 only and
  // is left out. With the money in for half of that day every day is steady and the week vouches for its own.
  const thin = (share) => byPeriod([...past, ...dayRows('2026-03-16', 2, 1.2, { lp_tw_usd: 1000 }), dayRow('2026-03-18', 9, { pool_share: share })], 'week')
  assert.ok(Math.abs(thin(0.45)[2].steady_apr - 1.2) < 1e-9, `${thin(0.45)[2].steady_apr}`)
  assert.equal(aprTop(thin(0.45)), thin(0.45)[0].apr_day)
  assert.equal(thin(0.5)[2].steady_apr, thin(0.5)[2].apr_day)
  assert.equal(aprTop(thin(0.5)), thin(0.5)[2].apr_day)
  // Short days that earned what the other days did leave the period at its height, as they are on the day
  // view. A month whose money-time is mostly two such days (much more money in overnight) vouches for its
  // steady days' 40% and is drawn above months at 15%; a week whose wide position was out from 10:00 Monday
  // (Monday short at an ordinary 38%, the other days the narrow one's 150%) is drawn among weeks at 25%.
  const overnight = byPeriod([...dayRows('2026-03-01', 9, 0.4, { lp_tw_usd: 1000 }), dayRow('2026-03-10', 0.4, { lp_tw_usd: 19750, pool_share: 0.387 }), dayRow('2026-03-11', 0.4, { lp_tw_usd: 21833, pool_share: 0.428 }), ...dayRows('2026-03-12', 20, 0.4, { lp_tw_usd: 1000 }), ...dayRows('2026-04-01', 30, 0.15)], 'month')
  assert.ok(Math.abs(overnight[0].steady_apr - 0.4) < 1e-9, `${overnight[0].steady_apr}`)
  assert.equal(aprTop(overnight), overnight[0].apr_day)
  const wideOut = byPeriod([...dayRows('2026-03-02', 14, 0.25, { lp_tw_usd: 105000 }), dayRow('2026-03-16', 0.384, { lp_tw_usd: 46667, pool_share: 0.444 }), ...dayRows('2026-03-17', 6, 1.5, { lp_tw_usd: 5000 })], 'week')
  assert.ok(Math.abs(wideOut[2].steady_apr - 1.5) < 1e-9, `${wideOut[2].steady_apr}`)
  assert.equal(aprTop(wideOut), wideOut[2].apr_day)
  // This week, money put back in at 13:00 on Wednesday after days with none, at three times the earlier
  // weeks: from 06:00 on Thursday today's row vouches for its rate, as on the day view, and the week is drawn;
  // at 03:00 no day of it vouches for one yet and it is left out.
  const steadyPast = [...dayRows('2026-03-02', 7, 0.4), ...dayRows('2026-03-09', 7, 0.4)]
  const wed = (span) => byPeriod([...steadyPast, empty('2026-03-16'), empty('2026-03-17'), dayRow('2026-03-18', 1.2, { lp_tw_usd: 10000 * 11 / 24, pool_share: 11 / 24 }), dayRow('2026-03-19', 1.2, { partial: true, span_days: span })], 'week')
  assert.equal(aprTop(wed(0.25)), wed(0.25)[2].apr_day)
  assert.equal(aprTop(wed(0.125)), wed(0.125)[0].apr_day)
  // The same by month: the 4th, after three days with none.
  const months4th = byPeriod([...dayRows('2026-01-05', 20, 1.5), ...dayRows('2026-02-02', 20, 1.4), empty('2026-03-01'), empty('2026-03-02'), empty('2026-03-03'), dayRow('2026-03-04', 24, { partial: true, span_days: 0.125, pool_share: 0.9 })], 'month')
  assert.deepEqual(months4th.map((m) => m.steady_apr === m.apr_day), [true, true, false])
  assert.equal(months4th[2].steady_apr, null)
  assert.equal(aprTop(months4th), months4th[0].apr_day)
})

test('on random rows, the 每日年化 axis never leaves out a steady row, and leaves out any other exactly when it is more than twice every rate the rows vouch for', () => {
  const aprTop = pageFn('aprtop', 'aprTop'), rand = rng(20261119)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  // Each row is made as a kind, so the test does not lean on the page's own rule to tell them apart: a steady
  // row vouches for its own rate, a short one for none, a partly steady week or month for the rate of its
  // steady days, whatever its own.
  const OWN = Symbol('own')
  const steady = () => pick([
    { pool_share: 1 }, { pool_share: 0.5 }, { pool_share: 0.5 + rand() * 0.5 },
    { pool_share: undefined }, // no pool_share (a guard)
    { partial: true, span_days: pick([0.25, 0.26, 0.25 + rand() * 0.75]) }, // today, past its first six hours
    { partial: true, span_days: undefined, days: pick([0.25, 0.25 + rand() * 6]) }, // a period row without steady_apr (a guard), the same
    { span_days: undefined, days: 1 + rand() * 6 }, // the same, a past week or month
    { span_days: undefined, days: 1 + rand() * 6, partial: pick([true, false]), steady_apr: OWN }, // a week or month of steady days
  ])
  const short = () => pick([
    { pool_share: rand() * 0.5 }, { pool_share: 0.49 }, { pool_share: 0 }, { pool_share: null },
    { partial: true, span_days: pick([0.01, 0.24, 0.249, rand() * 0.25]) },
    { partial: true, span_days: undefined, days: rand() * 0.25 },
    // A week or month none of whose days vouch for a rate, however its other fields read.
    { span_days: undefined, days: pick([0.1, 1 + rand() * 6]), partial: pick([true, false]), pool_share: pick([1, 0.3, null]), steady_apr: null },
  ])
  const partly = (level) => ({ span_days: undefined, days: pick([0.1, 1 + rand() * 6]), partial: pick([true, false]), pool_share: pick([1, 0.6, 0.3, null]), steady_apr: pick([0, rand() * level, rand() * level * 3]) })
  const seen = { leftOut: 0, shortIn: 0, vouchedIn: 0, steadyFar: 0 }
  for (let k = 0; k < 20000; k++) {
    // Steady rates around a level; the others up to six times it, so they fall either side of twice.
    const level = pick([0.3, 1, 3, 10])
    const rows = Array.from({ length: 1 + Math.floor(rand() * 30) }, (_, i) => {
      const v = rand(), kind = v < 0.55 ? 'steady' : v < 0.85 ? 'short' : 'partly', u = rand()
      const apr = u < 0.08 ? pick([null, undefined, Number.NaN]) : u < 0.16 ? 0 : rand() * level * (kind === 'steady' ? 1 : 6)
      const r = { ...aprRow(i, apr, kind === 'steady' ? steady() : kind === 'short' ? short() : partly(level)), kind }
      if (r.steady_apr === OWN) r.steady_apr = apr
      return r
    })
    const top = aprTop(rows), rated = rows.filter((r) => Number.isFinite(r.apr_day))
    const vouched = (r) => (r.kind === 'steady' ? r.apr_day : r.kind === 'partly' ? r.steady_apr : null)
    const most = Math.max(0, ...rows.map(vouched).filter(Number.isFinite))
    const mostSteady = Math.max(0, ...rated.filter((r) => r.kind === 'steady').map((r) => r.apr_day))
    const far = (r) => most > 0 && r.apr_day > 2 * most
    const want = Math.max(0, ...rated.filter((r) => !far(r)).map((r) => r.apr_day)) || most || 1
    if (top !== want) assert.fail(JSON.stringify({ top, want, most, rows }))
    for (const r of rated) {
      if (r.kind === 'steady') {
        if (r.apr_day > top) assert.fail(JSON.stringify({ r, top, most }))
        if (r.apr_day === mostSteady && rated.some((q) => q.kind === 'steady' && q.apr_day > 0 && r.apr_day > 2 * q.apr_day)) seen.steadyFar++
      } else {
        if ((r.apr_day > top) !== far(r)) assert.fail(JSON.stringify({ r, top, most }))
        if (r.apr_day > top) seen.leftOut++
        else if (mostSteady > 0 && r.apr_day > 2 * mostSteady) seen.vouchedIn++
        else if (r.apr_day > most) seen.shortIn++
      }
    }
  }
  // Each outcome came up often: a row left out; one above every rate vouched for, yet reached; one reached
  // only because a partly steady week or month vouched for more than the steady rows; and a steady row more
  // than twice another steady one, reached.
  assert.ok(seen.leftOut > 1000 && seen.shortIn > 1000 && seen.vouchedIn > 300 && seen.steadyFar > 1000, JSON.stringify(seen))
})

test('the page\'s orderKind and orderFill are lib/alerts.mjs\'s', () => {
  const kindOf = pageFn('orderfill', 'orderKind'), fillOf = pageFn('orderfill', 'orderFill'), rand = rng(1123)
  for (const p of [{ order: 'buy' }, { order: 'sell' }, { order: 'buy', quote: { symbol: 'cbBTC' } }, { order: 'hold' }, { order: null }, {}])
    assert.equal(kindOf(p), orderKind(p), JSON.stringify(p))
  for (let k = 0; k < 500; k++) {
    const low = 500 + rand() * 4000, high = low * (1 + rand() * 0.6)
    const L = k % 50 === 0 ? [0, -1, NaN, undefined, null][(k / 50) % 5] : rand() * 1e17
    const r = { L, sa: Math.sqrt(low * 1e-12), sb: k % 97 === 1 ? NaN : Math.sqrt(high * 1e-12) }
    assert.deepEqual(fillOf(r), orderFill(r), `${k}`)
  }
})

test('the page\'s mergeRanges is lib/alerts.mjs ranges, wallet by wallet: an order only while every position of a range is the same one', () => {
  const merge = pageFn(['orderfill', 'mergeranges'], 'mergeRanges'), rand = rng(1124), pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const seen = { order: 0, undone: 0, merged: 0 }
  for (let k = 0; k < 600; k++) {
    const held = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => {
      const [low, high] = pick([[2000, 2500], [2100, 2300], [1800, 1900]]), coin = rand() < 0.15
      // Against another coin a range's dollar bounds are its own (its bounds in the coin times the coin's price).
      return { wallet: pick(['A', 'B']), chain: pick(['base', 'base', 'eth', undefined]), L: Math.round(rand() * 1e6), in_range: rand() < 0.3, order: pick(['buy', 'sell', 'buy', null, undefined, 'hold']),
        ...(coin ? { low: low + 0.5, high: high + 0.5, quote: { symbol: 'cbBTC', low: low / 1e5, high: high / 1e5 } } : { low, high }) }
    })
    const before = JSON.stringify(held), mine = merge(held)
    assert.equal(JSON.stringify(held), before, 'the positions are left as they were')
    for (const w of ['A', 'B']) {
      const own = held.filter((p) => p.wallet === w)
      const page = mine.filter((p) => p.wallet === w).map((p) => [p.low, p.high, p.chain ?? 'base', p.L, orderKind(p), Boolean(p.in_range)])
      const lib = ranges({ curve: { positions: own } }).map((r) => [r.low, r.high, r.chain, r.L, r.order, Boolean(r.in_range)])
      assert.deepEqual(page, lib, JSON.stringify(own))
      seen.merged += own.length - lib.length
      seen.order += lib.filter((r) => r[4]).length
      seen.undone += ranges({ curve: { positions: own } }).filter((r) => !r.order && own.some((p) => p.low === r.low && p.high === r.high && orderKind(p))).length
    }
  }
  // Each came up often: a range that is an order, one whose positions are not all the same order, and positions merged.
  assert.ok(seen.order > 300 && seen.undone > 100 && seen.merged > 150, JSON.stringify(seen))
})

test('the page says where an order stands, and the card\'s state line only when every range is an order and none is in it', () => {
  const fn = (name) => pageFn(['orderfill', 'orderstate'], name), said = fn('ordersSaid'), place = fn('placeOf'), state = fn('orderState')
  const o = (order, extra = {}) => ({ low: 2000, high: 2500, order, ...extra }), at = (p, P) => state(p, place(p, P))
  assert.deepEqual([2600, 2400, 1900].map((P) => at(o('buy'), P)), ['wait', 'in', 'done'])
  assert.deepEqual([1900, 2400, 2600].map((P) => at(o('sell'), P)), ['wait', 'in', 'done'])
  // Its pool's own price, and in_range as published, come first.
  assert.equal(at(o('buy', { pool: 1900 }), 2600), 'done')
  assert.equal(at(o('sell', { pool: 2600, in_range: true }), 2600), 'in')
  assert.deepEqual(place(o('buy', { pool: 1950 }), 2600), { at0: 1950, inside: false, under: true })
  assert.equal(said([o('buy', { pool: 2600 }), o('sell', { pool: 1900 })], 2000), '挂单还没成交，现在不赚利息。')
  assert.equal(said([o('buy', { pool: 1900 }), o('sell', { pool: 2600 })], 2000), '挂单已全部成交，现在不赚利息。')
  assert.equal(said([o('buy', { pool: 2600 }), o('sell', { pool: 2600 })], 2000), '挂单都不在成交区间，现在不赚利息。')
  // One in its range, a range that is no order, one against another coin, or none: the card's usual line.
  for (const ps of [[o('buy', { pool: 2600 }), o('sell', { pool: 2200 })], [o('buy', { pool: 2600 }), o(null, { pool: 2600 })], [o('buy', { pool: 2600, quote: { symbol: 'cbBTC' } })], []])
    assert.equal(said(ps, 2000), null, JSON.stringify(ps))
})

test('the page says how long 平常 has been on its side of the loss line, and nothing it does not know', () => {
  const runText = pageFn(['mdhm', 'runtext'], 'runText'), H = 3600e3, t0 = Date.UTC(2026, 9, 5, 2) // 10/5 10:00, Beijing
  assert.equal(runText({ side: 'above', since: t0, at_least: false }, t0 + 42 * H + 5), '平常已连续 42 小时高过损耗线（10/5 10:00 起）')
  assert.equal(runText({ side: 'below', since: t0, at_least: false }, t0 + 100 * H), '平常已连续 4 天低于损耗线（10/5 10:00 起）')
  assert.equal(runText({ side: 'below', since: t0, at_least: false }, t0 + 20 * 60e3), '平常刚低于损耗线（10/5 10:00 起）')
  assert.equal(runText({ side: 'above', since: t0, at_least: true }, t0 + 7 * 24 * H), '平常已连续超过 7 天高过损耗线')
  assert.equal(runText({ side: 'above', since: t0, at_least: true }, t0 + 3 * H), '平常已连续超过 3 小时高过损耗线')
  // A clock behind the data's is never a negative time.
  assert.equal(runText({ side: 'above', since: t0 + H, at_least: false }, t0), '平常刚高过损耗线（10/5 11:00 起）')
  // Under an hour known, when it began not known: nothing, as with no run.
  assert.equal(runText({ side: 'above', since: t0, at_least: true }, t0 + 30 * 60e3), '')
  for (const r of [null, undefined, {}, { side: 'above', since: null }, { side: 'above', since: Number.NaN }]) assert.equal(runText(r, t0), '', JSON.stringify(r))
})

test('the page reads a wallet as emptied only once it has held money and holds nothing now', () => {
  const emptied = pageFn('emptied', 'emptied'), r = (x) => ({ start_day: '2026-10-01', value_usd: 0.4, invested_usd: -12, curve: { positions: [] }, ...x })
  assert.equal(emptied(r()), true)
  assert.equal(emptied(r({ curve: null })), true)
  // Never held any (its rows not started), still holding something or a position, or nothing put in known.
  for (const x of [{ start_day: null }, { start_day: undefined }, { value_usd: 5 }, { value_usd: -3 }, { curve: { positions: [{}] } }, { invested_usd: null }])
    assert.equal(emptied(r(x)), false, JSON.stringify(x))
  assert.equal(emptied(null), false)
})

test('the page\'s pnl % is against the money put in, net of what came out, and none once more has come out', () => {
  const pnlPct = pageFn('pnlpct', 'pnlPct')
  assert.equal(pnlPct(50, 200), 0.25)
  assert.equal(pnlPct(-50, 200), -0.25)
  for (const invested of [0, -100, null, undefined, Number.NaN]) assert.equal(pnlPct(30, invested), null, String(invested))
})

test('the 仓位 card\'s first lines are about the pools the money is in, or with none the table\'s top pool, in its better column', () => {
  const decide = pageFn('decide', 'decideRows'), names = (pc) => decide(pc).map(({ p, mode }) => `${p.label}:${mode}`)
  const pool = (label, x = {}) => ({ label, fixed: { staked: { median: 1.2, recent: 1.0 }, fee: { median: 0.6 } }, days: 7, missing_hours: 0, ...x })
  // As each pool's money is held there: with none of it staked, the fee column.
  assert.deepEqual(names({ pools: [pool('a'), pool('b', { here: 'unstaked' }), pool('c', { here: 'staked' })] }), ['b:fee', 'c:staked'])
  assert.deepEqual(names({ pools: [pool('a', { here: 'staked', fixed: null }), pool('b')] }), ['b:staked'])
  // With none: the first read over the whole window, or failing that the first still filling in.
  assert.deepEqual(names({ pools: [pool('a', { days: 3 }), pool('b')] }), ['b:staked'])
  assert.deepEqual(names({ pools: [pool('a', { missing_hours: 2 }), pool('b', { stale: true })] }), ['a:staked'])
  // Its better column, each read as the lower of 平常 and the last 24 hours.
  assert.deepEqual(names({ pools: [pool('a', { fixed: { staked: { median: 1.2, recent: 0.5 }, fee: { median: 0.6 } } })] }), ['a:fee'])
  assert.deepEqual(names({ pools: [pool('a', { fixed: { staked: { median: null }, fee: { median: 0.6 } } })] }), ['a:fee'])
  assert.deepEqual(names({ pools: [pool('a', { fixed: { staked: { median: 0.6 }, fee: { median: 0.6 } } })] }), ['a:staked'])
  for (const pc of [null, undefined, {}, { pools: [] }, { pools: [pool('a', { stale: true }), pool('b', { fixed: null })] }]) assert.deepEqual(decide(pc), [], JSON.stringify(pc))
})

// The card's state line, its 没放进池子 line and the withdrawal's label, each as the page draws it from a view.
const ORDER_BLOCKS = ['orderfill', 'mergeranges', 'orderstate']
const viewOf = (range_state, positions, x = {}) => ({ range_state, eth_usd: 2600, curve: { positions }, ...x })
const pos = (order, x = {}) => ({ wallet: 'A', low: 2000, high: 2500, chain: 'base', L: 5, pool: 2600, in_range: false, order, ...x })

test('the 仓位 card\'s state line is about its rows: positions of one range merged first, orders said as orders', () => {
  const rangeSaid = pageFn([...ORDER_BLOCKS, 'rangestate'], 'rangeSaid')
  assert.equal(rangeSaid(viewOf('above', [pos('buy'), pos('buy')])), '挂单还没成交，现在不赚利息。')
  // A buy and a sell on one range are one row that is no order: it is out above like any range.
  assert.equal(rangeSaid(viewOf('above', [pos('buy'), pos('sell')])), '涨破区间，全是 USDC，现在不赚利息。')
  assert.equal(rangeSaid(viewOf('above', [pos('buy'), pos(null)])), '涨破区间，全是 USDC，现在不赚利息。')
  // The same range in two wallets is two rows, each an order: one waiting, one all sold.
  assert.equal(rangeSaid(viewOf('above', [pos('buy'), pos('sell', { wallet: 'B' })])), '挂单都不在成交区间，现在不赚利息。')
  // Above ranges against other coins too: all in those coins.
  const coin = pos(null, { low: 2000.5, high: 2500.5, quote: { symbol: 'cbBTC', low: 0.02, high: 0.025 } })
  assert.equal(rangeSaid(viewOf('above', [pos(null), coin])), '涨破区间，全是 USDC 或 cbBTC，现在不赚利息。')
  assert.equal(rangeSaid(viewOf('above', [coin])), '涨破区间，全是 cbBTC，现在不赚利息。')
  assert.equal(rangeSaid(viewOf('none', [])), '现在没有 LP 仓位。')
  assert.equal(rangeSaid(viewOf('in', [pos(null, { pool: 2200, in_range: true })])), '')
  assert.equal(rangeSaid(viewOf('below', [pos(null, { pool: 1900 })])), '跌破区间，全是 ETH，现在不赚利息。')
  assert.equal(rangeSaid({ range_state: 'odd', eth_usd: 2600 }), '')
})

test('the 没放进池子 line says what the wallets hold themselves, and nothing without the rest of it', () => {
  const outsideText = pageFn(['fmt', 'outside'], 'outsideText')
  assert.equal(outsideText({ eth_units_wallet: 0.2, wallet_rest_usd: 350.4, eth_usd: 2000 }), '没放进池子：0.2 ETH（$400）、其他资产 $350，不赚利息。')
  assert.equal(outsideText({ eth_units_wallet: 1.23456, wallet_rest_usd: 0, eth_usd: 2000 }), '没放进池子：1.23 ETH（$2,469），不赚利息。')
  assert.equal(outsideText({ eth_units_wallet: 0.001, wallet_rest_usd: 12.5, eth_usd: 2000 }), '没放进池子：其他资产 $12.50，不赚利息。')
  // Next to nothing, or data from before wallet_rest_usd was published (its ETH alone would leave the rest out).
  for (const s of [{ eth_units_wallet: 0.001, wallet_rest_usd: 0.4, eth_usd: 2000 }, { eth_units_wallet: 0.2, eth_usd: 2000 }, { eth_usd: 2000 }, { eth_units_wallet: null, wallet_rest_usd: 0, eth_usd: 2000 }])
    assert.equal(outsideText(s), '', JSON.stringify(s))
})

test('the withdrawal says 已跌破 for ranges below their own, and only 全是 ETH when every row is an order', () => {
  const exitBelow = pageFn([...ORDER_BLOCKS, 'exitbelow'], 'exitBelow')
  assert.equal(exitBelow(viewOf('below', [pos('buy', { pool: 1900 }), pos('sell', { wallet: 'B', pool: 1900 })])), '全是 ETH')
  assert.equal(exitBelow(viewOf('below', [pos('buy', { pool: 1900 }), pos(null, { low: 2100, high: 2300, pool: 1900 })])), '已跌破，全是 ETH')
  assert.equal(exitBelow(viewOf('below', [pos('buy', { pool: 1900 }), pos('sell', { pool: 1900 })])), '已跌破，全是 ETH')
  for (const st of ['above', 'in', 'part', 'gap', 'none']) assert.equal(exitBelow(viewOf(st, [pos('buy')])), null, st)
})

test('the benchmark subtitles name what the original coins and all-ETH hold, with clean fallbacks', () => {
  const hodlSub = pageFn(['fmt', 'hodlsub'], 'hodlSub')
  const allEthSub = pageFn(['fmt', 'hodlsub'], 'allEthSub')
  // ETH + stablecoins + another coin (e.g. BTC).
  assert.equal(hodlSub({ hodl_usd: 15000, hodl_eth: 2.5, hodl_rest_usd: 10000, hodl_stable_usd: 8800 }), '原币现值 $15,000（2.5 ETH + $8,800 稳定币 + $1,200 其他）')
  // Stablecoins only, ETH only, ETH + stablecoins.
  assert.equal(hodlSub({ hodl_usd: 10000, hodl_eth: 0, hodl_rest_usd: 10000, hodl_stable_usd: 10000 }), '原币现值 $10,000（$10,000 稳定币）')
  assert.equal(hodlSub({ hodl_usd: 6000, hodl_eth: 3, hodl_rest_usd: 0, hodl_stable_usd: 0 }), '原币现值 $6,000（3 ETH）')
  assert.equal(hodlSub({ hodl_usd: 12000, hodl_eth: 1.5, hodl_rest_usd: 9000, hodl_stable_usd: 9000 }), '原币现值 $12,000（1.5 ETH + $9,000 稳定币）')
  // Older data without hodl_stable_usd, dust, or missing hodl_usd.
  assert.equal(hodlSub({ hodl_usd: 12000, hodl_eth: 1.5, hodl_rest_usd: 9000 }), '原币现值 $12,000（1.5 ETH + $9,000 其他）')
  assert.equal(hodlSub({ hodl_usd: 2.5, hodl_eth: 0.001, hodl_rest_usd: 0.5, hodl_stable_usd: 0.5 }), '原币现值 $2.50')
  assert.equal(hodlSub({ hodl_usd: 1000 }), '原币现值 $1,000')
  assert.equal(hodlSub({}), '—')
  assert.equal(allEthSub({ all_eth_usd: 18000, all_eth: 9.25 }), '全拿 ETH 现值 $18,000（9.25 ETH）')
  assert.equal(allEthSub({ all_eth_usd: 0, all_eth: 0 }), '全拿 ETH 现值 $0.00')
  assert.equal(allEthSub({}), '—')
})

test('unpriced token notice is red while held and muted once cleared', () => {
  const unpricedWarn = pageFn('unpricedtext', 'unpricedWarn')
  const a = { address: '0x000000000000000000000000000000000000570c', symbol: 'FOOc' }
  const b = { address: '0x000000000000000000000000000000000000baba', symbol: null }
  assert.deepEqual(unpricedWarn([]), { text: '', active: false })
  assert.deepEqual(unpricedWarn(null), { text: '', active: false })
  // Legacy entries without `held` stay active (red warning).
  assert.deepEqual(unpricedWarn([a]), { active: true, text: '有代币没有价格：FOOc，按 $0 算了，现值、盈亏和利息不完整。' })
  assert.deepEqual(unpricedWarn([{ ...a, held: true }]), { active: true, text: '有代币没有价格：FOOc，按 $0 算了，现值、盈亏和利息不完整。' })
  // Cleared entries turn into a calm muted note explaining current figures are complete.
  assert.deepEqual(unpricedWarn([{ ...a, held: false }]), { active: false, text: '历史上持有过没有价格的代币：FOOc（目前已清仓，现在现值和总盈亏已完整，持有期间的历史曲线按 $0 算）。' })
  // Mixed held + cleared stays active and lists both clearly.
  assert.deepEqual(unpricedWarn([{ ...b, held: true }, { ...a, held: false }]), {
    active: true,
    text: '有代币没有价格：未知代币（0x0000…baba），按 $0 算了，现值、盈亏和利息不完整；历史上还持有过 FOOc（已清仓，持有期间按 $0 算）。',
  })
})

test('range helper includes cbeth-cbbtc, supports spacingOverride and baseSym units, migrates legacy ids, keeps flipped bounds symmetric, and computes swap amounts', () => {
  const { HELPER_PAIRS, migrateHelperId, calcHelperRange, fmtHelperNum } = pageFn('helper', '({ HELPER_PAIRS, migrateHelperId, calcHelperRange, fmtHelperNum })')
  assert.deepEqual(HELPER_PAIRS.map((p) => p.id), ['eth-usdc', 'eth-btc', 'cbeth-cbbtc'])
  assert.equal(migrateHelperId('base-usdc'), 'eth-usdc')
  assert.equal(migrateHelperId('eth-usdc'), 'eth-usdc')
  assert.equal(migrateHelperId('base-cbbtc'), 'eth-btc')
  assert.equal(migrateHelperId('eth-wbtc'), 'eth-btc')
  assert.equal(migrateHelperId('eth-btc'), 'eth-btc')
  assert.equal(migrateHelperId('cbeth-cbbtc'), 'cbeth-cbbtc')
  assert.equal(migrateHelperId('unknown'), null)
  const sampleP = { 'eth-usdc': 2000, 'eth-btc': 0.03, 'cbeth-cbbtc': 0.032 }
  for (const p of HELPER_PAIRS) {
    const P = sampleP[p.id], baseSym = p.base || 'ETH'
    for (const w of [3.5, 5, 10, 12]) {
      for (const flip of [false, true]) {
        const r = calcHelperRange(p, P, w, flip, 10)
        assert.ok(r, `${p.id} ±${w}% flip=${flip}`)
        assert.equal(r.baseSym, baseSym)
        assert.equal(r.sp, p.spacing)
        assert.ok(r.tLo % p.spacing === 0 && r.tHi % p.spacing === 0)
        assert.ok(r.tLo < r.tHi)
        assert.ok(r.pLo < r.P && r.P < r.pHi)
        assert.ok(r.dispLo < r.dispNow && r.dispNow < r.dispHi)
        // Bounds stay symmetric within half a tick spacing around ±w% even when flipped.
        const stepPct = p.spacing * Math.log(1.0001) * 100
        assert.ok(Math.abs(Math.abs(r.pctLo) - w) <= stepPct / 2 + 0.05, `${p.id} pctLo=${r.pctLo} for ±${w}%`)
        assert.ok(Math.abs(r.pctHi - w) <= stepPct / 2 + 0.05, `${p.id} pctHi=${r.pctHi} for ±${w}%`)
        assert.ok(Math.abs((flip ? 1 / P : P) - r.dispNow) < 1e-12)
        assert.equal(r.unit, flip ? `${baseSym} / ${p.quote}` : `${p.quote} / ${baseSym}`)
        assert.ok(r.ethShare > 0.45 && r.ethShare < 0.55)
        assert.ok(Math.abs(r.swap.keepEth + r.swap.swapEth - 10) < 1e-12)
        assert.ok(Math.abs(r.swap.getQuote - r.swap.swapEth * r.P) < 1e-9)
        assert.ok(!fmtHelperNum(r.dispLo, p.kind, flip).includes(','))
        assert.ok(!fmtHelperNum(r.dispLo, p.kind, flip).includes('$'))
      }
    }
    // Tiny width never collapses to tLo >= tHi.
    const tiny = calcHelperRange(p, P, 0.05, false, 0)
    assert.ok(tiny && tiny.tLo < tiny.tHi && tiny.swap === null)
  }
  // Custom spacingOverride aligns ticks to clicked pool spacing (e.g. CL1 / CL50 / CL100).
  const cl1 = calcHelperRange(HELPER_PAIRS[1], 0.03, 5, false, 0, 1)
  assert.equal(cl1.sp, 1)
  assert.ok(cl1.tLo % 1 === 0 && cl1.tHi % 1 === 0)
  const cl50 = calcHelperRange(HELPER_PAIRS[1], 0.03, 5, false, 0, 50)
  assert.equal(cl50.sp, 50)
  assert.ok(cl50.tLo % 50 === 0 && cl50.tHi % 50 === 0)
  const cl100 = calcHelperRange(HELPER_PAIRS[0], 2000, 3.5, false, 0, 100)
  assert.equal(cl100.sp, 100)
  assert.ok(cl100.tLo % 100 === 0 && cl100.tHi % 100 === 0)
  assert.equal(calcHelperRange(HELPER_PAIRS[0], 0, 5), null)
  assert.equal(calcHelperRange(HELPER_PAIRS[0], 2000, 100), null)
})

test('dualExit activates for meaningful BTC holdings, computes co-move targets/shares/fallbacks, and handles edge cases', () => {
  const dualExit = pageFn('dualexit', 'dualExit')
  // Below $100 BTC or below 3% of total holdings -> stays single-asset (ETH-only) mode.
  const smallUsd = dualExit({ eth: 5, ethUsd: 2000, btc: 0.001, btcUsd: 70000, otherUsd: 1000, targetCost: 15000, targetEven: 13000 })
  assert.equal(smallUsd.dual, false)
  const smallShare = dualExit({ eth: 100, ethUsd: 2000, btc: 0.05, btcUsd: 70000, otherUsd: 1000, targetCost: 220000, targetEven: 210000 })
  assert.equal(smallShare.dual, false)
  // Meaningful BTC (>= $100 and >= 3%): co-move target preserves current ETH/BTC ratio + solo fallbacks.
  const d = dualExit({ eth: 5, ethUsd: 2000, btc: 0.1, btcUsd: 70000, otherUsd: 3000, targetCost: 25000, targetEven: 22000 })
  assert.equal(d.dual, true)
  assert.equal(d.ethVal, 10000)
  assert.equal(d.btcVal, 7000)
  assert.equal(d.totalVal, 20000)
  assert.deepEqual(d.share, { eth: 0.5, btc: 0.35, other: 0.15 })
  assert.equal(d.cost.covered, false)
  assert.equal(d.cost.eth, Math.ceil((22000 / 17000) * 2000))
  assert.equal(d.cost.btc, Math.ceil((22000 / 17000) * 70000))
  assert.ok(Math.abs(d.cost.gap - (22000 / 17000 - 1)) < 1e-12)
  assert.equal(d.even.eth, Math.ceil((19000 / 17000) * 2000))
  assert.equal(d.even.btc, Math.ceil((19000 / 17000) * 70000))
  assert.equal(d.soloEthCost, 3000)
  assert.equal(d.soloBtcCost, 120000)
  // Other assets alone cover target -> covered: true.
  const cov = dualExit({ eth: 2, ethUsd: 2000, btc: 0.05, btcUsd: 70000, otherUsd: 12000, targetCost: 11000, targetEven: 10000 })
  assert.equal(cov.dual, true)
  assert.deepEqual(cov.cost.covered, true)
  assert.equal(cov.even.covered, true)
  assert.equal(cov.soloEthCost, 0)
  assert.equal(cov.soloBtcCost, 0)
  // Crypto value too tiny to move target -> cost: null while dual remains false (< $100 crypto).
  const tiny = dualExit({ eth: 0.01, ethUsd: 2000, btc: 0.001, btcUsd: 70000, otherUsd: 500, targetCost: 2000, targetEven: 1800 })
  assert.equal(tiny.dual, false)
  assert.equal(tiny.cost, null)
})

test('outsideText and hodlSub display wallet and benchmark BTC cleanly alongside ETH and stablecoins', () => {
  const outsideText = pageFn(['fmt', 'outside'], 'outsideText')
  const hodlSub = pageFn(['fmt', 'hodlsub'], 'hodlSub')
  assert.equal(
    outsideText({ eth_units_wallet: 1, wallet_rest_usd: 4500, wallet_btc_usd: 3500, btc_units_wallet: 0.05, eth_usd: 2000, btc_usd: 70000 }),
    '没放进池子：1 ETH（$2,000）、0.05 BTC（$3,500）、其他资产 $1,000，不赚利息。',
  )
  assert.equal(
    outsideText({ eth_units_wallet: 0, wallet_rest_usd: 3500, wallet_btc_usd: 3500, btc_units_wallet: 0.05, eth_usd: 2000, btc_usd: 70000 }),
    '没放进池子：0.05 BTC（$3,500），不赚利息。',
  )
  // Dust BTC (< 0.0005) stays omitted and does not skew remainder.
  assert.equal(
    outsideText({ eth_units_wallet: 0, wallet_rest_usd: 200, wallet_btc_usd: 7, btc_units_wallet: 0.0001, eth_usd: 2000, btc_usd: 70000 }),
    '没放进池子：其他资产 $200，不赚利息。',
  )
  assert.equal(
    hodlSub({ hodl_usd: 15000, hodl_eth: 2.5, hodl_btc: 0.05, hodl_btc_usd: 3500, hodl_rest_usd: 10000, hodl_stable_usd: 5300, btc_usd: 70000 }),
    '原币现值 $15,000（2.5 ETH + 0.05 BTC + $5,300 稳定币 + $1,200 其他）',
  )
  assert.equal(
    hodlSub({ hodl_usd: 15000, hodl_eth: 2.5, hodl_btc: 0.05, hodl_btc_usd: 3500, hodl_rest_usd: 10000 }),
    '原币现值 $15,000（2.5 ETH + 0.05 BTC + $6,500 其他）',
  )
})

test('outVerdict judges BTC-quote ranges against btc_pool_compare in parity with lib/alerts.mjs out24', () => {
  const outVerdict = pageFn(['putback', 'outline'], 'outVerdict')
  const bPool = '0xbb5507daae822ba89c4da61bbfdf4b49a1666bac'
  const mkBtcWallet = (scope, label, { usual, line = 0.25, stopped = false, sym = 'cirBTC', withBpc = true } = {}) => {
    const pos = {
      wallet: label, chain: 'base', pool_address: bPool, low: 1995, high: 2240, pool: 2450, in_range: false,
      quote: { symbol: sym, usd: 70000, low: 0.0285, high: 0.032 },
    }
    return {
      scope, scope_label: label, eth_usd: 2450, btc_usd: 70000, now_cost_eth_price: null,
      curve: { eth: 0, usd: 0, positions: [pos] },
      ...(withBpc ? {
        btc_pool_compare: {
          cost_line: { days: 7, vol: 0.19, rate: line },
          pools: [{
            chain: 'base', pool_address: bPool, label: `cbETH/${sym} CL10`, stopped,
            fixed: { staked: { median: stopped ? null : usual, recent: stopped ? null : usual }, fee: { median: 0.1, recent: 0.1 } },
          }],
        },
      } : {}),
    }
  }
  const cases = [
    { usual: 0.4, line: 0.25, sym: 'cirBTC', want: 'move' },
    { usual: 0.15, line: 0.25, sym: 'cbBTC', want: 'under' },
    { usual: null, stopped: true, sym: 'cbBTC', want: 'stopped' },
    { withBpc: false, sym: 'cbBTC', want: 'plain' },
  ]
  for (const c of cases) {
    const w = mkBtcWallet('a', '甲', c)
    const tot = { scope: 'total', scope_label: '合计', eth_usd: 2450, curve: { eth: 0, usd: 0, positions: w.curve.positions.map((p) => ({ ...p })) } }
    const vOwn = outVerdict([w, tot], w, w.curve.positions[0], T_OUT)
    const vTot = outVerdict([w, tot], tot, tot.curve.positions[0], T_OUT)
    assert.deepEqual(vTot, vOwn)
    assert.equal(vOwn.kind, c.want)
    if (c.want === 'move') assert.equal(vOwn.spacing, 10)
    const prev = { update: 'ok', 'a:cost': 'na', 'a:0.0285-0.032': 'above', 'a:0.0285-0.032:out': String(T0) }
    const m = evaluate([w, tot], prev, { now: T_OUT }).messages.find((x) => x.kind === 'out24')
    assert.ok(m, JSON.stringify(c))
    assert.equal(m.message.includes('高过损耗线'), vOwn.kind === 'move')
    assert.equal(m.message.includes('放回去不划算'), vOwn.kind === 'under')
    assert.equal(m.message.includes('质押奖励已停'), vOwn.kind === 'stopped')
    assert.ok(!m.message.includes('重挂'))
  }
})

test('sim functions (perLScale, rangeLossRate, simPoolRate, selfDilutionShare, samePoolAdvice) behave accurately', () => {
  const { perLScale, rangeLossRate, simPoolRate, selfDilutionShare, samePoolAdvice } = pageFn(
    'sim',
    '({ perLScale, rangeLossRate, simPoolRate, selfDilutionShare, samePoolAdvice })',
  )
  const r0 = 1.035 / 0.965, r1 = 1.12 / 0.88
  assert.ok(Math.abs(perLScale(r0) - (1 - r0 ** -0.25)) < 1e-12)
  assert.equal(perLScale(1), 0)
  assert.ok(Math.abs(rangeLossRate(0.6, r0) - 0.36 / (8 * (1 - r0 ** -0.25))) < 1e-12)
  assert.equal(rangeLossRate(null, r0), null)

  const eff = { staked_usd: 100000, fee_usd: 200000, denom_staked_usd: 110000, denom_fee_usd: 210000 }
  // Exact identity at (ratio0, myUsd0).
  assert.equal(simPoolRate(1.5, eff, 'staked', { ratio0: r0, ratio: r0, myUsd0: 10000, simUsd: 10000 }), 1.5)
  // Doubling capital dilutes further; widening a shallow pool dilutes less than linear 1/k while without eff falls back to rate / k.
  const k = perLScale(r1) / perLScale(r0)
  assert.ok(simPoolRate(1.5, eff, 'staked', { ratio0: r0, ratio: r0, myUsd0: 10000, simUsd: 30000 }) < 1.5)
  assert.ok(simPoolRate(1.5, eff, 'staked', { ratio0: r0, ratio: r1, myUsd0: 10000, simUsd: 10000 }) > 1.5 / k)
  assert.ok(Math.abs(simPoolRate(1.5, null, 'staked', { ratio0: r0, ratio: r1, myUsd0: 10000, simUsd: 30000 }) - 1.5 / k) < 1e-12)
  assert.equal(simPoolRate(null, eff, 'staked', { ratio0: r0, ratio: r1, myUsd0: 10000, simUsd: 10000 }), null)

  // selfDilutionShare identifies shallow pools cleanly and respects zero/missing eff.
  const shallow = { staked_usd: 10000, denom_staked_usd: 15000 }
  assert.ok(Math.abs(selfDilutionShare(shallow, 'staked', { ratio0: r0, ratio: r0, myUsd0: 5000, simUsd: 10000 }) - 0.5) < 1e-12)
  assert.equal(selfDilutionShare(shallow, 'staked', { ratio0: r0, ratio: r0, myUsd0: 5000, simUsd: 0 }), 0)
  assert.equal(selfDilutionShare(null, 'staked', { ratio0: r0, ratio: r0, myUsd0: 5000, simUsd: 10000 }), null)

  // samePoolAdvice distinguishes stopped, action (now+24h or 7d), watch (now-only spike), and null.
  assert.equal(samePoolAdvice({ stopped: true, fixed: { staked: { median: null }, fee: { now: 0.4 } } }, 'staked', 0.15).kind, 'stopped')
  assert.equal(samePoolAdvice({ stopped: true, fixed: { staked: { median: null, now: null }, fee: { median: 0.4, now: 0.4 } } }, 'fee', 0.15), null)
  assert.equal(samePoolAdvice({ fixed: { staked: { now: 1.0, recent: 1.0, median: 1.0 }, fee: { now: 1.5, recent: 1.3, median: 0.9 } } }, 'staked', 0.2).kind, 'action')
  assert.equal(samePoolAdvice({ fixed: { staked: { now: 1.0, recent: 1.0, median: 1.0 }, fee: { now: 1.4, recent: 1.0, median: 0.9 } } }, 'staked', 0.2).kind, 'watch')
  assert.equal(samePoolAdvice({ fixed: { staked: { now: 1.0, recent: 1.0, median: 1.0 }, fee: { now: 1.1, recent: 1.0, median: 1.0 } } }, 'staked', 0.2), null)
})

test('estimateMoveCost, poolTrendTag, and dailyPick evaluate daily rebalance options accurately', () => {
  const { estimateMoveCost, poolTrendTag, dailyPick } = pageFn(
    'sim',
    '({ estimateMoveCost, poolTrendTag, dailyPick })',
  )

  // poolTrendTag classifications
  assert.deepEqual(poolTrendTag({ now: 0.5, recent: 1.0, median: 1.0 }), { kind: 'fading', label: '回落中' })
  assert.deepEqual(poolTrendTag({ now: 3.3, recent: 4.4, median: 0.35 }), { kind: 'hot', label: '短时高息' })
  assert.deepEqual(poolTrendTag({ now: 1.8, recent: 1.0, median: 1.5 }), { kind: 'spike', label: '刚冲高' })
  assert.deepEqual(poolTrendTag({ now: 1.0, recent: 0.9, median: 1.0 }), { kind: 'solid', label: '持续稳健' })
  assert.equal(poolTrendTag({ now: 0.9, recent: 0.7, median: 1.0 }), null)

  // estimateMoveCost: enter, same-pool flip, same-chain switch, cross-chain switch
  const gas1m = { base: 0.01, eth: 4 }
  assert.equal(estimateMoveCost({ chain: 'base', label: 'CL10', mode: 'staked' }, [], { simUsd: 10000, gas1m }), 2.51)
  assert.equal(
    estimateMoveCost({ chain: 'base', label: 'CL10', mode: 'staked' }, [{ chain: 'base', label: 'CL10', mode: 'fee', usd: 10000 }], { simUsd: 10000, gas1m }),
    0.01,
  )
  assert.equal(
    estimateMoveCost({ chain: 'base', label: 'CL1', mode: 'staked' }, [{ chain: 'base', label: 'CL10', mode: 'fee', usd: 10000 }], { simUsd: 10000, gas1m }),
    2.52,
  )
  assert.equal(
    estimateMoveCost({ chain: 'base', label: 'cbETH/cbBTC CL10', mode: 'staked' }, [{ chain: 'eth', label: 'WBTC CL10', mode: 'fee', usd: 10000 }], { simUsd: 10000, gas1m }),
    9.31,
  )

  // dailyPick in daily (24h median + hysteresis + fading guard) vs steady mode, payback tiers, untracked fallback, stale & stopped guards
  const mkRow = (chain, label, { here = null, stopped = false, stale = false, st, fe }) => ({
    p: { chain, chain_label: chain === 'eth' ? '以太坊' : chain === 'op' ? 'OP' : chain === 'arc' ? 'Arc' : chain === 'arb' ? 'Arbitrum' : 'Base', label, here, stopped, stale },
    st: { now: null, recent: null, median: null, steady: null, ...st },
    fe: { now: null, recent: null, median: null, steady: null, ...fe },
  })
  const rows = [
    mkRow('eth', 'WBTC CL10', {
      here: 'unstaked',
      st: { now: 2.43, recent: 2.46, median: 0.59, steady: 0.59 },
      fe: { now: 1.94, recent: 3.37, median: 0.49, steady: 0.49 },
    }),
    mkRow('base', 'cbETH/cbBTC CL10', {
      st: { now: 3.32, recent: 4.49, median: 0.35, steady: 0.35 },
      fe: { now: 0.61, recent: 1.19, median: 0.22, steady: 0.22 },
    }),
    mkRow('base', 'cbBTC CL10', {
      st: { now: 2.13, recent: 3.63, median: 0.47, steady: 0.47 },
      fe: { now: 1.05, recent: 1.83, median: 0.58, steady: 0.58 },
    }),
  ]
  const dPick = dailyPick(rows, { mode: 'daily', simUsd: 10000, simLossRate: 3.0, gas1m, minGap: 0.15 })
  assert.equal(dPick.top.p.label, 'cbETH/cbBTC CL10')
  assert.equal(dPick.top.mode, 'staked')
  assert.equal(dPick.top.rate, 4.49) // pure 24h
  assert.equal(dPick.curRate, 3.37) // quiet 6h on current fee pool does not distort its 24h baseline
  assert.equal(dPick.top.fading, false)
  assert.equal(dPick.action, 'switch') // +112pp >= 15pp, +$30.68/day vs $9.31 cost => < 1 day payback
  assert.ok(dPick.top.paybackDays < 1)
  assert.equal(dPick.top.trend.kind, 'hot')
  assert.ok(Math.abs(dPick.top.netSpread - 1.49) < 1e-9)

  const sPick = dailyPick(rows, { mode: 'steady', simUsd: 10000, gas1m })
  assert.equal(sPick.top.p.label, 'WBTC CL10')
  assert.equal(sPick.top.mode, 'staked')
  assert.equal(sPick.top.samePool, true)
  assert.equal(sPick.action, 'switch') // +$2.74/day vs $4.00*0.50=$2.00 cost => 0.73d <= 1d

  // Spike rejection & hysteresis band: a 3h spike (now=3.5, recent=1.18) stays at 24h 1.18; +18pp is held under 25pp USDC band but considered under 15pp BTC band
  const rSpikeAndBand = [
    mkRow('eth', 'P1', { here: 'unstaked', st: { now: 1.0, recent: 1.0, steady: 1.0 }, fe: { now: 1.0, recent: 1.0, steady: 1.0 } }),
    mkRow('base', 'P2', { st: { now: 3.5, recent: 1.18, steady: 1.18 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
  ]
  const usdcBandHold = dailyPick(rSpikeAndBand, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(usdcBandHold.top.rate, 1.18)
  assert.equal(usdcBandHold.top.clearsGap, false)
  assert.equal(usdcBandHold.action, 'hold') // +18pp < 25pp default USDC hysteresis
  const btcBandConsider = dailyPick(rSpikeAndBand, { mode: 'daily', simUsd: 10000, gas1m, minGap: 0.15 })
  assert.equal(btcBandConsider.top.clearsGap, true)
  assert.equal(btcBandConsider.action, 'consider') // +$4.93/day vs $9.31 cost => 1.89 days payback

  // Dilution / epoch-cut warning: pool whose now dropped >35% below 24h still ranks by 24h (2.50), but flags fading and downgrades switch -> consider
  const rDiluted = [
    mkRow('base', 'P1', { here: 'staked', st: { now: 1.5, recent: 1.5, steady: 1.5 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
    mkRow('op', 'P2', { st: { now: 0.9, recent: 2.5, steady: 2.0 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
  ]
  const dilutedPick = dailyPick(rDiluted, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(dilutedPick.top.p.label, 'P2')
  assert.equal(dilutedPick.top.rate, 2.5)
  assert.equal(dilutedPick.top.fading, true)
  assert.equal(dilutedPick.action, 'consider') // never green-lit as 'switch' while now has dropped >35% below 24h

  // Quiet-session fee pool protection: unstaked pool with now=1.60 (still >= 65% of 24h=2.20) ranks at 24h 2.20 and switches cleanly
  const rQuietFee = [
    mkRow('base', 'P1', { here: 'staked', st: { now: 1.2, recent: 1.2, steady: 1.2 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
    mkRow('base', 'P2', { st: { now: 0.8, recent: 0.8, steady: 0.8 }, fe: { now: 1.6, recent: 2.2, steady: 1.8 } }),
  ]
  const quietFeePick = dailyPick(rQuietFee, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(quietFeePick.top.p.label, 'P2')
  assert.equal(quietFeePick.top.mode, 'fee')
  assert.equal(quietFeePick.top.rate, 2.2)
  assert.equal(quietFeePick.top.fading, false)
  assert.equal(quietFeePick.action, 'switch')

  // Same-pool staked<->fee uses lower 15pp gap (0.18 clears 0.15 and pays back fast on gas-only cost)
  const rSamePool = [
    mkRow('base', 'P1', { here: 'unstaked', st: { now: 1.18, recent: 1.18, steady: 1.18 }, fe: { now: 1.0, recent: 1.0, steady: 1.0 } }),
  ]
  const samePoolPick = dailyPick(rSamePool, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(samePoolPick.top.samePool, true)
  assert.equal(samePoolPick.top.clearsGap, true)
  assert.equal(samePoolPick.action, 'switch')

  // Brand-new pool without 24h data (recent: null) never beats a 24h-confirmed pool and never triggers switch alone
  const rUnconfirmed = [
    mkRow('base', 'Old CL100', { here: 'staked', st: { now: 1.2, recent: 1.2, steady: 1.2 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
    mkRow('op', 'New CL100', { st: { now: 5.0, recent: null, steady: null }, fe: { now: null, recent: null, steady: null } }),
  ]
  const uncPick = dailyPick(rUnconfirmed, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(uncPick.top.p.label, 'Old CL100')
  assert.equal(uncPick.action, 'stay_best')
  const onlyUnc = dailyPick([
    mkRow('base', 'Old CL100', { here: 'staked', stopped: true, st: { now: 0, recent: 0, steady: 0 }, fe: { now: null, recent: null, steady: null } }),
    mkRow('op', 'New CL100', { st: { now: 5.0, recent: null, steady: null }, fe: { now: null, recent: null, steady: null } }),
  ], { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(onlyUnc.top.confirmed, false)
  assert.equal(onlyUnc.action, 'hold')

  const rHold = [
    mkRow('eth', 'P1', { here: 'unstaked', st: { now: 1.0, recent: 1.0, steady: 1.0 }, fe: { now: 1.0, recent: 1.0, steady: 1.0 } }),
    mkRow('base', 'P2', { st: { now: 1.08, recent: 1.08, steady: 1.08 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
  ]
  assert.equal(dailyPick(rHold, { mode: 'daily', simUsd: 10000, gas1m }).action, 'hold')

  const rBest = [mkRow('base', 'P2', { here: 'staked', st: { now: 2.0, recent: 2.0, steady: 2.0 }, fe: { now: 1.0, recent: 1.0, steady: 1.0 } })]
  assert.equal(dailyPick(rBest, { mode: 'daily', simUsd: 10000, gas1m }).action, 'stay_best')

  const rEnter = [mkRow('base', 'P2', { st: { now: 2.0, recent: 2.0, steady: 2.0 }, fe: { now: 1.0, recent: 1.0, steady: 1.0 } })]
  assert.equal(dailyPick(rEnter, { mode: 'daily', simUsd: 10000, gas1m }).action, 'enter')

  // Untracked top yields topTracked fallback; stale excluded; stopped staked treats curRate=0 & excludes stopped staked cand
  const rEdge = [
    mkRow('arb', 'WBTC CL10', { st: { now: 4.0, recent: 4.0, steady: 1.0 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }),
    mkRow('base', 'Stale CL10', { stale: true, st: { now: 9.0, recent: 9.0, steady: 9.0 }, fe: { now: 9.0, recent: 9.0, steady: 9.0 } }),
    mkRow('base', 'Stopped CL10', { here: 'staked', stopped: true, st: { now: 5.0, recent: 5.0, steady: 5.0 }, fe: { now: 1.2, recent: 1.2, steady: 1.2 } }),
  ]
  const edgePick = dailyPick(rEdge, { mode: 'daily', simUsd: 10000, gas1m })
  assert.equal(edgePick.top.p.chain, 'arb')
  assert.equal(edgePick.topTracked.p.label, 'Stopped CL10')
  assert.equal(edgePick.topTracked.mode, 'fee')
  assert.equal(edgePick.curRate, 0)
  assert.equal(edgePick.action, 'switch')
  // OP and Arc are tracked chains now: a top pool there is its own tracked top.
  for (const c of ['op', 'arc']) {
    const pick = dailyPick([mkRow(c, 'WETH/USDC CL100', { st: { now: 4.0, recent: 4.0, steady: 1.0 }, fe: { now: 0.5, recent: 0.5, steady: 0.5 } }), ...rEdge.slice(1)], { mode: 'daily', simUsd: 10000, gas1m })
    assert.equal(pick.top.p.chain, c)
    assert.equal(pick.topTracked, pick.top, c)
  }
})

test('poolFullName, partialHere dailyPick consolidation, and 3.5%+ unified pool width presets', () => {
  const { poolFullName, dailyPick } = pageFn('sim', '({ poolFullName, dailyPick })')
  assert.equal(poolFullName({ chain_label: 'Base', label: 'CL50' }, 'usdc'), 'Base ETH/USDC CL50')
  assert.equal(poolFullName({ chain_label: '以太坊', label: 'WBTC CL10' }, 'btc'), '以太坊 ETH/WBTC CL10')
  assert.equal(poolFullName({ chain_label: 'Base', label: 'cbBTC CL10' }), 'Base ETH/cbBTC CL10')
  assert.equal(poolFullName({ chain_label: 'Base', label: 'cbETH/cbBTC CL10' }, 'btc'), 'Base cbETH/cbBTC CL10')

  const splitRows = [
    {
      p: { chain: 'eth', chain_label: '以太坊', label: 'WBTC CL10', here: 'unstaked', stopped: false, stale: false },
      st: { now: 0.4, recent: 0.4, median: 0.4, steady: 0.4 },
      fe: { now: 0.45, recent: 0.45, median: 0.45, steady: 0.45 },
    },
    {
      p: { chain: 'base', chain_label: 'Base', label: 'cbBTC CL10', here: 'unstaked', stopped: false, stale: false },
      st: { now: 0.9, recent: 0.9, median: 0.9, steady: 0.9 },
      fe: { now: 1.6, recent: 1.5, median: 1.2, steady: 1.2 },
    },
  ]
  const pickSplit = dailyPick(splitRows, {
    mode: 'daily',
    simUsd: 10000,
    gas1m: { base: 0.01, eth: 4 },
    from: [
      { chain: 'eth', label: 'WBTC CL10', mode: 'fee', usd: 5000 },
      { chain: 'base', label: 'cbBTC CL10', mode: 'fee', usd: 5000 },
    ],
  })
  assert.equal(pickSplit.top.p.label, 'cbBTC CL10')
  assert.equal(pickSplit.top.mode, 'fee')
  assert.equal(pickSplit.top.isHere, false)
  assert.equal(pickSplit.top.partialHere, true)
  assert.equal(pickSplit.action, 'switch')

  assert.ok(page.includes('const POOLS_WIDTHS = [3.5, 5, 8, 10, 12];'))
  assert.ok(page.includes('if ([3.5, 5, 8, 10, 12].includes(v.poolWidthUsdc))'))
  assert.ok(page.includes('if ([3.5, 5, 8, 10, 12].includes(v.poolWidthBtc))'))
  assert.ok(!page.includes('POOLS_WIDTHS_BTC'))
  assert.ok(!page.includes('POOLS_WIDTHS_USDC'))
  assert.ok(page.indexOf('id="pools-note"') < page.indexOf('class="lp-pools"'))
})

test('belowWaitText formats thin spread + low 24h cleanly and never duplicates 约 with monthsText', () => {
  const { belowWaitText, monthsText } = pageFn(['ratefmt', 'putback', 'monthstext', 'waittext'], '({ belowWaitText, monthsText })')
  assert.equal(monthsText(0.5), '不到 1 个月')
  assert.equal(monthsText(11.4), '约 11.4 个月')
  assert.equal(monthsText(30), '超过 2 年')

  // Both spread < 80% AND 24h below loss line: never produces "24h 230% < 80%" or "磨底约约"
  const both = belowWaitText(
    { kind: 'thin', usual: 3.57, line: 3.01, spread: 0.56, recent: 2.30, recentBad: 'under', vol: 0.65 },
    1500,
    2400,
    '',
  )
  assert.ok(both.includes('（利差 56% < 80%，且 24h 230% 低于损耗线）'), both)
  assert.ok(!both.includes('约约'), both)
  assert.ok(!both.includes('230% < 80%'), both)
  assert.match(both, /磨底(约 [\d.]+ 个月|不到 1 个月|超过 2 年)追平死拿/)

  // Spread < 80% with healthy 24h (no recentBad)
  const onlyThin = belowWaitText(
    { kind: 'thin', usual: 3.57, line: 3.01, spread: 0.56, recent: 3.20, recentBad: null, vol: 0.65 },
    1500,
    2400,
    '',
  )
  assert.ok(onlyThin.includes('（利差 56% < 80%）'), onlyThin)
  assert.ok(!onlyThin.includes('约约'), onlyThin)

  // No template in dashboard/index.html prepends an extra 约 before monthsText(...)
  assert.ok(!page.includes('磨底约${monthsText'))
})

