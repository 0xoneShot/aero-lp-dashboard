import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dollarsPerL, poolQuote, dollarsPerLQuote, poolStats, samplePools, sampleBtcPools, discoverBtcPools, readPoolCache, SAMPLE_VERSION, blockFinder, ethVol, ethBtcVol, rangeLoss, lineRun } from '../lib/pools.mjs'
import { cstDay } from '../lib/time.mjs'
import { usdCurve, amountsAtUsd } from '../lib/curve.mjs'
import { evaluate } from '../lib/alerts.mjs'

const Q96 = 2 ** 96, Q128 = 2n ** 128n, HOUR = 3600, YEAR = 365 * 86400
const W = '0xweth', U = '0xusdc'
const kind = { eth: (a) => a === W, usd: (a) => a === U }

test('dollars per unit of liquidity match the curve of a centred range', () => {
  for (const [P, ratio] of [[2385, 1.1163], [3000, 1.5], [1500, 1.02]]) {
    const low = P / Math.sqrt(ratio), high = P * Math.sqrt(ratio), tick = (raw) => Math.log(raw) / Math.log(1.0001)
    const x = { token0: W, token1: U, tickLower: tick(low * 1e-12), tickUpper: tick(high * 1e-12), liquidity: 10n ** 16n, sqrtP: BigInt(Math.round(Math.sqrt(P * 1e-12) * Q96)), fees0: 0n, fees1: 0n }
    const [e, u] = amountsAtUsd(usdCurve(x, kind), P)
    const usd = e * P + u
    assert.ok(Math.abs(dollarsPerL(P, ratio) * 1e16 - usd) / usd < 1e-6, `${P} ${ratio}: ${dollarsPerL(P, ratio) * 1e16} vs ${usd}`)
  }
})

// Hourly samples of a pool whose price stays at P, paying `rewardApr` to staked and `feeApr` to unstaked
// liquidity for a range of `ratio`, AERO at $0.5. Growth per unit of liquidity is what makes those rates.
const T0 = Date.parse('2026-10-20T16:00:00Z') / 1000 // 10-21 00:00 Beijing
// The voter streams exactly what the staked liquidity (constant here) is credited, so the liquidity the
// rewards were shared by is the staked liquidity itself.
function pool({ P = 2400, ratio = 1.12, rewardApr = 1, feeApr = 0.5, hours = 24 * 5, wethFirst = true, staked = 9n * 10n ** 18n, liq = 10n ** 19n, gapAt = null } = {}) {
  const perL = dollarsPerL(P, ratio)
  const rgPerSec = (rewardApr * perL) / YEAR / 0.5 * 1e18 // AERO wei per unit of liquidity per second
  const feeUsdPerSec = (feeApr * perL) / YEAR // dollars per unit of liquidity per second, half in each token
  const sqrtP = BigInt(Math.round((wethFirst ? Math.sqrt(P * 1e-12) : Math.sqrt(1e12 / P)) * Q96))
  const samples = {}
  for (let h = 0; h <= hours; h++) {
    if (gapAt && h >= gapAt[0] && h < gapAt[1]) continue
    const t = T0 + h * HOUR, s = h * HOUR
    const ethWei = BigInt(Math.round(((feeUsdPerSec / 2) * s) / P * 1e18 * 2 ** 64)) * 2n ** 64n
    const usdUnits = BigInt(Math.round(((feeUsdPerSec / 2) * s) * 1e6 * 2 ** 64)) * 2n ** 64n
    const rg = BigInt(Math.round(rgPerSec * s * 2 ** 64)) * 2n ** 64n
    samples[t] = { ts: t, block: h, sqrtP: sqrtP.toString(), liq: liq.toString(), staked: staked.toString(), aero: 0.5, eth: P,
      rg: rg.toString(), share: ((rg * staked) / Q128).toString(), unsettled: '0',
      fg0: (wethFirst ? ethWei : usdUnits).toString(), fg1: (wethFirst ? usdUnits : ethWei).toString() }
  }
  return { chain: 'base', address: '0xpool', wethFirst, tickSpacing: 100, samples }
}
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b))

