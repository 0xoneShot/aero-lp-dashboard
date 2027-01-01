// Local only. No default fetch, RPC or deployment. The active view inventory
// must be supplied by the trusted caller. Never import deployed HTML or JS.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { decryptView, deriveView, encryptView } from '../lib/views.mjs'
import { currentChain } from '../lib/current.mjs'

const need = ok => { if (!ok) throw Error('CURRENT_UNAVAILABLE') }
const origin = 'https://0xoneshot.github.io/aero-lp-dashboard/'
async function existing(fetchView, file, addresses) {
  const url = origin + file
  const response = await fetchView(url, { redirect: 'error', credentials: 'omit', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) })
  need(response.status === 200 && response.url === url && !response.redirected)
  const bytes = await response.bytes()
  need(bytes.length <= 8 * 1024 * 1024)
  const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const { v, iv, ct, snapshot } = JSON.parse(body)
  const legacy = JSON.stringify({ v, iv, ct })
  need(v === 1 && typeof iv === 'string' && typeof ct === 'string' && JSON.stringify({ v, iv, ct, snapshot }) === body)
  const history = createHash('sha256').update(legacy).digest('hex')
  const view = await decryptView(addresses, legacy)
  need(!view.current && Array.isArray(view.summary) && Array.isArray(view.daily) && view.daily.length)
  if (snapshot !== undefined) {
    const prior = await decryptView(addresses, JSON.stringify(snapshot))
    need(prior.history === history && Array.isArray(prior.current))
    view.current = prior.current
  }
  return { view, v, iv, ct, history }
}
export async function stageCurrent({ work, fetchView, jobPublic, wallets, otherViews = [], chains, clientOf, now = Date.now }) {
  need(typeof jobPublic === 'string' && (!jobPublic || /^B[A-Za-z0-9+/]{86}=$/.test(jobPublic)))
  need(wallets.length && chains.length && new Set(chains.map(c => c.key)).size === chains.length)
  need(new Set(wallets.map(w => w.address.toLowerCase())).size === wallets.length &&
    new Set(wallets.map(w => w.key)).size === wallets.length)
  const hints = new Map(), views = []
  const sets = wallets.map(w => [w])
  if (wallets.length > 1) sets.push(wallets)
  const active = sets.length
  sets.push(...otherViews)
  let asOf
  for (const set of sets) {
    const addresses = set.map(w => w.address)
    const { name } = await deriveView(addresses)
    const file = 'data/' + name + '.json'
    need(set.length && !views.some(x => x.file === file))
    const old = await existing(fetchView, file, addresses)
    const { view } = old
    const expected = new Set(set.map(w => w.key))
    if (set.length > 1) expected.add('total')
    need(view.summary.length === expected.size && view.daily.every(r => expected.has(r.scope)))
    for (const row of view.summary) {
      asOf ??= row.as_of
      need(expected.delete(row.scope) && row.as_of === asOf && view.daily.some(r => r.scope === row.scope))
    }
    for (const w of set) {
      const row = view.summary.find(s => s.scope === w.key)
      need(row && Number.isFinite(Date.parse(row.as_of)))
      if (views.length < active && set.length === 1) hints.set(w.key, row.curve?.positions ?? [])
    }
    views.push({ addresses, file, view, set, old })
  }
  // All individual and combined views must describe the same prior batch.
  // Never discard a known stake by selecting a less complete copy.
  const batch = views.slice(0, active)
  const prior = batch.map(x => x.view.current)
  const proofs = new Map()
  if (prior.some(Boolean)) {
    for (const { view, set } of batch) {
      need(view.current?.length === chains.length)
      for (const [i, row] of view.current.entries()) {
        need(row.chain === chains[i].key && row.portfolios.length === set.length)
        const proof = proofs.get(row.chain) ?? { ...row, portfolios: new Map() }
        need(row.number === proof.number && row.hash === proof.hash && row.at === proof.at)
        for (const [j, p] of row.portfolios.entries()) {
          const old = proof.portfolios.get(p.scope)
          need(p.scope === set[j].key && (!old || JSON.stringify(old) === JSON.stringify(p)))
          proof.portfolios.set(p.scope, p)
        }
        proofs.set(row.chain, proof)
      }
    }
  }
  const readings = []
  for (const c of chains) {
    const proof = proofs.get(c.key)
    const previous = proof && wallets.map(w => proof.portfolios.get(w.key))
    const next = await currentChain(c, clientOf(c), wallets, hints, now, previous)
    if (proof && next.number === proof.number) {
      need(next.hash === proof.hash && next.at === proof.at && JSON.stringify(next.portfolios) === JSON.stringify(previous))
    }
    readings.push(next)
  }
  const updates = new Map()
  for (const { addresses, file, view, set, old: { v, iv, ct, history } } of views) {
    if (updates.size >= active) {
      need(!view.current)
      updates.set(file, JSON.stringify({ v, iv, ct }))
      continue
    }
    const cutoff = Math.max(...view.summary.map(s => Date.parse(s.as_of)))
    for (const old of view.current ?? []) {
      const next = readings.find(r => r.chain === old.chain)
      need(next && next.at >= old.at && next.number >= old.number && (next.number !== old.number || next.hash === old.hash))
    }
    need(readings.every(r => r.at > cutoff))
    view.current = readings.map(r => ({ ...r, portfolios: r.portfolios.filter(p => set.some(w => w.key === p.scope)) }))
    const snapshot = JSON.parse((await encryptView(addresses, { history, current: view.current })).body)
    updates.set(file, JSON.stringify({ v, iv, ct, snapshot }))
  }
  // Return a fresh local staging directory only after every view succeeds.
  const dir = fs.mkdtempSync(path.join(work, '.snapshot-'))
  try {
    fs.mkdirSync(dir + '/vendor')
    fs.mkdirSync(dir + '/data')
    const local = name => new URL('../' + name, import.meta.url)
    const shell = fs.readFileSync(local('site/shell.html'), 'utf8')
    const dashboard = fs.readFileSync(local('dashboard/index.html'), 'utf8')
    need(shell.includes('__AERO_JOB_KEY__') && shell.includes('<!-- DASHBOARD -->') && dashboard.includes('id="lp-current"'))
    fs.writeFileSync(dir + '/index.html', shell.replace('__AERO_JOB_KEY__', () => jobPublic).replace('<!-- DASHBOARD -->', () => dashboard))
    for (const f of ['apple-touch-icon.png', 'favicon.svg', 'manifest.webmanifest']) fs.copyFileSync(local('site/' + f), dir + '/' + f)
    fs.copyFileSync(local('node_modules/d3/dist/d3.min.js'), dir + '/vendor/d3.min.js')
    fs.writeFileSync(dir + '/robots.txt', 'User-agent: *\nDisallow: /\n')
    for (const [file, body] of updates) fs.writeFileSync(path.join(dir, file), body)
    const done = now()
    need(readings.every(r => done >= r.at && done - r.at <= 180000))
    return dir
  } catch {
    fs.rmSync(dir, { recursive: true, force: true })
    throw Error('CURRENT_UNAVAILABLE')
  }
}
