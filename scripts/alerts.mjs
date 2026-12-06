// Sends the phone alerts lib/alerts.mjs asks for to the ntfy topic in NTFY_TOPIC (a secret: anyone
// who knows it can read the alerts). Run after `npm run update`; the state is kept in
// data/cache/alerts.json, which travels with the encrypted scan cache. Without NTFY_TOPIC it only
// keeps the state up to date. `--test` sends one test message.
// With UPDATE_OK=false (the update or its checks failed) it alerts from the last good summary, kept in
// data/cache/last-summary.json, at live pool prices read from each chain's public RPCs (pool contracts only).
// The alerts name the wallets, so their text is never printed: on one's own machine only counts are, and in the
// job, whose log is public, only whether everything went (below).
import fs from 'node:fs'
import { evaluate, withLivePrices } from '../lib/alerts.mjs'
import { PUBLIC_LOG, padFor, alertsLine, whyNotSent } from '../lib/public.mjs'

// The step has 3 minutes (refresh.yml): sending stops a little before, and what is left waits for the next
// run, rather than the step being stopped before the state is written (and everything sent again).
const started = Date.now(), SEND_UNTIL = started + 140_000
// In the job, how long the step takes whatever it sent (lib/public.mjs padFor): a message takes a few tenths
// of a second, so this covers dozens.
const PAD_SECONDS = 20
const topic = process.env.NTFY_TOPIC?.trim()
const STATE = 'data/cache/alerts.json', LAST = 'data/cache/last-summary.json', SITE = 'https://0xoneshot.github.io/aero-lp-dashboard/'
const RPCS = {
  base: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'],
  eth: ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io', 'https://eth.blockrazor.xyz'],
  op: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com', 'https://optimism.drpc.org'],
  arc: ['https://rpc.mainnet.arc.io', 'https://rpc.quicknode.mainnet.arc.io', 'https://arc.drpc.org'],
}

// slot0() of one chain's pools, as the page reads them: [{ address, invert, scale }] -> [{ price, tick }],
// the price in dollars per ETH (inverted where USDC is token0). WETH/USDC's scale is 1e12, for its 18 and 6
// decimals; another pair's is published with its position (src/run.mjs).
async function slot0s(chain, pools) {
  const calls = pools.map((p, id) => ({ jsonrpc: '2.0', id, method: 'eth_call', params: [{ to: p.address, data: '0x3850c7bd' }, 'latest'] }))
  for (const url of RPCS[chain] ?? []) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls), signal: AbortSignal.timeout(10_000) })
      const out = await r.json()
      if (!Array.isArray(out) || out.length !== calls.length || out.some((x) => x.error || typeof x.result !== 'string' || x.result.length < 130)) continue
      return out.sort((a, b) => a.id - b.id).map((x, i) => {
        const w = x.result.slice(2), q = Number(BigInt('0x' + w.slice(0, 64))) / 2 ** 96, raw = q * q
        const scale = pools[i].scale ?? 1e12
        return { raw, price: pools[i].invert ? scale / raw : raw * scale, tick: Number(BigInt.asIntN(24, BigInt('0x' + w.slice(64, 128)))) }
      })
    } catch {}
  }
  return null
}

async function lastSummaryLive() {
  if (!fs.existsSync(LAST)) return null
  const summary = JSON.parse(fs.readFileSync(LAST, 'utf8'))
  const ref = summary[0]?.eth_ref_pool, hourly = summary[0]?.eth_usd
  const btcRef = summary[0]?.btc_ref_pool, hourlyBtc = summary[0]?.btc_usd
  // The reference pool is on Base; each position's pool on its own chain.
  const want = new Map(ref ? [[`base:${ref}`, { chain: 'base', address: ref, invert: false }]] : [])
  for (const p of summary.flatMap((r) => r.curve?.positions ?? [])) if (p.pool_address) want.set(`${p.chain ?? 'base'}:${p.pool_address}`, { chain: p.chain ?? 'base', address: p.pool_address, invert: Boolean(p.invert), scale: p.scale })
  if (btcRef && hourlyBtc > 0 && !want.has(`base:${btcRef}`)) want.set(`base:${btcRef}`, { chain: 'base', address: btcRef, invert: false, scale: 1e10 * hourlyBtc })
  // Each sane quote counts on its own: one chain's RPCs being down leaves the other chain's alerts working
  // (lib/alerts.mjs holds the ranges whose pool had no quote).
  const live = {}
  for (const chain of new Set([...want.values()].map((q) => q.chain))) {
    const keys = [...want].filter(([, q]) => q.chain === chain)
    const got = await slot0s(chain, keys.map(([, q]) => q))
    if (got) keys.forEach(([k], i) => { if (got[i].price > hourly / 2 && got[i].price < hourly * 2) live[k] = got[i] })
  }
  const eth = ref && live[`base:${ref}`]?.price
  if (!eth) {
    console.log('alerts: no live prices either')
    return { summary, live: false }
  }
  const bq = btcRef && live[`base:${btcRef}`]
  const rawBtc = bq?.raw > 0 ? eth / (bq.raw * 1e10) : null
  const btc = rawBtc && hourlyBtc > 0 && rawBtc > hourlyBtc / 2 && rawBtc < hourlyBtc * 2 ? rawBtc : null
  return { summary: withLivePrices(summary, live, eth, btc), live: true }
}