test('a pool paying steady rates reads back those rates, in either token order', () => {
  for (const wethFirst of [true, false]) {
    const s = poolStats(pool({ wethFirst }), { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
    assert.equal(s.days, 5)
    for (const f of ['median', 'p25']) assert.ok(near(s.staked[f], 1) && near(s.fee[f], 0.5), `${wethFirst} ${f}: ${s.staked[f]} ${s.fee[f]}`)
    // A week's emissions a day: the reward the staked liquidity was credited, in tokens.
    const perDay = (1 * dollarsPerL(2400, 1.12)) / YEAR / 0.5 * 86400 * 9e18
    for (const w of s.weeks) assert.ok(near(w.emitted_day, perDay, 1e-4), `${w.emitted_day} ${perDay}`)
  }
})

test('a wider range earns less per dollar, by the dollars a unit of liquidity holds', () => {
  const e = pool({ ratio: 1.12 })
  const narrow = poolStats(e, { ratio: 1.12, nowTs: T0 + 6 * 86400 }), wide = poolStats(e, { ratio: 1.5, nowTs: T0 + 6 * 86400 })
  assert.ok(near(wide.staked.median / narrow.staked.median, dollarsPerL(2400, 1.12) / dollarsPerL(2400, 1.5)))
})

test('the owners\' money is shared with the pool, but what is already in it is not added again', () => {
  const e = pool(), myUsd = 1e6, myL = myUsd / dollarsPerL(2400, 1.12), nowTs = T0 + 6 * 86400
  const out = poolStats(e, { ratio: 1.12, myUsd, nowTs })
  assert.ok(near(out.staked.median, 9e18 / (9e18 + myL)) && near(out.fee.median, 0.5 * (1e19 / (1e19 + myL))))
  // All of it staked here already: it is in the staked total and in all the liquidity.
  const staked = poolStats(e, { ratio: 1.12, myUsd, inStakedUsd: myUsd, inPoolUsd: myUsd, nowTs })
  assert.ok(near(staked.staked.median, 1) && near(staked.fee.median, 0.5))
  // Here unstaked: staking it adds it to the staked total; the fees already count it.
  const unstaked = poolStats(e, { ratio: 1.12, myUsd, inPoolUsd: myUsd, nowTs })
  assert.ok(near(unstaked.staked.median, 9e18 / (9e18 + myL)) && near(unstaked.fee.median, 0.5))
  // Half of it staked here, half elsewhere or idle: only that half is added.
  const half = poolStats(e, { ratio: 1.12, myUsd, inStakedUsd: myUsd / 2, inPoolUsd: myUsd / 2, nowTs })
  assert.ok(near(half.staked.median, 9e18 / (9e18 + myL / 2)) && near(half.fee.median, 0.5 * (1e19 / (1e19 + myL / 2))))
})

test('hours with no unstaked liquidity in range leave the fee rate out, not at nothing; old days age out', () => {
  const nowTs = T0 + 6 * 86400
  const all = poolStats(pool({ liq: 9n * 10n ** 18n }), { ratio: 1.12, nowTs }) // every bit staked
  assert.equal(all.fee.median, null)
  assert.ok(near(all.staked.median, 1))
  const some = pool()
  for (const [t, x] of Object.entries(some.samples)) if (((Number(t) - T0) / HOUR) % 24 < 12) x.liq = x.staked
  assert.ok(near(poolStats(some, { ratio: 1.12, nowTs }).fee.median, 0.5, 1e-6))
  // Read 40 days later with nothing new: no day is within the window any more.
  assert.equal(poolStats(pool(), { ratio: 1.12, nowTs: T0 + 40 * 86400 }).days, 0)
})

test('the liquidity an hour\'s rewards were shared by is its emissions over the reward per unit', () => {
  // The voter streamed a fifth of what snapshot liquidity times growth would give: the rewards went to
  // moments with a fifth of the liquidity, so the owners' money takes a bigger share of them.
  const e = pool(), myUsd = 1e6, myL = myUsd / dollarsPerL(2400, 1.12), nowTs = T0 + 6 * 86400
  for (const x of Object.values(e.samples)) x.share = (BigInt(x.share) / 5n).toString()
  const out = poolStats(e, { ratio: 1.12, myUsd, nowTs })
  assert.ok(near(out.staked.median, 1.8e18 / (1.8e18 + myL), 1e-4), `${out.staked.median}`)
  assert.ok(near(out.fee.median, 0.5 * (2e18 / (2e18 + myL)), 1e-4), `${out.fee.median}`)
})

test('rewards streamed but not yet credited count; an hour the price leaves the range earns nothing', () => {
  const nowTs = T0 + 6 * 86400
  // Half of each hour's reward still uncredited at every sample: the rates are unchanged.
  const lag = pool()
  for (const x of Object.values(lag.samples)) {
    const half = BigInt(x.rg) / 2n
    x.rg = (BigInt(x.rg) - half).toString(); x.unsettled = ((half * BigInt(x.staked)) / Q128).toString()
  }
  assert.ok(near(poolStats(lag, { ratio: 1.12, nowTs }).staked.median, 1, 1e-4))
  // One hour a day the pool price jumps 20% (the market does not): those hours earn nothing.
  const jump = pool()
  for (const [t, x] of Object.entries(jump.samples)) if (((Number(t) - T0) / HOUR) % 24 === 5) x.sqrtP = BigInt(Math.round(Math.sqrt(2880 * 1e-12) * Q96)).toString()
  const j = poolStats(jump, { ratio: 1.12, nowTs })
  assert.ok(near(j.staked.median, 22 / 24, 1e-3) && near(j.fee.median, 22 / 24 * 0.5, 2e-2), `${j.staked.median} ${j.fee.median}`)
  // ETH is valued at the reference price, not at a pool price that has drifted from it.
  const drift = pool({ P: 2400 })
  for (const x of Object.values(drift.samples)) x.eth = 2400 * 0.9
  const d = poolStats(drift, { ratio: 1.12, nowTs })
  assert.ok(near(d.staked.median, dollarsPerL(2400, 1.12) / dollarsPerL(2400, 1.12, 2160), 1e-4))
})

// Ten days paying 100% a year, then four paying 300%.
function tripled() {
  const e = pool({ hours: 24 * 14 }), ts = Object.keys(e.samples).map(Number).sort((a, b) => a - b), cut = 24 * 10
  const base = e.samples[ts[cut]]
  for (const t of ts.slice(cut + 1)) {
    const x = e.samples[t], rg = BigInt(base.rg) + (BigInt(x.rg) - BigInt(base.rg)) * 3n
    x.rg = rg.toString(); x.share = ((rg * BigInt(x.staked)) / Q128).toString()
  }
  return e
}

test('the usual rate is the median of the last seven full days only', () => {
  // The last seven are four at 300% and three at 100%.
  const s = poolStats(tripled(), { ratio: 1.12, nowTs: T0 + 14 * 86400 + 600 })
  assert.equal(s.days, 7)
  assert.ok(near(s.staked.median, 3, 1e-6), `${s.staked.median}`)
})

test('the last 24 hours show where a rate is now, which the median of days follows only later', () => {
  const steady = poolStats(pool({ hours: 24 * 6 }), { ratio: 1.12, nowTs: T0 + 6 * 86400 + 600 })
  assert.ok(near(steady.recent.staked, 1) && near(steady.recent.fee, 0.5), JSON.stringify(steady.recent))
  // Rewards per unit of liquidity halve over the last day (more liquidity staked): the median stays.
  const e = pool({ hours: 24 * 6 }), ts = Object.keys(e.samples).map(Number).sort((a, b) => a - b), cut = ts.length - 1 - 24
  const base = e.samples[ts[cut]]
  for (const t of ts.slice(cut + 1)) {
    const x = e.samples[t], rg = BigInt(base.rg) + (BigInt(x.rg) - BigInt(base.rg)) / 2n
    x.rg = rg.toString(); x.share = ((rg * BigInt(x.staked)) / Q128).toString()
  }
  const fell = poolStats(e, { ratio: 1.12, nowTs: T0 + 6 * 86400 + 600 })
  assert.ok(near(fell.staked.median, 1) && near(fell.recent.staked, 0.5, 1e-6) && near(fell.recent.fee, 0.5), `${fell.staked.median} ${fell.recent.staked}`)
  // Too little of the last day sampled: not known.
  assert.equal(poolStats(pool({ hours: 10 }), { ratio: 1.12, nowTs: T0 + 86400 }).recent.staked, null)
})

test('a gauge that has paid nothing for hours is seen as stopped', () => {
  const nowTs = T0 + 6 * 86400, e = pool()
  const ts = Object.keys(e.samples).map(Number).sort((a, b) => a - b), frozen = e.samples[ts.at(-5)]
  for (const t of ts.slice(-4)) Object.assign(e.samples[t], { rg: frozen.rg, share: frozen.share })
  assert.equal(poolStats(e, { ratio: 1.12, nowTs }).quietHours, 4)
  assert.equal(poolStats(pool(), { ratio: 1.12, nowTs }).quietHours, 0)
})

test('days are Beijing days; today and days missing hours do not count, a gap is skipped', () => {
  // Hours 30-39 missing: day 2 (hours 24-48) keeps 13 of 24 hours and drops out of the statistics.
  const s = poolStats(pool({ hours: 24 * 4 + 5, gapAt: [30, 40] }), { ratio: 1.12, nowTs: T0 + 4 * 86400 + 5 * HOUR })
  assert.deepEqual(s.daily.map((d) => d.day), ['2026-10-21', '2026-10-23', '2026-10-24'])
  assert.ok(near(s.staked.median, 1))
  // Aero weeks start on Thursday 00:00 UTC (Thursday 08:00 Beijing): 10-22 is one.
  assert.deepEqual(s.weeks.map((w) => w.start), ['2026-10-15', '2026-10-22'])
})

test('the sampler fills missing hours newest first, keeps pools apart, and records hours before a pool existed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pools-')), file = path.join(dir, 'pools.json')
  const created = 1000 // blocks before this have no pool
  const headTs = T0 + 50 * HOUR
  let reads = 0
  const fakeClient = {
    getGasPrice: async () => 5n * 10n ** 9n,
    readContract: async ({ functionName }) => { assert.equal(functionName, 'tickSpacings'); return [50, 100] },
    getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(T0 + Number(blockNumber) * 2) }),
    multicall: async ({ contracts, blockNumber, allowFailure }) => {
      const fn = contracts[0].functionName
      if (fn === 'getPool') { assert.equal(allowFailure, false); return contracts.map((c) => (c.args[2] === 100 ? '0x00000000000000000000000000000000000000aa' : '0x0000000000000000000000000000000000000000')) }
      if (fn === 'gauge') return ['0x00000000000000000000000000000000000000bb', W, 10n ** 18n, 2000n * 10n ** 6n]
      if (fn === 'voter') return ['0x00000000000000000000000000000000000000cc']
      reads++
      assert.equal(contracts.length, 8)
      assert.deepEqual(contracts[6].args, ['0x00000000000000000000000000000000000000bb'])
      if (Number(blockNumber) < created) return contracts.map(() => ({ status: 'failure', error: Object.assign(new Error('returned no data ("0x")'), { name: 'ContractFunctionZeroDataError' }) }))
      return [[123n * 2n ** 90n], 10n, 9n, 1n, 2n, 3n, 50n, 40n].map((result) => ({ status: 'success', result }))
    },
  }
  const chain = { key: 'base', weth: W, usdc: U, compare: { factory: '0xf' } }
  const blockAt = async (t) => ({ block: (t - T0) / 2, ts: t })
  const pmap = async (xs, n, f) => { for (const x of xs) await f(x) }
  const run = (maxNew) => samplePools({ chains: [{ chain, client: fakeClient, head: 90000, headTs, blockAt }], priceAt: async () => ({ aero: 0.5, eth: 2400 }), file, maxNew, pmap })
  // Before anything was sampled there is nothing to read.
  assert.equal(readPoolCache(file), null)
  let { cache, errors } = await run(10)
  assert.deepEqual(errors, [])
  // The file holds what the sampler returned: a pass that samples nothing compares the pools from it.
  assert.deepEqual(readPoolCache(file), JSON.parse(JSON.stringify(cache)))
  const other = path.join(dir, 'other.json')
  fs.writeFileSync(other, JSON.stringify({ ...cache, version: SAMPLE_VERSION - 1 }))
  assert.equal(readPoolCache(other), null) // another version's samples are not read as this one's
  fs.writeFileSync(other, '{ cut off')
  assert.equal(readPoolCache(other), null)
  const e = cache.pools['base:0x00000000000000000000000000000000000000aa']
  assert.equal(e.tickSpacing, 100)
  assert.equal(Object.keys(e.samples).length, 10)
  assert.equal(Math.max(...Object.keys(e.samples).map(Number)), headTs) // newest first
  ;({ cache } = await run(10000))
  const all = cache.pools['base:0x00000000000000000000000000000000000000aa'].samples
  assert.equal(Object.keys(all).length, 29 * 24 + 1) // the window and a day more, on the hour
  assert.ok(Object.values(all).some((s) => s.none) && Object.values(all).some((s) => !s.none))
  const real = Object.values(all).find((s) => !s.none)
  assert.deepEqual([real.share, real.unsettled, real.aero, real.eth], ['50', '10', 0.5, 2400])
  const before = reads
  await run(10000)
  assert.equal(reads, before) // nothing asked twice, not even the hours before the pool existed
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).gas.base.wei, String(5n * 10n ** 9n))
  // Kept with the moment the sampling pass read to: a pass that samples nothing reads the rates as of then
  // (src/run.mjs statsTs), through the same reader.
  assert.equal(readPoolCache(file).gas.base.ts, headTs)
  assert.equal(cache.pools['base:0x00000000000000000000000000000000000000aa'].missing, 0)
  const key = 'base:0x00000000000000000000000000000000000000aa', newest = String(headTs)
  // A node that fails finding the pools: the error is reported and every sample is kept.
  const flaky = { ...fakeClient, multicall: async (args) => { if (args.contracts[0].functionName === 'getPool') throw new Error('HTTP 503'); return fakeClient.multicall(args) } }
  let r = await samplePools({ chains: [{ chain, client: flaky, head: 90000, headTs, blockAt }], priceAt: async () => ({ aero: 0.5, eth: 2400 }), file, pmap })
  assert.equal(r.errors.length, 1)
  assert.equal(Object.keys(r.cache.pools[key].samples).length, 29 * 24 + 1)
  // A node that fails reading an hour: nothing is stored for it (it is read next run), the error is reported.
  delete r.cache.pools[key].samples[newest]; fs.writeFileSync(file, JSON.stringify(r.cache))
  const failing = { ...fakeClient, multicall: async (args) => (args.contracts[0].functionName === 'slot0' ? args.contracts.map(() => ({ status: 'failure', error: new Error('HTTP 429') })) : fakeClient.multicall(args)) }
  r = await samplePools({ chains: [{ chain, client: failing, head: 90000, headTs, blockAt }], priceAt: async () => ({ aero: 0.5, eth: 2400 }), file, pmap })
  assert.equal(r.errors.length, 1)
  assert.ok(!(newest in r.cache.pools[key].samples))
  // A 'none' after the pool's first real sample (an earlier version stored failed reads so) is read again.
  r.cache.pools[key].samples[newest] = { ts: headTs, block: 1, none: true }; fs.writeFileSync(file, JSON.stringify(r.cache))
  r = await run(10000)
  assert.ok(!r.cache.pools[key].samples[newest].none)
})

