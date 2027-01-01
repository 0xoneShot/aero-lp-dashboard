// Scans the tracked wallets up to the safe head of every tracked chain (lib/config.mjs CHAINS), values
// them at the end of every Beijing day, and writes the dashboard's datasets to out/. Run through
// src/update.mjs, which keeps addresses out of logs. Base is the main chain: its blocks are the timeline
// every chain's events and snapshots are placed on, and its pools price everything.
import fs from 'node:fs'
import path from 'node:path'
import { client, clientOf, pmap, rawRpc } from '../lib/rpc.mjs'
import { scan } from '../lib/scan.mjs'
import { reconcileBalances, reconcileEvent, reconcileClaimable } from '../lib/reconcile.mjs'
import { linkDirectCollects } from '../lib/collect.mjs'
import { collectReadBudget } from '../lib/collect-history.mjs'
import { buildLedger, isExternal, owedPrincipal, positionsAt, gaugesAt, accountKind } from '../lib/ledger.mjs'
import { escrowByAsset } from '../lib/orders.mjs'
import { matchCrossChain } from '../lib/crosschain.mjs'
import { usdCurve, amountsAtUsd, orderOf, openingDeposit } from '../lib/curve.mjs'
import { hodlHeld, hodlEth } from '../lib/hodl.mjs'
import { snapshot } from '../lib/snapshot.mjs'
import { pricesAt, usdOf, pricedUsd, savePrices } from '../lib/prices.mjs'
import { samplePools, sampleBtcPools, readPoolCache, blockFinder, poolStats, stayShare, ethVol, ethBtcVol, rangeLoss, lineRun } from '../lib/pools.mjs'
import { sampleStockPools, readStockCache, stockRows } from '../lib/stocks.mjs'
import { switchTo } from '../lib/switch.mjs'
import { overrideLookup, unmatchedOverrides } from '../lib/overrides.mjs'
import { costSourcesFor, REENTER, BTC_SWITCH } from '../lib/alerts.mjs'
import { npmAbi, clPoolAbi, factoryAbi, erc20Abi, gaugeAbi, TOPIC } from '../lib/abi.mjs'
import { tryRead } from '../lib/errors.mjs'
import { PUBLIC_LOG } from '../lib/public.mjs'
import { WALLETS, BASE_WALLETS, GROUPS, SCAN_FROM_BLOCK, START_DAY, TOKENS, ALL_TOKENS, CHAINS, COMPARE_CHAINS, WETH, CBETH, ZERO, LABELS, GAUGE_IMPLS, OVERRIDES_FILE, PRICE, BTC_FEED, CBETH_FEED, BTC_REF_POOL, EXTRA_WALLETS, PAUSED_WALLETS } from '../lib/config.mjs'
import { daysBetween, cstDay, cstDayStartTs, prevDay, createTimeline } from '../lib/time.mjs'
import { headOf, reportDirectory } from '../lib/fresh.mjs'
import { priceAtTick, priceFromSqrt, amountsForLiquidity } from '../lib/univ3.mjs'

const OUT = reportDirectory()
// A fresh pass (src/update.mjs, AERO_FRESH=1) is for the page alone: a chain whose safe head is minutes old
// (lib/config.mjs freshSecs: Ethereum) is read to a little behind its latest block instead, the pools are
// compared from the samples already kept, and nothing it reads is kept (src/update.mjs puts the caches back
// as they were). So what it shows is minutes newer than a pass that keeps its reads may be, and a reorg
// costs at most one published view, which the next pass puts right.
const FRESH = process.env.AERO_FRESH === '1'
// In the job's public log the run's totals say no number: one run's against the next would tell how much a
// tracked wallet did in between, and when (lib/public.mjs PUBLIC_LOG; lib/scan.mjs says nothing of its scan
// either). So too while an address added on the page is tracked (paused this run or not), wherever it runs.
const ADDED_ANY = EXTRA_WALLETS.length > 0 || PAUSED_WALLETS.length > 0
const tally = (n) => (ADDED_ANY || PUBLIC_LOG ? '…' : n)
const SNAP_CACHE = path.resolve('data/cache/snapshots.json')
const CODE_CACHE = path.resolve('data/cache/code.json')
const LINKS_CACHE = path.resolve('data/cache/cost-links.json')
const POOLS_FILE = path.resolve('data/cache/pools.json')
const BTC_POOLS_FILE = path.resolve('data/cache/btc-pools.json')
const STOCKS_FILE = path.resolve('data/cache/stocks.json')
const SNAP_VERSION = 'snap-v2' // bump whenever lib/snapshot.mjs changes what it reads
// When src/update.mjs gives the run a time limit, the pool samples stop in time for it.
const SOFT_END = Number(process.env.AERO_SOFT_END) || Infinity
const log = (...a) => console.error('[update]', ...a)
const lc = (a) => a.toLowerCase()

