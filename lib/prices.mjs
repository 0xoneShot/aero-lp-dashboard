// USD prices at a block, read from on-chain pools and feeds (state after that block). USDC is the $1 unit.
// Prices of final blocks are kept between runs in data/cache/prices.json, dropped when the sources change.
import fs from 'node:fs'
import { parseAbi } from 'viem'
import { client } from './rpc.mjs'
import { uniV3PoolAbi, clPoolAbi, vammAbi } from './abi.mjs'
import { PRICE, ALL_TOKENS as TOKENS } from './config.mjs'
import { tryRead } from './errors.mjs'

const Q192 = 2n ** 192n
const feedAbi = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)'])

// Price of token0 in token1 from sqrtPriceX96, kept exact until the final division.
function sqrtToPrice(sqrtP, dec0, dec1) {
  const num = BigInt(sqrtP) * BigInt(sqrtP) * 10n ** BigInt(dec0)
  const den = Q192 * 10n ** BigInt(dec1)
  return Number((num * 10n ** 18n) / den) / 1e18
}

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b)
  if (!s.length) return null
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

const FEEDS = [...new Set(Object.values(TOKENS).map((t) => t.price).filter((p) => p.startsWith('feed:')))]
const positive = (p) => Number.isFinite(p) && p > 0
// The pool ABIs bound possible quotes without assuming a market price. ETH
// is a uint160 sqrt ratio truncated to 18 places. AERO also admits uint256
// reserve ratios (18 vs 6 decimals), a wider range than either CL route.
const ethPrice = (p) => positive(p) && p >= 1e-18 && p <= 2 ** 128 * 1e12
const aeroPrice = (p) => positive(p) && p >= 1e12 / 2 ** 256 && p <= 2 ** 256 * 1e12
// These feeds return signed 256-bit integers with eight decimal places.
const feedPrice = (p) => positive(p) && p >= 1e-8 && p <= 2 ** 255 / 1e8
const cache = new Map(), pending = new Map()
const FILE = 'data/cache/prices.json', SOURCES = JSON.stringify([PRICE, FEEDS])
try {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  if (j.sources === SOURCES) for (const [k, v] of Object.entries(j.prices)) {
    if (v?.block === Number(k) && v.usd === 1 && ethPrice(v.eth) &&
        (v.block < PRICE.aeroMarketFromBlock ? v.aero === null : aeroPrice(v.aero))) cache.set(v.block, v)
  }
} catch {}

// Keep the prices read for blocks up to `upTo` (final blocks) for the next run.
export async function savePrices(upTo) {
  const prices = {}
  await Promise.allSettled(pending.values())
  for (const [k, p] of cache) if (k <= upTo) prices[k] = p
  fs.mkdirSync('data/cache', { recursive: true })
  fs.writeFileSync(FILE + '.tmp', JSON.stringify({ sources: SOURCES, prices }))
  fs.renameSync(FILE + '.tmp', FILE)
}

export async function pricesAt(block) {
  const key = Number(block)
  const prior = cache.get(key)
  if (prior && FEEDS.every((f) => feedPrice(prior[f]))) return prior
  // A missing feed can be harmless for this block's holdings. Keep the other
  // prices, but retry the missing ones on the next read, including after restart.
  if (!pending.has(key)) {
    pending.set(key, readPrices(key, prior).then((row) => {
      cache.set(key, row)
      return row
    }).finally(() => pending.delete(key)))
  }
  return pending.get(key)
}

async function readPrices(key, prior) {
  const blockNumber = BigInt(key)
  const out = prior ? { ...prior } : { block: key, aero: null, usd: 1 }
  if (!prior) {
    const [s] = await client.readContract({ address: PRICE.ethPool, abi: uniV3PoolAbi, functionName: 'slot0', blockNumber })
    out.eth = sqrtToPrice(s, 18, 6)
    if (!ethPrice(out.eth)) throw new Error('invalid ETH reference price')
    if (key >= PRICE.aeroMarketFromBlock) {
      // A pool that is not deployed or empty is skipped; any other read error fails the run.
      const [vamm, clUsdc, clWeth] = await Promise.all([
        tryRead(client.readContract({ address: PRICE.aeroVamm, abi: vammAbi, functionName: 'getReserves', blockNumber })),
        tryRead(client.readContract({ address: PRICE.aeroClUsdc, abi: clPoolAbi, functionName: 'slot0', blockNumber })),
        tryRead(client.readContract({ address: PRICE.aeroClWeth, abi: clPoolAbi, functionName: 'slot0', blockNumber })),
      ])
      const vals = []
      if (vamm && vamm[0] > 0n) vals.push(Number(vamm[1]) / 1e6 / (Number(vamm[0]) / 1e18))
      if (clUsdc) vals.push(sqrtToPrice(clUsdc[0], 18, 6))
      if (clWeth) vals.push(sqrtToPrice(clWeth[0], 18, 18) * out.eth)
      out.aero = median(vals)
      if (!aeroPrice(out.aero)) throw new Error(`no AERO price at block ${key}`)
    }
  }
  for (const f of FEEDS) {
    if (feedPrice(out[f])) continue
    const r = await tryRead(client.readContract({ address: f.slice(5), abi: feedAbi, functionName: 'latestRoundData', blockNumber }))
    const quote = r ? Number(r[1]) / 1e8 : null
    out[f] = feedPrice(quote) ? quote : null
  }
  return out
}

// A missing quote for a coin that matters must stop the pass before out/ is
// replaced. Public failures must not reveal the holding, quantity or block.
export function pricedUsd(amount, quote) {
  if (amount === 0) return 0
  if (!positive(quote)) throw new Error('required price unavailable')
  const value = amount * quote
  if (!Number.isFinite(value) || value === 0) throw new Error('invalid dollar value')
  return value
}

// Only deliberately unsupported tokens return null (reported by summary.unpriced).
export function usdOf(token, raw, prices) {
  const t = token === 'ETH' ? { price: 'eth', decimals: 18 } : TOKENS[token.toLowerCase()]
  if (!t) return null
  return pricedUsd(Number(raw) / 10 ** t.decimals, prices[t.price])
}