test('a block is found near a time from the head and the average block time', async () => {
  // Blocks every 12 s with every 10th slot missed: the guess drifts, the correction finds it.
  const tsOf = (b) => 1e9 + Math.floor(b * 12 * 10 / 9)
  const client = { getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(tsOf(Number(blockNumber))) }) }
  const head = 200000, find = blockFinder(client, head, tsOf(head), 12)
  for (const t of [tsOf(head) - 3600, tsOf(head) - 28 * 86400, tsOf(10)]) {
    const { block, ts } = await find(t)
    assert.equal(ts, tsOf(block))
    assert.ok(Math.abs(ts - t) <= 14, `${t}: ${ts}`)
  }
})

// A summary row with two pools and a switch suggestion (to the better one) as src/run.mjs publishes it;
// the money now earns `current`, unstaked in the Ethereum pool.
// `extra` changes the top option, which is also the steady one unless `steady` is given (null: none).
const sw = ({ eth = 1.7, arb = 1.0, current = 0.6, complete = true, steady, ...extra } = {}) => {
  const pools = [{ chain: 'eth', label: 'CL50', staked: { median: eth }, fee: { median: current } }, { chain: 'arb', label: 'CL100', staked: { median: arb }, fee: { median: 0.4 } }]
  const to = eth >= arb ? { chain: 'eth', chain_label: '以太坊', label: 'CL50', median: eth, tracked: true } : { chain: 'arb', chain_label: 'Arbitrum', label: 'CL100', median: arb, tracked: false }
  const top = { to: { mode: 'staked', p25: to.median - 0.2, days: 10, ...to }, here: false, gap: to.median - current, extra_day_usd: 84, cost_usd: 0.5, payback_days: 0.01, stable: true, ...extra }
  return { scope: 'a', scope_label: 'A', curve: { positions: [] }, pool_compare: { complete, pools, switch: {
    ...top, steady: steady === undefined ? top : steady, from: [{ chain: 'eth', chain_label: '以太坊', label: 'CL50', mode: 'fee', usd: 28000, rate: current }], current } } }
}
const total = { scope: 'total', scope_label: '合计', curve: { positions: [] } }

test('a better place for the money is said once, again only for another one, and not on old data', () => {
  const kinds = (rows, prev, opts) => { const r = evaluate([rows, total], prev, opts); return [r.messages.map((m) => m.kind), r.state, r.messages] }
  let [k, state, messages] = kinds(sw(), {})
  assert.deepEqual(k, ['switch'])
  assert.match(messages[0].title, /以太坊 CL50 质押/)
  assert.match(messages[0].message, /不到 0\.1 天回本/)
  ;[k, state] = kinds(sw({ eth: 0.75, arb: 0.5 }), state) // its lead shrank to 15 points, above half the gap
  assert.deepEqual(k, [])
  assert.equal(state['a:switch'], 'eth:CL50:staked')
  ;[k, state] = kinds(sw({ eth: 0.65, arb: 0.5 }), state) // the lead is gone
  assert.equal(state['a:switch'], 'none')
  ;[k, state] = kinds(sw(), state)
  assert.deepEqual(k, ['switch'])
  // Another pool takes the lead by a hair: nothing. By more than half the gap: said once; then the two
  // trading places says nothing more.
  ;[k, state] = kinds(sw({ arb: 1.75 }), state)
  assert.deepEqual(k, [])
  ;[k, state, messages] = kinds(sw({ arb: 1.9 }), state)
  assert.deepEqual(k, ['switch'])
  assert.match(messages[0].message, /只追踪 Base、以太坊、OP 和 Arc/)
  for (const x of [{ eth: 1.95, arb: 1.9 }, { arb: 2.0, eth: 1.95 }, { eth: 2.1, arb: 2.0 }]) { [k, state] = kinds(sw(x), state); assert.deepEqual(k, [], JSON.stringify(x)) }
  // While pools are still being read: say nothing and keep what was said.
  ;[k] = kinds(sw({ arb: 3, complete: false }), state)
  assert.deepEqual(k, [])
  assert.equal(evaluate([sw({ complete: false }), total], state).state['a:switch'], state['a:switch'])
  // Not stable, too little data, too slow to pay back, already there, or the gain unknown: nothing.
  for (const x of [{ stable: false }, { to: { ...sw().pool_compare.switch.to, days: 5 } }, { payback_days: 4 }, { here: true }, { gap: null, payback_days: null }]) {
    assert.deepEqual(evaluate([sw(x), total], { 'a:switch': 'none' }).messages, [], JSON.stringify(x))
  }
  // From the last good summary while the update fails: wait.
  assert.deepEqual(evaluate([sw(), total], { 'a:switch': 'none' }, { lastGood: true }).messages, [])
  // The top option leads by a hair and not steadily; staking where the money is meets every condition:
  // that is the one said. With no option meeting them all, nothing is.
  const stake = { to: { chain: 'eth', chain_label: '以太坊', label: 'CL50', mode: 'staked', median: 1.6, p25: 1.5, days: 10, tracked: true }, here: false, gap: 1.0, extra_day_usd: 80, cost_usd: 0.09, payback_days: 0, stable: true }
  const r = evaluate([sw({ eth: 1.6, arb: 1.63, stable: false, steady: stake }), total], { 'a:switch': 'none' })
  assert.deepEqual(r.messages.map((m) => m.title), ['A：以太坊 CL50 质押收益更高'])
  assert.equal(r.state['a:switch'], 'eth:CL50:staked')
  assert.deepEqual(evaluate([sw({ stable: false, steady: null }), total], { 'a:switch': 'none' }).messages, [])
})