// ---------- helpers ----------
const big = (x) => (typeof x === 'bigint' ? x : BigInt(x))
const units = (raw, dec) => Number(big(raw)) / 10 ** dec
const decOf = (asset) => (asset === 'ETH' ? 18 : ALL_TOKENS[asset]?.decimals ?? 18)
const symOf = (asset) => (asset === 'ETH' ? 'ETH' : ALL_TOKENS[asset]?.symbol ?? asset.slice(0, 8))
// The coin an asset counts as on every chain: ETH and WETH are the same exposure, and another chain's
// dollar token or xAERO counts as Base's (lib/config.mjs canon), for valuation, for "what if we had
// just held it" and for transfers between the chains.
const hodlKey = (asset) => (asset === 'ETH' || asset === WETH ? 'ETH' : ALL_TOKENS[asset]?.canon ?? asset)
const isAero = (asset) => ALL_TOKENS[asset]?.price === 'aero'
const isBtc = (asset) => /^(cbBTC|WBTC|cirBTC|tBTC)$/i.test(ALL_TOKENS[asset]?.symbol ?? '')
const isBtcQuote = (sym) => /^(cbBTC|WBTC|kBTC|tBTC|cirBTC)$/i.test(sym ?? '')
// ETH-like and six-decimal dollar tokens: the pairs whose positions follow the ETH curve. So does ETH
// against a coin with its own dollar feed (cbBTC), the coin held at today's price as everything else is.
const ethLike = (a) => ALL_TOKENS[a]?.price === 'eth' && ALL_TOKENS[a].decimals === 18
const usdLike = (a) => ALL_TOKENS[a]?.price === 'usd' && ALL_TOKENS[a].decimals === 6
const feedCoin = (a) => { const t = ALL_TOKENS[a]; return t?.price.startsWith('feed:') && pNowCurve[t.price] > 0 ? { symbol: t.symbol, decimals: t.decimals, usd: pNowCurve[t.price] } : null }
const cbEthBase = (a) => (a === CBETH && pNowCurve?.[CBETH_FEED] > 0 && pNowCurve?.eth > 0 ? { symbol: 'cbETH', ethRatio: pNowCurve[CBETH_FEED] / pNowCurve.eth } : null)
const curveOf = (x) => usdCurve(x, { eth: ethLike, usd: usdLike, coin: feedCoin, base: cbEthBase })
const chainOf = (key) => CHAINS[key ?? 'base']
const valueOf = (asset, raw, prices) => usdOf(asset, raw, prices) ?? 0
// JSON serializes non-finite numbers as null. Reject an overflow before a
// rounded value can silently disappear from the dashboard.
function rounded(x, scale) {
  const result = Math.round(x * scale) / scale
  if (!Number.isFinite(result)) throw new Error('non-finite accounting result')
  return result
}
const r2 = (x) => rounded(x, 100)
const r6 = (x) => rounded(x, 1e6)
const sum = (xs, f = (x) => x) => xs.reduce((a, x) => a + f(x), 0)
const cstTime = (ts) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ')
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`
const sig8 = (x) => Number(x.toPrecision(8))

// A cache file that cannot be read is started over (its contents are read again from the chain).
function readJson(p, fallback) { try { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback } catch { log(`${path.basename(p)} unreadable, starting it over`); return fallback } }
// Written whole or not at all, so a run stopped halfway never leaves half a file behind.
function writeJson(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p + '.tmp', JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x), 1) + '\n')
  fs.renameSync(p + '.tmp', p)
}

// Snapshots of finished days never change, so they are cached; BigInts round-trip through strings.
const BIG_FIELDS = ['liquidity', 'amount0', 'amount1', 'pending', 'fees0', 'fees1', 'sqrtP']
function reviveSnap(s) {
  s.balances = Object.fromEntries(Object.entries(s.balances).map(([k, v]) => [k, BigInt(v)]))
  s.deferred = BigInt(s.deferred)
  for (const p of s.positions) for (const f of BIG_FIELDS) p[f] = BigInt(p[f])
  return s
}

// ---------- scan and classify ----------
// Every chain's head (lib/fresh.mjs headOf), all read before anything is scanned: each then depends on when
// the pass began and on nothing a wallet did. Read after another chain's scan, a head would tell how long
// that scan took (a fresh pass's Ethereum head moves every twelve seconds), and that is longer when a wallet
// has new transactions to be read.
const heads = {}
for (const c of Object.values(CHAINS)) heads[c.key] = await headOf(clientOf(c), c, FRESH)
const baseHead = heads.base
const baseScan = await scan({ head: baseHead })
// Block times from the chain (lib/time.mjs): exact across a change of block time.
const timeline = await createTimeline(client, baseHead, path.join('data', 'cache', 'timeline.json'))
const tsOfBlock = timeline.tsOf
log(`scanned to ${baseScan.scannedTo}, ${tally(Object.keys(baseScan.txs).length)} transactions`)

// The other chains, each to its own head. Everything is valued at one moment on every chain, so
// Base's head is held back to the earliest of their heads.
const ext = {} // chain key -> { chain, client, state, timeline, head, headTs }
for (const c of Object.values(CHAINS).filter((x) => x.key !== 'base')) {
  // A chain starting before the first reported day would bring in holdings no day accounts for.
  if (c.startTs < cstDayStartTs(START_DAY)) throw new Error(`${c.key}: its start (chains.${c.key}.startTs) is before ${START_DAY} 00:00 Beijing; set chains.${c.key}.scanFromBlock and startTs at or after it`)
  const cl = clientOf(c), h = heads[c.key]
  const st = await scan({ head: h, chain: c })
  const tl = await createTimeline(cl, h, path.resolve(c.files.timeline), { formula: c.formulaTs })
  ext[c.key] = { chain: c, client: cl, state: st, timeline: tl, head: h, headTs: tl.tsOf(h) }
  log(`${c.key}: scanned to ${st.scannedTo}, ${tally(Object.keys(st.txs).length)} transactions`)
}
// Scanning still advances to each chain's own head. Only the books stop at the
// timestamp displayed on the page, which can precede the slowest tip by a Base block.
// Cut before classification: mapping a later receipt onto Base first would clamp it
// to Base's last block and could settle an in-flight bridge too soon.
const earliest = Math.min(tsOfBlock(baseHead), ...Object.values(ext).map((x) => x.headTs))
const head = await timeline.atCutoff(earliest)
const cutoff = tsOfBlock(head)
async function through(scanState, tl, block) {
  const included = Object.entries(scanState.txs).filter(([, t]) => t.block <= block)
  await tl.ensure(included.map(([, t]) => t.block))
  // The actual timestamp supersedes estimates in older scans.
  return { ...scanState, txs: Object.fromEntries(included.map(([hash, t]) => [hash, { ...t, ts: tl.tsOf(t.block) }])) }
}
const state = await through(baseScan, timeline, head)
for (const x of Object.values(ext)) {
  x.through = await x.timeline.atCutoff(cutoff)
  x.state = await through(x.state, x.timeline, x.through)
}

// An address added on the page joins the datasets once every chain's scan has caught it up from the
// start of tracking (lib/scan.mjs); until then it is left out of everything below, so a half-read wallet
// never shows (or alerts) and never holds the others back. WALLETS is shared with the other modules, so
// it is trimmed in place.
const scanned = [state, ...Object.values(ext).map((x) => x.state)]
const waiting = WALLETS.filter((w) => scanned.some((st) => !st.wallets[w.key] || st.wallets[w.key].behind))
// Never silently shrink a configured portfolio. Added addresses still join only
// after their independent catch-up, with the existing hourly fallback.
if (waiting.some((w) => !w.extra)) throw new Error('Transfer reconciliation unavailable: incomplete wallet scan')
for (const w of waiting) WALLETS.splice(WALLETS.indexOf(w), 1)
if (waiting.length) log(`not caught up yet, left out this run: ${waiting.map((w) => w.key).join(', ')}`)
const BASE_KEYS = BASE_WALLETS.map((w) => w.key).filter((k) => WALLETS.some((w) => w.key === k))
// The configured wallets' books are kept exactly as if nothing had been added: built knowing only them
// as ours, so a transfer to an added address stays an ordinary transfer (cumulative() leaves it out of a
// combined view that holds both ends), and from only the transactions their own scans found (lib/scan.mjs
// marks the ones only an added address's scan fetched). An added address's books know every tracked wallet
// and every transaction.
const BASE_READY = WALLETS.filter((w) => !w.extra), EXTRA_READY = WALLETS.filter((w) => w.extra)
const ownTxs = new WeakMap()
const stateFor = (st, wallets) => {
  if (wallets !== BASE_READY) return st
  if (!ownTxs.has(st)) ownTxs.set(st, { ...st, txs: Object.fromEntries(Object.entries(st.txs).filter(([, r]) => !r.x)) })
  return ownTxs.get(st)
}
function books(build) {
  const base = build(BASE_READY)
  if (!EXTRA_READY.length) return base
  const all = build(WALLETS)
  const out = Object.fromEntries(WALLETS.map((w) => [w.key, w.extra ? all[w.key] : base[w.key]]))
  // What a position still owes back in principal is read from its own wallet's books (owedOf below): an
  // added address's transaction never changes it for a configured wallet.
  return Object.assign(out, { owedAt: base.owedAt, owedAtAll: all.owedAt, keyOf: all.keyOf })
}
// Hand corrections are read strictly: a mistake in the file stops the run rather than drop them all.
// Their keys may be keyed hashes of the transaction (lib/overrides.mjs), so the public file names none.
const overrides = overrideLookup(fs.existsSync(path.resolve(OVERRIDES_FILE)) ? JSON.parse(fs.readFileSync(path.resolve(OVERRIDES_FILE), 'utf8')) : {}, BASE_WALLETS.map((w) => w.address))

// A gauge counts only if it is a minimal-proxy clone of a known gauge implementation.
const CODE_CACHE_VERSION = 2
const codeCache = readJson(CODE_CACHE, {})
if (codeCache._v !== CODE_CACHE_VERSION) {
  for (const [k, v] of Object.entries(codeCache)) if (v === 'contract') delete codeCache[k]
  codeCache._v = CODE_CACHE_VERSION
}
const gaugeTopics = new Set([TOPIC.GaugeDeposit, TOPIC.GaugeWithdraw, TOPIC.EmissionsClaimed, TOPIC.DeferredEmissionsClaimed])
const gaugeCands = new Set(Object.values(state.txs).flatMap((r) => r.logs.filter((l) => gaugeTopics.has(l.topics[0])).map((l) => l.address)))
await pmap([...gaugeCands].filter((a) => !(`gauge:${a}` in codeCache)), 4, async (a) => {
  const code = (await client.getCode({ address: a })) ?? '0x'
  const impl = code.length === 92 && code.startsWith('0x363d3d373d3d3d363d73') ? '0x' + code.slice(22, 62) : null
  codeCache[`gauge:${a}`] = Boolean(impl && GAUGE_IMPLS[impl])
})
const gaugeOk = (a) => codeCache[`gauge:${a}`] === true

// Positions an added address already held on Base when tracking starts (the configured wallets started
// before any of theirs, so none is read for them): in the wallet, or staked in a gauge that the tracked
// transactions name. Read once per address at the start block, kept in data/cache/seed-base.json.
async function baseStartPositions() {
  const file = path.resolve('data', 'cache', 'seed-base.json')
  const seeds = readJson(file, null)?.block === SCAN_FROM_BLOCK ? readJson(file, null) : { block: SCAN_FROM_BLOCK, byWallet: {} }
  const todo = EXTRA_READY.filter((w) => !seeds.byWallet[w.address])
  if (todo.length) {
    const blockNumber = BigInt(SCAN_FROM_BLOCK)
    const npms = Object.keys(CHAINS.base.npms)
    for (const w of todo) {
      const out = []
      for (const npm of npms) {
        const held = (await tryRead(client.readContract({ address: npm, abi: npmAbi, functionName: 'balanceOf', args: [w.address], blockNumber }))) ?? 0n
        for (let i = 0n; i < held; i++) out.push({ wallet: w.address, npm, tokenId: (await client.readContract({ address: npm, abi: npmAbi, functionName: 'tokenOfOwnerByIndex', args: [w.address, i], blockNumber })).toString() })
      }
      for (const g of [...gaugeCands].map(lc).filter(gaugeOk)) {
        const ids = (await tryRead(client.readContract({ address: g, abi: gaugeAbi, functionName: 'stakedValues', args: [w.address], blockNumber }))) ?? []
        for (const id of ids) {
          // The position manager it belongs to: the one whose NFT the gauge holds.
          for (const npm of npms) if (lc((await tryRead(client.readContract({ address: npm, abi: npmAbi, functionName: 'ownerOf', args: [id], blockNumber }))) ?? ZERO) === g) { out.push({ wallet: w.address, npm, tokenId: id.toString(), gauge: g }); break }
        }
      }
      seeds.byWallet[w.address] = out
      writeJson(file, seeds) // per wallet: a stopped run keeps the ones read
    }
  }
  return EXTRA_READY.flatMap((w) => seeds.byWallet[w.address] ?? [])
}

// Whether a counterparty was a plain account (exchange, person, relayer) at the time. Only the
// ones a classification depends on are looked up: a first pass records them.
const baseSeed = await baseStartPositions()
const asked = new Map()
books((wallets) => buildLedger(stateFor(state, wallets), (a, b) => { asked.set(`${a}@${b}`, [a, b]); return 'contract' }, { gaugeOk, overrides, wallets, seed: wallets === BASE_READY ? [] : baseSeed }))
await pmap([...asked.values()].filter(([a, b]) => !(`${a}@${b}` in codeCache)), 6, async ([a, b]) => {
  codeCache[`${a}@${b}`] = await accountKind(client, a, b)
})
const ledger = books((wallets) => buildLedger(stateFor(state, wallets), (a, b) => codeCache[`${a}@${b}`] ?? 'contract', { gaugeOk, overrides, wallets, seed: wallets === BASE_READY ? [] : baseSeed }))
writeJson(CODE_CACHE, codeCache) // kept now too: a stopped run keeps what it looked up (src/update.mjs)
log(`checked ${tally(asked.size)} counterparties, ${tally(gaugeCands.size)} gauge candidates`)

// The same on every other chain, its code lookups kept apart by chain.
const extLedger = {}
async function knownGauges(x, addresses) {
  const c = x.chain
  await pmap([...addresses].filter((a) => !(`gauge:${c.key}:${a}` in codeCache)), 4, async (a) => {
    const code = (await x.client.getCode({ address: a })) ?? '0x'
    const impl = code.length === 92 && code.startsWith('0x363d3d373d3d3d363d73') ? '0x' + code.slice(22, 62) : null
    codeCache[`gauge:${c.key}:${a}`] = Boolean(impl && c.gaugeImpls[impl])
  })
}
// The positions the wallets already held on a chain when its tracking starts, in the wallet or staked in
// a gauge: the ledger only learns of positions from transactions, and a staked position may only be
// claimed from afterwards. Read at the start block (every pool's gauge of each position manager's
// factory) once per wallet, so a wallet added later costs only its own reads, and kept in
// data/cache/seed-<chain>.json with the gauges found (they are those of the start block for good).
async function startPositions(x, wallets, known = {}) {
  const c = x.chain, cl = x.client, blockNumber = BigInt(c.scanFromBlock), out = [], gaugesOf = { ...known }
  for (const [npm, n] of Object.entries(c.npms)) {
    for (const w of wallets) {
      // Nothing to seed before the position manager existed (a start before Aero launched on the chain).
      const held = (await tryRead(cl.readContract({ address: npm, abi: npmAbi, functionName: 'balanceOf', args: [w.address], blockNumber }))) ?? 0n
      for (let i = 0n; i < held; i++) out.push({ wallet: w.address, npm, tokenId: (await cl.readContract({ address: npm, abi: npmAbi, functionName: 'tokenOfOwnerByIndex', args: [w.address, i], blockNumber })).toString() })
    }
    if (!gaugesOf[npm]) {
      const count = Number((await tryRead(cl.readContract({ address: n.factory, abi: factoryAbi, functionName: 'allPoolsLength', blockNumber }))) ?? 0n)
      const pools = await pmap([...Array(count).keys()], 4, (i) => cl.readContract({ address: n.factory, abi: factoryAbi, functionName: 'allPools', args: [BigInt(i)], blockNumber }))
      gaugesOf[npm] = [...new Set((await pmap(pools, 4, (p) => tryRead(cl.readContract({ address: p, abi: clPoolAbi, functionName: 'gauge', blockNumber })))).filter((g) => g && lc(g) !== ZERO).map(lc))]
    }
    const gauges = gaugesOf[npm]
    await knownGauges(x, gauges)
    for (const w of wallets) {
      // A few gauges at a time (a chain may have hundreds), listed in the gauges' order as before.
      const live = gauges.filter((a) => codeCache[`gauge:${c.key}:${a}`] === true)
      const staked = await pmap(live, 4, async (g) => (await tryRead(cl.readContract({ address: g, abi: gaugeAbi, functionName: 'stakedValues', args: [w.address], blockNumber }))) ?? [])
      live.forEach((g, i) => { for (const id of staked[i]) out.push({ wallet: w.address, npm, tokenId: id.toString(), gauge: g }) })
    }
  }
  return { positions: out, gauges: gaugesOf }
}
for (const x of Object.values(ext)) {
  const c = x.chain, txs = Object.values(x.state.txs)
  const seedFile = path.resolve('data', 'cache', `seed-${c.key}.json`)
  let seeds = readJson(seedFile, null)
  if (seeds?.block !== c.scanFromBlock) seeds = null
  // A file from before seeds were kept per wallet: one list for one set of wallets.
  if (seeds && !seeds.byWallet) {
    const was = String(seeds.wallets ?? '').split(',').filter(Boolean)
    seeds = { block: c.scanFromBlock, byWallet: Object.fromEntries(was.map((a) => [a, seeds.positions.filter((p) => p.wallet === a)])), gauges: null }
  }
  seeds ??= { block: c.scanFromBlock, byWallet: {}, gauges: null }
  // One wallet at a time, each kept once read: a stopped run keeps the ones read (src/update.mjs).
  for (const w of WALLETS.filter((y) => !seeds.byWallet[y.address])) {
    const got = await startPositions(x, [w], seeds.gauges ?? {})
    seeds.byWallet[w.address] = got.positions
    seeds.gauges = got.gauges
    writeJson(seedFile, seeds)
  }
  const seed = WALLETS.flatMap((w) => seeds.byWallet[w.address])
  const seedOf = (wallets) => wallets.flatMap((w) => seeds.byWallet[w.address])
  const cands = new Set([...txs.flatMap((r) => r.logs.filter((l) => gaugeTopics.has(l.topics[0])).map((l) => l.address)), ...seed.filter((p) => p.gauge).map((p) => p.gauge)])
  await knownGauges(x, cands)
  const ok = (a) => codeCache[`gauge:${c.key}:${a}`] === true
  const ask = new Map()
  books((wallets) => buildLedger(stateFor(x.state, wallets), (a, b) => { ask.set(`${c.key}:${a}@${b}`, [a, b]); return 'contract' }, { gaugeOk: ok, overrides, chain: c, wallets, seed: seedOf(wallets) }))
  await pmap([...ask].filter(([k]) => !(k in codeCache)), 6, async ([k, [a, b]]) => {
    codeCache[k] = await accountKind(x.client, a, b)
  })
  extLedger[c.key] = books((wallets) => buildLedger(stateFor(x.state, wallets), (a, b) => codeCache[`${c.key}:${a}@${b}`] ?? 'contract', { gaugeOk: ok, overrides, chain: c, wallets, seed: seedOf(wallets) }))
  log(`${c.key}: checked ${tally(ask.size)} counterparties, ${tally(cands.size)} gauge candidates, ${tally(seed.length)} positions held at the start`)
}
writeJson(CODE_CACHE, codeCache)

// Another chain's events take their place on Base's timeline, at the last Base block at their time and
// never before the chain's start, keeping their own block (chainBlock) for reading that chain. Then each
// wallet's ledger holds every chain's events, and transfers between the chains are matched
// (lib/crosschain.mjs). Positions stay listed per chain, for the snapshots.
const owedBooks = { base: ledger }
const EXTRA_KEYS = new Set(EXTRA_READY.map((w) => w.key))
const owedOf = (chainKey, walletKey) => { const L = owedBooks[chainKey]; return EXTRA_KEYS.has(walletKey) ? L.owedAtAll ?? L.owedAt : L.owedAt }
const startBase = {} // chain key -> the first Base block of the chain's tracking
for (const x of Object.values(ext)) {
  const c = x.chain, L = extLedger[c.key]
  owedBooks[c.key] = L
  startBase[c.key] = (await timeline.blockBefore(c.startTs)) + 1
  await timeline.ensure([startBase[c.key]]) // its time is needed and not otherwise read once the search is kept
  const toBase = new Map()
  for (const t of Object.values(x.state.txs)) {
    if (toBase.has(t.block)) continue
    // Use the latest Base price at the event, except across Beijing midnight:
    // the first second of a new day must not change yesterday's closing books.
    const at = await timeline.blockBefore(t.ts + 1)
    const b = tsOfBlock(at) < cstDayStartTs(cstDay(t.ts)) ? at + 1 : at
    toBase.set(t.block, Math.max(startBase[c.key], b))
  }
  await timeline.ensure([...toBase.values()])
  for (const w of WALLETS) {
    for (const e of L[w.key].events) Object.assign(e, { chain: c.key, chainBlock: e.block, block: toBase.get(e.block) })
    for (const m of L[w.key].escrow) Object.assign(m, { chain: c.key, chainBlock: m.block, block: toBase.get(m.block) })
    for (const y of L[w.key].warnings) Object.assign(y, { chain: c.key, chainBlock: y.block, block: toBase.get(y.block) })
    for (const p of L[w.key].positions) p.chain = c.key
  }
}
for (const w of WALLETS) {
  const L = ledger[w.key]
  for (const e of L.events) { e.chain = 'base'; e.chainBlock = e.block }
  for (const p of L.positions) p.chain = 'base'
  L.unpriced = L.unpriced.map((t) => ({ chain: 'base', address: t }))
  for (const [k, X] of Object.entries(extLedger)) {
    L.events.push(...X[w.key].events)
    L.escrow = [...L.escrow, ...X[w.key].escrow]
    L.warnings.push(...X[w.key].warnings)
    L.unpriced.push(...X[w.key].unpriced.map((t) => ({ chain: k, address: t })))
  }
  L.events.sort((a, b) => a.block - b.block || a.ts - b.ts)
  L.warnings.sort((a, b) => a.block - b.block)
}

// Token pair and pool of each position, read on its chain at a block of that chain. They never change,
// so they are kept between runs (data/cache/pairs.json).
const PAIR_CACHE = path.resolve('data/cache/pairs.json')
const pairSaved = readJson(PAIR_CACHE, {})
const pairCache = new Map(Object.entries(pairSaved).map(([k, v]) => [k, Promise.resolve(v)]))
async function pairOf(chainKey, npm, tokenId, block) {
  const k = `${chainKey}:${npm}:${tokenId}`
  if (!pairCache.has(k)) {
    const c = chainOf(chainKey), cl = clientOf(c)
    const read = (b) => cl.readContract({ address: npm, abi: npmAbi, functionName: 'positions', args: [BigInt(tokenId)], blockNumber: BigInt(b) })
    pairCache.set(k, read(block).catch(() => read(block - 1)).then(async (p) => ({
      token0: lc(p[2]), token1: lc(p[3]), tickLower: Number(p[5]), tickUpper: Number(p[6]),
      pool: lc(await cl.readContract({ address: c.npms[npm].factory, abi: factoryAbi, functionName: 'getPool', args: [p[2], p[3], p[4]] })),
    })).then((x) => (pairSaved[k] = x)))
  }
  return pairCache.get(k)
}

// Value of a whole position at a block of its chain (used when a position changes hands).
async function positionValueAt(chainKey, npm, tokenId, block, prices) {
  const client = clientOf(chainOf(chainKey))
  const pair = await pairOf(chainKey, npm, tokenId, block)
  const read = (b) => client.readContract({ address: npm, abi: npmAbi, functionName: 'positions', args: [BigInt(tokenId)], blockNumber: BigInt(b) })
  const pos = await read(block).catch(() => read(block - 1))
  const [sqrtP] = await client.readContract({ address: pair.pool, abi: clPoolAbi, functionName: 'slot0', blockNumber: BigInt(block) })
  const { amount0, amount1 } = amountsForLiquidity(sqrtP, pair.tickLower, pair.tickUpper, pos[7])
  const a0 = amount0 + pos[10], a1 = amount1 + pos[11]
  return { ...pair, amount0: a0, amount1: a1, usd: valueOf(pair.token0, a0, prices) + valueOf(pair.token1, a1, prices) }
}

// A hand correction that matched no transaction is said in the log by its key, which names no transaction.
{
  const left = unmatchedOverrides(overrides)
  if (left.length) log(`overrides: ${left.length} entr${left.length === 1 ? 'y matches' : 'ies match'} no transaction (${left.map((k) => k.slice(0, 10)).join(', ')}): a wrong hash, or the tracked wallets changed and the entry must be added again`)
}

// ---------- day-end snapshots ----------
const today = cstDay(tsOfBlock(head))
const days = daysBetween(START_DAY, today)
const openingBlock = await timeline.dayEndBlock(prevDay(START_DAY))
const dayEnds = new Map()
for (const d of days) if (d !== today) dayEnds.set(d, await timeline.dayEndBlock(d))
const dayBlock = (d) => (d === today ? head : dayEnds.get(d))
timeline.save()
const blocks = [openingBlock, ...days.map(dayBlock)]
// The configured scan may begin during an otherwise quiet first day.
// Observe the scan boundary too, so a change in the unscanned gap is visible.
const balanceBlocks = SCAN_FROM_BLOCK > openingBlock && SCAN_FROM_BLOCK <= head
  ? [...new Set([...blocks, SCAN_FROM_BLOCK])] : blocks

const snapCache = readJson(SNAP_CACHE, {})
// Those of an address no longer tracked go: nothing reads them again (a new address gets a new key).
{
  const keep = new Set([...BASE_WALLETS, ...EXTRA_WALLETS, ...PAUSED_WALLETS].map((w) => w.key))
  for (const k of Object.keys(snapCache)) { const p = k.split(':'), wk = p.length === 3 ? p[1] : p[0]; if (/^x[0-9a-f]{8}$/.test(wk) && !keep.has(wk)) delete snapCache[k] }
}
const snaps = {}
const positionDebt = new WeakMap()
// Kept as they are read too, every half minute: a run stopped while reading an added address's history
// (src/update.mjs) loses little of it, and the next one carries on.
let snapSaved = Date.now()
const snapKeep = () => { if (Date.now() - snapSaved > 30_000) { snapSaved = Date.now(); writeJson(SNAP_CACHE, snapCache) } }
const tokensKey = Object.keys(TOKENS).sort().join('+')
// The other chains at the same moments from their start: their last block of each day, their block at the cutoff,
// and their start block, whose holdings count as money put in then.
for (const x of Object.values(ext)) {
  x.at = new Map() // Base moment block -> the chain's block
  for (const d of days) {
    const b = dayBlock(d)
    if (tsOfBlock(b) >= x.chain.startTs) x.at.set(b, d === today ? x.through : await x.timeline.dayEndBlock(d))
  }
  x.timeline.save()
}
try {
  for (const w of WALLETS) {
    snaps[w.key] = {}
    await pmap(balanceBlocks, 3, async (b) => {
      // Only the positions alive at b are read and make up the key, so opening a new position does not
      // send every finished day back to the chain.
      const positions = positionsAt(ledger[w.key].positions, b)
      // Gauges only burned positions had joined may still hold deferred rewards for the wallet.
      const left = gaugesAt(ledger[w.key].positions, b).filter((g) => !positions.some((p) => p.gauges.includes(g)))
      const key = [SNAP_VERSION, tokensKey, ...positions.map((p) => `${p.npm}:${p.tokenId}:${p.gauges.join('+')}`).sort(), ...(left.length ? [`deferred:${left.join('+')}`] : [])].join(',')
      const cached = snapCache[`${w.key}:${b}`]
      if (b !== head && cached && cached.posKey === key) { snaps[w.key][b] = reviveSnap(structuredClone(cached.snap)); return }
      const s = await snapshot(w, positions, b, left, CHAINS.base, positionDebt)
      snaps[w.key][b] = s
      if (b !== head) { snapCache[`${w.key}:${b}`] = { posKey: key, snap: JSON.parse(JSON.stringify(s, (k, x) => (typeof x === 'bigint' ? x.toString() : x))) }; snapKeep() }
    })
  }
  for (const x of Object.values(ext)) {
    const c = x.chain, cKey = Object.keys(c.tokens).sort().join('+')
    x.snaps = {}
    for (const w of WALLETS) {
      x.snaps[w.key] = {}
      const all = extLedger[c.key][w.key].positions
      await pmap([...new Set([c.scanFromBlock, ...x.at.values()])], 3, async (b) => {
        const positions = positionsAt(all, b)
        const left = gaugesAt(all, b).filter((g) => !positions.some((p) => p.gauges.includes(g)))
        const key = [SNAP_VERSION, c.key, cKey, ...(c.nativeToken ? ['native-raw'] : []), ...positions.map((p) => `${p.npm}:${p.tokenId}:${p.gauges.join('+')}`).sort(), ...(left.length ? [`deferred:${left.join('+')}`] : [])].join(',')
        const cached = snapCache[`${c.key}:${w.key}:${b}`]
        if (b !== x.through && cached && cached.posKey === key) { x.snaps[w.key][b] = reviveSnap(structuredClone(cached.snap)); return }
        const s = await snapshot(w, positions, b, left, c, positionDebt)
        x.snaps[w.key][b] = s
        if (b !== x.through) { snapCache[`${c.key}:${w.key}:${b}`] = { posKey: key, snap: JSON.parse(JSON.stringify(s, (k, v) => (typeof v === 'bigint' ? v.toString() : v))) }; snapKeep() }
      })
    }
  }
} finally {
  // Kept even when a read failed, so the next run carries on from there instead of starting over.
  writeJson(SNAP_CACHE, snapCache)
}
// Reconcile while each chain still has its own balances and local block
// numbers. Never cancel a shortfall with another wallet, chain or day.
for (const w of WALLETS) {
  const check = (chain, scanState, snapshots, moments) => reconcileBalances({
    wallet: w, chain, state: stateFor(scanState, w.extra ? WALLETS : BASE_READY),
    events: ledger[w.key].events, snapshots, blocks: moments,
  })
  check(CHAINS.base, state, snaps[w.key], balanceBlocks)
  for (const x of Object.values(ext)) check(x.chain, x.state, x.snaps[w.key], [x.chain.scanFromBlock, ...x.at.values()])
}
const collections = []
const readCollect = collectReadBudget()
for (const chain of Object.values(CHAINS)) {
  const receipts = stateFor(chain.key === 'base' ? state : ext[chain.key].state, BASE_READY).txs
  const urls = (FRESH && chain.rpc.freshLogs) || chain.rpc.logs
  const through = chain.key === 'base' ? head : ext[chain.key].through
  const snapshots = chain.key === 'base' ? snaps : ext[chain.key].snaps
  const evidence = {
    through, positionDebt, snapshots: new Map(BASE_READY.map((w) => [w.address, snapshots[w.key]])),
    client: clientOf(chain), read: readCollect, owedAt: owedBooks[chain.key].owedAt,
    logRequest: (filter, ms, fallback) => rawRpc((fallback && urls[1]) || urls[0], 'eth_getLogs', [filter], ms),
  }
  collections.push({ chain, wallets: BASE_READY, ledger, receipts, pairOf, overrides, evidence })
}
if (process.env.AERO_HOURLY_HISTORY === '1') {
  const { settleHourly } = await import('../lib/hourly-history.mjs')
  await settleHourly(collections, { heads, cutoff, fresh: FRESH }, linkDirectCollects)
} else {
  for (const input of collections) await linkDirectCollects(input)
}
// One snapshot per wallet and moment for every chain: another chain's balances (its native ETH adding
// to ETH) and positions join Base's, each position keeping its chain and that chain's block; `parts`
// keeps each chain's own snapshot.
function mergeSnap(s, o, chainKey) {
  const out = { ...s, balances: { ...s.balances }, positions: [...s.positions], deferred: s.deferred + o.deferred, parts: { ...(s.parts ?? { base: s }), [chainKey]: o } }
  for (const [a, raw] of Object.entries(o.balances)) out.balances[a] = (out.balances[a] ?? 0n) + raw
  for (const p of o.positions) {
    const holding = { ...p, chain: chainKey, chainBlock: o.block }
    if (positionDebt.has(p)) positionDebt.set(holding, positionDebt.get(p))
    out.positions.push(holding)
  }
  return out
}
for (const x of Object.values(ext)) for (const w of WALLETS) for (const [b, cb] of x.at) snaps[w.key][b] = mergeSnap(snaps[w.key][b], x.snaps[w.key][cb], x.chain.key)
const prices = {}
const eventBlocks = WALLETS.flatMap((w) => ledger[w.key].events.map((e) => e.block)).filter((b) => b > openingBlock && b <= head)
await pmap([...new Set([...blocks, ...eventBlocks, ...Object.values(startBase).filter((b) => b <= head)])], 4, async (b) => { prices[b] = await pricesAt(b) })
await savePrices(head) // kept now too: a stopped run keeps what it read (src/update.mjs)
log(`valued ${tally(blocks.length)} day-end blocks and ${tally(new Set(eventBlocks).size)} event blocks`)
// Transfers and swaps between the tracked chains are matched once the event blocks are priced, then what is
// on the way stays the wallet's money: WETH waiting in its open native-ETH orders (lib/orders.mjs) and coins
// in transit between the tracked chains (lib/crosschain.mjs).
if (Object.keys(ext).length) {
  const legUsd = (g, e) => (prices[e.block] ? Math.abs(valueOf(g.asset, g.amount, prices[e.block])) : null)
  for (const w of WALLETS) ledger[w.key].escrow.push(...matchCrossChain(ledger[w.key].events.filter((e) => e.block <= head), hodlKey, decOf, { headTs: tsOfBlock(head), usd: legUsd }))
}
for (const w of WALLETS) for (const b of blocks) snaps[w.key][b].escrow = escrowByAsset(ledger[w.key].escrow, b)

// Hourly samples of every gauged WETH/USDC and WETH/BTC pool on the chains (lib/pools.mjs), for the
// page's pool card. Only pool contracts are read. A chain that cannot be read keeps its earlier samples,
// and a first run that cannot fill the window in its time budget leaves the rest to the next runs.
// A fresh pass samples nothing: it compares the pools from the samples the last hourly pass kept.
let poolCache = FRESH ? readPoolCache(POOLS_FILE) : null
let btcPoolCache = FRESH ? readPoolCache(BTC_POOLS_FILE) : null
if (!FRESH) {
  const atBase = async (t) => { const b = await timeline.blockBefore(t + 1); return { block: b, ts: tsOfBlock(b) } }
  let chains = null
  try {
    // The chains only compared are read to a little behind their latest block (their own time).
    const others = await Promise.all(Object.values(COMPARE_CHAINS).map(async (c) => {
      try {
        const cl = clientOf(c), h = Number(await cl.getBlockNumber()) - 20, ts = Number((await cl.getBlock({ blockNumber: BigInt(h) })).timestamp)
        return { chain: c, client: cl, head: h, headTs: ts, blockAt: blockFinder(cl, h, ts, c.compare.blockSecs) }
      } catch (err) { log(`pools: ${c.key} not reached (${(err.shortMessage ?? err.message).slice(0, 120)})`); return null }
    }))
    chains = [
      { chain: CHAINS.base, client, head, headTs: tsOfBlock(head), blockAt: atBase },
      ...Object.values(ext).map((x) => ({ chain: x.chain, client: x.client, head: x.head, headTs: x.headTs, blockAt: blockFinder(x.client, x.head, x.headTs, x.chain.compare.blockSecs) })),
      ...others.filter(Boolean),
    ].filter((x) => x.chain.compare)
  } catch (err) {
    log(`pools: not compared this run (${(err.shortMessage ?? err.message).slice(0, 200)})`)
  }
  if (chains) {
    try {
      const r = await samplePools({
        chains, file: POOLS_FILE, pmap, log, deadline: Math.min(Date.now() + 8 * 60e3, SOFT_END - 90e3),
        // AERO and ETH in dollars at the hour, from Base's pools as every other price (xAERO counts as AERO).
        priceAt: async (t) => { const p = await pricesAt((await atBase(t)).block); return { aero: p.aero, eth: p.eth } },
      })
      poolCache = r.cache
      for (const m of r.errors) log(`pools: ${m.slice(0, 200)}`)
    } catch (err) {
      log(`pools: not compared this run (${(err.shortMessage ?? err.message).slice(0, 200)})`)
    }
    try {
      const knownBlocks = new Map()
      for (const e of Object.values(poolCache?.pools ?? {})) {
        for (const [t, s] of Object.entries(e.samples ?? {})) {
          if (s?.block != null && s?.ts != null) knownBlocks.set(`${e.chain}:${t}`, { block: s.block, ts: s.ts })
        }
      }
      const r = await sampleBtcPools({
        chains: chains.map((x) => ({ ...x, blockAt: async (t) => knownBlocks.get(`${x.chain.key}:${t}`) ?? x.blockAt(t) })),
        file: BTC_POOLS_FILE, pmap, log, deadline: Math.min(Date.now() + 7 * 60e3, SOFT_END - 60e3),
        priceAt: async (t) => { const p = await pricesAt((await atBase(t)).block); return { aero: p.aero, eth: p.eth, btc: p[BTC_FEED] ?? null, cbeth: p[CBETH_FEED] ?? null } },
      })
      btcPoolCache = r.cache
      for (const m of r.errors) log(`btc-pools: ${m.slice(0, 200)}`)
    } catch (err) {
      log(`btc-pools: not compared this run (${(err.shortMessage ?? err.message).slice(0, 200)})`)
    }
  }
}
// The stock/USDC pools, only listed beside those (lib/stocks.mjs). The reference prices of the hours are those
// just read for the pools above, and a failure here costs nothing but the list.
let stockCache = FRESH ? readStockCache(STOCKS_FILE) : null
if (!FRESH) try {
  const r = await sampleStockPools({
    client, chain: CHAINS.base, head, headTs: tsOfBlock(head), file: STOCKS_FILE, pmap, log, deadline: Math.min(Date.now() + 5 * 60e3, SOFT_END),
    blockAt: async (t) => { const b = await timeline.blockBefore(t + 1); return { block: b, ts: tsOfBlock(b) } },
    priceAt: async (t) => ({ aero: (await pricesAt(await timeline.blockBefore(t + 1))).aero }),
  })
  stockCache = r.cache
  for (const m of r.errors) log(`stocks: ${m.slice(0, 200)}`)
} catch (err) {
  log(`stocks: not listed this run (${(err.shortMessage ?? err.message).slice(0, 200)})`)
}
await savePrices(head)
const pNowCurve = prices[head]

// A snapshot's static collect pays principal still owed first; only the rest is fees. `key` is the wallet
// whose snapshot it is.
function principalIn(x, key, block) {
  const owed = owedPrincipal(owedOf(x.chain ?? 'base', key), x.npm, x.tokenId, x.chainBlock ?? block)
  return reconcileClaimable(x, [owed.owed0, owed.owed1], x.staked ? undefined : positionDebt.get(x))
}

function valueSnapshot(s, p, key) {
  let wallet = 0, lp = 0, fees = 0, owedUsd = 0, lpEth = 0
  const tokens = {}, feeTok = {}
  for (const [asset, raw] of Object.entries(s.balances)) wallet += valueOf(asset, raw, p)
  for (const [asset, raw] of s.escrow ?? []) wallet += valueOf(asset, raw, p)
  for (const x of s.positions) {
    const [o0, o1] = principalIn(x, key, s.block)
    const a0 = x.amount0 + o0, a1 = x.amount1 + o1, f0 = x.fees0 - o0, f1 = x.fees1 - o1
    lp += valueOf(x.token0, a0, p) + valueOf(x.token1, a1, p)
    fees += valueOf(x.token0, f0, p) + valueOf(x.token1, f1, p)
    owedUsd += valueOf(x.token0, o0, p) + valueOf(x.token1, o1, p)
    if (hodlKey(x.token0) === 'ETH') lpEth += units(a0, 18)
    if (hodlKey(x.token1) === 'ETH') lpEth += units(a1, 18)
    tokens[x.token0] = (tokens[x.token0] ?? 0n) + a0; tokens[x.token1] = (tokens[x.token1] ?? 0n) + a1
    feeTok[x.token0] = (feeTok[x.token0] ?? 0n) + f0; feeTok[x.token1] = (feeTok[x.token1] ?? 0n) + f1
  }
  const pendingAero = units(s.positions.reduce((a, x) => a + x.pending, 0n) + s.deferred, 18)
  const pending = pricedUsd(pendingAero, p.aero)
  const live = s.positions.filter((x) => x.liquidity > 0n)
  const range = !live.length ? 'none' : live.every((x) => x.inRange) ? 'in' : live.some((x) => x.inRange) ? 'part' : 'out'
  return { wallet, lp, fees, pending, pendingAero, total: wallet + lp + fees + pending, lpTokens: tokens, feeTok, owedUsd, lpEth, range }
}

// ---------- per-wallet accounting ----------
const walletData = {}
for (const w of WALLETS) {
  const L = ledger[w.key]
  const ev = L.events.filter((e) => e.block > openingBlock && e.block <= head)

  // Everything held at the opening block counts as money put in at the opening prices; on another chain,
  // what it held at its start (lib/config.mjs CHAINS) counts as money put in then.
  const flows = []
  const opening = (s, b, chain) => {
    const po = prices[b], ov = valueSnapshot(s, po, w.key)
    const add = (asset, raw) => { if (raw > 0n) flows.push({ block: b, ts: tsOfBlock(b), asset, amount: raw, usd: valueOf(asset, raw, po), kind: 'opening', hash: null, cp: null, chain: chain.key }) }
    for (const [asset, raw] of Object.entries(s.balances)) add(asset, raw)
    for (const [asset, raw] of s.escrow ?? []) add(asset, raw)
    for (const [asset, raw] of Object.entries(ov.lpTokens)) add(asset, raw)
    for (const [asset, raw] of Object.entries(ov.feeTok)) add(asset, raw)
    add(chain.rewardToken, s.positions.reduce((a, x) => a + x.pending, 0n) + s.deferred)
  }
  opening(snaps[w.key][openingBlock], openingBlock, CHAINS.base)
  for (const x of Object.values(ext)) {
    const sb = startBase[x.chain.key], s0 = x.snaps[w.key][x.chain.scanFromBlock]
    if (sb <= head) opening({ ...s0, positions: s0.positions.map((p) => ({ ...p, chain: x.chain.key, chainBlock: s0.block })) }, sb, x.chain)
  }

  const rewards = [], fees = [], gas = [], aeroOut = [], lpEvents = [], flagged = [], nftFlows = []
  const ordersByTx = new Map()
  for (const m of L.escrow) if (!m.crossChain) {
    const key = (m.chain ?? 'base') + ':' + m.hash
    if (!ordersByTx.has(key)) ordersByTx.set(key, [])
    ordersByTx.get(key).push(m)
  }
  for (const e of ev) {
    const p = prices[e.block]
    const flowStart = flows.length, feeStart = fees.length, lpStart = lpEvents.length
    for (const g of e.legs) {
      if (isExternal(g.cls)) flows.push({ block: e.block, ts: e.ts, asset: g.asset, amount: g.amount, usd: valueOf(g.asset, g.amount, p), kind: g.cls, bridge: e.bridge, hash: e.hash, cp: g.cp, chain: e.chain, ...(g.overridden ? { forced: true } : {}) })
    }
    // AERO (or xAERO) leaving, except to the wallet's own other chain as AERO (still held) and what went
    // into its own positions in the same transaction, net of AERO that came back in it other than as a reward.
    let kept = 0n
    for (const x of e.lp) if (x.type === 'increase') { const pr = await pairOf(e.chain, x.npm, x.tokenId, e.chainBlock); if (isAero(pr.token0)) kept += x.amount0; if (isAero(pr.token1)) kept += x.amount1 }
    if (e.lp.length) for (const g of e.legs) if (isAero(g.asset) && g.amount > 0n && g.cls !== 'reward' && !(g.crossChain && !g.crossSwap)) kept += g.amount
    for (const g of e.legs) {
      if (!isAero(g.asset) || g.amount >= 0n || (g.crossChain && !g.crossSwap)) continue
      const take = kept < -g.amount ? kept : -g.amount, out = -g.amount - take
      kept -= take
      if (out > 0n) aeroOut.push({ block: e.block, amount: out, usd: valueOf(g.asset, out, p), between: g.cls === 'between', cls: g.cls, cp: g.cp, forced: Boolean(g.overridden) })
    }
    for (const m of e.nftMoves) {
      const v = await positionValueAt(e.chain, m.npm, m.tokenId, e.chainBlock, p)
      const sign = m.dir === 'in' ? 1n : -1n
      for (const [asset, raw] of [[v.token0, v.amount0], [v.token1, v.amount1]]) {
        flows.push({ block: e.block, ts: e.ts, asset, amount: sign * raw, usd: Number(sign) * valueOf(asset, raw, p), kind: m.cls, hash: e.hash, cp: m.cp, nft: m.tokenId, chain: e.chain })
      }
      nftFlows.push({ ...m, block: e.block, ts: e.ts, hash: e.hash, usd: v.usd, token0: v.token0, token1: v.token1, chain: e.chain })
    }
    for (const r of e.rewards) rewards.push({ block: e.block, ts: e.ts, hash: e.hash, tokenId: r.tokenId, amount: r.amount, recipient: r.recipient })
    for (const f of e.fees) {
      const pair = await pairOf(e.chain, f.npm, f.tokenId, e.chainBlock)
      fees.push({ block: e.block, ts: e.ts, hash: e.hash, tokenId: f.tokenId, token0: pair.token0, token1: pair.token1, pool: pair.pool, amount0: f.amount0, amount1: f.amount1, chain: e.chain })
    }
    if (e.gas) gas.push({ block: e.block, wei: e.gas, token: chainOf(e.chain).gasToken ?? 'eth' }) // Arc pays gas in USDC (18 decimals)
    for (const x of e.lp) {
      const pair = await pairOf(e.chain, x.npm, x.tokenId, e.chainBlock)
      lpEvents.push({ ...x, ...pair, block: e.block, chainBlock: e.chainBlock, ts: e.ts, hash: e.hash, usd: valueOf(pair.token0, x.amount0, p) + valueOf(pair.token1, x.amount1, p), chain: e.chain })
    }
    const owed = []
    for (const o of e.owed) owed.push({ ...o, ...await pairOf(e.chain, o.npm, o.tokenId, e.chainBlock) })
    reconcileEvent(e, {
      wallet: w, chain: chainOf(e.chain), flows: flows.slice(flowStart), liquidity: lpEvents.slice(lpStart),
      fees: fees.slice(feeStart), owed, orders: ordersByTx.get(e.chain + ':' + e.hash) ?? [],
    })
  }

  // Check per block: moves inside the strategy should roughly net to zero once liquidity added or
  // removed, fees and rewards are taken out. A block that does not, or that holds a transfer the
  // rules could only guess at, is flagged for a person to look at.
  // WETH into or out of the wallet's open orders is the other side of an order's ETH, fill or refund; WETH
  // an order paid to someone else is booked as money leaving.
  const byBlock = new Map()
  const escrowIn = new Map() // tx hash -> [asset, amount] moved into (+) or out of (-) what is on the way
  // A matched transfer or swap between chains releases what arrived: its fee or spread is a known cost, not a mismatch.
  for (const m of L.escrow) escrowIn.set(m.hash, [...(escrowIn.get(m.hash) ?? []), [m.receivedAsset ?? m.asset, m.received != null ? -m.received : m.amount]])
  for (const e of ev) {
    const p = prices[e.block]
    const k = `${e.chain}:${e.block}`
    const g = byBlock.get(k) ?? { block: e.block, chain: e.chain, net: 0, gross: 0, hashes: [], review: false }
    // A swap against an unpriced token has its other side valued at $0, so it cannot net to zero.
    for (const leg of e.legs) if (leg.cls === 'internal' && !leg.unpricedSwap) { const v = valueOf(leg.asset, leg.amount, p); g.net += v; g.gross += Math.abs(v) }
    for (const leg of e.legs) if (leg.fromOrder || leg.viaCollect) g.net -= valueOf(leg.asset, leg.amount, p)
    for (const [asset, amount] of escrowIn.get(e.hash) ?? []) g.net += valueOf(asset, amount, p)
    for (const x of lpEvents.filter((y) => y.hash === e.hash)) g.net += x.type === 'increase' ? x.usd : -x.usd
    // Principal removed but left in the position, or collected later: what the position owes changes
    // by it (lib/ledger.mjs), so a withdrawal split over two transactions balances in each.
    for (const o of e.owed ?? []) { const pr = await pairOf(e.chain, o.npm, o.tokenId, e.chainBlock); g.net += valueOf(pr.token0, o.amount0, p) + valueOf(pr.token1, o.amount1, p) }
    for (const f of fees.filter((y) => y.hash === e.hash)) g.net -= valueOf(f.token0, f.amount0, p) + valueOf(f.token1, f.amount1, p)
    g.hashes.push(e.hash)
    g.review ||= e.review
    byBlock.set(k, g)
  }
  for (const g of byBlock.values()) if (g.review || Math.abs(g.net) > Math.max(25, 0.02 * g.gross)) flagged.push({ block: g.block, chain: g.chain, net: g.net, hashes: g.hashes })

  flows.sort((a, b) => a.block - b.block)
  writeJson(PAIR_CACHE, pairSaved)
  walletData[w.key] = { L, ev, flows, rewards, fees, gas, aeroOut, lpEvents, nftFlows, flagged, warnings: L.warnings.filter((x) => x.block > openingBlock && x.block <= head) }
}

// Cumulative figures for some wallets at block b. In a multi-wallet scope, transfers between
// those wallets are left out: they are neither money in nor a change of what is held. That is a move
// whose other end is a wallet of the scope (booked 'between' by an added address's books and by the
// configured wallets' among themselves; booked a plain transfer in the configured wallets' books when the
// other end is an added address), and, as always, anything corrected to 'between' by hand whose other end
// is not a tracked wallet (as the books that booked it knew them: the configured wallets' books know only
// the configured wallets). A transfer corrected to 'transfer' by hand stays, and so does a move to a
// tracked wallet outside the scope: money leaving it.
const addressOf = Object.fromEntries(WALLETS.map((w) => [w.key, w.address]))
const baseKeySet = new Set(BASE_WALLETS.map((w) => w.key))
const trackedBy = (k) => new Set((baseKeySet.has(k) ? WALLETS.filter((w) => !w.extra) : WALLETS).map((w) => w.address))
function cumulative(keys, b) {
  const members = new Set(keys.map((k) => addressOf[k]))
  const tracked = Object.fromEntries(keys.map((k) => [k, trackedBy(k)]))
  const within = (k, x, kind) => keys.length > 1 && (kind === 'between' ? members.has(x.cp) || !tracked[k].has(x.cp) : kind === 'transfer' && !x.forced && members.has(x.cp))
  const upTo = (xs) => xs.filter((x) => x.block <= b)
  const flows = keys.flatMap((k) => upTo(walletData[k].flows).filter((f) => !within(k, f, f.kind)))
  const invested = sum(flows, (f) => f.usd)
  // "Just held it" (lib/hodl.mjs): what came in stays in its own coin; what went out comes out of it.
  // Within the same block inflows come first so simultaneous inflows and outflows net cleanly.
  const ordered = [...flows].sort((x, y) => x.block - y.block || (y.usd > 0) - (x.usd > 0)).map((f) => ({ ...f, prices: prices[f.block] }))
  const hodl = hodlHeld(ordered, hodlKey, valueOf)
  const ethHodl = hodlEth(ordered)
  const claimed = keys.flatMap((k) => upTo(walletData[k].rewards)).reduce((a, r) => a + r.amount, 0n)
  const feeTok = {}
  for (const f of keys.flatMap((k) => upTo(walletData[k].fees))) {
    feeTok[f.token0] = (feeTok[f.token0] ?? 0n) + f.amount0
    feeTok[f.token1] = (feeTok[f.token1] ?? 0n) + f.amount1
  }
  const gasAll = keys.flatMap((k) => upTo(walletData[k].gas))
  const gasWei = gasAll.filter((g) => g.token !== 'usd').reduce((a, g) => a + g.wei, 0n)
  const gasUsdWei = gasAll.filter((g) => g.token === 'usd').reduce((a, g) => a + g.wei, 0n) // dollars, 18 decimals
  // AERO that left (sold, sent) and AERO brought in from outside, for the AERO price step.
  const aeroOutUsd = sum(keys.flatMap((k) => upTo(walletData[k].aeroOut).filter((x) => !within(k, x, x.cls))), (x) => x.usd)
  const aeroInUnits = flows.filter((f) => isAero(f.asset) && big(f.amount) > 0n).reduce((a, f) => a + big(f.amount), 0n)
  return { invested, hodl, ethHodl, claimed, feeTok, gasWei, gasUsdWei, aeroOutUsd, aeroInUnits }
}

function scopeAt(keys, b) {
  const p = prices[b]
  const vs = keys.map((k) => valueSnapshot(snaps[k][b], p, k))
  const c = cumulative(keys, b)
  const feeAccrued = { ...c.feeTok }
  for (const v of vs) for (const [t, a] of Object.entries(v.feeTok)) feeAccrued[t] = (feeAccrued[t] ?? 0n) + a
  const hodl = sum([...c.hodl], ([k, a]) => valueOf(k, a, p))
  const ethHodlUsd = c.ethHodl * p.eth
  const pendingAero = sum(vs, (v) => v.pendingAero)
  const aeroHeld = units(keys.reduce((a, k) => a + [...Object.entries(snaps[k][b].balances), ...(snaps[k][b].escrow ?? [])].reduce((x, [t, raw]) => x + (isAero(t) ? raw : 0n), 0n), 0n), 18)
  return {
    b, p, c, feeAccrued, hodl, ethHodlUsd, pendingAero, aeroHeld,
    value: sum(vs, (v) => v.total), lp: sum(vs, (v) => v.lp), wallet: sum(vs, (v) => v.wallet), pending: sum(vs, (v) => v.pending), feesNow: sum(vs, (v) => v.fees),
    owedUsd: sum(vs, (v) => v.owedUsd), lpEth: sum(vs, (v) => v.lpEth), range: vs.map((v) => v.range),
    aeroAccrued: units(c.claimed, 18) + pendingAero,
  }
}

// Another chain's holdings at its start, valued then (lib/config.mjs CHAINS): on the day the chain
// starts they join the day's starting figures, as if held from the start of the day, so they count as
// neither the day's interest nor its LP result.
function chainStarts(key, a, b) {
  return Object.values(ext).filter((x) => startBase[x.chain.key] > a && startBase[x.chain.key] <= b && startBase[x.chain.key] <= head).map((x) => {
    const s0 = x.snaps[key][x.chain.scanFromBlock], sb = startBase[x.chain.key]
    return { block: sb, v: valueSnapshot({ ...s0, positions: s0.positions.map((p) => ({ ...p, chain: x.chain.key, chainBlock: s0.block })) }, prices[sb], key) }
  })
}

// Time-weighted LP value over (startB, endB]: liquidity added or removed during the day only counts
// for the part of the day it was in the pool.
function lpTimeWeighted(key, startB, endB) {
  let lp = valueSnapshot(snaps[key][startB], prices[startB], key).lp
  const changes = [
    ...chainStarts(key, startB, endB).map((o) => ({ block: o.block, d: o.v.lp })),
    ...walletData[key].lpEvents.filter((x) => x.block > startB && x.block <= endB).map((x) => ({ block: x.block, d: x.type === 'increase' ? x.usd : -x.usd })),
    ...walletData[key].nftFlows.filter((x) => x.block > startB && x.block <= endB).map((x) => ({ block: x.block, d: x.dir === 'in' ? x.usd : -x.usd })),
  ].sort((a, b) => a.block - b.block)
  // Weighted by time, not by block count: blocks stop being evenly spaced at the Denim hard fork.
  let cursor = startB, area = 0
  for (const c of changes) { area += lp * (tsOfBlock(c.block) - tsOfBlock(cursor)); lp = Math.max(0, lp + c.d); cursor = c.block }
  area += lp * (tsOfBlock(endB) - tsOfBlock(cursor))
  const span = tsOfBlock(endB) - tsOfBlock(startB)
  return span > 0 ? area / span : lp
}

// Money moved into (+) or out of (-) a wallet's LP bundle (positions, their uncollected fees and
// unclaimed AERO) during (a, b], at the prices of each event: liquidity added or removed, fees
// collected, rewards claimed, positions received or sent.
function lpNetFlow(key, a, b) {
  const D = walletData[key], inR = (x) => x.block > a && x.block <= b
  let net = 0
  for (const x of D.lpEvents.filter(inR)) net += x.type === 'increase' ? x.usd : -x.usd
  for (const f of D.fees.filter(inR)) net -= valueOf(f.token0, f.amount0, prices[f.block]) + valueOf(f.token1, f.amount1, prices[f.block])
  for (const r of D.rewards.filter(inR)) net -= pricedUsd(units(r.amount, 18), prices[r.block].aero)
  for (const m of D.nftFlows.filter(inR)) net += m.dir === 'in' ? m.usd : -m.usd
  return net
}

// What a position took when it was opened (lib/curve.mjs openingDeposit; orderOf reads an order from it): its
// mint as the wallet's own books have it (born), found among the deposits of the wallets those books count
// (the configured ones, or all of them for an address added on the page), so a position opened by one and
// moved to another keeps its opening; none for one opened before the records begin or received from outside.
const bookPositions = (key) => [...ledger[key].positions, ...Object.values(extLedger).flatMap((X) => X[key]?.positions ?? [])]
const peerIncreases = new Map()
const increasesFor = (key) => {
  const extra = WALLETS.find((w) => w.key === key)?.extra ? 'all' : 'base'
  if (!peerIncreases.has(extra)) peerIncreases.set(extra, (extra === 'all' ? WALLETS : BASE_READY).flatMap((w) => walletData[w.key].lpEvents.filter((y) => y.type === 'increase')))
  return peerIncreases.get(extra)
}
const openingOf = (key, x) => openingDeposit(x, bookPositions(key), increasesFor(key))

// Value of some wallets' current holdings as a function of the ETH price, with AERO and every
// other token held at today's price. Concentrated positions follow their real curve: as ETH falls
// they turn into ETH, below the range entirely. Used for the ETH cost and break-even prices.
function ethCurve(keys) {
  let fixedUsd = 0, ethUnits = 0, btcFixedUnits = 0, btcFixedUsd = 0
  const curves = []
  for (const k of keys) {
    const s = snaps[k][head]
    for (const [asset, raw] of Object.entries(s.balances)) {
      if (hodlKey(asset) === 'ETH') ethUnits += units(raw, 18)
      else {
        const u = valueOf(asset, raw, pNowCurve)
        fixedUsd += u
        if (isBtc(asset)) { btcFixedUnits += units(raw, decOf(asset)); btcFixedUsd += u }
      }
    }
    for (const [asset, raw] of s.escrow ?? []) {
      if (hodlKey(asset) === 'ETH') ethUnits += units(raw, 18)
      else {
        const u = valueOf(asset, raw, pNowCurve)
        fixedUsd += u
        if (isBtc(asset)) { btcFixedUnits += units(raw, decOf(asset)); btcFixedUsd += u }
      }
    }
    fixedUsd += pricedUsd(units(s.positions.reduce((a, x) => a + x.pending, 0n) + s.deferred, 18), pNowCurve.aero)
    for (const x of s.positions) {
      // A WETH/USDC or WETH/cbBTC position in dollar terms, either token order (lib/curve.mjs); collect()
      // also pays owed principal and fees (extraEth, extraUsd).
      const c = curveOf(x)
      if (c) {
        // Only live positions follow a curve and set the lowest bound: one whose liquidity was all
        // removed but not burned holds nothing, and must not keep the scope looking "in a range".
        if (x.liquidity > 0n) curves.push({ ...c, key: k, address: x.pool, chain: x.chain ?? 'base', order: orderOf(openingOf(k, x), c) })
        ethUnits += c.extraEth; fixedUsd += c.extraUsd
        if (c.quote && isBtcQuote(c.quote.symbol) && c.quote.usd > 0) {
          btcFixedUnits += c.extraUsd / c.quote.usd
          btcFixedUsd += c.extraUsd
        }
      } else {
        fixedUsd += valueOf(x.token0, x.amount0 + x.fees0, pNowCurve) + valueOf(x.token1, x.amount1 + x.fees1, pNowCurve)
        for (const [tok, raw] of [[x.token0, x.amount0 + x.fees0], [x.token1, x.amount1 + x.fees1]]) {
          if (isBtc(tok)) { btcFixedUnits += units(raw, decOf(tok)); btcFixedUsd += valueOf(tok, raw, pNowCurve) }
        }
      }
    }
  }
  const amounts = amountsAtUsd
  const value = (P) => fixedUsd + ethUnits * P + curves.reduce((a, c) => { const [e, u] = amounts(c, P); return a + e * P + u }, 0)
  const ethAt = (P) => ethUnits + curves.reduce((a, c) => a + amounts(c, P)[0], 0)
  // ETH price at which the holdings are worth `target`; 0 when any ETH price already gets there (as the
  // withdraw-and-hold prices), null when no ETH price does.
  const solve = (target) => {
    let lo = 1, hi = 1e7
    if (value(lo) >= target) return 0
    if (value(hi) < target) return null
    for (let i = 0; i < 200; i++) { const mid = Math.sqrt(lo * hi); if (value(mid) < target) lo = mid; else hi = mid }
    return hi
  }
  return { value, ethAt, solve, amounts, ethUnits, fixedUsd, btcFixedUnits, btcFixedUsd, curves, lowest: curves.length ? Math.min(...curves.map((c) => c.low)) : null }
}

// ---------- datasets ----------
// Every wallet; 'total' = the configured wallets (AERO_CONFIG) only, so the combined view their owners
// open never changes when an address is added; and one combined scope per group asked for on the page
// (lib/requests.mjs), published as that group's own 'total' (scripts/build-site.mjs). A group whose
// wallets are not all caught up waits.
const GROUP_SCOPES = GROUPS.filter((g) => g.members.every((k) => WALLETS.some((w) => w.key === k)))
  .map((g) => ({ key: g.key, label: '合计', wallets: WALLETS.filter((w) => g.members.includes(w.key)).map((w) => w.key), group: true }))
const SCOPES = [...WALLETS.map((w) => ({ key: w.key, label: w.label, wallets: [w.key], ...(w.extra ? { added: true } : {}) })), ...(BASE_KEYS.length ? [{ key: 'total', label: '合计', wallets: BASE_KEYS }] : []), ...GROUP_SCOPES]
const firstFlowDay = Object.fromEntries(WALLETS.map((w) => {
  const f = walletData[w.key].flows.find((x) => x.kind !== 'opening')
  return [w.key, f ? cstDay(f.ts) : null]
}))

// The day's interest as a yearly rate on the money in the pool that day (time-weighted), and the AERO
// each $1,000 in the pool earned per day; a day still under way is scaled to a whole one. Null while
// there was too little in the pool for a rate to mean anything.
const yearly = (usd, tw, days) => (tw >= 50 && days > 0 ? r6((usd / tw) * (365 / days)) : null)
const per1k = (aero, tw, days) => (tw >= 50 && days > 0 ? r6(((aero / tw) * 1000) / days) : null)

// Daily rows per wallet, rounded; the combined rows add up the rounded wallet rows so every view agrees.
const walletRows = {}
for (const w of WALLETS) {
  walletRows[w.key] = []
  let prev = scopeAt([w.key], openingBlock), cum = 0, prevPnl = null
  for (const d of days) {
    const b = dayBlock(d)
    const cur = scopeAt([w.key], b)
    for (const { v } of chainStarts(w.key, prev.b, b)) {
      const feeAccrued = { ...prev.feeAccrued }
      for (const [t, a] of Object.entries(v.feeTok)) feeAccrued[t] = (feeAccrued[t] ?? 0n) + a
      prev = { ...prev, feeAccrued, aeroAccrued: prev.aeroAccrued + v.pendingAero, lp: prev.lp + v.lp, owedUsd: prev.owedUsd + v.owedUsd, feesNow: prev.feesNow + v.fees, pending: prev.pending + v.pending, value: prev.value + v.total }
    }
    // A wallet's rows start once it holds real money (more than dust) or money arrives.
    const started = prev.value > 10 || (firstFlowDay[w.key] && firstFlowDay[w.key] <= d)
    const earnAero = cur.aeroAccrued - prev.aeroAccrued
    let feeUsd = 0
    for (const t of new Set([...Object.keys(cur.feeAccrued), ...Object.keys(prev.feeAccrued)])) feeUsd += valueOf(t, (cur.feeAccrued[t] ?? 0n) - (prev.feeAccrued[t] ?? 0n), cur.p)
    const earnAeroUsd = pricedUsd(earnAero, cur.p.aero)
    cum += earnAeroUsd + feeUsd
    if (started) {
      const value = r2(cur.value), invested = r2(cur.c.invested), hodl = r2(cur.hodl), allEth = r2(cur.ethHodlUsd)
      const pnl = r2(value - invested), earn = r2(r2(earnAeroUsd) + r2(feeUsd))
      const tw = lpTimeWeighted(w.key, prev.b, b), days = (tsOfBlock(b) - tsOfBlock(prev.b)) / 86400
      prevPnl ??= 0 // the first reported day carries everything before it, so the days add up to the total
      // The day's result: change in cumulative P&L, and the LP bundle's own result (its value change
      // after taking out what was added or removed); both include the day's interest.
      const pnlDay = r2(pnl - prevPnl)
      // Principal removed but not yet collected counts as gone from the pool, as lpNetFlow books it.
      const bundle = (x) => x.lp - x.owedUsd + x.feesNow + x.pending
      const lpDay = r2(bundle(cur) - bundle(prev) - lpNetFlow(w.key, prev.b, b))
      prevPnl = pnl
      walletRows[w.key].push({
        day: d, scope: w.key, scope_label: w.label, partial: d === today,
        earn_aero: r6(earnAero), earn_aero_usd: r2(earnAeroUsd), earn_fee_usd: r2(feeUsd), earn_usd: r2(r2(earnAeroUsd) + r2(feeUsd)), earn_cum_usd: r2(cum),
        value_usd: value, invested_usd: invested, pnl_usd: r2(value - invested), hodl_usd: hodl, vs_hodl_usd: r2(value - hodl),
        all_eth_usd: allEth, vs_eth_usd: r2(value - allEth),
        lp_usd: r2(cur.lp), lp_tw_usd: r2(tw), span_days: r6(days), apr_day: yearly(earn, tw, days), aero_per_1k: per1k(earnAero, tw, days),
        // How much of the day the money was in the pool: low on a day it went in or came out, when the
        // rate rests on a few hours.
        pool_share: Math.max(prev.lp, cur.lp) > 0 ? r6(Math.min(1, tw / Math.max(prev.lp, cur.lp))) : null,
        wallet_usd: r2(cur.wallet),
        pnl_day_usd: pnlDay, price_day_usd: r2(pnlDay - earn), lp_pnl_day_usd: lpDay, lp_price_day_usd: r2(lpDay - earn), idle_day_usd: r2(pnlDay - lpDay),
        range_status: cur.range[0], lp_eth: r6(cur.lpEth),
        eth_usd: r2(cur.p.eth), aero_usd: cur.p.aero == null ? null : r6(cur.p.aero), block: b,
      })
    }
    prev = cur
  }
}
const daily = WALLETS.flatMap((w) => walletRows[w.key])
const MONEY = ['earn_aero_usd', 'earn_fee_usd', 'earn_usd', 'earn_cum_usd', 'value_usd', 'invested_usd', 'hodl_usd', 'lp_usd', 'lp_tw_usd', 'wallet_usd', 'pnl_day_usd', 'price_day_usd', 'lp_pnl_day_usd', 'lp_price_day_usd', 'idle_day_usd']
const combineRange = (xs) => { const live = xs.filter((x) => x !== 'none'); return !live.length ? 'none' : live.every((x) => x === 'in') ? 'in' : live.every((x) => x === 'out') ? 'out' : 'part' }
for (const sc of SCOPES.filter((x) => x.key === 'total' || x.group)) {
  let prevTotalLp = 0 // the combined LP value at the previous day's close, for pool_share
  for (const d of days) {
    const rows = sc.wallets.map((k) => walletRows[k].find((r) => r.day === d)).filter(Boolean)
    if (!rows.length) continue
    const t = { day: d, scope: sc.key, scope_label: sc.label, partial: d === today, earn_aero: r6(sum(rows, (r) => r.earn_aero)) }
    for (const f of MONEY) t[f] = r2(sum(rows, (r) => r[f]))
    // Holding transfers between the wallets is not a change of what they hold together.
    const atDay = scopeAt(sc.wallets, rows[0].block)
    t.hodl_usd = r2(atDay.hodl)
    t.all_eth_usd = r2(atDay.ethHodlUsd)
    t.pnl_usd = r2(t.value_usd - t.invested_usd)
    t.vs_hodl_usd = r2(t.value_usd - t.hodl_usd)
    t.vs_eth_usd = r2(t.value_usd - t.all_eth_usd)
    t.eth_usd = rows[0].eth_usd; t.aero_usd = rows[0].aero_usd; t.block = rows[0].block
    t.range_status = combineRange(rows.map((r) => r.range_status)); t.lp_eth = r6(sum(rows, (r) => r.lp_eth))
    t.span_days = rows[0].span_days; t.apr_day = yearly(t.earn_usd, t.lp_tw_usd, t.span_days); t.aero_per_1k = per1k(t.earn_aero, t.lp_tw_usd, t.span_days)
    t.pool_share = Math.max(prevTotalLp, t.lp_usd) > 0 ? r6(Math.min(1, t.lp_tw_usd / Math.max(prevTotalLp, t.lp_usd))) : null
    prevTotalLp = t.lp_usd
    daily.push(t)
  }
}

// The ETH prices the owners decide sales by. Two cases:
//  - after a fall below every range, liquidity withdrawn and the ETH held (their plan): a fixed amount
//    of ETH plus everything else, so price = (target - everything else) / ETH;
//  - liquidity left in the pool: the holdings follow the positions' curve back up, so the price is
//    solved on that curve (as ETH recovers, the pool sells ETH again).
// Targets: money put in plus the interest earned (cost price), or just the money put in (break-even).
// With no position left (already withdrawn) the first case is simply the wallet as it is.
// The same prices for withdrawing now, at today's ETH price, and the curve itself so the page can
// work them out for any withdrawal price.
function ethPrices(keys, invested, interest, value) {
  const c = ethCurve(keys)
  const now = pNow.eth
  // At the reference price, except a position against another coin at its own pool's: the coin's feed can lag.
  const curveNow = c.fixedUsd + c.ethUnits * now + sum(c.curves, (x) => { const [e, u] = c.amounts(x, x.quote ? x.pool : now); return e * now + u })
  // A view with an address added on the page says no amount: the public log says nothing of what those hold.
  // Nor of what the configured wallets hold: there (lib/public.mjs) only that the check is off.
  if (Math.abs(curveNow - value) > 1) log(!keys.every((k) => BASE_KEYS.includes(k)) ? 'ETH curve check off in a view with an address added on the page' : PUBLIC_LOG ? 'ETH curve check off' : `ETH curve check off by ${(curveNow - value).toFixed(2)} USD`)
  const p0 = c.lowest != null ? Math.min(c.lowest * 0.999, now) : now
  const eth = c.ethAt(p0), rest = c.value(p0) - eth * p0
  // 0: what is held besides ETH already covers it; null: too little ETH for a price to mean anything.
  const price = (target) => (target <= rest ? 0 : eth < 0.05 ? null : r2((target - rest) / eth))
  const gap = (x) => (x == null ? null : r6(x / now - 1))
  const cost = price(invested + interest), even = price(invested)
  const holdCost = c.lowest != null ? c.solve(invested + interest) : null, holdEven = c.lowest != null ? c.solve(invested) : null
  // Each live position's side, from its own pool: the page draws the ranges and the withdrawal from
  // the pool prices, so the state must agree with them rather than with the reference price.
  const sides = c.curves.map((x) => (x.inRange ? 'in' : x.pool < (x.low + x.high) / 2 ? 'below' : 'above'))
  const ethHeld = (s) => [...Object.entries(s.balances), ...(s.escrow ?? [])].reduce((a, [t, raw]) => a + (hodlKey(t) === 'ETH' ? units(raw, 18) : 0), 0)
  const wallEth = keys.reduce((a, k) => a + ethHeld(snaps[k][head]), 0)
  // The rest of what the wallets hold themselves (outside any position, unclaimed reward or fee), at the prices the curve uses.
  const restHeld = (s) => [...Object.entries(s.balances), ...(s.escrow ?? [])].reduce((a, [t, raw]) => a + (hodlKey(t) === 'ETH' ? 0 : valueOf(t, raw, pNowCurve)), 0)
  const btcHeld = (s) => [...Object.entries(s.balances), ...(s.escrow ?? [])].reduce((a, [t, raw]) => a + (isBtc(t) ? units(raw, decOf(t)) : 0), 0)
  const btcUsdHeld = (s) => [...Object.entries(s.balances), ...(s.escrow ?? [])].reduce((a, [t, raw]) => a + (isBtc(t) ? valueOf(t, raw, pNowCurve) : 0), 0)
  const wallBtc = keys.reduce((a, k) => a + btcHeld(snaps[k][head]), 0)
  const wallBtcUsd = keys.reduce((a, k) => a + btcUsdHeld(snaps[k][head]), 0)
  const highest = Math.max(...c.curves.map((x) => x.high), -Infinity)
  // Withdrawing now pays each position out at its own pool's price, which can differ a little from
  // the reference price the rest is valued at.
  const [ethNow, restNow] = c.curves.reduce(([e, u], x) => { const [a, b] = c.amounts(x, x.pool); return [e + a, u + b] }, [c.ethUnits, c.fixedUsd])
  const lpBtcNow = c.curves.reduce((a, x) => {
    if (!(x.quote && isBtcQuote(x.quote.symbol) && x.quote.usd > 0)) return a
    const [, u] = c.amounts(x, x.pool)
    return a + u / x.quote.usd
  }, 0)
  const btcUnitsNow = c.btcFixedUnits + lpBtcNow
  const priceNow = (target) => (target <= restNow ? 0 : ethNow < 0.05 ? null : r2((target - restNow) / ethNow))
  const label = (k) => WALLETS.find((w) => w.key === k)?.label ?? k
  return {
    // 'gap': every position is out of its own range, some below and some above.
    range_state: !sides.length ? 'none' : sides.every((x) => x === 'in') ? 'in' : sides.some((x) => x === 'in') ? 'part' : sides.every((x) => x === 'below') ? 'below' : sides.every((x) => x === 'above') ? 'above' : 'gap',
    cost_eth_price: cost, cost_gap_pct: gap(cost || null),
    breakeven_eth_price: even, breakeven_gap_pct: gap(even || null),
    hold_cost_eth_price: holdCost == null ? null : r2(holdCost), hold_cost_gap_pct: gap(holdCost || null),
    hold_breakeven_eth_price: holdEven == null ? null : r2(holdEven), hold_breakeven_gap_pct: gap(holdEven || null),
    eth_units_now: r6(ethNow), eth_units_below: r6(eth), eth_units_wallet: r6(wallEth), wallet_rest_usd: r2(keys.reduce((a, k) => a + restHeld(snaps[k][head]), 0)), eth_units_positions_below: r6(Math.max(0, eth - wallEth)),
    btc_units_now: r6(btcUnitsNow), btc_units_wallet: r6(wallBtc), wallet_btc_usd: r2(wallBtcUsd),
    range_low_min: c.lowest == null ? null : r2(c.lowest), range_high_max: Number.isFinite(highest) ? r2(highest) : null,
    rest_usd: r2(rest),
    now_cost_eth_price: priceNow(invested + interest), now_breakeven_eth_price: priceNow(invested), rest_now_usd: r2(restNow),
    curve: {
      eth: c.ethUnits, usd: c.fixedUsd, btc: r6(c.btcFixedUnits), btc_usd: r2(c.btcFixedUsd),
      // chain: which chain's RPCs the page reads the pool from; invert: its slot0 price is dollars per ETH
      // inverted (USDC is token0 there). Against another coin, low, high and pool are dollars per ETH at the
      // coin's price now: scale turns the pool's raw price into them, quote gives the bounds in the coin.
      // order: a WETH/USDC range opened outside the price as an order to buy or sell ETH (lib/curve.mjs orderOf).
      positions: [...c.curves].sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key) || Boolean(a.quote) - Boolean(b.quote) || a.low - b.low).map((x) => ({ wallet: label(x.key), low: r2(x.low), high: r2(x.high), pool: r6(x.pool), in_range: x.inRange, pool_address: x.address, tick_lower: x.tickLower, tick_upper: x.tickUpper, L: x.L, sa: x.sa, sb: x.sb, chain: x.chain, invert: x.invert,
        ...(x.order ? { order: x.order } : {}),
        ...(x.quote ? { scale: x.scale, quote: { symbol: x.quote.symbol, ...(x.quote.base ? { base: x.quote.base, base_eth: r6(x.quote.base_eth) } : {}), usd: x.quote.usd, low: sig8(x.quote.low), high: sig8(x.quote.high) } } : {}) })),
    },
  }
}

// Tokens with no price source (lib/config.mjs TOKENS) that are valued at $0 somewhere in a wallet's
// figures, so the page says they are incomplete instead of showing them as whole: tokens in any
// position the wallet held at a day's close, added or removed liquidity, fees, or positions that moved
// in or out; and tokens the ledger saw the wallet receive (lib/ledger.mjs), which stay listed after
// they are gone, since the days they were held were valued without them.
const unpricedOf = (keys) => {
  const out = new Map() // address -> chain
  for (const k of keys) {
    const D = walletData[k]
    const seen = [...Object.values(snaps[k]).flatMap((s) => s.positions), ...D.lpEvents, ...D.fees, ...D.nftFlows].flatMap((x) => [{ chain: x.chain ?? 'base', address: x.token0 }, { chain: x.chain ?? 'base', address: x.token1 }])
    for (const t of [...seen, ...(ledger[k].unpriced ?? [])]) if (t.address && t.address !== 'ETH' && !chainOf(t.chain).tokens[t.address]) out.set(t.address, t.chain)
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b)).map(([address, chain]) => ({ address, chain }))
}
// What the rules could not settle, newest first, for the page to list and the phone to report: a
// one-way transfer with an unknown contract (booked as money in or out), a block whose moves inside
// the strategy do not add up, and the ledger's warnings. Fixed by hand in config/overrides.json.
const toCheck = (keys) => {
  const out = []
  for (const k of keys) {
    const D = walletData[k], wallet = WALLETS.find((w) => w.key === k)?.label ?? k
    for (const f of D.flagged) {
      const legs = D.ev.filter((e) => f.hashes.includes(e.hash)).flatMap((e) => e.legs.filter((g) => g.review).map((g) => ({ e, g })))
      for (const { e, g } of legs) {
        const into = g.amount > 0n
        const amount = `${r6(Math.abs(units(g.amount, decOf(g.asset))))} ${symOf(g.asset)}`
        out.push({ block: e.block, chain: e.chain, time_cst: cstTime(e.ts), wallet, tx: e.hash, usd: r2(valueOf(g.asset, g.amount, prices[e.block])),
          text: g.fromOrder
            ? (into ? `${amount} 从 ${short(g.cp)} 退回了挂单，暂按资金转入计` : `挂单把 ${amount} 付给了 ${short(g.cp)}，暂按资金转出计`)
            : `${into ? '收到' : '转出'} ${amount}，对方是不认识的合约 ${short(g.cp)}，暂按资金${into ? '转入' : '转出'}计` })
      }
      if (!legs.length) out.push({ block: f.block, chain: f.chain, time_cst: cstTime(tsOfBlock(f.block)), wallet, tx: f.hashes[0], usd: null, text: `这个区块里策略内部的进出对不上，差 $${Math.abs(f.net).toFixed(2)}` })
    }
    // Tokens without a price have their own notice and alert (summary.unpriced).
    for (const x of D.warnings.filter((y) => y.kind !== 'unpriced')) out.push({ block: x.block, chain: x.chain ?? 'base', time_cst: cstTime(tsOfBlock(x.block)), wallet, tx: x.hash, usd: null, text: x.text })
  }
  // Another chain's items say which chain (the page links them to its explorer, the alert names it).
  for (const x of out) if (x.chain && x.chain !== 'base') x.text = `（${chainOf(x.chain).label}）${x.text}`
  return out.sort((a, b) => b.block - a.block)
}

const unpricedSymbols = {}, unpricedHeld = new Set() // `${walletKey}:${chain}:${address}`
for (const t of unpricedOf(WALLETS.map((w) => w.key))) {
  const c = chainOf(t.chain)
  unpricedSymbols[t.address] = await clientOf(c).readContract({ address: t.address, abi: erc20Abi, functionName: 'symbol', blockNumber: BigInt(c.key === 'base' ? head : ext[c.key].through) }).catch(() => null)
}
for (const w of WALLETS) {
  const pos = snaps[w.key][head].positions
  for (const t of unpricedOf([w.key])) {
    const inPos = pos.some((x) => (x.chain ?? 'base') === t.chain && ((x.token0 === t.address && (x.liquidity > 0n || x.fees0 > 0n)) || (x.token1 === t.address && (x.liquidity > 0n || x.fees1 > 0n))))
    if (inPos) { unpricedHeld.add(`${w.key}:${t.chain}:${t.address}`); continue }
    const c = chainOf(t.chain), bn = BigInt(c.key === 'base' ? head : ext[c.key].through)
    const bal = await clientOf(c).readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [w.address], blockNumber: bn }).catch(() => null)
    // Conservative: if the balance read fails, treat the token as still held.
    if (bal == null || bal > 0n) unpricedHeld.add(`${w.key}:${t.chain}:${t.address}`)
  }
}

// The pools compared for some wallets: what a position as wide as theirs, holding all their money,
// earned in each, staked or not (lib/pools.mjs). Their width is that of their largest live position
// (Aero's ±3.5% when they have none); what of their money is already in a pool is not added to it
// again, and the pool is marked, staked if any of it is staked there. A pool read more than a day ago
// is not picked as the best, nor staking in one whose gauge has paid nothing for 3 hours (stopped).
// The table also reads every pool at one fixed width, Aero's ±3.5% preset (`fixed`), so its numbers
// compare across days, pools and positions whatever is held (the width used to follow the largest live
// position, so the table's rates jumped whenever a position's width changed). The pick, the extra a
// day, the payback and the alert stay at the positions' own width, where the money really is.
const COMPARE_RATIO = 1.035 / 0.965, COMPARE_LABEL = '±3.5%'
// Dollars per unit of liquidity of a centred range scale with 1 - ratio^(-1/4) (lib/pools.mjs dollarsPerL).
const perLScale = (ratio) => 1 - ratio ** -0.25
const DEFAULT_RATIO = COMPARE_RATIO
// The moment the pools' rates are read as of. A fresh pass samples nothing, so it reads the kept samples over
// the very windows the pass that took them did (that pass's Base head, kept with the gas price): what the
// page says of a pool (平常, 损耗线) is then what the phone was told that hour, and does not drift from one
// quick refresh to the next. How old the samples are is still counted from now.
const statsTs = () => (FRESH && poolCache?.gas?.base?.ts) || tsOfBlock(head)
const effOut = (x) => (x ? {
  staked_usd: x.staked_usd == null ? null : r2(x.staked_usd),
  fee_usd: x.fee_usd == null ? null : r2(x.fee_usd),
  denom_staked_usd: x.denom_staked_usd == null ? null : r2(x.denom_staked_usd),
  denom_fee_usd: x.denom_fee_usd == null ? null : r2(x.denom_fee_usd),
} : null)
const gas1mOut = (gas, ethUsd) => Object.fromEntries(
  Object.entries(gas ?? {})
    .filter(([, g]) => g?.wei != null && Number.isFinite(Number(g.wei)))
    .map(([c, g]) => [c, r6(((1e6 * Number(g.wei)) / 1e18) * (g.token === 'usd' ? 1 : ethUsd))]),
)
function poolCompare(keys, myUsd) {
  if (!poolCache) return null
  // Only WETH/USDC pools are compared: money in a WETH/cbBTC position counts like money outside any pool.
  const live = keys.flatMap((k) => snaps[k][head].positions.filter((x) => x.liquidity > 0n).map((x) => ({ x, c: curveOf(x) }))).filter((p) => p.c && !p.c.quote)
    .map((p) => { const [e, u] = amountsAtUsd(p.c, p.c.pool); return { ...p, usd: e * p.c.pool + u } }).sort((a, b) => b.usd - a.usd)
  const ratio = live.length ? live[0].c.high / live[0].c.low : DEFAULT_RATIO
  const inPool = new Map()
  for (const { x, usd } of live) {
    const k = `${x.chain ?? 'base'}:${lc(x.pool)}`, was = inPool.get(k) ?? { staked: 0, all: 0 }
    inPool.set(k, { staked: was.staked + (x.staked ? usd : 0), all: was.all + usd })
  }
  const nowTs = tsOfBlock(head), asOf = statsTs()
  const rate = (x) => (x == null || !Number.isFinite(x) ? null : r6(x))
  // What ETH's swings cost a range of the table's width kept centred (lib/pools.mjs rangeLoss): the bar a
  // rate in the table has to clear before the direction of the price is even counted. The median over the
  // pools of their 7-day volatility: all of them read the same reference price, so any would do. Worked out
  // as at earlier hours too, for how long each pool's 平常 has been on its side of it (lineRun).
  const volAt = new Map()
  const volOf = (t) => {
    if (!volAt.has(t)) {
      const vols = Object.values(poolCache.pools).map((e) => ethVol(e, { days: 7, nowTs: t })).filter((v) => v != null)
      volAt.set(t, vols.length ? vols.sort((a, b) => a - b)[vols.length >> 1] : null)
    }
    return volAt.get(t)
  }
  const lineAt = (t) => rangeLoss(volOf(t), COMPARE_RATIO)
  const spreadLineAt = (t) => { const l = lineAt(t); return l == null ? null : l + REENTER.spread }
  // Since when (ms, for the page and alerts) and on which side: against the loss line itself (`run`), and
  // against the loss line plus REENTER.spread (`spread_run`, for re-entering from ETH after 3 full days).
  const run = (days, mode) => { const x = lineRun(days, mode, lineAt, asOf); return x && { side: x.side, since: x.since * 1000, at_least: x.atLeast } }
  const spreadRun = (days, mode) => { const x = lineRun(days, mode, spreadLineAt, asOf); return x && { side: x.side, since: x.since * 1000, at_least: x.atLeast } }
  const pools = Object.entries(poolCache.pools).map(([k, e]) => {
    const mine = inPool.get(k)
    const opts = { myUsd: Math.max(0, myUsd), inStakedUsd: mine?.staked ?? 0, inPoolUsd: mine?.all ?? 0, nowTs: asOf }
    const st = poolStats(e, { ratio, ...opts })
    // At the fixed width the money already in the pool is liquidity at its own width: in dollars of a
    // ±3.5% range it is worth less (a wide position holds less liquidity per dollar), so less of it is netted off.
    const f = perLScale(COMPARE_RATIO) / perLScale(ratio)
    const fx = Math.abs(ratio - COMPARE_RATIO) < 1e-9 ? st : poolStats(e, { ratio: COMPARE_RATIO, ...opts, inStakedUsd: opts.inStakedUsd * f, inPoolUsd: opts.inPoolUsd * f })
    const ch = CHAINS[e.chain] ?? COMPARE_CHAINS[e.chain]
    const stopped = st.quietHours >= 3
    const ageH = st.last ? Math.max(0, Math.floor((nowTs - st.last.ts) / 3600)) : null
    const staked = (x) => ({ ...Object.fromEntries(Object.entries(x.staked).map(([f, v]) => [f, stopped ? null : rate(v)])), recent: stopped ? null : rate(x.recent.staked), now: stopped ? null : rate(x.now?.staked) })
    const fee = (x) => ({ ...Object.fromEntries(Object.entries(x.fee).map(([f, v]) => [f, rate(v)])), recent: rate(x.recent.fee), now: rate(x.now?.fee) })
    return {
      chain: e.chain, chain_label: ch?.label ?? e.chain, label: `CL${e.tickSpacing}`, pool_address: e.address, invert: !e.wethFirst, here: mine ? (mine.staked > 0 ? 'staked' : 'unstaked') : null,
      tvl_usd: r2(units(e.tvl.weth, 18) * pNow.eth + units(e.tvl.usdc, 6)), staked_share: rate(st.last?.stakedShare), missing_hours: e.missing ?? null,
      days: st.days, last_sample: st.last ? cstTime(st.last.ts) : null, age_h: ageH, stale: ageH == null || ageH > 3, stopped, in_range_72h: rate(stayShare(e, ratio, { nowTs: asOf })),
      staked: staked(st), fee: fee(st),
      fixed: { staked: staked(fx), fee: fee(fx), in_range_72h: rate(stayShare(e, COMPARE_RATIO, { nowTs: asOf })),
        eff: effOut(fx.eff),
        run: { staked: stopped ? null : run(fx.allDays, 'staked'), fee: run(fx.allDays, 'fee') },
        spread_run: { staked: stopped ? null : spreadRun(fx.allDays, 'staked'), fee: spreadRun(fx.allDays, 'fee') } },
      daily: st.daily.map((d) => ({ day: d.day, staked: rate(d.staked), fee: rate(d.fee) })),
      // A week with under a day of data (the week under way at its start, or before a pool's gauge paid) says nothing yet.
      weeks: st.weeks.filter((w) => w.hours >= 24).map((w) => ({ start: w.start, hours: w.hours, staked: rate(w.staked), fee: rate(w.fee), emitted_day: Math.round(w.emitted_day) })),
    }
  }).sort((a, b) => {
    // By the table's fixed-width numbers, judged as options are: the lower of the usual and the last 24 hours (lib/switch.mjs).
    const best = (p) => Math.max(...[p.fixed.staked, p.fixed.fee].map((x) => (x.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))))
    return best(b) - best(a)
  })
  // Every pool read over the whole window and this run (the first runs fill it over a few hours, and a
  // chain can fail for a while): until then the best option may be one whose rivals are not read, and
  // the switch alert waits.
  const complete = pools.every((p) => p.missing_hours === 0 && !p.stale)
  const vol = volOf(asOf)
  const cost_line = vol == null ? null : { days: 7, vol: r6(vol), rate: r6(rangeLoss(vol, COMPARE_RATIO)) }
  // The pick sees the pools in the order it always did (by its own width's numbers), so ties fall as before.
  const judged = (x) => (x.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))
  const byOwn = [...pools].sort((a, b) => Math.max(judged(b.staked), judged(b.fee)) - Math.max(judged(a.staked), judged(a.fee)))
  return { ratio: r6(ratio), width_pct: r6(Math.sqrt(ratio) - 1), default_width: !live.length, fixed_ratio: r6(COMPARE_RATIO), fixed_label: COMPARE_LABEL, cost_line, my_usd: r2(myUsd), gas_1m: gas1mOut(poolCache.gas, pNow.eth), complete, pools, switch: switchTo({
    pools: byOwn, myUsd, gas: poolCache.gas ?? {}, ethUsd: pNow.eth, tracked: (c) => c in CHAINS, chainLabel: (c) => (CHAINS[c] ?? COMPARE_CHAINS[c])?.label ?? c,
    positions: live.map(({ x, usd }) => ({ chain: x.chain ?? 'base', pool: lc(x.pool), staked: x.staked, usd })),
  }) }
}

// Cross-chain Aero V3 ETH/BTC (and cbETH/cbBTC) pool comparison at fixed ±5% width (loss line from 7d ETH/BTC vol)
// and at the wallets' actual BTC-quote LP width for switch recommendations (BTC_SWITCH.gap).
const BTC_COMPARE_RATIO = 1.05 / 0.95, BTC_COMPARE_LABEL = '±5%'
const btcStatsTs = () => (FRESH && btcPoolCache?.gas?.base?.ts) || statsTs()
function btcPoolCompare(keys, valueUsd) {
  if (!btcPoolCache) return null
  const live = keys.flatMap((k) => snaps[k][head].positions.filter((x) => x.liquidity > 0n).map((x) => {
    const c = curveOf(x)
    if (c?.quote && isBtcQuote(c.quote.symbol)) {
      const [e, u] = amountsAtUsd(c, c.pool)
      return { x, c, ratio: c.high / c.low, usd: e * c.pool + u }
    }
    const t0 = lc(x.token0), t1 = lc(x.token1)
    const isCbEthBtc = (t0 === CBETH && isBtcQuote(ALL_TOKENS[t1]?.symbol)) || (t1 === CBETH && isBtcQuote(ALL_TOKENS[t0]?.symbol))
    if (isCbEthBtc && x.sqrtP > 0n && x.tickUpper > x.tickLower) {
      const { amount0, amount1 } = amountsForLiquidity(x.sqrtP, x.tickLower, x.tickUpper, x.liquidity)
      const usd = valueOf(t0, amount0, pNow) + valueOf(t1, amount1, pNow)
      return { x, c: null, ratio: 1.0001 ** (x.tickUpper - x.tickLower), usd }
    }
    return null
  })).filter(Boolean).sort((a, b) => b.usd - a.usd)
  const btcHeldUsd = sum(live, (p) => p.usd)
  const myUsd = live.length ? btcHeldUsd : Math.max(0, valueUsd)
  const ratio = live.length ? live[0].ratio : BTC_COMPARE_RATIO
  const inPool = new Map()
  for (const { x, usd } of live) {
    const k = `${x.chain ?? 'base'}:${lc(x.pool)}`, was = inPool.get(k) ?? { staked: 0, all: 0 }
    inPool.set(k, { staked: was.staked + (x.staked ? usd : 0), all: was.all + usd })
  }
  const nowTs = tsOfBlock(head), asOf = btcStatsTs()
  const rate = (x) => (x == null || !Number.isFinite(x) ? null : r6(x))
  const volAt = new Map()
  const volOf = (t) => {
    if (!volAt.has(t)) {
      const all = Object.values(btcPoolCache.pools)
      const pref = all.filter((e) => !e.baseSymbol)
      const src = pref.length ? pref : all
      const vols = src.map((e) => ethBtcVol(e, { days: 7, nowTs: t })).filter((v) => v != null)
      volAt.set(t, vols.length ? vols.sort((a, b) => a - b)[vols.length >> 1] : null)
    }
    return volAt.get(t)
  }
  const lineAt = (t) => rangeLoss(volOf(t), BTC_COMPARE_RATIO)
  const spreadLineAt = (t) => { const l = lineAt(t); return l == null ? null : l + REENTER.spread }
  const run = (days, mode) => { const x = lineRun(days, mode, lineAt, asOf); return x && { side: x.side, since: x.since * 1000, at_least: x.atLeast } }
  const spreadRun = (days, mode) => { const x = lineRun(days, mode, spreadLineAt, asOf); return x && { side: x.side, since: x.since * 1000, at_least: x.atLeast } }
  const pools = Object.entries(btcPoolCache.pools).map(([k, e]) => {
    const mine = inPool.get(k)
    const opts = { myUsd: Math.max(0, myUsd), inStakedUsd: mine?.staked ?? 0, inPoolUsd: mine?.all ?? 0, nowTs: asOf }
    const st = poolStats(e, { ratio, ...opts })
    const f = perLScale(BTC_COMPARE_RATIO) / perLScale(ratio)
    const fx = Math.abs(ratio - BTC_COMPARE_RATIO) < 1e-9 ? st : poolStats(e, { ratio: BTC_COMPARE_RATIO, ...opts, inStakedUsd: opts.inStakedUsd * f, inPoolUsd: opts.inPoolUsd * f })
    const ch = CHAINS[e.chain] ?? COMPARE_CHAINS[e.chain]
    const stopped = st.quietHours >= 3
    const ageH = st.last ? Math.max(0, Math.floor((nowTs - st.last.ts) / 3600)) : null
    const staked = (x) => ({ ...Object.fromEntries(Object.entries(x.staked).map(([f, v]) => [f, stopped ? null : rate(v)])), recent: stopped ? null : rate(x.recent.staked), now: stopped ? null : rate(x.now?.staked) })
    const fee = (x) => ({ ...Object.fromEntries(Object.entries(x.fee).map(([f, v]) => [f, rate(v)])), recent: rate(x.recent.fee), now: rate(x.now?.fee) })
    // A comparison pool can hold a coin absent from the wallet. Leave its
    // TVL unavailable if a required quote is missing, without blocking the books.
    const baseUsd = e.baseSymbol === 'cbETH' ? pNow[CBETH_FEED] : pNow.eth
    const base = units(e.tvl.weth, 18), quote = units(e.tvl.quote, e.quoteDecimals ?? 8)
    const tvl = (base !== 0 && baseUsd == null) || (quote !== 0 && btcUsdNow == null)
      ? null : r2(pricedUsd(base, baseUsd) + pricedUsd(quote, btcUsdNow))
    const label = e.baseSymbol ? `${e.baseSymbol}/${e.quoteSymbol} CL${e.tickSpacing}` : `${e.quoteSymbol} CL${e.tickSpacing}`
    return {
      chain: e.chain, chain_label: ch?.label ?? e.chain, label, quote_symbol: e.quoteSymbol,
      ...(e.baseSymbol ? { base_symbol: e.baseSymbol } : {}),
      tick_spacing: e.tickSpacing,
      pool_address: e.address, invert: !e.wethFirst, here: mine ? (mine.staked > 0 ? 'staked' : 'unstaked') : null,
      tvl_usd: tvl, staked_share: rate(st.last?.stakedShare), missing_hours: e.missing ?? null,
      days: st.days, last_sample: st.last ? cstTime(st.last.ts) : null, age_h: ageH, stale: ageH == null || ageH > 3, stopped, in_range_72h: rate(stayShare(e, ratio, { nowTs: asOf })),
      staked: staked(st), fee: fee(st),
      fixed: { staked: staked(fx), fee: fee(fx), in_range_72h: rate(stayShare(e, BTC_COMPARE_RATIO, { nowTs: asOf })),
        eff: effOut(fx.eff),
        run: { staked: stopped ? null : run(fx.allDays, 'staked'), fee: run(fx.allDays, 'fee') },
        spread_run: { staked: stopped ? null : spreadRun(fx.allDays, 'staked'), fee: spreadRun(fx.allDays, 'fee') } },
      daily: st.daily.map((d) => ({ day: d.day, staked: rate(d.staked), fee: rate(d.fee) })),
      weeks: st.weeks.filter((w) => w.hours >= 24).map((w) => ({ start: w.start, hours: w.hours, staked: rate(w.staked), fee: rate(w.fee), emitted_day: Math.round(w.emitted_day) })),
    }
  }).sort((a, b) => {
    const best = (p) => Math.max(...[p.fixed.staked, p.fixed.fee].map((x) => (x.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))))
    return best(b) - best(a)
  })
  const complete = pools.length > 0 && pools.every((p) => p.missing_hours === 0 && !p.stale)
  const vol = volOf(asOf)
  const cost_line = vol == null ? null : { days: 7, vol: r6(vol), rate: r6(rangeLoss(vol, BTC_COMPARE_RATIO)) }
  const judged = (x) => (x.median == null ? -1 : Math.min(x.median, x.recent ?? x.median))
  const byOwn = [...pools].sort((a, b) => Math.max(judged(b.staked), judged(b.fee)) - Math.max(judged(a.staked), judged(a.fee)))
  return { ratio: r6(ratio), width_pct: r6(Math.sqrt(ratio) - 1), default_width: !live.length, fixed_ratio: r6(BTC_COMPARE_RATIO), fixed_label: BTC_COMPARE_LABEL, cost_line, my_usd: r2(myUsd), gas_1m: gas1mOut(btcPoolCache.gas ?? poolCache?.gas, pNow.eth), complete, pools, switch: switchTo({
    pools: byOwn, myUsd, gas: btcPoolCache.gas ?? poolCache?.gas ?? {}, ethUsd: pNow.eth, tracked: (c) => c in CHAINS, chainLabel: (c) => (CHAINS[c] ?? COMPARE_CHAINS[c])?.label ?? c,
    positions: live.map(({ x, usd }) => ({ chain: x.chain ?? 'base', pool: lc(x.pool), staked: x.staked, usd })),
    gap: BTC_SWITCH.gap,
  }) }
}

// The stock pools to list for some wallets (lib/stocks.mjs), at the table's fixed width (Aero's ±3.5%)
// and the same money as their pools above, with the top of those to read them against.
function stockList(pc, myUsd) {
  if (!stockCache) return null
  const ratio = COMPARE_RATIO, rows = stockRows(stockCache, { ratio, myUsd, nowTs: statsTs(), ageTs: tsOfBlock(head) })
  if (!rows.length) return null
  const lower = (x) => (x?.median == null ? null : Math.min(x.median, x.recent ?? x.median))
  const top = pc?.pools.find((p) => !p.stale && (lower(p.fixed.staked) != null || lower(p.fixed.fee) != null))
  const fx = top?.fixed, mode = top && ((lower(fx.fee) ?? -1) > (lower(fx.staked) ?? -1) ? 'fee' : 'staked')
  return { width_pct: r6(Math.sqrt(ratio) - 1), width_label: COMPARE_LABEL, my_usd: r2(Math.max(0, myUsd)), rows,
    ref: top ? { chain_label: top.chain_label, label: top.label, tvl_usd: top.tvl_usd, days: top.days, mode, rate: lower(fx[mode]), median: fx[mode].median, recent: fx[mode].recent, in_range_72h: fx.in_range_72h } : null }
}

// An address added on the page that moved money to or from other tracked wallets: where its cost alerts
// take their cost price from (lib/alerts.mjs costSources), a combined view asked for on the page that holds
// it and all of them. Chosen among every view asked for and against every tracked wallet, also those left
// out of this update (WALLETS is trimmed above; BASE_WALLETS and EXTRA_WALLETS are not), so in an hour in
// which another address of that view is not caught up the view is still the one named, and the alert waits
// for it. The links found are kept in the encrypted cache: they stand in for a wallet left out of a later
// update, which the others' books then do not know as one of ours. For the alerts only: it names the other
// wallets, so scripts/build-site.mjs publishes none of it.
const { sources: COST_FROM, links: costLinksFound } = costSourcesFor({
  base: BASE_WALLETS, extra: EXTRA_WALLETS, present: new Set(WALLETS.map((w) => w.key)), groups: GROUPS,
  flowsOf: (k) => walletData[k].flows, seen: readJson(LINKS_CACHE, {}),
})
writeJson(LINKS_CACHE, costLinksFound)

// Summary and attribution. Money figures come from the rounded daily rows, so the cards, the
// charts, the tables and the breakdown all show the same numbers.
const pNow = prices[head]
const btcUsdNow = pNow[BTC_FEED] ?? pNow['feed:0xccadc697c55bbb68dc5bcdf8d3cbe83cdd4e071e'] ?? null
const summary = [], attribution = []
for (const sc of SCOPES) {
  const rows = daily.filter((r) => r.scope === sc.key)
  const n = scopeAt(sc.wallets, head)
  const checks = toCheck(sc.wallets)
  const last = rows.at(-1), prevRow = rows.at(-2)
  const finished = rows.filter((r) => !r.partial).slice(-7)
  const twLp = sum(finished, (r) => r.lp_tw_usd), earnN = sum(finished, (r) => r.earn_usd)
  const value = last?.value_usd ?? r2(n.value), invested = last?.invested_usd ?? r2(n.c.invested), hodl = last?.hodl_usd ?? r2(n.hodl), allEth = last?.all_eth_usd ?? r2(n.ethHodlUsd)
  const hodlEthUnits = units(n.c.hodl.get('ETH') ?? 0n, 18)
  const hodlBtcUnits = sum([...n.c.hodl], ([k, a]) => (isBtc(k) ? units(a, ALL_TOKENS[k]?.decimals ?? 8) : 0))
  const hodlBtcUsd = r2(sum([...n.c.hodl], ([k, a]) => (isBtc(k) ? valueOf(k, a, pNow) : 0)))
  const hodlStable = r2(sum([...n.c.hodl], ([k, a]) => (ALL_TOKENS[k]?.price === 'usd' ? valueOf(k, a, pNow) : 0)))
  const rewards = r2(sum(rows, (r) => r.earn_aero_usd)), fees = r2(sum(rows, (r) => r.earn_fee_usd))
  const gasEth = units(n.c.gasWei, 18), gasUsd = r2(gasEth * pNow.eth + units(n.c.gasUsdWei ?? 0n, 18))
  const pnl = r2(value - invested)
  // What the earned AERO is worth now (held or unclaimed at today's price, sold or sent at the price
  // then) against what it was worth when earned.
  const aeroNow = pricedUsd(n.aeroHeld + n.pendingAero - units(n.c.aeroInUnits, 18), pNow.aero) + n.c.aeroOutUsd
  const pools = poolCompare(sc.wallets, value)
  const btcPools = btcPoolCompare(sc.wallets, value)
  const costFrom = sc.added ? COST_FROM[sc.key] ?? null : null
  summary.push({
    scope: sc.key, scope_label: sc.label, ...(sc.group ? { group: true } : {}), ...(sc.added ? { added: true } : {}), ...(costFrom ? { cost_from: costFrom } : {}),
    as_of: new Date(tsOfBlock(head) * 1000).toISOString(), as_of_cst: cstTime(tsOfBlock(head)), as_of_block: head,
    start_day: rows[0]?.day ?? null,
    // Against the money put in, net of what came out: none once more came out than went in.
    invested_usd: invested, value_usd: value, pnl_usd: pnl, pnl_pct: invested > 0 ? r6(pnl / invested) : null,
    hodl_usd: hodl, vs_hodl_usd: r2(value - hodl),
    // The held coins split so the page can move them with the live ETH price and name what they hold.
    hodl_eth: r6(hodlEthUnits), hodl_rest_usd: r2(hodl - hodlEthUnits * pNow.eth), hodl_stable_usd: hodlStable, hodl_btc: r6(hodlBtcUnits), hodl_btc_usd: hodlBtcUsd,
    // What if every dollar put in had bought ETH at the time: its ETH units so the page moves it with the live price.
    all_eth: r6(n.c.ethHodl), all_eth_usd: allEth, vs_eth_usd: r2(value - allEth),
    earn_total_usd: r2(rewards + fees), rewards_usd: rewards, fees_usd: fees,
    // Counted from the days, as rewards_usd is: AERO already unclaimed when a chain's tracking started
    // was money put in, not earned.
    aero_earned: r6(sum(rows, (r) => r.earn_aero)), aero_claimed: r6(units(n.c.claimed, 18)), aero_pending: r6(n.pendingAero), aero_held: r6(n.aeroHeld),
    aero_unsold_usd: r2(pricedUsd(n.aeroHeld + n.pendingAero, pNow.aero)), aero_drift_usd: r2(aeroNow - rewards),
    today_usd: last?.partial ? last.earn_usd : null, yesterday_usd: (last?.partial ? prevRow : last)?.earn_usd ?? null,
    apr_days: finished.length, earn_7d_usd: r2(earnN), apr_7d: twLp > 0 ? r6((earnN / twLp) * 365) : null,
    lp_usd: last?.lp_usd ?? r2(n.lp), wallet_usd: last?.wallet_usd ?? r2(n.wallet), pending_usd: r2(n.pending), fees_unclaimed_usd: r2(n.feesNow),
    gas_eth: r6(gasEth), gas_usd: gasUsd, eth_usd: r2(pNow.eth), btc_usd: btcUsdNow == null ? null : r2(btcUsdNow), aero_usd: pNow.aero == null ? null : r6(pNow.aero),
    eth_ref_pool: PRICE.ethPool, btc_ref_pool: BTC_REF_POOL, // the page reads them live; public pools, not wallets
    flagged: sum(sc.wallets, (k) => walletData[k].flagged.length + walletData[k].warnings.length),
    to_check_count: checks.length, to_check: checks.slice(0, 20).map(({ block, ...x }) => x), to_check_txs: [...new Set(checks.map((x) => x.tx))],
    ...ethPrices(sc.wallets, invested, r2(rewards + fees), value),
    unpriced: unpricedOf(sc.wallets).map(({ address, chain }) => ({ address, symbol: unpricedSymbols[address], chain, held: sc.wallets.some((k) => unpricedHeld.has(`${k}:${chain}:${address}`)) })),
    pool_compare: pools,
    btc_pool_compare: btcPools,
    stock_pools: stockList(pools, value),
  })
  // From money put in to value now; the AERO step is aeroNow minus what it was worth when earned.
  const steps = { market: r2(hodl - invested), rewards, fees, aero_drift: r2(aeroNow - rewards), gas: -gasUsd }
  steps.residual = r2(pnl - sum(Object.values(steps)))
  const order = [['invested', '净投入', invested], ['market', '带入资产涨跌', steps.market], ['rewards', 'AERO 奖励', steps.rewards], ['fees', '交易手续费', steps.fees],
    ['aero_drift', 'AERO 价格变动', steps.aero_drift], ['gas', 'Gas', steps.gas], ['residual', '无常损失与调仓', steps.residual], ['value', '现值', value]]
  order.forEach(([step, label, usd], i) => attribution.push({ scope: sc.key, step, label, usd: r2(usd), order: i + 1 }))
}

// What a WETH/USDC position turns into outside its range, and what was put into it: below the
// range it is all ETH, so its cost price is the money put in divided by that ETH. Above it, WETH/cbBTC
// is all cbBTC: usdc_if_above is then its dollar value at today's price.
function positionCost(key, x) {
  const D = walletData[key]
  const mine = (y) => y.npm === x.npm && y.tokenId === x.tokenId && (y.chain ?? 'base') === (x.chain ?? 'base')
  const cost = sum(D.lpEvents.filter(mine), (y) => (y.type === 'increase' ? y.usd : -y.usd)) + sum(D.nftFlows.filter(mine), (m) => (m.dir === 'in' ? m.usd : -m.usd))
  const c = curveOf(x)
  if (!c) return { cost_usd: r2(cost), eth_if_below: null, usdc_if_above: null, cost_price: null }
  const eth = c.L * (1 / c.sa - 1 / c.sb) / 1e18 + c.extraEth, usdc = c.L * (c.sb - c.sa) / 1e6 + c.extraUsd
  return { cost_usd: r2(cost), eth_if_below: r6(eth), usdc_if_above: r2(usdc), cost_price: eth > 0 ? r2(cost / eth) : null }
}

// Current positions and holdings.
const positions = [], holdings = []
for (const w of WALLETS) {
  const s = snaps[w.key][head]
  for (const x of s.positions) {
    const d0 = decOf(x.token0), d1 = decOf(x.token1), c = curveOf(x), ch = chainOf(x.chain)
    const [o0, o1] = principalIn(x, w.key, head)
    const a0 = x.amount0 + o0, a1 = x.amount1 + o1
    const pending = units(x.pending, 18)
    positions.push({
      scope: w.key, scope_label: w.label, position: `#${x.tokenId}`, token_id: x.tokenId,
      pool_label: `${c?.invert ? `${symOf(x.token1)}/${symOf(x.token0)}` : `${symOf(x.token0)}/${symOf(x.token1)}`} · CL${x.tickSpacing}`,
      venue: `${ch.npms[x.npm]?.label ?? x.npm}${ch.key === 'base' ? '' : ` · ${ch.label}`}`, chain: ch.key,
      status: x.staked ? '质押中' : '未质押', in_range: x.inRange,
      // Against another coin, in that coin per ETH: its bounds are fixed there, not in dollars.
      range_low: c?.quote ? sig8(c.quote.low) : r2(c ? c.low : priceAtTick(x.tickLower, d0, d1)), range_high: c?.quote ? sig8(c.quote.high) : r2(c ? c.high : priceAtTick(x.tickUpper, d0, d1)), price: c?.quote ? sig8(c.quote.pool) : r2(c ? c.pool : priceFromSqrt(x.sqrtP, d0, d1)),
      amount0: r6(units(a0, d0)), symbol0: symOf(x.token0), amount1: r6(units(a1, d1)), symbol1: symOf(x.token1),
      value_usd: r2(valueOf(x.token0, a0, pNow) + valueOf(x.token1, a1, pNow)),
      pending_aero: r6(pending), pending_usd: r2(pricedUsd(pending, pNow.aero)),
      fees_usd: r2(valueOf(x.token0, x.fees0 - o0, pNow) + valueOf(x.token1, x.fees1 - o1, pNow)),
      ...positionCost(w.key, x),
    })
  }
  for (const [ck, part] of Object.entries(s.parts ?? { base: s })) {
    for (const [asset, raw] of Object.entries(part.balances)) {
      if (raw === 0n) continue
      holdings.push({ scope: w.key, scope_label: w.label, place: ck === 'base' ? '钱包' : `钱包（${chainOf(ck).label}）`, asset: symOf(asset), amount: r6(units(raw, decOf(asset))), value_usd: r2(valueOf(asset, raw, pNow)) })
    }
  }
  for (const [asset, raw] of s.escrow ?? []) holdings.push({ scope: w.key, scope_label: w.label, place: '挂单或跨链途中', asset: symOf(asset), amount: r6(units(raw, decOf(asset))), value_usd: r2(valueOf(asset, raw, pNow)) })
  const v = valueSnapshot(s, pNow, w.key)
  const lp = {}
  for (const [t, a] of Object.entries(v.lpTokens)) lp[t] = (lp[t] ?? 0n) + a
  for (const [t, a] of Object.entries(v.feeTok)) lp[t] = (lp[t] ?? 0n) + a
  for (const [asset, raw] of Object.entries(lp)) if (raw > 0n) holdings.push({ scope: w.key, scope_label: w.label, place: 'LP 仓位', asset: symOf(asset), amount: r6(units(raw, decOf(asset))), value_usd: r2(valueOf(asset, raw, pNow)) })
  for (const [ck, part] of Object.entries(s.parts ?? { base: s })) {
    const units18 = units(part.positions.reduce((a, x) => a + x.pending, 0n) + part.deferred, 18)
    if (units18 > 0) holdings.push({ scope: w.key, scope_label: w.label, place: ck === 'base' ? '待领奖励' : `待领奖励（${chainOf(ck).label}）`, asset: symOf(chainOf(ck).rewardToken), amount: r6(units18), value_usd: r2(pricedUsd(units18, pNow.aero)) })
  }
}

