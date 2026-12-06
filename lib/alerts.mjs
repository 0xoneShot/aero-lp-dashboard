// Which phone alerts the latest summary calls for, given what was already sent. Pure: takes the
// summary rows and the previous state, returns the messages and the next state.
//
// Per wallet and per range (a wallet's positions with the same bounds count as one):
//   near   the pool price came within NEAR of the lower bound (re-armed once it is REARM away again)
//   below  the price left the range downwards: the position is all ETH and earns nothing
//   above  the price left the range upwards: all USDC
//   (a WETH/cbBTC position follows the price of ETH in cbBTC, and is said in it: all cbBTC above)
//   back   the price came back into the range, by more than BACK (so a price hovering at a bound
//          does not send 跌出/回到 every hour)
//   out24  the range has been out (below or above) for OUT_MS in a row, once per time out: in backtests of a
//          narrow range that follows the price, re-placing it after a day out did better than at once, and
//          most exits that come back do so within the day. Its state `<range>:out` holds when the run of
//          out-of-range updates began (`:sent` once said); back inside the bounds, even within BACK, it ends.
//          It never comes in the same run as its range's 跌出 or 涨出, nor while one is still to be sent.
//          A range whose side was already out in a state from before this clock existed (no clock kept for it)
//          counts as said: how long it has been out is not known, and its owner has seen it out before. A range
//          first seen already out (an address just added) gets no 跌出 or 涨出, and its day counts from then.
//          It sets the pool's 平常 (as the money is held there) against the loss line (both at the table's
//          width; they scale nearly alike with it, so which is higher holds at any width) and, for a
//          WETH/USDC range: above the range (all USDC), whenever 平常 clears the line; below the range
//          (all ETH), only when 平常 has cleared the line by at least REENTER.spread (80 percentage points)
//          for REENTER.holdMs (3 full days) in a row and the last 24h is still at or above the line. A
//          BTC-quote range (WETH/cbBTC, WETH/WBTC, cbETH/cbBTC, etc.) is judged against btc_pool_compare
//          for its rate verdict without dollar bounds. When it clears (WETH/USDC), it says where a range as
//          wide lies around the price on the pool's tick grid, and how much of what comes out to swap first
//          (both 40% staged split and 100% full when below); a stopped gauge is said instead (putBackVerdict;
//          the page says the same). The page reads the clock too (lib/outclock.mjs).
//   (a WETH/USDC range opened outside the price with one coin, lib/curve.mjs orderOf, is an order: to buy ETH
//   with its USDC as the price falls through it, or to sell its ETH as it rises through it. It waits out of
//   range by design, so it has no out24 and no clock; its moves are said as an order's: 挂单开始成交 going in
//   from the side it waits on, 回到挂单区间 going back in from the side it is filled on, 挂单全部成交 out on
//   that side with what it holds then and the average price, 挂单回到未成交 back out on the side it waits on;
//   its clock key holds 'order'.)
// Per wallet, while an ordinary WETH/USDC range is in range:
//   under  the pool's 平常 has stayed below the loss line for UNDER.holdMs (3 full days) in a row and the
//          last 24h is still below the line: gentle heads-up once per pool until either the position leaves
//          range or both 平常 and the last 24h recover to/above the line.
// Per wallet, while staked in a compared pool whose gauge emissions stopped (>= 3 hours):
//   stopped warns once per pool so the owner can unstake for trading fees or move to another pool.
// Per wallet, while it holds its ETH out of range (below a WETH/USDC range for >= 24h, or withdrawn to wallet
// with >= 0.05 ETH and >= $100 and no regular WETH/USDC LP open):
//   reenter prefers tracked chains (Base / Ethereum) when any tracked pool is eligible; once 平常 has
//          stayed >= loss line + REENTER.spread (80 points) for REENTER.holdMs (3 full days) in a row and
//          the last 24h is still >= the loss line (also checking other tracked pools when an out-below
//          range's own pool has not cleared), tells the owner once with new bounds, break-even months
//          against the trusted cost price, and both 40% staged split and 100% full swap amounts (re-armed
//          once every eligible pool's spread falls below REENTER.rearmSpread or its last 24h drops below
//          the line; suppressed on the same run if out24 already advised moving).
// Per wallet, while it holds its ETH out of range (all below, withdrawn, or keeping meaningful reserve ETH
// outside an open LP such as a 40% LP / 60% wallet ETH split):
//   cost   ETH rose to the cost price, where selling keeps the money put in and all the interest
//          (re-armed once ETH is REARM below it again). An address added on the page that moved money
//          with other tracked wallets takes the cost price of a combined view holding it and all of them
//          (costSources), here and in its 跌出 message, and names who it is counted with, while it holds
//          0.05 ETH or more itself; with no such view, its own, said to count it alone. While that view is
//          missing from an update it waits (one that went out of range meanwhile is told on the view's price
//          once the view is back). A change of the price it is judged against starts afresh from where ETH
//          is: a state already judged is told at once if ETH is above the new price. A configured wallet's
//          cost price is always its own.
// Per wallet, once per new token or transaction:
//   unpriced  a position or fee holds a token with no price source, so the figures are incomplete
//   check     a transaction the rules could not settle (summary.to_check): a person has to look
// Per wallet, once per better place for its money (summary pool_compare.switch, src/run.mjs):
//   switch    the best option meeting every condition (src/run.mjs switch.steady): another pool, or
//             staking where it is, has earned at least SWITCH.gap more a year by the
//             median of SWITCH.days or more days, leads steadily (its bad days, the lower quartile, still
//             beat what the money earns now, and it led in each of the last two Aero weeks), and the
//             extra pays for moving within SWITCH.payback days. Said again only for an option that beats
//             those already said by half the gap, or for the same one after its lead fell below half the gap. Not while any pool is still
//             being read over the window (the first runs after a pool or chain is added).
// For the whole dashboard:
//   stale     the data is more than STALE_MS old: the hourly update keeps failing
//   fresh     it is up to date again
// The first run only records the state, so turning alerts on sends nothing until something changes.
// While the update fails, the alerts run on the last summary with live pool prices (withLivePrices).
// Its positions may have changed since (the owner may have withdrawn), so then a range coming back,
// and the cost state lapsing because the old ranges look in range again, wait for fresh data; without
// live prices nothing price-driven moves.
import { recentre, splitShare } from './curve.mjs'

export const NEAR = 0.01, REARM = 0.02, BACK = 0.005, STALE_MS = 2 * 3600e3, OUT_MS = 24 * 3600e3
// gap: 30 points a year. Between pools of the same pair, daily leads of 15-45 points come and go (liquidity
// follows emissions and evens the rates out); a lead that persisted, in six months of Base pools, was a
// lasting structural one, as staking against not staking.
export const SWITCH = { gap: 0.3, days: 7, payback: 3 }
// ETH/BTC pools across chains track a correlated pair whose yields move in a tighter band than ETH/USDC
// (~20-60% APR), so a 15pp steady lead is already meaningful.
export const BTC_SWITCH = { gap: 0.15, days: 7, payback: 3 }
// Below a range (or withdrawn) holding ETH, re-entering LP trades half of ETH's rebound for yield: require
// 平常 to clear the loss line by at least `spread` (80 percentage points) for `holdMs` (3 full days) in a
// row, with the last 24 hours still at or above the loss line. Once alerted, re-arm only after the spread
// shrinks below `rearmSpread` (40 points) or the last 24 hours drop below the line. `split` is the staged
// 40% re-entry share (keeping 60% ETH for the rebound); `inRange` and `drag` estimate break-even months.
export const REENTER = { spread: 0.8, holdMs: 72 * 3600e3, rearmSpread: 0.4, split: 0.4, inRange: 0.7, drag: 0.03 }
// In-range LP whose 平常 has stayed below the loss line continuously for `holdMs` (3 full days) with the
// last 24h still below the line: gentle warning that rewards are not covering volatility loss.
export const UNDER = { holdMs: 72 * 3600e3 }