test('ethVol is the realised yearly volatility of the hourly reference prices, and rangeLoss its cost for a centred range', () => {
  // Prices alternating by +-1% each hour for 7 days: per-step log return about 0.00995.
  const t0 = 1_800_000_000, samples = {}
  for (let i = 0; i <= 7 * 24; i++) samples[t0 + i * 3600] = { ts: t0 + i * 3600, eth: i % 2 ? 2020 : 2000 }
  const vol = ethVol({ samples }, { days: 7, nowTs: t0 + 7 * 86400 })
  const r = Math.log(2020 / 2000)
  assert.ok(Math.abs(vol - Math.sqrt(r * r * 8760)) < 1e-9, String(vol))
  // A gap longer than 3 hours is skipped, and under two days of steps gives no answer.
  assert.equal(ethVol({ samples: { [t0]: { ts: t0, eth: 2000 }, [t0 + 86400 * 3]: { ts: t0 + 86400 * 3, eth: 2100 } } }, { days: 7, nowTs: t0 + 86400 * 3 }), null)
  // A range of ratio 1.12 (about ±5.8%): 1/(8 (1 - 1.12^-1/4)) = 4.47 times the variance; Aero's ±3.5%: 7.20.
  assert.ok(Math.abs(rangeLoss(1, 1.12) - 4.475) < 0.01)
  assert.ok(Math.abs(rangeLoss(1, 1.035 / 0.965) - 7.202) < 0.01)
  assert.equal(rangeLoss(null, 1.1), null)
})

test('lineRun: since when 平常 has been on its side of the loss line, both judged again at each whole hour back', () => {
  // Ten days at 200% a year, then four at 400%; now is 05:10 Beijing on the day after the last.
  const days = Array.from({ length: 14 }, (_, i) => ({ day: cstDay(T0 + i * 86400), hours: 24, staked: i < 10 ? 2 : 4, fee: 1 }))
  const nowTs = T0 + 14 * 86400 + 5 * HOUR + 600, midnight = T0 + 14 * 86400
  // 平常 is 400% (the seven days before today: three at 200%, four at 400%), over a line at 300% since this
  // Beijing midnight: an hour earlier its days were four at 200% and three at 400%, the day then under way
  // not counted.
  assert.deepEqual(lineRun(days, 'staked', () => 3, nowTs), { side: 'above', since: midnight, atLeast: false })
  // 平常 at the line is not below it.
  assert.deepEqual(lineRun(days, 'staked', () => 4, nowTs), { side: 'above', since: midnight, atLeast: false })
  // The column asked for: fees at 100% have been below it all along, so the run is longer than the days looked back.
  assert.deepEqual(lineRun(days, 'fee', () => 3, nowTs), { side: 'below', since: T0 + 7 * 86400 + 6 * HOUR, atLeast: true })
  assert.deepEqual(lineRun(days, 'fee', () => 3, nowTs, 2), { side: 'below', since: T0 + 12 * 86400 + 6 * HOUR, atLeast: true })
  // The line moving: up past a steady 400% at 07:30 two days ago, the run starts at the first whole hour after;
  // and after the last whole hour, at now itself.
  const flat = days.map((r) => ({ ...r, staked: 4 })), at = T0 + 12 * 86400 + 7.5 * HOUR
  assert.deepEqual(lineRun(flat, 'staked', (t) => (t >= at ? 5 : 3), nowTs), { side: 'below', since: T0 + 12 * 86400 + 8 * HOUR, atLeast: false })
  assert.deepEqual(lineRun(flat, 'staked', (t) => (t >= nowTs - 300 ? 5 : 3), nowTs), { side: 'below', since: nowTs, atLeast: false })
  // Back to where either number is unknown (the days begin, the line has no data): at least since then.
  assert.deepEqual(lineRun(days.slice(10), 'staked', () => 3, nowTs), { side: 'above', since: T0 + 11 * 86400, atLeast: true })
  assert.deepEqual(lineRun(flat, 'staked', (t) => (t >= T0 + 13 * 86400 ? 3 : null), nowTs), { side: 'above', since: T0 + 13 * 86400, atLeast: true })
  // A day of under 20 hours is not one of the seven, as in poolStats.
  assert.equal(lineRun(days, 'staked', () => 3.5, nowTs).side, 'above')
  assert.equal(lineRun(days.map((r, i) => (i === 13 ? { ...r, hours: 12 } : r)), 'staked', () => 3.5, nowTs).side, 'below')
  // Either unknown now: nothing to say.
  assert.equal(lineRun(days, 'staked', () => null, nowTs), null)
  assert.equal(lineRun([], 'staked', () => 3, nowTs), null)
})

test('lineRun sets the 平常 poolStats gives the table against the line, from its allDays', () => {
  const nowTs = T0 + 14 * 86400 + 600, s = poolStats(tripled(), { ratio: 1.12, nowTs }), m = s.staked.median
  assert.ok(near(m, 3, 1e-6), `${m}`)
  assert.equal(lineRun(s.allDays, 'staked', () => m, nowTs).side, 'above')
  assert.equal(lineRun(s.allDays, 'staked', () => m * (1 + 1e-9), nowTs).side, 'below')
  // Over a line at 150% since the Beijing midnight the fourth day at 300% was over: an hour before, the seven
  // days were three at 300% and four at 100% (with the days before the last seven cut off, the six left would
  // have been over it a day longer).
  assert.deepEqual(lineRun(s.allDays, 'staked', () => 1.5, nowTs), { side: 'above', since: T0 + 14 * 86400, atLeast: false })
  assert.deepEqual(lineRun(s.allDays.slice(-7), 'staked', () => 1.5, nowTs), { side: 'above', since: T0 + 13 * 86400, atLeast: false })
  // Shifted threshold (+0.8, as src/run.mjs spread_run): against loss line 2.0 (threshold 2.8), 300% clears
  // it at the same midnight, while against loss line 2.3 (threshold 3.1) it stays below.
  assert.deepEqual(lineRun(s.allDays, 'staked', () => 2.0 + 0.8, nowTs), { side: 'above', since: T0 + 14 * 86400, atLeast: false })
  assert.equal(lineRun(s.allDays, 'staked', () => 2.3 + 0.8, nowTs).side, 'below')
})