// The ledger as people read it: money in and out, LP moves, rewards, fees, swaps, and anything to check.
const events = []
for (const w of WALLETS) {
  const D = walletData[w.key]
  const flaggedHashes = new Set(D.flagged.flatMap((f) => f.hashes))
  // Positions the wallet already held at the opening or a chain's start were opened before: adds to them are 加仓.
  const seenMint = new Set([...ledger[w.key].positions, ...Object.entries(extLedger).flatMap(([k, X]) => X[w.key].positions.map((p) => ({ ...p, chain: k })))]
    .filter((p) => p.born == null).map((p) => `${p.chain ?? 'base'}:${p.npm}:${p.tokenId}`))
  for (const e of D.ev) {
    const p = prices[e.block]
    const base = { scope: w.key, scope_label: w.label, chain: e.chain, time_cst: cstTime(e.ts), day: cstDay(e.ts), block: e.block, tx: e.hash, flagged: flaggedHashes.has(e.hash) }
    const ch = chainOf(e.chain)
    const cpLabel = (g) => (g.cls === 'bridge' ? `${e.bridge} 跨链` : g.cls === 'between' ? (g.amount > 0n ? '来自另一钱包' : '转给另一钱包') : LABELS[g.cp] ?? ch.strategy[g.cp] ?? ch.bridges[g.cp] ?? short(g.cp))
    for (const g of e.legs.filter((x) => isExternal(x.cls))) {
      events.push({ ...base, kind: g.amount > 0n ? '资金转入' : '资金转出', detail: `${cpLabel(g)} · ${r6(Math.abs(units(g.amount, decOf(g.asset))))} ${symOf(g.asset)}${g.review ? '（规则无法确定，暂按资金进出计）' : ''}`, usd: r2(valueOf(g.asset, g.amount, p)) })
    }
    for (const m of D.nftFlows.filter((x) => x.hash === e.hash)) {
      events.push({ ...base, kind: m.dir === 'in' ? '仓位转入' : '仓位转出', detail: `#${m.tokenId} · ${m.cls === 'between' ? (m.dir === 'in' ? '来自另一钱包' : '转给另一钱包') : short(m.cp)}`, usd: r2(m.dir === 'in' ? m.usd : -m.usd) })
    }
    for (const x of D.lpEvents.filter((y) => y.hash === e.hash)) {
      const k = `${e.chain}:${x.npm}:${x.tokenId}`
      const kind = x.type === 'decrease' ? '撤出流动性' : seenMint.has(k) ? '加仓' : '开仓'
      if (x.type === 'increase') seenMint.add(k)
      const amt = (t, a) => (decOf(t) <= 6 ? r2(units(a, decOf(t))) : r6(units(a, decOf(t))))
      events.push({ ...base, kind, detail: `#${x.tokenId} · ${amt(x.token0, x.amount0)} ${symOf(x.token0)} + ${amt(x.token1, x.amount1)} ${symOf(x.token1)}`, usd: r2(x.usd) })
    }
    const claimed = e.rewards.reduce((a, r) => a + r.amount, 0n)
    // Claimed to another address, unless it passed the reward on to the wallet in the same transaction (a router).
    const elsewhere = e.rewards.some((r) => r.recipient !== w.address && !e.legs.some((g) => g.cp === r.recipient && g.amount > 0n))
    if (claimed > 0n) events.push({ ...base, kind: '领取奖励', detail: `${r6(units(claimed, 18))} ${symOf(ch.rewardToken)}${elsewhere ? '（领给了别的地址）' : ''}`, usd: r2(valueOf(ch.rewardToken, claimed, p)) })
    for (const f of D.fees.filter((y) => y.hash === e.hash)) {
      events.push({ ...base, kind: '收取手续费', detail: `#${f.tokenId} · ${r6(units(f.amount0, decOf(f.token0)))} ${symOf(f.token0)} + ${r6(units(f.amount1, decOf(f.token1)))} ${symOf(f.token1)}`, usd: r2(valueOf(f.token0, f.amount0, p) + valueOf(f.token1, f.amount1, p)) })
    }
    // Moves between the tracked chains (lib/crosschain.mjs), and principal collected after it was removed.
    for (const g of e.legs.filter((x) => x.crossChain)) {
      const amount = `${r6(Math.abs(units(g.amount, decOf(g.asset))))} ${symOf(g.asset)}`, via = (g.bridge ?? e.bridge) ? `（${g.bridge ?? e.bridge}）` : ''
      if (g.sameChain) { // a bridge's fill on the same chain: a swap settled in two transactions
        events.push({ ...base, kind: '兑换', detail: `${g.amount > 0n ? '收到' : '付出'} ${amount}${via}`, usd: r2(Math.abs(valueOf(g.asset, g.amount, p))) })
        continue
      }
      const other = g.peerChain ? (chainOf(g.peerChain)?.label ?? g.peerChain) : Object.values(CHAINS).filter((c) => c.key !== e.chain).map((c) => c.label).join('、')
      // On its way, the chain it goes to is not known yet.
      const where = g.pending ? '转出' : g.amount > 0n ? `来自${other}` : `转到${other}`
      const kind = g.crossSwap ? '跨链兑换' : g.amount > 0n ? '跨链转入' : '跨链转出'
      events.push({ ...base, kind, detail: `${where}${via} · ${amount}${g.pending ? '（还在路上，6 小时内没到账就按转出计）' : ''}`, usd: r2(valueOf(g.asset, g.amount, p)) })
    }
    if (!e.lp.length && (e.owed ?? []).some((o) => o.amount0 < 0n || o.amount1 < 0n)) {
      for (const o of e.owed.filter((y) => y.amount0 < 0n || y.amount1 < 0n)) {
        const pr = await pairOf(e.chain, o.npm, o.tokenId, e.chainBlock)
        events.push({ ...base, kind: '取回本金', detail: `#${o.tokenId} · ${r6(units(-o.amount0, decOf(pr.token0)))} ${symOf(pr.token0)} + ${r6(units(-o.amount1, decOf(pr.token1)))} ${symOf(pr.token1)}`, usd: r2(-(valueOf(pr.token0, o.amount0, p) + valueOf(pr.token1, o.amount1, p))) })
      }
    }
    // Swaps: internal legs of a transaction with no liquidity change, netted per asset.
    if (!e.lp.length && !e.fees.length && !e.rewards.length && !(e.owed ?? []).length) {
      const net = {}
      for (const g of e.legs.filter((x) => x.cls === 'internal' && !x.crossChain && !x.bridgeFee)) net[g.asset] = (net[g.asset] ?? 0n) + g.amount
      const outs = Object.entries(net).filter(([, a]) => a < 0n), ins = Object.entries(net).filter(([, a]) => a > 0n)
      if (outs.length || ins.length) {
        const fmt = ([a, x]) => `${r6(Math.abs(units(x, decOf(a))))} ${symOf(a)}`
        const unpricedSwap = e.legs.some((x) => x.unpricedSwap)
        const detail = outs.length && ins.length ? `${outs.map(fmt).join(' + ')} → ${ins.map(fmt).join(' + ')}`
          : unpricedSwap ? (outs.length ? `${outs.map(fmt).join(' + ')} → 无价代币` : `无价代币 → ${ins.map(fmt).join(' + ')}`)
          : outs.length ? `付出 ${outs.map(fmt).join(' + ')}（成交在另一笔交易）` : `收到 ${ins.map(fmt).join(' + ')}（挂单成交）`
        const usd = outs.length ? sum(outs, ([x, r]) => -valueOf(x, r, p)) : sum(ins, ([x, r]) => valueOf(x, r, p))
        const wrap = outs.length > 0 && ins.length > 0 && Object.keys(net).every((a) => hodlKey(a) === 'ETH')
        events.push({ ...base, kind: wrap ? '包装 ETH' : '兑换', detail, usd: r2(Math.abs(usd)) })
      }
    }
  }
  for (const x of D.warnings) events.push({ scope: w.key, scope_label: w.label, chain: x.chain ?? 'base', time_cst: cstTime(tsOfBlock(x.block)), day: cstDay(tsOfBlock(x.block)), block: x.block, tx: x.hash, kind: '待确认', detail: x.text, usd: null, flagged: true })
}
events.sort((a, b) => b.block - a.block || a.scope.localeCompare(b.scope))
events.forEach((r, i) => { r.id = events.length - i })

fs.mkdirSync(OUT, { recursive: true })
writeJson(path.join(OUT, 'summary.json'), summary)
writeJson(path.join(OUT, 'daily.json'), daily)
writeJson(path.join(OUT, 'attribution.json'), attribution)
writeJson(path.join(OUT, 'positions.json'), positions)
writeJson(path.join(OUT, 'holdings.json'), holdings)
writeJson(path.join(OUT, 'events.json'), events)
writeJson(path.join(OUT, 'flows.json'), WALLETS.flatMap((w) => walletData[w.key].flows.map((f) => ({ scope: w.key, ...f, amount: units(f.amount, decOf(f.asset)), asset: symOf(f.asset) }))))
// Expose only the successful report cutoff to the public update entry point.
export const reportTime = cstTime(tsOfBlock(head))
log(`wrote out/ as of block ${head} (${reportTime} CST): ${tally(daily.length)} daily rows, ${tally(events.length)} ledger rows, ${tally(summary.find((s) => s.scope === 'total')?.to_check_count ?? 0)} to check, ${tally(Object.keys(unpricedSymbols).length)} tokens without a price`)