async function send(m) {
  const r = await fetch('https://ntfy.sh/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic, title: m.title, message: m.message, priority: m.priority, tags: m.tags, click: SITE }),
    // A slow ntfy fails the message (tried again next run) rather than holding the step past its limit
    // before the state below is written, which would send everything again next run.
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`ntfy answered ${r.status}`)
}

if (process.argv[2] === '--test') {
  if (!topic) throw new Error('NTFY_TOPIC is not set')
  await send({ title: 'Aero LP 价格提醒已开启', message: '快到区间下沿、跌出或涨出区间、回到区间，以及跌出区间后 ETH 涨回成本价时，会在这里提醒你。', priority: 3, tags: ['bell'] })
  console.log('alerts: test sent')
  process.exit(0)
}

const updated = process.env.UPDATE_OK !== 'false'
let summary, live = true
if (updated) {
  summary = JSON.parse(fs.readFileSync('out/summary.json', 'utf8'))
  fs.mkdirSync('data/cache', { recursive: true })
  fs.writeFileSync(LAST, JSON.stringify(summary))
} else {
  const last = await lastSummaryLive()
  if (!last) { console.log('alerts: the update failed and there is no earlier summary'); process.exit(0) }
  ;({ summary, live } = last)
}
// An unreadable state starts over (records only), rather than stopping the alerts for good.
let prev = null
try { if (fs.existsSync(STATE)) prev = JSON.parse(fs.readFileSync(STATE, 'utf8')) } catch { console.log('alerts: state unreadable, starting over') }
// Every wallet tracked now, configured or added on the page (paused in this hour's update or not): one
// missing from this summary keeps its state, one let go since the last good data is not alerted for
// (lib/alerts.mjs). Read apart, so a configuration the update fails on still leaves the alerts running.
let tracked
try {
  const c = await import('../lib/config.mjs')
  tracked = new Set([...c.BASE_WALLETS, ...c.EXTRA_WALLETS, ...c.PAUSED_WALLETS].map((w) => w.key))
} catch { console.log('alerts: the tracked wallets could not be read; alerting on the data alone') }
const { messages, state } = evaluate(summary, prev, { lastGood: !updated, noPrices: !live, tracked })
let sent = 0, left = 0, why = ''
if (topic) {
  for (const m of messages) {
    if (Date.now() > SEND_UNTIL) { if (prev && m.key in prev) state[m.key] = prev[m.key]; left++; continue }
    try { await send(m); sent++ } catch (e) {
      // Keep the previous state for what was not sent, so the next run tries again.
      if (prev && m.key in prev) state[m.key] = prev[m.key]
      // Not said as it happens in the job's public log (below): the first one's reason goes into the line at
      // the end, and only the first (a list of reasons would say there were at least so many messages).
      why ||= whyNotSent(e)
      if (!PUBLIC_LOG) console.log(`alerts: one message failed (${e.message})`)
    }
  }
}
fs.mkdirSync('data/cache', { recursive: true })
fs.writeFileSync(STATE, JSON.stringify(state))
// The job's log is public (lib/public.mjs, which needs none of the configuration the alerts must do without,
// above), and so is when each line was printed. How many alerts an hour had, or that it had any, tells when
// a range was crossed: there nothing is said while messages go out, the step ends on a padded time whether or
// not anything was sent, and its one line says only whether everything went (and, when not, why the first
// message that did not go did not, in lib/public.mjs whyNotSent's words: ntfy's status, a timeout, or that it
// was not reached, nothing of the wallets). Not hidden, and said in the README: a line that not everything
// went says the hour had something to send, and a step that a slow ntfy carries past its padded time (a
// message waits 15 s at most) says it likely had more than one.
if (PUBLIC_LOG) await new Promise((r) => setTimeout(r, padFor(Date.now() - started, PAD_SECONDS)))
console.log(alertsLine({ topic, sent, total: messages.length, left, why, updated }))