test('poolQuote and dollarsPerLQuote match curve amounts for 8-decimal ETH/BTC pools in either token order', () => {
  const B = '0xcbbtc'
  for (const wethFirst of [true, false]) {
    for (const [P, ratio, ethUsd, btcUsd] of [[0.03, 1.05 / 0.95, 2100, 70000], [0.028, 1.12, 2000, 72000], [0.04, 1.2, 2500, 62500]]) {
      const raw = wethFirst ? P * 1e-10 : 1e10 / P
      const sqrtP = BigInt(Math.round(Math.sqrt(raw) * Q96))
      assert.ok(near(poolQuote(sqrtP, !wethFirst, 8), P, 1e-6))
      const lowQ = P / Math.sqrt(ratio), highQ = P * Math.sqrt(ratio)
      const tick = (q) => Math.log(wethFirst ? q * 1e-10 : 1e10 / q) / Math.log(1.0001)
      const tl = wethFirst ? tick(lowQ) : tick(highQ), th = wethFirst ? tick(highQ) : tick(lowQ)
      const x = {
        token0: wethFirst ? W : B, token1: wethFirst ? B : W,
        tickLower: tl, tickUpper: th, liquidity: 10n ** 16n, sqrtP, fees0: 0n, fees1: 0n,
      }
      const c = usdCurve(x, { eth: (a) => a === W, usd: () => false, coin: (a) => (a === B ? { symbol: 'cbBTC', decimals: 8, usd: btcUsd } : null) })
      const [e, u] = amountsAtUsd(c, P * btcUsd)
      const usd = e * ethUsd + u
      const got = dollarsPerLQuote(P, ratio, ethUsd, btcUsd, 8) * 1e16
      assert.ok(Math.abs(got - usd) / usd < 1e-6, `wethFirst=${wethFirst} P=${P}: ${got} vs ${usd}`)
    }
  }
})

function btcPool({ P = 0.03, ratio = 1.05 / 0.95, rewardApr = 0.4, feeApr = 0.2, hours = 24 * 5, wethFirst = true, eth = 2100, btc = 70000, staked = 9n * 10n ** 17n, liq = 10n ** 18n } = {}) {
  const perL = dollarsPerLQuote(P, ratio, eth, btc, 8)
  const rgPerSec = ((rewardApr * perL) / YEAR / 0.5) * 1e18
  const feeUsdPerSec = (feeApr * perL) / YEAR
  const raw = wethFirst ? P * 1e-10 : 1e10 / P
  const sqrtP = BigInt(Math.round(Math.sqrt(raw) * Q96))
  const samples = {}
  for (let h = 0; h <= hours; h++) {
    const t = T0 + h * HOUR, s = h * HOUR
    const ethWei = BigInt(Math.round(((feeUsdPerSec / 2) * s) / eth * 1e18 * 2 ** 64)) * 2n ** 64n
    const btcUnits = BigInt(Math.round(((feeUsdPerSec / 2) * s) / btc * 1e8 * 2 ** 64)) * 2n ** 64n
    const rg = BigInt(Math.round(rgPerSec * s * 2 ** 64)) * 2n ** 64n
    samples[t] = {
      ts: t, block: h, sqrtP: sqrtP.toString(), liq: liq.toString(), staked: staked.toString(), aero: 0.5, eth, btc,
      rg: rg.toString(), share: ((rg * staked) / Q128).toString(), unsettled: '0',
      fg0: (wethFirst ? ethWei : btcUnits).toString(), fg1: (wethFirst ? btcUnits : ethWei).toString(),
    }
  }
  return { chain: 'base', address: '0xbtcpool', wethFirst, tickSpacing: 10, quoteSymbol: 'cbBTC', quoteDecimals: 8, samples }
}

test('poolStats on ETH/BTC pools reads 8-decimal fees, dilution, quietHours and 24h recent', () => {
  const nowTs = T0 + 5 * 86400 + 600, ratio = 1.05 / 0.95
  for (const wethFirst of [true, false]) {
    const e = btcPool({ wethFirst })
    const s = poolStats(e, { ratio, nowTs })
    assert.ok(near(s.staked.median, 0.4, 1e-5), `staked.median=${s.staked.median}`)
    assert.ok(near(s.fee.median, 0.2, 1e-5), `fee.median=${s.fee.median}`)
    assert.ok(near(s.recent.staked, 0.4, 1e-5) && near(s.recent.fee, 0.2, 1e-5))
  }
  const e = btcPool(), myUsd = 5e5, myL = myUsd / dollarsPerLQuote(0.03, ratio, 2100, 70000, 8)
  const diluted = poolStats(e, { ratio, myUsd, nowTs })
  assert.ok(near(diluted.staked.median, 0.4 * (9e17 / (9e17 + myL)), 1e-4))
  assert.ok(near(diluted.fee.median, 0.2 * (1e18 / (1e18 + myL)), 1e-4))
  const quiet = btcPool()
  const ts = Object.keys(quiet.samples).map(Number).sort((a, b) => a - b), frozen = quiet.samples[ts.at(-5)]
  for (const t of ts.slice(-4)) Object.assign(quiet.samples[t], { rg: frozen.rg, share: frozen.share })
  assert.equal(poolStats(quiet, { ratio, nowTs }).quietHours, 4)
})

test('ethBtcVol measures ETH/BTC realised volatility, skips outlier jumps, and falls back to eth/btc', () => {
  const t0 = 1_800_000_000, r = Math.log(0.0303 / 0.03)
  for (const wethFirst of [true, false]) {
    const samples = {}
    for (let i = 0; i <= 7 * 24; i++) {
      const P = i % 2 ? 0.0303 : 0.03, raw = wethFirst ? P * 1e-10 : 1e10 / P
      samples[t0 + i * 3600] = { ts: t0 + i * 3600, sqrtP: BigInt(Math.round(Math.sqrt(raw) * Q96)).toString() }
    }
    const vol = ethBtcVol({ wethFirst, quoteDecimals: 8, samples }, { days: 7, nowTs: t0 + 7 * 86400 })
    assert.ok(Math.abs(vol - Math.sqrt(r * r * 8760)) < 1e-5, `${wethFirst}: ${vol}`)
  }
  // Outlier jump (|lr| > 0.2) is skipped rather than exploding volatility; fallback eth/btc works without sqrtP.
  const fb = {}
  for (let i = 0; i <= 4 * 24; i++) fb[t0 + i * 3600] = { ts: t0 + i * 3600, eth: i === 20 ? 4000 : (i % 2 ? 2020 : 2000), btc: 70000 }
  const fbVol = ethBtcVol({ wethFirst: true, quoteDecimals: 8, samples: fb }, { days: 7, nowTs: t0 + 4 * 86400 })
  assert.ok(fbVol > 0 && fbVol < 1, `outlier should be skipped: ${fbVol}`)
  // Under 2 days returns null.
  assert.equal(ethBtcVol({ wethFirst: true, quoteDecimals: 8, samples: { [t0]: { ts: t0, eth: 2000, btc: 70000 }, [t0 + 86400]: { ts: t0 + 86400, eth: 2100, btc: 70000 } } }, { days: 7, nowTs: t0 + 86400 }), null)
})