// To the cent: an alert fires just past a threshold, where whole dollars could read as equal.
const usd = (v) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)
const pct = (v) => `${(Math.abs(v) * 100).toFixed(2)}%`
const up = (v) => Math.ceil(v * 100) / 100 // a price to sell at or above, rounded up
// As the page writes dollars and ETH amounts (dashboard/index.html fmtUsd, fmtEth): whole dollars from $100
// (bounds to type in, amounts to swap).
const usd0 = (v) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(v)
const money = (v) => (Math.abs(v) >= 100 ? usd0(v) : usd(v))
const ethAmount = (v) => v.toLocaleString('en-US', { maximumFractionDigits: v >= 0.1 ? 2 : 4 })
const fmtRate = (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`
const spreadPts = (s) => Math.round(s * 100)
// Two rates as the page writes them (whole percents from 10%), with a decimal more while they would read
// the same: 平常 and the loss line side by side must show which is higher.
function ratePair(a, b) {
  const f = (v, d) => `${(v * 100).toFixed(Math.max(d, v < 0.1 ? 1 : 0))}%`
  let d = 0
  while (d < 2 && f(a, d) === f(b, d)) d++
  return [f(a, d), f(b, d)]
}

// Chains other than Base, as messages name them.
const CHAIN_NAMES = { eth: '以太坊', op: 'OP', arc: 'Arc' }
const TRACKED_CHAINS = new Set(['base', 'eth', 'op', 'arc'])

// A range's bounds as its state is keyed: against another coin in the coin, since its dollar bounds move
// with the coin's price every update and its own do not.
const boundsOf = (p) => (p.quote ? `${p.quote.low}-${p.quote.high}` : `${p.low}-${p.high}`)
const stateKey = (scope, chain, bounds) => `${scope}:${chain === 'base' ? '' : chain + ':'}${bounds}`
// The key of the clock of a published position's range in wallet `scope` (lib/outclock.mjs reads it for the page).
export const outKeyOf = (scope, p) => `${stateKey(scope, p.chain ?? 'base', boundsOf(p))}:out`

// The ranges of a wallet's row (its positions with the same range on the same chain as one; the page shows them
// so too, test/ checks the two agree).
export function ranges(row) {
  const out = []
  for (const p of row.curve?.positions ?? []) {
    const chain = p.chain ?? 'base'
    const bounds = boundsOf(p)
    const same = out.find((q) => q.bounds === bounds && q.chain === chain)
    // Positions of one range hold its liquidity together.
    // A range is an order (orderKind) only while every position of it is the same one.
    if (same) { same.in_range ||= p.in_range; same.held ||= Boolean(p.held); same.L = Number.isFinite(same.L) && Number.isFinite(p.L) ? same.L + p.L : null; if (same.order !== orderKind(p)) same.order = null }
    else out.push({ low: p.low, high: p.high, bounds, quote: p.quote ?? null, pool: p.pool, pool_address: p.pool_address ?? null, in_range: p.in_range, chain, held: Boolean(p.held),
      tick_lower: p.tick_lower, tick_upper: p.tick_upper, invert: Boolean(p.invert), L: Number.isFinite(p.L) ? p.L : null, sa: p.sa, sb: p.sb, order: orderKind(p) })
  }
  return out
}
const rangeKey = (row, r) => stateKey(row.scope, r.chain, r.bounds)
// A published WETH/USDC range opened outside the price as an order (lib/curve.mjs orderOf, published by src/run.mjs):
// 'buy' or 'sell' ETH, or null. The page has the same (dashboard/index.html, test/ checks the two agree).
export const orderKind = (p) => (!p.quote && (p.order === 'buy' || p.order === 'sell') ? p.order : null)
// What an order range holds once the price has gone all the way through it: all ETH (bought with all its
// USDC) and all USDC (got for all its ETH), and the average price of that, the bounds' geometric mean.
export function orderFill(r) {
  if (!(r.L > 0) || ![r.sa, r.sb].every(Number.isFinite)) return null
  const eth = (r.L * (1 / r.sa - 1 / r.sb)) / 1e18, usdc = (r.L * (r.sb - r.sa)) / 1e6
  return eth > 0 ? { eth, usdc, avg: usdc / eth } : null
}

// Whether a range out for a day is worth putting back, as the page says it too (dashboard/index.html
// actOf): its pool's 平常 in the table, staked unless none of the money there is (the column the page
// puts the loss line under), against the loss line, both at the table's width. `both` only when both are
// numbers; `stopped` when the gauge has stopped paying and 平常 is the staked one (then it is null).
export function putBackRates(poolRow, costLine) {
  const mode = poolRow?.here === 'unstaked' ? 'fee' : 'staked'
  const usual = poolRow?.fixed?.[mode]?.median, line = costLine?.rate
  const both = Number.isFinite(usual) && Number.isFinite(line)
  return { both, under: both && usual < line, usual, line, stopped: !both && mode === 'staked' && poolRow?.stopped === true }
}

// Months of sideways waiting before a ±3.5% following LP (24h-out rebalance) catches up to holding 100% ETH
// all the way from `ethPrice` back to `costPrice`, given 平常 `usual`, loss line `line` and yearly vol `vol`.
// Null when already at/above costPrice or an input is missing; Infinity when net yearly edge <= 0.5%.
// Mirrored in dashboard/index.html (test/page.test.mjs checks the two agree).
export function breakEvenMonths(usual, line, vol, ethPrice, costPrice) {
  if (![usual, line, ethPrice, costPrice].every(Number.isFinite) || !(ethPrice > 0) || !(costPrice > ethPrice)) return null
  const v = Number.isFinite(vol) && vol > 0 ? vol : line > 0 ? Math.sqrt(line / 7.206) : 0
  const g = REENTER.inRange * (usual - line) + 0.125 * v * v - REENTER.drag
  if (g <= 0.005) return Infinity
  return ((0.5 * Math.log(costPrice / ethPrice)) / g) * 12
}

function monthsText(m) {
  if (!Number.isFinite(m)) return '很难追上'
  if (m < 1) return '不到 1 个月'
  if (m >= 24) return '超过 2 年'
  const x = Math.round(m * 10) / 10
  return `约 ${Number.isInteger(x) ? x : x.toFixed(1)} 个月`
}

// Full verdict for putting ETH (side 'below') or USDC (side 'above') back into a pool, shared with
// dashboard/index.html (test/page.test.mjs checks the two agree):
// - above (holding USDC): 'stopped' | 'plain' | 'under' (平常 < 损耗线) | 'move' (平常 >= 损耗线)
// - below (holding ETH):  'stopped' | 'plain' | 'under' | 'thin' (利差 < 80 个百分点或近 24 小时低于损耗线)
//                         | 'wait3d' (达标未满 3 天) | 'move' (高过损耗线 ≥ 80 个百分点且连续满 3 天，近 24 小时也高于损耗线)
export function putBackVerdict(poolRow, costLine, { side = 'above', mode, now = Date.now() } = {}) {
  const m = mode ?? (poolRow?.here === 'unstaked' ? 'fee' : 'staked')
  const col = poolRow?.fixed?.[m], usual = col?.median, recent = col?.recent, line = costLine?.rate, vol = costLine?.vol
  const both = Number.isFinite(usual) && Number.isFinite(line)
  const stopped = !both && m === 'staked' && poolRow?.stopped === true
  if (stopped) return { kind: 'stopped', mode: m }
  if (!both) return { kind: 'plain', mode: m }
  const v = Number.isFinite(vol) ? vol : null
  if (usual < line) return { kind: 'under', mode: m, usual, line, vol: v }
  if (side !== 'below') return { kind: 'move', mode: m, usual, line, vol: v }
  const spread = usual - line
  const recentVal = Number.isFinite(recent) ? recent : null
  const recentBad = recentVal == null ? 'missing' : recentVal < line ? 'under' : null
  if (spread < REENTER.spread || recentBad) return { kind: 'thin', mode: m, usual, line, spread, recent: recentVal, recentBad, vol: v }
  const sr = poolRow?.fixed?.spread_run?.[m] ?? null
  const heldMs = sr?.side === 'above' && Number.isFinite(sr.since) ? Math.max(0, now - sr.since) : null
  if (heldMs == null || heldMs < REENTER.holdMs) {
    return { kind: 'wait3d', mode: m, usual, line, spread, recent: recentVal, heldHours: heldMs == null ? null : Math.floor(heldMs / 3600e3), vol: v }
  }
  return { kind: 'move', mode: m, usual, line, spread, recent: recentVal, heldHours: Math.floor(heldMs / 3600e3), atLeast: Boolean(sr.at_least), vol: v }
}

// Whether an in-range pool has been earning below the loss line continuously for UNDER.holdMs (3 full days),
// with the last 24 hours still below the line. Mirrored in dashboard/index.html (test/page.test.mjs checks parity).
export function underWater(poolRow, costLine, { mode, now = Date.now() } = {}) {
  const m = mode ?? (poolRow?.here === 'unstaked' ? 'fee' : 'staked')
  const col = poolRow?.fixed?.[m], usual = col?.median, recent = col?.recent, line = costLine?.rate
  if (![usual, line].every(Number.isFinite)) return { kind: 'none', mode: m }
  const r = poolRow?.fixed?.run?.[m] ?? null
  const below = usual < line, recentBelow = Number.isFinite(recent) && recent < line
  const heldMs = r?.side === 'below' && Number.isFinite(r.since) ? Math.max(0, now - r.since) : null
  if (below && recentBelow && heldMs != null && heldMs >= UNDER.holdMs) {
    return { kind: 'under', mode: m, usual, line, recent, heldHours: Math.floor(heldMs / 3600e3), atLeast: Boolean(r.at_least) }
  }
  const recovered = !below && Number.isFinite(recent) && recent >= line
  return { kind: recovered ? 'ok' : 'hold', mode: m, usual, line, recent: Number.isFinite(recent) ? recent : null }
}

const isTrackedChain = (c) => TRACKED_CHAINS.has(c ?? 'base')
const eligiblePool = (p) => Boolean(p?.fixed && !p.stale && !(p.missing_hours > 0) && (p.days == null || p.days >= 7))

// Top pool on a wallet's table when holding ETH outside any pool, preferring tracked chains (Base / Ethereum).
export function pickTopPool(pc) {
  const all = (pc?.pools ?? []).filter(eligiblePool)
  if (!all.length) return null
  const tracked = all.filter((p) => isTrackedChain(p.chain))
  const top = tracked[0] ?? all[0]
  const lower = (x) => (x?.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))
  return { p: top, mode: lower(top.fixed.fee) > lower(top.fixed.staked) ? 'fee' : 'staked' }
}

// Best pool & mode for re-entering from ETH (out-below range or idle wallet ETH), mirrored in dashboard/index.html:
// 1. Prefer tracked chains (Base / Ethereum) whenever any tracked pool is eligible; fall back to untracked only if none.
// 2. If any candidate clears the 3-day +80pp rule (`move`), pick the highest-scoring one (min of 平常 and recent 24h),
//    staying on `current` if `current` is also `move` and within SWITCH.gap (30pp) of the best.
// 3. Otherwise (still waiting), keep `current` when eligible, or fall back to the top eligible pool in its better column.
// Also returns `anyRearm`: whether any eligible candidate in the preferred tier still holds spread >= rearmSpread & recent >= line.
export function pickReenterPool(pc, { now = Date.now(), current = null } = {}) {
  const all = (pc?.pools ?? []).filter(eligiblePool)
  if (!all.length) return null
  const tracked = all.filter((p) => isTrackedChain(p.chain))
  const list = tracked.length ? tracked : all
  const samePool = (a, b) => Boolean(a && b && (a.chain ?? 'base') === (b.chain ?? 'base') &&
    (a.pool_address && b.pool_address ? a.pool_address.toLowerCase() === b.pool_address.toLowerCase() : a.label === b.label))
  const lower = (x) => (x?.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))
  const line = pc?.cost_line?.rate
  let anyRearm = false
  const moves = []
  for (const p of list) {
    for (const mode of ['staked', 'fee']) {
      const v = putBackVerdict(p, pc?.cost_line, { side: 'below', mode, now })
      if (Number.isFinite(v.usual) && Number.isFinite(line) && (v.usual - line) >= REENTER.rearmSpread && v.recent != null && v.recent >= line) {
        anyRearm = true
      }
      if (v.kind === 'move') moves.push({ p, mode, v, score: Math.min(v.usual, v.recent) })
    }
  }
  if (moves.length) {
    moves.sort((a, b) => b.score - a.score)
    const best = moves[0]
    const curMove = current?.pr ? moves.find((x) => samePool(x.p, current.pr) && x.mode === current.mode) : null
    const chosen = curMove && best.score - curMove.score < SWITCH.gap ? curMove : best
    return { p: chosen.p, mode: chosen.mode, v: chosen.v, switched: Boolean(current?.pr && (!samePool(chosen.p, current.pr) || chosen.mode !== current.mode)), anyRearm }
  }
  if (current?.pr && eligiblePool(current.pr)) {
    const v = putBackVerdict(current.pr, pc?.cost_line, { side: 'below', mode: current.mode, now })
    return { p: current.pr, mode: current.mode, v, switched: false, anyRearm }
  }
  const top = list[0]
  const mode = lower(top.fixed.fee) > lower(top.fixed.staked) ? 'fee' : 'staked'
  return { p: top, mode, v: putBackVerdict(top, pc?.cost_line, { side: 'below', mode, now }), switched: Boolean(current?.pr && (!samePool(top, current.pr) || mode !== current.mode)), anyRearm }
}

// For the day-out / re-enter message of a WETH/USDC range: where a range as wide as this one lies around its
// pool's price now, on the pool's tick grid (spacing n from the table's 'CL{n}'; without it the same width,
// not aligned), and, from the range's own liquidity (the rewards stay aside), what withdrawing it gives and
// how much to swap first: out above, all USDC (full re-entry); out below, all ETH (both 40% staged split and
// 100% full re-entry).
function putBack(r, side, spacing) {
  const P = r.pool
  if (!(P > 0)) return ''
  const nb = recentre(r, P, spacing)
  if (!(nb.low > 0 && nb.high > nb.low)) return ''
  let swap = ''
  if (r.L > 0 && [r.sa, r.sb].every(Number.isFinite)) {
    const [e, u] = amountsAt(r, P), s = splitShare(nb.low, nb.high, P)
    if (side === 'above') swap = `；撤出后约 ${money(u)} USDC，先把约 ${money(u * s)} USDC 换成 ETH`
    else {
      const all = e * (1 - s), part = all * REENTER.split
      swap = `；撤出后约 ${ethAmount(e)} ETH：40% 分仓（留 60% ETH 守成本价）先换约 ${ethAmount(part)} ETH 成 USDC，全仓先换约 ${ethAmount(all)} ETH 成 USDC`
    }
  }
  return `要按现价重挂、宽度不变的话：${money(nb.low)} – ${money(nb.high)}${swap}。`
}

// Default ±3.5% range around P for idle wallet ETH or switching an out-below range to another pool
// (700 ticks = 1.0001^700 ≈ 1.0725 = 1.035/0.965, exact on CL1/CL10/CL50/CL100 grids; off-grid ±3.5% otherwise).
function putBackWallet(eth, P, spacing, invert = false, { source = 'wallet', poolName = '' } = {}) {
  if (!(P > 0)) return ''
  const useTicks = spacing > 0 && 700 % spacing === 0
  const nb = recentre(useTicks ? { tick_lower: 0, tick_upper: 700, invert } : { low: 0.965, high: 1.035 }, P, useTicks ? spacing : undefined)
  if (!(nb.low > 0 && nb.high > nb.low)) return ''
  const s = splitShare(nb.low, nb.high, P)
  let swap = ''
  if (eth > 0) {
    const all = eth * (1 - s), part = all * REENTER.split
    const prefix = source === 'range' ? `撤出后约 ${ethAmount(eth)} ETH` : `钱包里约 ${ethAmount(eth)} ETH`
    swap = `；${prefix}：40% 分仓（留 60% ETH 守成本价）先换约 ${ethAmount(part)} ETH 成 USDC，全仓先换约 ${ethAmount(all)} ETH 成 USDC`
  }
  const head = source === 'range' && poolName ? `要撤出换到 ${poolName} 按现价挂 ±3.5% 区间的话` : '要按现价挂 ±3.5% 区间的话'
  return `${head}：${money(nb.low)} – ${money(nb.high)}${swap}。`
}

function sideOf(r, prev) {
  if (!r.in_range) return r.pool < (r.low + r.high) / 2 ? 'below' : 'above'
  if (prev === 'below' && (r.pool - r.low) / r.pool < BACK) return 'below'
  if (prev === 'above' && (r.high - r.pool) / r.pool < BACK) return 'above'
  const dist = (r.pool - r.low) / r.pool
  return dist <= NEAR || (prev === 'near' && dist <= REARM) ? 'near' : 'in'
}

const sideState = (positions) => {
  const sides = positions.map((p) => (p.in_range ? 'in' : p.pool < (p.low + p.high) / 2 ? 'below' : 'above'))
  return !sides.length ? 'none' : sides.every((x) => x === 'in') ? 'in' : sides.some((x) => x === 'in') ? 'part'
    : sides.every((x) => x === 'below') ? 'below' : sides.every((x) => x === 'above') ? 'above' : 'gap'
}

// ETH and USDC in a WETH/USDC position at pool price P (src/run.mjs ethCurve, the page's amountsAt).
function amountsAt(p, P) {
  const r = Math.sqrt(P * 1e-12)
  if (r <= p.sa) return [(p.L * (1 / p.sa - 1 / p.sb)) / 1e18, 0]
  if (r < p.sb) return [(p.L * (1 / r - 1 / p.sb)) / 1e18, (p.L * (r - p.sa)) / 1e6]
  return [0, (p.L * (p.sb - p.sa)) / 1e6]
}

const isBtcQuote = (sym) => /^(cbBTC|WBTC|kBTC|tBTC|cirBTC)$/i.test(sym ?? '')

// The summary at live prices, the way the page redoes it: each position's side and pool price, the
// wallet's range state, the ETH price (and optional BTC price), and the ETH held and the cost price for
// withdrawing now (each position paid out at its own pool's price, as src/run.mjs works it out) follow the
// pools; the rest stays as published.
// pools: { 'chain:pool address': { tick, price } }, eth: the reference ETH price, btc: optional live BTC USD.
export function withLivePrices(summary, pools, eth, btc = null) {
  return summary.map((row) => {
    if (!row.curve) return row
    const positions = row.curve.positions.map((p) => {
      // A pool that could not be read live keeps its published state, marked held.
      const q = pools[`${p.chain ?? 'base'}:${p.pool_address}`]
      return q ? { ...p, pool: q.price, in_range: q.tick >= p.tick_lower && q.tick < p.tick_upper } : p.pool_address ? { ...p, held: true } : p
    })
    const btcPos = !btc && (positions.find((p) => !p.held && p.quote && !p.quote.base && isBtcQuote(p.quote.symbol) && pools[`${p.chain ?? 'base'}:${p.pool_address}`])
      ?? positions.find((p) => !p.held && p.quote && isBtcQuote(p.quote.symbol) && pools[`${p.chain ?? 'base'}:${p.pool_address}`]))
    const ethNow = eth ?? row.eth_usd
    const liveBtc = btc > 0 ? btc : btcPos && ethNow > 0 ? btcPos.quote.usd * (ethNow / btcPos.pool) : null
    const btcUp = row.btc_usd > 0 && liveBtc > 0 ? liveBtc / row.btc_usd : 1
    let cost = row.now_cost_eth_price, liveEth = {}
    if ([row.curve.eth, row.curve.usd, row.invested_usd, row.earn_total_usd].every(Number.isFinite) && positions.every((p) => [p.L, p.sa, p.sb, p.pool].every(Number.isFinite))) {
      // Another coin moves too: its price now is ETH's over the pool's coin per ETH (as the page's coin_up).
      const baseUsd = row.curve.usd + (row.curve.btc_usd > 0 ? row.curve.btc_usd * (btcUp - 1) : 0)
      const [e, u] = positions.reduce(([e, u], p) => { const [a, b] = amountsAt(p, p.pool); return [e + a, u + b * (p.quote && !p.held ? ethNow / p.pool : 1)] }, [row.curve.eth, baseUsd])
      const target = row.invested_usd + row.earn_total_usd
      cost = target <= u ? 0 : e < 0.05 ? null : Math.round(((target - u) / e) * 100) / 100
      liveEth = { eth_units_now: Math.round(e * 1e6) / 1e6 }
    }
    return {
      ...row, eth_usd: ethNow, range_state: sideState(positions), curve: { ...row.curve, positions }, now_cost_eth_price: cost, ...liveEth,
      ...(liveBtc != null ? { btc_usd: Math.round(liveBtc * 100) / 100 } : {}),
      ...(liveBtc != null && row.wallet_btc_usd != null ? { wallet_btc_usd: Math.round(row.wallet_btc_usd * btcUp * 100) / 100 } : {}),
    }
  })
}

// Keys of the alert state that follow prices: a wallet's ranges (and how long each has been out) and its cost state.
const priceKey = (k) => /:[\d.]+-[\d.]+(:out)?$|:cost$/.test(k)

// Dollars of a single move with another tracked wallet below which the two are not tied together for the
// cost price: a gas top-up (or a few, or a test sent and sent back) carries no gain or loss worth counting, a
// move of capital is one transfer far above it.
export const LINK_FLOOR = 100

// The tracked wallets an address moved money to or from, each by its key (keyAt: address -> key, every
// tracked wallet), in the order of `order` (the wallets' keys): its flows (src/run.mjs) booked 'between',
// and those booked 'transfer' with a tracked wallet left out of this update (not in `present`), as its books
// book a move with a wallet they were not given. A hand correction to 'transfer' (`forced`) is money in or
// out. A wallet with no single move of at least `floor` dollars is left out.
export function costLinks(flows, keyAt, self, order, { present = null, floor = 0 } = {}) {
  const moved = new Map()
  for (const f of flows) {
    const k = Object.hasOwn(keyAt, f.cp ?? '') ? keyAt[f.cp] : null
    if (!k || k === self) continue
    if (f.kind !== 'between' && !(f.kind === 'transfer' && !f.forced && present && !present.has(k))) continue
    moved.set(k, Math.max(moved.get(k) ?? 0, Math.abs(f.usd ?? 0) || 0))
  }
  return order.filter((k) => moved.has(k) && moved.get(k) >= floor)
}

// Where an address added on the page takes its cost price from, given every tracked wallet its money moved
// through (costSources) and the combined views asked for on the page ([{ key, wallets }], in the order asked
// for). What came from another wallet was valued as it arrived, and the gain or loss made on it before stays
// in that wallet's books: its own cost price can say the money put in is safe while, counted with them, it
// is still at a loss. A view holding it and every one of them counts those moves as neither money in nor
// out; of those, the smallest (the fewest other wallets' gains and losses mixed in), then the first asked
// for. Returns { scope, with: the view's other wallets }, { scope: null, with: links } when no view holds
// it and all of them, or null when it moved no money with a tracked wallet.
export function costSource(self, links, groups) {
  if (!links.length) return null
  let best = null
  for (const g of groups) {
    if (!g.wallets.includes(self) || !links.every((k) => g.wallets.includes(k))) continue
    if (!best || g.wallets.length < best.wallets.length) best = g
  }
  return best ? { scope: best.key, with: best.wallets.filter((k) => k !== self) } : { scope: null, with: [...links] }
}

// For each address added on the page that is in this update: where its cost alerts take their cost price
// from (costSource; src/run.mjs writes it as cost_from). wallets: every tracked wallet ({ key, address,
// extra }), in order, also those left out of this update; present: the keys in this update; flowsOf(key):
// the flows of one in it; groups: every combined view asked for ([{ key, wallets }]), also one missing from
// this update, so a view left out for an hour (another address of it not caught up) is still the one named
// and the alerts wait for it (costOf `lost`) rather than count the address alone. The wallets its money
// moved through are followed on through the other added addresses (A to x1 to x2 ties x2 to A as well). A
// configured wallet's books stand on their own, as its own alerts do, so the trail ends there.
//
// A tracked wallet left out of this update has no books, and the others' books do not know it as one of
// ours: a reward it claimed to one of them, or its order paying one, is booked from the reward or settlement
// contract and names it nowhere. So the links found in earlier updates (`seen`: address -> the addresses it is
// linked to, kept in data/cache/cost-links.json) stand in for it, read both ways (a link is a move between the
// two, whichever of them it was found from): an added address's links to wallets left out now, and the links
// of an added address left out now, to follow the trail on through it. Between two wallets in this update the
// links are found afresh. Returns { sources, links }: `links` is `seen` with the links each added address in
// this update has now (found afresh, and kept with wallets still left out), for the next update.
export function costSources({ wallets, present, flowsOf, groups, floor = LINK_FLOOR, seen = {} }) {
  const keyAt = Object.fromEntries(wallets.map((w) => [w.address, w.key]))
  const addressOf = Object.fromEntries(wallets.map((w) => [w.key, w.address]))
  const order = wallets.map((w) => w.key)
  const prior = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {}
  const kept = new Map(order.map((k) => [k, new Set()]))
  for (const w of wallets) {
    const list = Object.hasOwn(prior, w.address) && Array.isArray(prior[w.address]) ? prior[w.address] : []
    for (const a of list) {
      if (typeof a !== 'string' || !Object.hasOwn(keyAt, a) || keyAt[a] === w.key) continue
      kept.get(w.key).add(keyAt[a])
      kept.get(keyAt[a]).add(w.key)
    }
  }
  const added = wallets.filter((w) => w.extra), here = added.filter((w) => present.has(w.key))
  const direct = {}
  for (const w of added) {
    const was = kept.get(w.key)
    if (!present.has(w.key)) { direct[w.key] = order.filter((k) => k !== w.key && was.has(k)); continue }
    const found = new Set(costLinks(flowsOf(w.key), keyAt, w.key, order, { present, floor }))
    direct[w.key] = order.filter((k) => k !== w.key && (found.has(k) || (!present.has(k) && was.has(k))))
  }
  const sources = Object.fromEntries(here.map((w) => {
    const reach = new Set(direct[w.key]), todo = [...direct[w.key]]
    while (todo.length) for (const j of direct[todo.pop()] ?? []) if (j !== w.key && !reach.has(j)) { reach.add(j); todo.push(j) }
    return [w.key, costSource(w.key, order.filter((j) => reach.has(j)), groups)]
  }))
  const links = { ...prior }
  for (const w of here) links[w.address] = direct[w.key].map((k) => addressOf[k])
  return { sources, links }
}

// costSources as src/run.mjs calls it: every tracked wallet, the configured ones (base) then the added ones
// (extra), as configured and never trimmed to this update, and every view asked for by its members.
export function costSourcesFor({ base, extra, present, groups, flowsOf, seen }) {
  const wallets = [...base, ...extra]
  const views = groups.map((g) => ({ key: g.key, wallets: wallets.filter((w) => g.members.includes(w.key)).map((w) => w.key) }))
  return costSources({ wallets, present, flowsOf, groups: views, seen })
}

// A wallet row's cost price for withdrawing now and how to name it. An added wallet with a cost source
// (src/run.mjs cost_from, costSources): the combined view's (`via`; `lost` while that view is missing from
// the summary), or its own (`own`), `mates` naming the wallets it is counted with or moved money with and
// `hint` where to add it to be counted with them; `on` is what its cost state is judged against. Any other
// wallet's is its own, as ever.
function costOf(row, summary) {
  const src = row.added ? row.cost_from : null
  if (!src) return { cost: row.now_cost_eth_price, via: null, own: false, lost: false, on: '', mates: '', hint: '' }
  const nameOf = (k) => { const r = summary.find((x) => walletRow(x) && x.scope === k); return r ? (r.added ? `网页加的·${r.scope_label}` : r.scope_label) : null }
  // A wallet left out of this update has no row to be named by: it is counted, and no view is pointed to
  // that would leave it out.
  const all = src.with ?? [], names = all.map(nameOf).filter(Boolean), unread = all.length - names.length
  const mates = [...names, ...(unread ? [`${unread} 个这一小时没读完的地址`] : [])].join('、') || '另一个追踪中的钱包'
  if (!src.scope) {
    const hint = unread || !names.length ? '' : names.length > 1 ? `在同时含有 ${mates} 的看板上点「加地址」加它` : `在 ${mates} 的看板上点「加地址」加它`
    return { cost: row.now_cost_eth_price, via: null, own: true, lost: false, on: 'own', mates, hint }
  }
  const via = summary.find((x) => x.group && x.scope === src.scope) ?? null
  return { cost: via ? via.now_cost_eth_price : null, via, own: false, lost: !via, on: src.scope, mates, hint: '' }
}

// Options, for the alerts run from the last good summary while the update fails: lastGood (its positions
// may be out of date), noPrices (no live prices could be read either).
export function evaluate(summary, prev, opts = {}) {
  // A wallet no longer tracked says nothing, as the last good data may still hold one let go since.
  if (opts.tracked) summary = summary.filter((r) => !walletRow(r) || opts.tracked.has(r.scope))
  const out = evaluateNow(summary, prev, opts)
  keepAbsent(out.state, summary, prev, opts.tracked)
  if (!prev || !(opts.lastGood || opts.noPrices)) return out
  let { messages, state } = out
  if (opts.noPrices) {
    for (const k of Object.keys(prev)) if (priceKey(k) || k.endsWith(':reenter') || k.endsWith(':under') || k.endsWith(':btc_under') || k.endsWith(':stopped')) state[k] = prev[k]
    // No clock, reenter, under or stopped state starts on old prices either.
    for (const k of Object.keys(state)) if ((k.endsWith(':out') || k.endsWith(':reenter') || k.endsWith(':under') || k.endsWith(':btc_under') || k.endsWith(':stopped')) && !(k in prev)) delete state[k]
    messages = messages.filter((m) => !priceKey(m.key) && m.kind !== 'reenter' && m.kind !== 'under' && m.kind !== 'btc_under' && m.kind !== 'stopped')
  } else {
    // A range coming back, or a day out of it, waits for fresh data: the positions may have been withdrawn.
    messages = messages.filter((m) => { if (m.kind !== 'back' && m.kind !== 'out24') return true; state[m.key] = prev[m.key]; return false })
    for (const k of Object.keys(state)) if (k.endsWith(':cost') && state[k] === 'na' && prev[k]) state[k] = prev[k]
    // Rates and positions are those of the last good update: nothing new to say about where to move, re-enter, underwater or stopped gauge warning.
    for (const k of Object.keys(state)) if (k.endsWith(':switch') || k.endsWith(':btc_switch')) state[k] = prev[k] ?? state[k]
    for (const k of Object.keys(state)) if (k.endsWith(':reenter') || k.endsWith(':under') || k.endsWith(':btc_under') || k.endsWith(':stopped')) { if (k in prev) state[k] = prev[k]; else delete state[k] }
    messages = messages.filter((m) => m.kind !== 'switch' && m.kind !== 'reenter' && m.kind !== 'under' && m.kind !== 'btc_switch' && m.kind !== 'btc_under' && m.kind !== 'stopped')
    // Ranges whose pool had no live quote (its chain's RPCs were down), and the cost state of their wallet,
    // wait as well: their published state is old.
    const held = new Set()
    for (const row of summary.filter(walletRow)) {
      const rs = ranges(row).filter((r) => r.held)
      for (const r of rs) { held.add(rangeKey(row, r)); held.add(`${rangeKey(row, r)}:out`) }
      // A cost price taken from a combined view waits as well when one of that view's ranges had no quote.
      const { via } = costOf(row, summary)
      if (rs.length || (via && ranges(via).some((r) => r.held))) held.add(`${row.scope}:cost`)
    }
    for (const k of held) if (k in prev) state[k] = prev[k]; else if (k.endsWith(':out')) delete state[k]
    messages = messages.filter((m) => !held.has(m.key))
  }
  return { messages, state }
}

// A wallet still tracked (`tracked`: the keys of every wallet tracked now) but missing from this summary,
// as an address added on the page is in an hour whose update ran without it, or while it catches up again,
// keeps its state: back, it is not taken for a newcomer, and what changed meanwhile is told then. A wallet
// no longer tracked is forgotten.
function keepAbsent(state, summary, prev, tracked) {
  if (!prev || !tracked) return
  const here = new Set(summary.map((r) => r.scope))
  for (const [k, v] of Object.entries(prev)) {
    const i = k.indexOf(':'), scope = i > 0 ? k.slice(0, i) : null
    if (scope && !here.has(scope) && tracked.has(scope) && !(k in state)) state[k] = v
  }
}

// The rows that are one wallet each: not 'total', and not a combined view asked for on the page
// (src/run.mjs marks those `group`), whose ranges are their wallets' own.
const walletRow = (r) => r.scope !== 'total' && !r.group

// A wallet's trusted ETH cost price for break-even estimates: its own (or its combined view's),
// never an unlinked added wallet's own price and never an absurd floor (> 5x ETH).
function trustedCostOf(row, co) {
  if (co.lost || co.own || !(co.cost > 0)) return null
  return row.eth_usd > 0 && co.cost > 5 * row.eth_usd ? null : co.cost
}

function evaluateNow(summary, prev, { now = Date.now() } = {}) {
  const state = {}, messages = [], tNow = now
  const first = !prev
  prev ??= {}

  // How old the data is: said once when the update has been failing for a while, and once when it is back.
  const head = summary.find((r) => r.as_of)
  const asOf = Date.parse(head?.as_of ?? '')
  if (Number.isFinite(asOf)) {
    const stale = now - asOf > STALE_MS
    state.update = stale ? 'stale' : 'ok'
    if (!first && stale && prev.update !== 'stale') {
      // The alerts' own data (the hourly pass's): the page is published from a fresh pass too (src/update.mjs),
      // and may be newer than this, so the message speaks for the alerts and points at the page's own time
      // (the line under its title: 数据截至, or 数据停在 once the page's own data is over two hours old).
      messages.push({ key: 'update', kind: 'stale', priority: 4, tags: ['hourglass'], title: `整点更新 ${Math.floor((now - asOf) / 3600e3)} 小时没成功了`,
        message: `手机提醒用的数据停在 ${head.as_of_cst}（北京时间）。出区间提醒按实时价格照常发，但用的是那时的仓位，可能不准。看板有没有跟着停，看它顶上“数据截至”或“数据停在”后面的时间。` })
    } else if (!first && !stale && prev.update === 'stale') {
      messages.push({ key: 'update', kind: 'fresh', priority: 2, tags: ['white_check_mark'], title: '整点更新恢复了',
        message: `手机提醒用的数据已更新到 ${head.as_of_cst}（北京时间）。` })
    }
  }

  const hadWallets = Object.keys(prev).some((k) => k.endsWith(':cost'))
  for (const row of summary.filter(walletRow)) {
    // An address added on the page (src/run.mjs marks its row) is named as such: its name is the sender's
    // choice, and must never pass for a configured wallet's.
    const who = row.added ? `网页加的·${row.scope_label}` : row.scope_label
    // A wallet seen for the first time (an address just added on the page) starts quiet, as the very
    // first run does: its old checks, unpriced coins and pool leads are not news. Every wallet's cost state
    // is written on every run, so a state holding others' but not its own marks a newcomer.
    const quiet = first || (hadWallets && !(`${row.scope}:cost` in prev))
    const co = costOf(row, summary)
    const trustedCost = trustedCostOf(row, co)
    const walletRanges = ranges(row)
    let out24Moved = false
    const belowDayOut = []
    for (const r of walletRanges) {
      // A range on another chain than Base is kept and named apart, as is one against another coin.
      const baseSym = r.quote?.base ?? 'WETH', baseDisp = r.quote?.base ?? 'ETH'
      const where = `${who}${r.chain === 'base' ? '' : `（${CHAIN_NAMES[r.chain] ?? r.chain}）`}${r.quote ? ` ${baseSym}/${r.quote.symbol}` : ''}`
      // A price of the base token as this range is set: in dollars, or in the coin it is against.
      const at = (v) => (r.quote ? `${((v * (r.quote.base_eth ?? 1)) / r.quote.usd).toPrecision(5)} ${r.quote.symbol}` : usd(v))
      const eth = r.quote ? `1 ${baseDisp} = ${at(r.pool)}` : `ETH ${usd(r.pool)}`
      const key = rangeKey(row, r)
      const was = prev[key], now = sideOf(r, was)
      state[key] = now
      // An order waits outside its range by design, and is said as filling or filled, never as a range to put
      // back: no day out is counted for it. Its clock holds 'order' instead, so a range that stops being one
      // while out (an ordinary position added to it) starts its day from then, unsent, rather than read as a
      // range out since before the clock existed.
      if (r.order) state[`${key}:out`] = 'order'
      else {
        // How long the range has been out: from the first update that found it out (or this one).
        const outKey = `${key}:out`, out = (now === 'below' || now === 'above') && !r.in_range
        if (out) {
          // A clock still running counts even when the side was put back to what it was before (a 跌出 or 涨出
          // that failed to send is tried again next run): the range has been out since then all the same.
          const clock = prev[outKey], running = typeof clock === 'string' && /^\d+(:sent)?$/.test(clock)
          const [since0, sent0] = String(clock ?? '').split(':')
          const wasOut = (running || was === 'below' || was === 'above') && clock !== 'in'
          const since = wasOut ? Number(since0) || tNow : tNow
          const sent = wasOut && (Boolean(sent0) || prev[outKey] == null)
          // Never ahead of the 跌出 or 涨出 it follows: a run that sends one (again, after failed sends, when the
          // day may be over already) leaves the day out to the next run.
          const leaving = Boolean(was) && was !== now
          const due = !first && !sent && !leaving && tNow - since >= OUT_MS
          state[outKey] = `${since}${sent || due ? ':sent' : ''}`
          if (!r.quote && now === 'below' && !leaving && tNow - since >= OUT_MS) belowDayOut.push({ r, where, since })
          if (due) {
            // The range's pool in the table, its 平常 as the money is held there (the fee column when none
            // of it is staked, as the page puts the loss line under it) and its tick spacing (label 'CL{n}').
            const isBtc = Boolean(r.quote && isBtcQuote(r.quote.symbol))
            const tbl = isBtc ? row.btc_pool_compare : r.quote ? null : row.pool_compare
            const pr = r.pool_address && tbl ? tbl.pools?.find((q) => q.chain === r.chain && q.pool_address?.toLowerCase() === r.pool_address.toLowerCase()) : null
            const hours = Math.floor((tNow - since) / 3600e3)
            const spacing = Number(/(?:^|\s)CL(\d+)$/.exec(pr?.label ?? '')?.[1]) || undefined
            const v = putBackVerdict(pr, tbl?.cost_line, { side: r.quote ? 'above' : now, now: tNow })
            let rates = '', move = ''
            if (v.kind === 'stopped') {
              rates = '看板表格里这个池子的质押奖励已停。'
            } else if (v.kind !== 'plain') {
              const [usualText, lineText] = ratePair(v.usual, v.line)
              if (v.kind === 'under') {
                rates = `看板表格里你那一行：平常 ${usualText}，已经低于损耗线 ${lineText}，放回去不划算。` +
                  (!r.quote && now === 'below' ? '先拿着 ETH，等利差达标后会再提醒。' : '')
              } else if (v.kind === 'thin') {
                const pts = v.spread < 0.01 ? '不到 1 个百分点' : `${spreadPts(v.spread)} 个百分点`
                if (v.spread < REENTER.spread) {
                  const rec = v.recentBad === 'under' ? `，近 24 小时已降到 ${fmtRate(v.recent)}` : ''
                  const m = breakEvenMonths(v.usual, v.line, v.vol, r.pool, trustedCost)
                  const be = m != null ? `按成本价 ${money(up(trustedCost))} 算，${Number.isFinite(m) ? `至少还要磨底${monthsText(m)}才跑赢死拿 ETH` : '当前利差几乎追不上死拿 ETH'}，` : ''
                  rates = `看板表格里你那一行：平常 ${usualText}，高过损耗线 ${lineText}（利差 ${pts}${rec}），利差偏薄。${be}建议先拿着 ETH，等利差连续 3 天高过 80 个百分点会再提醒。`
                } else {
                  const why = v.recentBad === 'under' ? `近 24 小时已降到 ${fmtRate(v.recent)}、低于损耗线` : '最近 24 小时数据还不全'
                  rates = `看板表格里你那一行：平常 ${usualText}，高过损耗线 ${lineText}（利差 ${pts}），但${why}。建议先拿着 ETH，等条件稳定达标后会再提醒。`
                }
              } else if (v.kind === 'wait3d') {
                const dur = v.heldHours == null ? '持续时间还不足以确认满 3 天' : v.heldHours < 1 ? '刚达标不到 1 小时、还未满 3 天' : `已持续 ${v.heldHours} 小时、还未满 3 天`
                rates = `看板表格里你那一行：平常 ${usualText}，已高过损耗线 ${lineText} 至少 80 个百分点（利差 ${spreadPts(v.spread)} 个百分点），但${dur}。建议先拿着 ETH，满 3 天后会再提醒。`
              } else if (now === 'below' && !r.quote) {
                const m = breakEvenMonths(v.usual, v.line, v.vol, r.pool, trustedCost)
                const beOk = m != null && Number.isFinite(m) ? `按成本价 ${money(up(trustedCost))} 算，磨底${monthsText(m)}即可跑赢死拿 ETH。` : ''
                rates = `看板表格里你那一行：平常 ${usualText}，已连续${v.atLeast ? '超过 ' : ' '}${Math.floor(v.heldHours / 24)} 天高过损耗线 ${lineText} 至少 80 个百分点（利差 ${spreadPts(v.spread)} 个百分点）。${beOk}`
                move = putBack(r, now, spacing)
                out24Moved = true
              } else {
                rates = `看板表格里你那一行：平常 ${usualText}，高过损耗线 ${lineText}。`
                move = r.quote ? '' : putBack(r, now, spacing)
              }
            }
            messages.push({ key: outKey, kind: 'out24', priority: 4, tags: ['hourglass'], title: `${where} 出区间已满 ${hours} 小时`,
              message: `${eth}，${now === 'below' ? `低于下沿 ${at(r.low)}，这个仓位现在全是 ${baseDisp}` : `高于上沿 ${at(r.high)}，这个仓位现在全是 ${r.quote?.symbol ?? 'USDC'}`}，不赚利息。` + rates + move })
          }
        // Back inside the bounds (within BACK, or further in after being out): the clock ends, and says so
        // while the side is still out, as it stays when a 回到 waits for fresh data or failed to send.
        } else if (now === 'below' || now === 'above' || was === 'below' || was === 'above') state[outKey] = 'in'
      }
      if (first || !was || was === now) continue
      // An order: the price going into it starts it (from the side it waits on) or starts undoing it (from
      // the side it is filled on); out on its filled side it is all bought or sold, back on its waiting side
      // it holds what it started with again.
      const buy = r.order === 'buy', done = r.order ? (buy ? 'below' : 'above') : null, f = r.order ? orderFill(r) : null
      if (r.order && (was === 'below' || was === 'above') && (now === 'in' || now === 'near')) {
        const span = `${at(r.low)}–${at(r.high)}`
        messages.push(was === done
          ? { key, kind: 'back', priority: 3, tags: ['white_check_mark'], title: `${where} 回到挂单区间`,
            message: `${eth}，${buy ? '涨' : '跌'}回 ${span} 之内：${buy ? '买到的 ETH 开始换回 USDC' : '卖出的 USDC 开始换回 ETH'}，这段也赚利息。` }
          : { key, kind: 'back', priority: 3, tags: ['white_check_mark'], title: `${where} 挂单开始成交`,
            message: `${eth}，${buy ? '跌' : '涨'}进挂单区间 ${span}：${buy ? '开始用 USDC 买 ETH' : '开始把 ETH 卖成 USDC'}，这段也赚利息。` })
        continue
      }
      if (r.order && now === 'above' && done === 'above') {
        messages.push({ key, kind: 'above', priority: 4, tags: ['white_check_mark'], title: `${where} 挂单全部成交`,
          message: `${eth}，高于上沿 ${at(r.high)}，这笔挂单全部卖成了 USDC${f ? `：约 ${money(f.usdc)}，均价 ${usd(f.avg)}` : ''}，现在不赚利息。` })
        continue
      }
      if (r.order && now === 'above') {
        messages.push({ key, kind: 'above', priority: 4, tags: ['warning'], title: `${where} 挂单回到未成交`,
          message: `${eth}，高于上沿 ${at(r.high)}，这笔挂单又全是 USDC 了，跌回 ${at(r.high)} 以下再开始买，现在不赚利息。` })
        continue
      }
      if (now === 'near' && was === 'in') {
        messages.push({ key, kind: 'near', priority: 4, tags: ['eyes'], title: `${where} 快到区间下沿`,
          message: `${eth}，离下沿 ${at(r.low)} 还差 ${pct((r.pool - r.low) / r.pool)}。跌破后仓位会全部变成 ${baseDisp}，不再赚利息。` })
      } else if (now === 'below') {
        // The price for withdrawing now: other ranges of the wallet may still hold USDC.
        const cost = co.cost
        // Out of a range against another coin, ETH may well be above its cost price already.
        const line = co.lost ? '和它合在一起算成本价的地址这一小时有没读完的，成本价先不算。'
          // A combined view's price is the wallet's to act on only while it holds some ETH itself, as its cost alert.
          : !(cost > 0) || (co.via && !(row.eth_units_now >= 0.05)) ? ''
          // Counted alone, an added wallet that moved money with another gives no advice on it.
          : co.own ? `现在撤出的话，只按它自己的账算 ETH 成本价 ${usd(up(cost))}：它和 ${co.mates} 之间转过钱，转账的币按当时的价算，那边之前的盈亏不在里面。` + (co.hint ? `${co.hint}，就按合在一起的成本价算。` : '')
          // A combined view's price holds for every position of its wallets withdrawn now and all the ETH sold.
          : co.via ? `和 ${co.mates} 合在一起算，现在一起撤出的话 ETH 成本价 ${usd(up(cost))}` + (row.eth_usd >= cost ? `，ETH ${usd(row.eth_usd)} 已经高于它：这个价以上把 ETH 全卖掉，本金不亏、利息全拿。`
            : '：涨到这个价以上把 ETH 全卖掉，本金不亏、利息全拿。')
          : row.eth_usd >= cost ? `现在撤出的话 ETH 成本价 ${usd(up(cost))}，ETH ${usd(row.eth_usd)} 已经高于它：这个价以上卖，本金不亏、利息全拿。`
          : `现在撤出的话 ETH 成本价 ${usd(up(cost))}：涨到这个价以上再卖，本金不亏、利息全拿。`
        // An order below: a buy order all bought, a sell order back to all ETH.
        const said = !r.order ? { title: `${where} 跌出区间`, text: `${eth}，低于下沿 ${at(r.low)}，这个仓位全部变成了 ${baseDisp}，现在不赚利息。` }
          : buy ? { title: `${where} 挂单全部成交`, text: `${eth}，低于下沿 ${at(r.low)}，这笔挂单全部买成了 ETH${f ? `：约 ${ethAmount(f.eth)} ETH，均价 ${usd(f.avg)}` : ''}，现在不赚利息。` }
          : { title: `${where} 挂单回到未成交`, text: `${eth}，低于下沿 ${at(r.low)}，这笔挂单又全是 ETH 了，涨回 ${at(r.low)} 以上再开始卖，现在不赚利息。` }
        messages.push({ key, kind: 'below', priority: r.order ? 4 : 5, tags: [r.order && buy ? 'white_check_mark' : 'warning'], title: said.title, message: said.text + line })
      } else if (now === 'above') {
        messages.push({ key, kind: 'above', priority: 4, tags: ['warning'], title: `${where} 涨出区间`,
          message: `${eth}，高于上沿 ${at(r.high)}，这个仓位全部变成了 ${r.quote?.symbol ?? 'USDC'}，现在不赚利息。` })
      } else if ((was === 'below' || was === 'above') && (now === 'in' || now === 'near')) {
        messages.push({ key, kind: 'back', priority: 3, tags: ['white_check_mark'], title: `${where} 回到区间`,
          message: `${eth}，回到 ${at(r.low)}–${at(r.high)} 之内，又开始赚利息。` })
      }
    }

    {
      const key = `${row.scope}:unpriced`, was = prev[key] ?? ''
      const list = (row.unpriced ?? []).filter((t) => t.held !== false), now = list.map((t) => t.address).join(',')
      state[key] = now
      const fresh = list.filter((t) => !was.split(',').includes(t.address))
      if (!quiet && fresh.length) {
        const names = fresh.map((t) => `${t.symbol ?? '未知代币'}（${t.address.slice(0, 6)}…${t.address.slice(-4)}）`).join('、')
        messages.push({ key, kind: 'unpriced', priority: 4, tags: ['warning'], title: `${who} 有没有价格的代币`,
          message: `${names}：它在池子和手续费里的部分被按 $0 算，看板上的现值、盈亏和利息都不完整，需要先给它加上价格来源。` })
      }
    }

    {
      // Every transaction to check, not only the newest ones listed, so settling one does not bring an
      // older one back as new.
      const key = `${row.scope}:check`, was = (prev[key] ?? '').split(',')
      const list = row.to_check ?? [], all = row.to_check_txs ?? [...new Set(list.map((x) => x.tx))]
      state[key] = all.join(',')
      const freshTx = all.filter((h) => !was.includes(h)), shown = list.find((x) => freshTx.includes(x.tx))
      if (!quiet && freshTx.length) {
        messages.push({ key, kind: 'check', priority: 4, tags: ['mag'], title: `${who} 有交易需要确认`,
          message: `${freshTx.length} 笔新的${shown ? `，最新一笔：${shown.time_cst} ${shown.text}` : ''}。规则判断不了，投入和盈亏可能不准，看板「赚了多少」下面有明细。` })
      }
    }

    {
      // The options already said in this run of leads, each kept while its own lead over what the money
      // earns now stays at least half the gap, so two options trading places are not said again and again.
      const key = `${row.scope}:switch`, pc = row.pool_compare, sw = pc?.switch
      const told = (prev[key] ?? '').split(',').filter((x) => x && x !== 'none')
      if (!pc?.complete) state[key] = prev[key] ?? 'none' // pools not all read: hold, say nothing
      else {
        // The best option meeting every condition (src/run.mjs picks it: switch.steady).
        const st = sw?.steady, opt = st ? `${st.to.chain}:${st.to.label}:${st.to.mode}` : null
        const ok = Boolean(st && !st.here && st.stable && st.to.days >= SWITCH.days && st.gap >= SWITCH.gap && st.payback_days != null && st.payback_days <= SWITCH.payback)
        // An option's lead over the money now, judged as the pick is: the lower of the usual and the last day's.
        const leadOf = (o) => {
          const [c, l, m] = o.split(':'), r = pc.pools?.find((q) => q.chain === c && q.label === l)?.[m]
          if (r?.median == null || sw?.current == null) return -Infinity
          return Math.min(r.median - sw.current, (r.recent ?? r.median) - (sw.current_recent ?? sw.current))
        }
        const kept = told.filter((o) => leadOf(o) >= SWITCH.gap / 2)
        // A new option is said only when it clearly beats those already said (by half the gap).
        const fresh = ok && !told.includes(opt) && kept.every((o) => leadOf(o) + SWITCH.gap / 2 <= st.gap)
        state[key] = [...new Set([...kept, ...(fresh || (ok && told.includes(opt)) ? [opt] : [])])].join(',') || 'none'
        if (!quiet && fresh) {
        const mode = (m) => (m === 'staked' ? '质押' : '不质押')
        const from = [...new Set(sw.from.filter((f) => f.label).map((f) => `${f.chain_label} ${f.label} ${mode(f.mode)}`))].join('、')
        messages.push({ key, kind: 'switch', priority: 3, tags: ['chart_with_upwards_trend'], title: `${who}：${st.to.chain_label} ${st.to.label} ${mode(st.to.mode)}收益更高`,
          message: `按你现在仓位的宽度算，近 ${st.to.days} 天每天年化的中位数 ${pct(st.to.median)}，差的日子也有 ${pct(st.to.p25)}；你现在的仓位约 ${pct(sw.current ?? 0)}${from ? `（${from}）` : ''}。` +
            `按现在的钱每天多约 ${usd(st.extra_day_usd)}，换过去的成本约 ${usd(st.cost_usd)}，${st.payback_days < 0.1 ? '不到 0.1 天' : `约 ${st.payback_days.toFixed(1)} 天`}回本。` +
            (st.to.tracked ? '' : `看板现在只追踪 Base、以太坊、OP 和 Arc 上的仓位，换到 ${st.to.chain_label} 后要先加上这条链，盈亏才算得准。`) })
        }
      }
    }

    {
      // Cross-chain and AERO-vs-fee switch alert for wallets currently holding an ETH/BTC LP.
      const key = `${row.scope}:btc_switch`, bpc = row.btc_pool_compare, sw = bpc?.switch
      const active = Boolean(sw?.from?.length > 0)
      if (!bpc) {
        if (key in prev) state[key] = prev[key]
      } else if (!active) {
        state[key] = 'none'
      } else if (!bpc.complete) {
        state[key] = prev[key] ?? 'none'
      } else {
        const told = (prev[key] ?? '').split(',').filter((x) => x && x !== 'none')
        const st = sw?.steady, opt = st ? `${st.to.chain}:${st.to.label}:${st.to.mode}` : null
        const ok = Boolean(st && !st.here && st.stable && st.to.days >= BTC_SWITCH.days && st.gap >= BTC_SWITCH.gap && st.payback_days != null && st.payback_days <= BTC_SWITCH.payback)
        const leadOf = (o) => {
          const [c, l, m] = o.split(':'), r = bpc.pools?.find((q) => q.chain === c && q.label === l)?.[m]
          if (r?.median == null || sw?.current == null) return -Infinity
          return Math.min(r.median - sw.current, (r.recent ?? r.median) - (sw.current_recent ?? sw.current))
        }
        const kept = told.filter((o) => leadOf(o) >= BTC_SWITCH.gap / 2)
        const fresh = ok && !told.includes(opt) && kept.every((o) => leadOf(o) + BTC_SWITCH.gap / 2 <= st.gap)
        state[key] = [...new Set([...kept, ...(fresh || (ok && told.includes(opt)) ? [opt] : [])])].join(',') || 'none'
        if (!first && !quiet && fresh) {
          const mode = (m) => (m === 'staked' ? '质押' : '不质押')
          const from = [...new Set(sw.from.filter((f) => f.label).map((f) => `${f.chain_label} ${f.label} ${mode(f.mode)}`))].join('、')
          messages.push({ key, kind: 'btc_switch', priority: 3, tags: ['chart_with_upwards_trend'], title: `${who} ETH/BTC：${st.to.chain_label} ${st.to.label} ${mode(st.to.mode)}收益更高`,
            message: `按你现在 ETH/BTC 仓位的宽度算，近 ${st.to.days} 天每天年化的中位数 ${pct(st.to.median)}，差的日子也有 ${pct(st.to.p25)}；你现在的仓位约 ${pct(sw.current ?? 0)}${from ? `（${from}）` : ''}。` +
              `按现在的钱每天多约 ${usd(st.extra_day_usd)}，换过去的成本约 ${usd(st.cost_usd)}，${st.payback_days < 0.1 ? '不到 0.1 天' : `约 ${st.payback_days.toFixed(1)} 天`}回本。` +
              (st.to.tracked ? '' : `看板现在只追踪 Base、以太坊、OP 和 Arc 上的仓位，换到 ${st.to.chain_label} 后要先加上这条链，盈亏才算得准。`) })
        }
      }
    }

    const pc = row.pool_compare
    const regular = walletRanges.filter((r) => !r.quote && !r.order)
    const poolOf = (r) => (r.pool_address ? pc?.pools?.find((q) => q.chain === r.chain && q.pool_address?.toLowerCase() === r.pool_address.toLowerCase()) ?? null : null)
    const wallEth = Number.isFinite(row.eth_units_wallet) ? row.eth_units_wallet : (row.curve?.eth ?? 0)
    const wallUsd = row.eth_usd > 0 ? wallEth * row.eth_usd : null
    // Wallet holds meaningful reserve ETH outside LP (e.g. 40% LP + 60% wallet ETH waiting for cost price),
    // distinct from gas dust kept alongside a 100% LP.
    const reserveEth = wallEth >= 0.05
      && (wallUsd == null || wallUsd >= 100)
      && (!(row.value_usd > 0) || wallUsd == null || wallUsd >= 0.1 * row.value_usd)
      && (!(row.eth_units_now > 0) || wallEth >= 0.15 * row.eth_units_now)

    {
      // Gentle in-range warning: an active WETH/USDC pool's 平常 has stayed below the loss line continuously
      // for UNDER.holdMs (3 full days) and the last 24h is still below the line. Re-arms once the position
      // leaves range or both 平常 and the last 24h recover to/above the line.
      const key = `${row.scope}:under`, told = (prev[key] ?? '').split(',').filter((x) => x && x !== 'none')
      const inRangeRegular = regular.filter((r) => r.in_range)
      if (!inRangeRegular.length) {
        state[key] = 'none'
      } else if (!pc?.cost_line) {
        state[key] = prev[key] ?? 'none'
      } else {
        const seenPools = new Map()
        for (const r of inRangeRegular) {
          const pr = poolOf(r)
          if (!pr) continue
          const pk = `${pr.chain ?? 'base'}:${pr.label ?? pr.pool_address}`
          if (!seenPools.has(pk)) seenPools.set(pk, pr)
        }
        const nextTold = [], fresh = []
        for (const [pk, pr] of seenPools) {
          if (!eligiblePool(pr)) { if (told.includes(pk)) nextTold.push(pk); continue }
          const mode = pr.here === 'unstaked' ? 'fee' : 'staked'
          const u = underWater(pr, pc.cost_line, { mode, now: tNow })
          if (u.kind === 'under') {
            nextTold.push(pk)
            if (!told.includes(pk)) fresh.push({ pr, u })
          } else if (u.kind === 'hold' && told.includes(pk)) {
            nextTold.push(pk)
          }
        }
        state[key] = nextTold.length ? nextTold.join(',') : 'none'
        if (!first && !quiet && fresh.length) {
          const parts = fresh.map(({ pr, u }) => {
            const [uText, lText] = ratePair(u.usual, u.line)
            const modeText = u.mode === 'fee' ? '不质押' : '质押'
            const days = Math.floor(u.heldHours / 24)
            return `${`${pr.chain_label ?? ''}${pr.label ? ` ${pr.label}` : ''} ${modeText}`.trim()}：平常 ${uText}，已连续${u.atLeast ? '超过 ' : ' '}${days} 天低于损耗线 ${lText}（近 24 小时 ${fmtRate(u.recent)}）`
          })
          const f0 = fresh[0], d0 = Math.floor(f0.u.heldHours / 24), m0 = f0.u.mode === 'fee' ? '不质押' : '质押'
          const title = fresh.length === 1
            ? `${who}：${`${f0.pr.chain_label ?? ''}${f0.pr.label ? ` ${f0.pr.label}` : ''} ${m0}`.trim()}已连续${f0.u.atLeast ? '超过 ' : ' '}${d0} 天低于损耗线`
            : `${who} 有 ${fresh.length} 个池子已连续低于损耗线`
          const costNote = trustedCost > 0 ? `现在撤出的话 ETH 成本价约 ${money(up(trustedCost))}。` : ''
          messages.push({ key, kind: 'under', priority: 3, tags: ['warning'], title,
            message: `${parts.join('；')}，在区间内补贴跑不赢波动损耗。可以考虑主动撤出先拿 ETH，或等跌出区间后先别重挂。${costNote}` })
        }
      }
    }

    {
      // Gentle in-range warning for active ETH/BTC pools continuously below the ETH/BTC loss line for 3 full days.
      const key = `${row.scope}:btc_under`, bpc = row.btc_pool_compare
      const inRangeBtc = walletRanges.filter((r) => r.quote && isBtcQuote(r.quote.symbol) && r.in_range)
      if (!bpc) {
        if (key in prev) state[key] = prev[key]
      } else if (!inRangeBtc.length) {
        state[key] = 'none'
      } else if (!bpc.cost_line) {
        state[key] = prev[key] ?? 'none'
      } else {
        const told = (prev[key] ?? '').split(',').filter((x) => x && x !== 'none')
        const btcPoolOf = (r) => (r.pool_address ? bpc.pools?.find((q) => q.chain === r.chain && q.pool_address?.toLowerCase() === r.pool_address.toLowerCase()) ?? null : null)
        const seenPools = new Map()
        for (const r of inRangeBtc) {
          const pr = btcPoolOf(r)
          if (!pr) continue
          const pk = `${pr.chain ?? 'base'}:${pr.label ?? pr.pool_address}`
          if (!seenPools.has(pk)) seenPools.set(pk, pr)
        }
        const nextTold = [], fresh = []
        for (const [pk, pr] of seenPools) {
          if (!eligiblePool(pr)) { if (told.includes(pk)) nextTold.push(pk); continue }
          const mode = pr.here === 'unstaked' ? 'fee' : 'staked'
          const u = underWater(pr, bpc.cost_line, { mode, now: tNow })
          if (u.kind === 'under') {
            nextTold.push(pk)
            if (!told.includes(pk)) fresh.push({ pr, u })
          } else if (u.kind === 'hold' && told.includes(pk)) {
            nextTold.push(pk)
          }
        }
        state[key] = nextTold.length ? nextTold.join(',') : 'none'
        if (!first && !quiet && fresh.length) {
          const parts = fresh.map(({ pr, u }) => {
            const [uText, lText] = ratePair(u.usual, u.line)
            const modeText = u.mode === 'fee' ? '不质押' : '质押'
            const days = Math.floor(u.heldHours / 24)
            return `${`${pr.chain_label ?? ''}${pr.label ? ` ${pr.label}` : ''} ${modeText}`.trim()}：平常 ${uText}，已连续${u.atLeast ? '超过 ' : ' '}${days} 天低于损耗线 ${lText}（近 24 小时 ${fmtRate(u.recent)}）`
          })
          const f0 = fresh[0], d0 = Math.floor(f0.u.heldHours / 24), m0 = f0.u.mode === 'fee' ? '不质押' : '质押'
          const title = fresh.length === 1
            ? `${who} ETH/BTC：${`${f0.pr.chain_label ?? ''}${f0.pr.label ? ` ${f0.pr.label}` : ''} ${m0}`.trim()}已连续${f0.u.atLeast ? '超过 ' : ' '}${d0} 天低于损耗线`
            : `${who} ETH/BTC 有 ${fresh.length} 个池子已连续低于损耗线`
          messages.push({ key, kind: 'btc_under', priority: 3, tags: ['warning'], title,
            message: `${parts.join('；')}，在区间内补贴跑不赢 ETH/BTC 汇率波动损耗，可考虑撤出或调整区间。` })
        }
      }
    }

    {
      // Warn once when any currently staked pool's gauge stops emitting rewards (>= 3 hours with 0 emissions).
      const key = `${row.scope}:stopped`, pcAny = [row.pool_compare, row.btc_pool_compare].filter(Boolean)
      if (!pcAny.length) {
        if (key in prev) state[key] = prev[key]
      } else {
        const told = (prev[key] ?? '').split(',').filter((x) => x && x !== 'none')
        const seenPools = new Map()
        for (const tbl of pcAny) {
          for (const pr of tbl.pools ?? []) {
            if (pr.here !== 'staked') continue
            const pk = `${pr.chain ?? 'base'}:${(pr.pool_address ?? pr.label ?? '').toLowerCase()}`
            if (!seenPools.has(pk)) seenPools.set(pk, pr)
          }
        }
        const nextTold = [], fresh = []
        for (const [pk, pr] of seenPools) {
          if (pr.stale) { if (told.includes(pk)) nextTold.push(pk); continue }
          if (pr.stopped) {
            nextTold.push(pk)
            if (!told.includes(pk)) fresh.push(pr)
          }
        }
        state[key] = nextTold.length ? nextTold.join(',') : 'none'
        if (!first && !quiet && fresh.length) {
          const desc = (pr) => {
            const name = `${pr.chain_label ?? ''}${pr.label ? ` ${pr.label}` : ''}`.trim() || pr.pool_address
            const fc = pr.fixed?.fee ?? pr.fee
            const feeRate = fc?.now ?? fc?.recent ?? fc?.median
            const feeNote = Number.isFinite(feeRate) ? `，不质押手续费约 ${fmtRate(feeRate)}` : ''
            return `${name}${feeNote}`
          }
          const parts = fresh.map(desc)
          const title = fresh.length === 1
            ? `${who}：${`${fresh[0].chain_label ?? ''}${fresh[0].label ? ` ${fresh[0].label}` : ''}`.trim()} 质押奖励已停`
            : `${who} 有 ${fresh.length} 个持仓池质押奖励已停`
          messages.push({
            key, kind: 'stopped', priority: 4, tags: ['warning'], title,
            message: `${parts.join('；')}：该池已连续至少 3 小时未发 AERO 奖励，当前质押没有收益。建议取消质押改赚交易手续费，或换到其他有收益的池子。`,
          })
        }
      }
    }

    {
      // Proactive re-entry alert while holding ETH waiting (out below a WETH/USDC range for >= 24h, or
      // withdrawn to wallet with >= 0.05 ETH and >= $100 and no regular WETH/USDC LP open): prefers tracked
      // chains (Base / Ethereum); once 平常 has stayed >= loss line + 80 points for 3 full days (72h) and
      // the last 24h is still >= loss line, tell the owner once (re-arming after every eligible pool's spread
      // drops under 40 points or its last 24h drops below the line).
      const key = `${row.scope}:reenter`, was = prev[key]
      const walletWaiting = regular.length === 0 && wallEth >= 0.05 && (!(row.eth_usd > 0) || wallEth * row.eth_usd >= 100)
      let target = null
      if (belowDayOut.length) {
        // Largest out-below range with a pool in the table (fallback: first out-below range).
        const ethOf = (r) => (r.L > 0 && [r.sa, r.sb].every(Number.isFinite) ? amountsAt(r, r.pool)[0] : 0)
        const ranked = belowDayOut.map((x) => ({ ...x, pr: poolOf(x.r), eth: ethOf(x.r) }))
          .sort((a, b) => Number(Boolean(b.pr)) - Number(Boolean(a.pr)) || b.eth - a.eth)
        const best = ranked[0]
        target = { kind: 'range', ...best, mode: best.pr?.here === 'unstaked' ? 'fee' : 'staked', P: best.r.pool }
      } else if (walletWaiting) {
        target = { kind: 'wallet', pr: null, mode: null, eth: wallEth, P: row.eth_usd }
      }
      const pick = target && pc?.cost_line && !(target.kind === 'range' && target.pr && !eligiblePool(target.pr))
        ? pickReenterPool(pc, { now: tNow, current: target.kind === 'range' && target.pr ? { pr: target.pr, mode: target.mode } : null })
        : null
      if (!target) {
        state[key] = 'na'
      } else if (!pick) {
        // Pool table incomplete or stale: hold previous state rather than resetting or falsely firing.
        state[key] = was ?? 'na'
      } else {
        const v = pick.v, pr = pick.p
        const ready = v.kind === 'move'
        const keepReady = was === 'ready' && pick.anyRearm
        const next = ready ? 'ready' : keepReady ? 'ready' : 'wait'
        state[key] = next
        const canFire = was === 'wait' || (was === 'na' && target.kind === 'range' && pick.switched)
        if (!first && !quiet && canFire && next === 'ready' && !out24Moved) {
          const [usualText, lineText] = ratePair(v.usual, v.line)
          const spacing = Number(/^CL(\d+)$/.exec(pr.label ?? '')?.[1]) || undefined
          const modeText = v.mode === 'fee' ? '不质押' : '质押'
          const days = Math.floor(v.heldHours / 24)
          const m = breakEvenMonths(v.usual, v.line, v.vol, target.P, trustedCost)
          const beOk = m != null && Number.isFinite(m) ? `按成本价 ${money(up(trustedCost))} 算，磨底${monthsText(m)}即可跑赢死拿 ETH。` : ''
          const poolHead = `${pr.chain_label ?? ''}${pr.label ? ` ${pr.label}` : ''} ${modeText}`.trim()
          const intro = target.kind === 'range'
            ? `ETH ${usd(target.P)}，低于下沿 ${usd(target.r.low)}，这个仓位现在全是 ETH，不赚利息。`
            : `ETH ${usd(target.P)}，钱包里拿着约 ${ethAmount(target.eth)} ETH 不赚利息。`
          let switchPrefix = ''
          if (target.kind === 'range' && pick.switched && target.pr) {
            const origHead = `${target.pr.chain_label ?? ''}${target.pr.label ? ` ${target.pr.label}` : ''} ${target.mode === 'fee' ? '不质押' : '质押'}`.trim()
            const origReady = putBackVerdict(target.pr, pc.cost_line, { side: 'below', mode: target.mode, now: tNow }).kind === 'move'
            switchPrefix = origReady ? `另一边收益明显更高（高于原池子 ${origHead}），` : `原池子（${origHead}）暂未达标，但 `
          }
          const move = target.kind === 'range' && !pick.switched
            ? putBack(target.r, 'below', spacing)
            : putBackWallet(target.eth, target.P, spacing, Boolean(pr.invert), { source: target.kind, poolName: target.kind === 'range' ? poolHead : '' })
          const trackNote = pr.chain && !isTrackedChain(pr.chain) ? `看板目前只追踪 Base、以太坊、OP 和 Arc 上的仓位，换到 ${pr.chain_label ?? pr.chain} 后要先加上这条链。` : ''
          const title = target.kind === 'range'
            ? (pick.switched ? `${who} 可以分批放回池子了（${`${pr.chain_label ?? ''}${pr.label ? ` ${pr.label}` : ''}`.trim()}）` : `${target.where} 可以分批放回池子了`)
            : `${who} 可以分批放回池子了`
          messages.push({ key, kind: 'reenter', priority: 4, tags: ['chart_with_upwards_trend'], title,
            message: `${intro}${switchPrefix}${poolHead}：平常 ${usualText}，已连续${v.atLeast ? '超过 ' : ' '}${days} 天高过损耗线 ${lineText} 至少 80 个百分点（当前利差 ${spreadPts(v.spread)} 个百分点，近 24 小时 ${fmtRate(v.recent)}）。${beOk}${move}${trackNote}` })
        }
      }
    }

    // The cost price that applies while the ETH is held out of range: all below, already withdrawn, or keeping
    // meaningful reserve ETH outside an open LP (e.g. a 40% LP / 60% wallet ETH split). A range against another
    // coin says nothing about that: it can stay in range whatever the dollar price does. Whether its ETH is held
    // out of range is the wallet's own matter, also when its price is a combined view's.
    const key = `${row.scope}:cost`, was = prev[key]
    const held = row.curve?.positions ?? []
    const side = held.some((p) => p.quote) ? sideState(held.filter((p) => !p.quote)) : row.range_state
    // Held out of range by the wallet itself: a combined view's price counts the others' ETH too, so it holds
    // only while the wallet has some (the 0.05 ETH its own price needs); its own price is null without it.
    const outside = (side === 'below' || side === 'none' || reserveEth) && (!(co.via || co.lost) || row.eth_units_now >= 0.05)
    // Its combined view missing from this summary (another address of it left out of this update): while it
    // holds ETH out of range, held as it was, rather than judged on a price that counts this wallet alone; out
    // of range since it was last judged in range, it is told on the view's price once the view is back (the
    // 跌出 message gave none). In range, or without ETH of its own, it needs no price: 'na' as in any update.
    if (co.lost) { state[key] = !outside ? 'na' : was === 'na' ? `below@${co.on}` : was ?? 'na'; continue }
    const cost = co.cost
    // The state says what it was judged against when that is not the wallet's own price as ever ('below@g1',
    // 'above@own'). Judged against another price now (a view asked for, or gone), it starts afresh from where
    // ETH is, without the old price's REARM band: once judged, it is told if ETH is above the new price.
    const [wasSide, wasOn = ''] = String(was ?? '').split('@')
    const before = wasOn === co.on ? wasSide : wasSide === 'below' || wasSide === 'above' ? 'below' : undefined
    let now = 'na'
    if (outside && cost > 0) {
      now = row.eth_usd >= cost || (before === 'above' && row.eth_usd >= cost * (1 - REARM)) ? 'above' : 'below'
    }
    state[key] = now !== 'na' && co.on ? `${now}@${co.on}` : now
    if (!first && before === 'below' && now === 'above') {
      const splitExit = side !== 'below' && side !== 'none'
      const assetRow = co.via ?? row
      const btcPx = assetRow.btc_usd ?? row.btc_usd
      const hasBtc = assetRow.btc_units_now >= 0.001 && btcPx > 0 && assetRow.btc_units_now * btcPx >= 100
      const pxNow = hasBtc ? `ETH ${usd(row.eth_usd)}（BTC ${usd(btcPx)}）` : `ETH ${usd(row.eth_usd)}`
      messages.push({ key, kind: 'cost', priority: 4, tags: ['moneybag'], title: `${who} ETH 涨到成本价以上`,
        message: co.via ? `${pxNow}，不低于和 ${co.mates} 合在一起算的成本价 ${usd(cost)}。现在一起撤出、把 ${hasBtc ? 'ETH 和 BTC ' : 'ETH '}全卖掉，本金不亏、利息全拿。`
          : co.own ? `${pxNow}，不低于它自己的成本价 ${usd(cost)}。但这只按它自己的账算：它和 ${co.mates} 之间转过钱，转账的币按当时的价算，那边之前的盈亏不在里面。` + (co.hint ? `${co.hint}，就按合在一起的成本价提醒。` : '')
          : splitExit ? `${pxNow}，不低于成本价 ${usd(cost)}。现在把池子撤出、连同钱包里约 ${ethAmount(wallEth)} ETH${hasBtc ? ' 和手里的 BTC' : ''} 一起卖掉，本金不亏、利息全拿。`
          : hasBtc ? `${pxNow}，不低于成本价 ${usd(cost)}。现在把 ETH 连同手里的 BTC 一起卖掉，本金不亏、利息全拿。`
          : `ETH ${usd(row.eth_usd)}，不低于成本价 ${usd(cost)}。现在卖掉 ETH，本金不亏、利息全拿。` })
    }
  }
  return { messages, state }
}
