// Historical accounting cutoff only. This is not proof of individual safe tips.
// The price mode requires a matched failure after savePrices.
import { readFileSync } from 'node:fs'

const begin = Date.parse('2026-12-31T07:47:06Z') / 1000
const end = Date.parse('2026-12-31T07:51:21Z') / 1000
const rate = { base: 5, eth: 1 / 12, op: 1 / 2, arc: 2 }
const span = 12 * 3600
function check(ok) { if (!ok) throw new Error('CUTOFF_UNVERIFIED') }
const block = n => Number.isSafeInteger(n) && n > 0
const load = file => JSON.parse(readFileSync(file, 'utf8'))

// Numeric historical headers only. Verify every returned height, and reject
// reversed timestamps, including across separate binary-search probes.
function reader(c, cursor, clientOf) {
  const seen = new Map(), limit = Math.ceil(span * rate[c.key])
  return async n => {
    check(block(n) && n >= c.scanFromBlock && Math.abs(n - cursor) <= limit)
    if (seen.has(n)) return seen.get(n)
    check(seen.size < 44)
    const b = await clientOf(c).getBlock({ blockNumber: BigInt(n) })
    const t = Number(b.timestamp)
    check((b.number === BigInt(n) || b.number === n) && (b.timestamp === BigInt(t) || b.timestamp === t) && block(t))
    for (const [height, ts] of seen) check(height < n ? ts <= t : ts >= t)
    seen.set(n, t)
    return t
  }
}

// Find the last block of a second, or the latest earlier one. Starting at
// the retained scan cursor works even when that cursor leads the cutoff.
async function locate(c, cursor, at, target) {
  const anchor = await at(cursor), delta = target - anchor
  check(Math.abs(delta) <= span && anchor <= end)
  let lo, hi
  if (delta >= 0) lo = cursor
  else hi = cursor
  const step = delta >= 0 ? 1 : -1
  const limit = Math.ceil(span * rate[c.key])
  const pace = c.key === 'base' && c.formulaTs?.(cursor) === anchor ? 0.5 : rate[c.key]
  const guess = Math.min(limit, Math.max(1, Math.floor(Math.abs(delta) * pace)))
  // The rate is an initial estimate only. Do not assume a fixed block time.
  for (let offset = 0; lo == null || hi == null; offset = offset ? offset * 2 : 1) {
    const distance = Math.min(limit, guess + offset)
    const n = cursor + step * distance
    if (await at(n) <= target) lo = n
    else hi = n
    check(distance < limit || (lo != null && hi != null))
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (await at(mid) <= target) lo = mid
    else hi = mid
  }
  const ts = await at(lo), next = await at(hi)
  check(hi === lo + 1 && ts <= target && next > target && next <= end + 120 && target - ts <= 300)
  // A virtual head must reach the common timestamp even during an empty slot.
  return { through: lo, head: Math.max(cursor, ts === target ? lo : hi) }
}

async function lastPrice() {
  const { PRICE, ALL_TOKENS } = await import('../lib/config.mjs')
  const feeds = [...new Set(Object.values(ALL_TOKENS).map(t => t.price).filter(p => p.startsWith('feed:')))]
  const file = load('data/cache/prices.json')
  check(file.sources === JSON.stringify([PRICE, feeds]))
  let last = 0
  for (const [key, row] of Object.entries(file.prices)) {
    check(block(row.block) && key === String(row.block))
    last = Math.max(last, row.block)
  }
  check(block(last))
  const p = file.prices[last]
  check(p.usd === 1 && Number.isFinite(p.eth) && p.eth > 0 && Number.isFinite(p.aero) && p.aero > 0)
  return last
}

export async function heads(chains, clientOf, usePrice = true) {
  check(typeof usePrice === 'boolean')
  const keys = Object.keys(rate), cursor = {}, read = {}
  check(Object.keys(chains).length === keys.length)
  for (const k of keys) {
    const c = chains[k]
    check(c?.key === k && block(c.scanFromBlock) && c.files.scan === 'data/cache/scan' + (k === 'base' ? '' : '-' + k) + '.json')
    const scan = load(c.files.scan)
    check(scan.version === 6 && block(scan.scannedTo) && scan.scannedTo >= c.scanFromBlock && !scan.pending && !scan.relog?.length)
    cursor[k] = scan.scannedTo
    read[k] = reader(c, cursor[k], clientOf)
  }
  // For an earlier gate the price file does not identify this run's cutoff.
  // Use a bounded, explicitly non-exact timestamp, never a current safe head.
  const last = usePrice ? await lastPrice() :
    (await locate(chains.base, cursor.base, read.base, begin - 1200)).through
  const cutoff = await read.base(last)
  check(cutoff >= begin - 7200 && cutoff <= end)
  const prior = await read.base(cursor.base)
  check(Math.abs(prior - cutoff) <= span && prior <= end)
  const blocks = { base: Math.max(last, cursor.base) }, through = { base: last }
  let earliest = Math.max(prior, cutoff)
  for (const k of keys.slice(1)) {
    const found = await locate(chains[k], cursor[k], read[k], cutoff)
    blocks[k] = found.head
    through[k] = found.through
    earliest = Math.min(earliest, await read[k](found.head))
  }
  // Pin accounting to through.base even if all retained scan cursors lead
  // this timestamp. The caller must verify each resulting chain cutoff.
  check(earliest >= cutoff)
  return { blocks, through }
}