test('sampleBtcPools discovers multi-token BTC pools across chains, records btc price, and writes cache atomically', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-pools-')), file = path.join(dir, 'btc-pools.json')
  const CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', WBTC = '0x0555e30da8f98308edb960aa94c0db47230d2b9c'
  const P1 = '0x00000000000000000000000000000000000000b1', P2 = '0x00000000000000000000000000000000000000b2'
  const headTs = T0 + 10 * HOUR
  const fakeClient = {
    getGasPrice: async () => 2n * 10n ** 9n,
    readContract: async ({ functionName }) => { assert.equal(functionName, 'tickSpacings'); return [10, 50] },
    multicall: async ({ contracts }) => {
      const fn = contracts[0].functionName
      if (fn === 'getPool') {
        return contracts.map((c) => (c.args[1] === CBBTC && c.args[2] === 10 ? P1 : c.args[1] === WBTC && c.args[2] === 50 ? P2 : '0x0000000000000000000000000000000000000000'))
      }
      if (fn === 'gauge') return [
        '0x00000000000000000000000000000000000000g1'.replace('g', 'a'), W, 10n ** 18n, 50_000_000n,
        '0x00000000000000000000000000000000000000b9', WBTC, 2n * 10n ** 18n, 80_000_000n,
      ]
      if (fn === 'voter') return ['0x00000000000000000000000000000000000000cc', '0x00000000000000000000000000000000000000cc']
      return [[123n * 2n ** 90n], 10n, 9n, 1n, 2n, 3n, 50n, 40n].map((result) => ({ status: 'success', result }))
    },
  }
  const base = { key: 'base', weth: W, btc: [{ address: CBBTC, symbol: 'cbBTC', decimals: 8 }, { address: WBTC, symbol: 'WBTC', decimals: 8 }], compare: { factory: '0xf' } }
  const arc = { key: 'arc', weth: W, usdc: U, gasToken: 'usd', compare: { factory: '0xf' } } // no btc array -> skipped cleanly
  const blockAt = async (t) => ({ block: (t - T0) / 2, ts: t })
  const pmap = async (xs, _n, f) => { for (const x of xs) await f(x) }
  const { cache, errors } = await sampleBtcPools({
    chains: [{ chain: base, client: fakeClient, head: 90000, headTs, blockAt }, { chain: arc, client: fakeClient, head: 90000, headTs, blockAt }],
    priceAt: async () => ({ aero: 0.5, eth: 2100, btc: 70000 }),
    file, maxNew: 3, pmap,
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(readPoolCache(file), JSON.parse(JSON.stringify(cache)))
  assert.ok(!fs.existsSync(file + '.tmp'))
  assert.deepEqual(Object.keys(cache.pools).sort(), [`base:${P1}`, `base:${P2}`])
  assert.equal(cache.pools[`base:${P1}`].quoteSymbol, 'cbBTC')
  assert.equal(cache.pools[`base:${P1}`].quoteDecimals, 8)
  assert.equal(cache.pools[`base:${P1}`].wethFirst, true)
  assert.equal(cache.pools[`base:${P1}`].samples[headTs].btc, 70000)
  assert.equal(cache.pools[`base:${P2}`].quoteSymbol, 'WBTC')
  assert.equal(cache.pools[`base:${P2}`].wethFirst, false)
})

test('poolStats recent uses 24h hourly median and now uses 3h effective liquidity with 6h fee window and caps', () => {
  const nowTs = T0 + 6 * 86400 + 600
  // 1. Inject 3 spike intervals (100x growth) inside the last 6h: median recent stays at 1.0 / 0.5, now.fee uses 6h window with 6x cap.
  const spiked = pool({ hours: 24 * 6 })
  const ts = Object.keys(spiked.samples).map(Number).sort((a, b) => a - b)
  const orig = pool({ hours: 24 * 6 }).samples
  let rgOff = 0n, fg0Off = 0n, fg1Off = 0n
  for (let i = 1; i < ts.length; i++) {
    const b = spiked.samples[ts[i]]
    const mult = i >= ts.length - 5 && i <= ts.length - 3 ? 99n : 0n
    const drg = BigInt(orig[ts[i]].rg) - BigInt(orig[ts[i - 1]].rg)
    const dfg0 = BigInt(orig[ts[i]].fg0) - BigInt(orig[ts[i - 1]].fg0)
    const dfg1 = BigInt(orig[ts[i]].fg1) - BigInt(orig[ts[i - 1]].fg1)
    rgOff += drg * mult; fg0Off += dfg0 * mult; fg1Off += dfg1 * mult
    b.rg = (BigInt(orig[ts[i]].rg) + rgOff).toString()
    b.share = ((BigInt(b.rg) * BigInt(b.staked)) / Q128).toString()
    b.fg0 = (BigInt(orig[ts[i]].fg0) + fg0Off).toString()
    b.fg1 = (BigInt(orig[ts[i]].fg1) + fg1Off).toString()
  }
  const sr = poolStats(spiked, { ratio: 1.12, nowTs })
  assert.ok(near(sr.recent.staked, 1, 1e-6), `recent.staked=${sr.recent.staked}`)
  assert.ok(near(sr.recent.fee, 0.5, 1e-6), `recent.fee=${sr.recent.fee}`)
  // The 3 spike intervals in the 6h window are capped at 6x median fee rate.
  assert.ok(near(sr.now.fee, 0.5 * (3 + 3 * 6) / 6, 1e-4), `spiked now.fee=${sr.now.fee}`)

  // 2. A 1-tick bot spike on the latest snapshot alone (+20x staked wall, or 20x both) is rejected by sBase/lBase.
  const oneTick = pool({ hours: 24 * 5 })
  const tsBot = Object.keys(oneTick.samples).map(Number).sort((a, b) => a - b)
  const lastBot = oneTick.samples[tsBot.at(-1)]
  const extraWall = BigInt(lastBot.staked) * 19n
  lastBot.staked = (BigInt(lastBot.staked) + extraWall).toString()
  lastBot.liq = (BigInt(lastBot.liq) + extraWall).toString()
  const sb = poolStats(oneTick, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(sb.now.staked, 1, 1e-4), `1-tick wall now.staked=${sb.now.staked}`)
  assert.ok(near(sb.now.fee, 0.5, 1e-4), `1-tick wall now.fee=${sb.now.fee}`)
  // Even if unstaked liquidity also spikes 20x at the latest snapshot, now.fee stays constrained by 6h window and 3x lMed.
  lastBot.liq = (BigInt(lastBot.liq) + (BigInt(oneTick.samples[tsBot.at(-2)].liq) - BigInt(oneTick.samples[tsBot.at(-2)].staked)) * 19n).toString()
  const sb2 = poolStats(oneTick, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(sb2.now.staked, 1, 1e-4), `20x all now.staked=${sb2.now.staked}`)
  assert.ok(near(sb2.now.fee, 0.5 * (5 + 1.95) / 6, 1e-4), `20x all now.fee=${sb2.now.fee}`)

  // 3. When real liquidity doubles and stays doubled for 2 full hours (newest 3 samples, constant emissions & 24h fee USD), now.staked and now.fee halve.
  const doubled = pool({ hours: 24 * 5 })
  const ts2 = Object.keys(doubled.samples).map(Number).sort((a, b) => a - b)
  const orig2 = pool({ hours: 24 * 5 }).samples
  for (let i = ts2.length - 3; i < ts2.length; i++) {
    const prev = doubled.samples[ts2[i - 1]], cur = doubled.samples[ts2[i]]
    const drg = BigInt(orig2[ts2[i]].rg) - BigInt(orig2[ts2[i - 1]].rg)
    const dsh = BigInt(orig2[ts2[i]].share) - BigInt(orig2[ts2[i - 1]].share)
    const dfg0 = BigInt(orig2[ts2[i]].fg0) - BigInt(orig2[ts2[i - 1]].fg0)
    const dfg1 = BigInt(orig2[ts2[i]].fg1) - BigInt(orig2[ts2[i - 1]].fg1)
    cur.staked = (BigInt(orig2[ts2[i]].staked) * 2n).toString()
    cur.liq = (BigInt(orig2[ts2[i]].liq) * 2n).toString()
    cur.rg = (BigInt(prev.rg) + drg / 2n).toString()
    cur.share = (BigInt(prev.share) + dsh).toString()
    const scaleNum = i === ts2.length - 3 ? 2n : 1n, scaleDen = i === ts2.length - 3 ? 3n : 2n
    cur.fg0 = (BigInt(prev.fg0) + (dfg0 * scaleNum) / scaleDen).toString()
    cur.fg1 = (BigInt(prev.fg1) + (dfg1 * scaleNum) / scaleDen).toString()
  }
  const sd = poolStats(doubled, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(sd.now.staked, 0.5, 1e-4), `doubled now.staked=${sd.now.staked}`)
  assert.ok(near(sd.now.fee, 0.25, 1e-4), `doubled now.fee=${sd.now.fee}`)

  // 4. When emissions triple over the newest 3 hours, now.staked updates to 3.0 while recent stays 1.0.
  const tripledLast3 = pool({ hours: 24 * 5 })
  const ts3 = Object.keys(tripledLast3.samples).map(Number).sort((a, b) => a - b)
  const orig3 = pool({ hours: 24 * 5 }).samples
  let extra = 0n
  for (let i = ts3.length - 3; i < ts3.length; i++) {
    const drg = BigInt(orig3[ts3[i]].rg) - BigInt(orig3[ts3[i - 1]].rg)
    extra += drg * 2n
    tripledLast3.samples[ts3[i]].rg = (BigInt(orig3[ts3[i]].rg) + extra).toString()
    tripledLast3.samples[ts3[i]].share = ((BigInt(tripledLast3.samples[ts3[i]].rg) * BigInt(tripledLast3.samples[ts3[i]].staked)) / Q128).toString()
  }
  const st3 = poolStats(tripledLast3, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(st3.now.staked, 3, 1e-4), `now.staked=${st3.now.staked}`)
  assert.ok(near(st3.recent.staked, 1, 1e-6), `recent.staked=${st3.recent.staked}`)

  // 5. 20x unstaked JIT liquidity spike: capped at 3 * lMed inside 6h window, and cools out once older than 6h.
  const jitCool = pool({ hours: 24 * 5 })
  const ts4Cool = Object.keys(jitCool.samples).map(Number).sort((a, b) => a - b)
  jitCool.samples[ts4Cool[ts4Cool.length - 10]].liq = (BigInt(jitCool.samples[ts4Cool[ts4Cool.length - 10]].liq) * 39n).toString()
  assert.ok(near(poolStats(jitCool, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 }).now.fee, 0.5, 1e-4))
  const jit = pool({ hours: 24 * 5 })
  const ts4 = Object.keys(jit.samples).map(Number).sort((a, b) => a - b)
  // Sample ts4.length - 5 creates spikes at -4h and -3h (inside 6h window, outside newest-3h lBase).
  jit.samples[ts4[ts4.length - 5]].liq = (BigInt(jit.samples[ts4[ts4.length - 5]].liq) * 39n).toString()
  const sj = poolStats(jit, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(sj.now.fee, 0.5 * (4 + 6) / 6, 1e-4), `in-window jit now.fee=${sj.now.fee}`)

  // 6. Empty-tick spike hour: cools off once >6h ago, and stays constrained within 6h window.
  const emptyCool = pool({ hours: 24 * 5 })
  const ts5Cool = Object.keys(emptyCool.samples).map(Number).sort((a, b) => a - b)
  const orig5Cool = pool({ hours: 24 * 5 }).samples
  const idxCool = ts5Cool.length - 10
  emptyCool.samples[ts5Cool[idxCool - 1]].staked = (BigInt(orig5Cool[ts5Cool[idxCool - 1]].staked) * 30n).toString()
  emptyCool.samples[ts5Cool[idxCool - 1]].liq = (BigInt(orig5Cool[ts5Cool[idxCool - 1]].liq) * 30n).toString()
  const drg5c = BigInt(orig5Cool[ts5Cool[idxCool]].rg) - BigInt(orig5Cool[ts5Cool[idxCool - 1]].rg)
  const dfg0_5c = BigInt(orig5Cool[ts5Cool[idxCool]].fg0) - BigInt(orig5Cool[ts5Cool[idxCool - 1]].fg0)
  const dfg1_5c = BigInt(orig5Cool[ts5Cool[idxCool]].fg1) - BigInt(orig5Cool[ts5Cool[idxCool - 1]].fg1)
  for (let i = idxCool; i < ts5Cool.length; i++) {
    emptyCool.samples[ts5Cool[i]].rg = (BigInt(orig5Cool[ts5Cool[i]].rg) + drg5c * 9n).toString()
    emptyCool.samples[ts5Cool[i]].fg0 = (BigInt(orig5Cool[ts5Cool[i]].fg0) + dfg0_5c * 99n).toString()
    emptyCool.samples[ts5Cool[i]].fg1 = (BigInt(orig5Cool[ts5Cool[i]].fg1) + dfg1_5c * 99n).toString()
  }
  const seCool = poolStats(emptyCool, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(seCool.now.fee, 0.5, 1e-4), `cooled empty-tick now.fee=${seCool.now.fee}`)

  const emptyTick = pool({ hours: 24 * 5 })
  const ts5 = Object.keys(emptyTick.samples).map(Number).sort((a, b) => a - b)
  const orig5 = pool({ hours: 24 * 5 }).samples
  const idx = ts5.length - 3
  emptyTick.samples[ts5[idx - 1]].staked = (BigInt(orig5[ts5[idx - 1]].staked) * 30n).toString()
  emptyTick.samples[ts5[idx - 1]].liq = (BigInt(orig5[ts5[idx - 1]].liq) * 30n).toString()
  const drg5 = BigInt(orig5[ts5[idx]].rg) - BigInt(orig5[ts5[idx - 1]].rg)
  const dfg0_5 = BigInt(orig5[ts5[idx]].fg0) - BigInt(orig5[ts5[idx - 1]].fg0)
  const dfg1_5 = BigInt(orig5[ts5[idx]].fg1) - BigInt(orig5[ts5[idx - 1]].fg1)
  for (let i = idx; i < ts5.length; i++) {
    emptyTick.samples[ts5[i]].rg = (BigInt(orig5[ts5[i]].rg) + drg5 * 9n).toString()
    emptyTick.samples[ts5[i]].fg0 = (BigInt(orig5[ts5[i]].fg0) + dfg0_5 * 99n).toString()
    emptyTick.samples[ts5[i]].fg1 = (BigInt(orig5[ts5[i]].fg1) + dfg1_5 * 99n).toString()
  }
  const se = poolStats(emptyTick, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  // Without lEff + 6x cap in the 6h window this fabricated ~30x phantom fees; with both it stays at ~2.075x (1.0375).
  assert.ok(near(se.now.fee, 0.5 * (4 + 2.45 + 6) / 6, 1e-4) && se.now.fee < 0.5 * 2.2, `in-window empty-tick now.fee=${se.now.fee}`)
  assert.ok(near(se.recent.fee, 0.5, 1e-6), `empty-tick recent.fee=${se.recent.fee}`)

  // 7. A large unsettled balance followed by a sudden staked jump never produces negative hourly or now rates.
  const negGuard = pool({ hours: 24 * 5 })
  const ts6 = Object.keys(negGuard.samples).map(Number).sort((a, b) => a - b)
  const a6 = negGuard.samples[ts6.at(-2)], b6 = negGuard.samples[ts6.at(-1)]
  const bigUnsettled = (BigInt(a6.staked) * 10n ** 18n) // huge reward sitting unsettled
  a6.unsettled = bigUnsettled.toString()
  b6.unsettled = bigUnsettled.toString()
  b6.staked = (BigInt(b6.staked) * 10n).toString()
  const sn = poolStats(negGuard, { ratio: 1.12, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(sn.now.staked >= 0 && sn.recent.staked >= 0, `negGuard staked: now=${sn.now.staked} recent=${sn.recent.staked}`)
})

test('poolStats 6h fee cooldown rejects 8-10h old bursts, falls back to 24h when <3h unstaked, and exports exact eff for width/capital rescaling', () => {
  const nowTs = T0 + 6 * 86400 + 600
  // 1. Spike 8-10h ago (indices ts.length - 11 .. -9) cools back to 0.5 while 1h within 6h reflects fresh rate.
  const burst = pool({ hours: 24 * 6 })
  const ts = Object.keys(burst.samples).map(Number).sort((a, b) => a - b)
  const orig = pool({ hours: 24 * 6 }).samples
  let fg0Off = 0n, fg1Off = 0n
  for (let i = 1; i < ts.length; i++) {
    const mult = i >= ts.length - 11 && i <= ts.length - 9 ? 19n : 0n
    fg0Off += (BigInt(orig[ts[i]].fg0) - BigInt(orig[ts[i - 1]].fg0)) * mult
    fg1Off += (BigInt(orig[ts[i]].fg1) - BigInt(orig[ts[i - 1]].fg1)) * mult
    burst.samples[ts[i]].fg0 = (BigInt(orig[ts[i]].fg0) + fg0Off).toString()
    burst.samples[ts[i]].fg1 = (BigInt(orig[ts[i]].fg1) + fg1Off).toString()
  }
  assert.ok(near(poolStats(burst, { ratio: 1.12, nowTs }).now.fee, 0.5, 1e-4))

  // 2. Fallback to 24h when recent 6h has < 3h of unstaked liquidity: lBase becomes staked (0.9x), and a spike at -10h (20x -> 12x cap) shows 24h window was used.
  const thin6 = pool({ hours: 24 * 6 })
  const tsThin = Object.keys(thin6.samples).map(Number).sort((a, b) => a - b)
  const origThin = pool({ hours: 24 * 6 }).samples
  let f0 = 0n, f1 = 0n
  for (let i = 1; i < tsThin.length; i++) {
    const mult = i === tsThin.length - 10 ? 19n : 0n
    f0 += (BigInt(origThin[tsThin[i]].fg0) - BigInt(origThin[tsThin[i - 1]].fg0)) * mult
    f1 += (BigInt(origThin[tsThin[i]].fg1) - BigInt(origThin[tsThin[i - 1]].fg1)) * mult
    thin6.samples[tsThin[i]].fg0 = (BigInt(origThin[tsThin[i]].fg0) + f0).toString()
    thin6.samples[tsThin[i]].fg1 = (BigInt(origThin[tsThin[i]].fg1) + f1).toString()
  }
  for (let i = tsThin.length - 5; i < tsThin.length; i++) thin6.samples[tsThin[i]].liq = thin6.samples[tsThin[i]].staked
  const fb = poolStats(thin6, { ratio: 1.12, nowTs })
  assert.ok(fb.now.fee > 0.7 && near(fb.now.fee, 0.5 * ((18 + 0.95 + 12) / 20) / 0.9, 1e-4), `24h fallback now.fee=${fb.now.fee}`)

  // 3. Exact eff identity: rescaling from (r0, m0) to arbitrary (r1, m1) matches re-running poolStats at (r1, m1).
  const e = pool({ hours: 24 * 5 })
  const r0 = 1.035 / 0.965, r1 = 1.12 / 0.88, m0 = 20000, m1 = 50000, inS0 = 8000, inP0 = 12000
  const s0 = poolStats(e, { ratio: r0, myUsd: m0, inStakedUsd: inS0, inPoolUsd: inP0, nowTs: T0 + 5 * 86400 + 600 })
  const perLScale = (r) => 1 - r ** -0.25, k = perLScale(r1) / perLScale(r0)
  // Keep physical liquidity of held position equal across widths when calling poolStats directly at r1:
  const s1 = poolStats(e, { ratio: r1, myUsd: m1, inStakedUsd: inS0 * k, inPoolUsd: inP0 * k, nowTs: T0 + 5 * 86400 + 600 })
  const simRate = (rate, eff, mode, myUsd0, simUsd, rat0, rat1) => {
    const kk = perLScale(rat1) / perLScale(rat0)
    const effUsd = mode === 'fee' ? eff.fee_usd : eff.staked_usd
    const denom0 = mode === 'fee' ? eff.denom_fee_usd : eff.denom_staked_usd
    const already = Math.max(0, myUsd0 - Math.max(0, denom0 - effUsd))
    const add = Math.max(0, simUsd - already * kk)
    return rate * (denom0 / (effUsd * kk + add))
  }
  assert.ok(near(simRate(s0.now.staked, s0.eff, 'staked', m0, m0, r0, r0), s0.now.staked, 1e-12))
  assert.ok(near(simRate(s0.now.staked, s0.eff, 'staked', m0, m1, r0, r1), s1.now.staked, 1e-6), `staked rescale: ${simRate(s0.now.staked, s0.eff, 'staked', m0, m1, r0, r1)} vs ${s1.now.staked}`)
  assert.ok(near(simRate(s0.now.fee, s0.eff, 'fee', m0, m1, r0, r1), s1.now.fee, 1e-6), `fee rescale: ${simRate(s0.now.fee, s0.eff, 'fee', m0, m1, r0, r1)} vs ${s1.now.fee}`)
})

test('discoverBtcPools and sampleBtcPools support custom base tokens (cbETH/cbBTC) and Arc cirBTC using baseUsd', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbeth-btc-')), file = path.join(dir, 'btc-pools.json')
  const CBETH = '0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22'
  const CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf'
  const CIRBTC = '0x171a4217b86a807a64eb94757db6849fb4bdbaa0'
  const P_CB = '0x00000000000000000000000000000000000000c1'
  const P_CIR = '0x00000000000000000000000000000000000000c2'
  const headTs = T0 + 10 * HOUR
  const mkClient = (poolAddr, baseAddr, quoteAddr) => ({
    getGasPrice: async () => 2n * 10n ** 9n,
    readContract: async ({ functionName }) => { assert.equal(functionName, 'tickSpacings'); return [10] },
    multicall: async ({ contracts }) => {
      const fn = contracts[0].functionName
      if (fn === 'getPool') {
        return contracts.map((c) => (c.args[0] === baseAddr && c.args[1] === quoteAddr && c.args[2] === 10 ? poolAddr : '0x0000000000000000000000000000000000000000'))
      }
      if (fn === 'gauge') {
        assert.equal(contracts[2].address, baseAddr)
        assert.equal(contracts[3].address, quoteAddr)
        return ['0x00000000000000000000000000000000000000a9', baseAddr, 10n ** 18n, 50_000_000n]
      }
      if (fn === 'voter') return ['0x00000000000000000000000000000000000000cc']
      return [[123n * 2n ** 90n], 10n, 9n, 1n, 2n, 3n, 50n, 40n].map((result) => ({ status: 'success', result }))
    },
  })
  const baseChain = { key: 'base', weth: W, btc: [{ address: CBBTC, symbol: 'cbBTC', decimals: 8, base: { address: CBETH, symbol: 'cbETH', decimals: 18 } }], compare: { factory: '0xf' } }
  const arcChain = { key: 'arc', weth: '0x128cc466b61f542da60c70e3aa11c10e19b84edb', btc: [{ address: CIRBTC, symbol: 'cirBTC', decimals: 8 }], gasToken: 'usd', compare: { factory: '0xf' } }
  const discCb = await discoverBtcPools(mkClient(P_CB, CBETH, CBBTC), baseChain, 100)
  assert.equal(discCb[0].baseSymbol, 'cbETH')
  assert.equal(discCb[0].baseToken, CBETH)
  const blockAt = async (t) => ({ block: (t - T0) / 2, ts: t })
  const pmap = async (xs, _n, f) => { for (const x of xs) await f(x) }
  const { cache, errors } = await sampleBtcPools({
    chains: [
      { chain: baseChain, client: mkClient(P_CB, CBETH, CBBTC), head: 90000, headTs, blockAt },
      { chain: arcChain, client: mkClient(P_CIR, arcChain.weth, CIRBTC), head: 90000, headTs, blockAt },
    ],
    priceAt: async () => ({ aero: 0.5, eth: 2100, btc: 70000, cbeth: 2310 }),
    file, maxNew: 2, pmap,
  })
  assert.deepEqual(errors, [])
  assert.equal(cache.pools[`base:${P_CB}`].baseSymbol, 'cbETH')
  assert.equal(cache.pools[`base:${P_CB}`].baseToken, CBETH)
  assert.equal(cache.pools[`base:${P_CB}`].samples[headTs].baseUsd, 2310)
  assert.equal(cache.pools[`arc:${P_CIR}`].quoteSymbol, 'cirBTC')
  assert.equal(cache.pools[`arc:${P_CIR}`].baseSymbol, undefined)

  // Verify poolStats uses baseUsd rather than eth when valuing cbETH/cbBTC fees & staked perL.
  const cbPool = btcPool({ P: 0.033, eth: 2100, btc: 70000 })
  const baseUsd = 2310
  for (const s of Object.values(cbPool.samples)) s.baseUsd = baseUsd
  const expectedPerL = dollarsPerLQuote(0.033, 1.05 / 0.95, baseUsd, 70000, 8)
  const wrongPerL = dollarsPerLQuote(0.033, 1.05 / 0.95, 2100, 70000, 8)
  // btcPool constructed rg/fees assuming eth = 2100, so with baseUsd = 2310 staked scales by wrongPerL / expectedPerL.
  const stCb = poolStats(cbPool, { ratio: 1.05 / 0.95, nowTs: T0 + 5 * 86400 + 600 })
  assert.ok(near(stCb.staked.median, 0.4 * (wrongPerL / expectedPerL), 1e-4), `staked.median=${stCb.staked.median}`)
})
