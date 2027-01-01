// Quick refresh only. Read the authenticated inventory, never the failed
// pass's output. All source calls are serial and have no retry or fallback.
import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { createPublicClient, custom } from 'viem'
import { LIMITS } from '../lib/requests.mjs'
import { normalizeSet } from '../lib/views.mjs'
import { stageCurrent } from './current-site.mjs'

const need = ok => { if (!ok) throw Error('CURRENT_UNAVAILABLE') }
export function inventory(store, { BASE_WALLETS: base, WALLETS: all, GROUPS: groups }) {
  need(base.length && store.extras.length <= LIMITS.extras && store.groups.length <= LIMITS.groups)
  need(all.length === base.length + store.extras.length && groups.length === store.groups.length)
  const by = new Map(all.map(w => [w.key, w]))
  need(by.size === all.length && !by.has('total') && new Set(all.map(w => w.address)).size === all.length)
  need(all.every(w => typeof w.key === 'string' && w.key.length && /^0x[a-f0-9]{40}$/.test(w.address)))
  need(store.extras.every(w => by.get(w.key)?.address === w.address && by.get(w.key).extra))
  const other = all.slice(base.length).map(w => [w])
  const seen = new Set([normalizeSet(base.map(w => w.address))])
  for (const g of groups) {
    need(g.members.length <= LIMITS.groupSize && new Set(g.members).size === g.members.length)
    const members = all.filter(w => g.members.includes(w.key))
    need(members.length === g.members.length && members.length > 1)
    const key = normalizeSet(members.map(w => w.address))
    if (!seen.has(key)) other.push(members)
    seen.add(key)
  }
  return other
}

function bounded() {
  let sent = 0, last = -Infinity
  const deadline = performance.now() + 95000
  return chain => {
    const url = chain.rpc.archive
    need(new URL(url).protocol === 'https:')
    return createPublicClient({ ccipRead: false, transport: custom({
      async request({ method, params }) {
        need(['eth_getBlockByNumber', 'eth_chainId', 'eth_getBalance', 'eth_call', 'eth_getCode'].includes(method))
        const delay = last + 200 - performance.now()
        if (delay > 0) await wait(Math.ceil(delay))
        last = performance.now()
        need(++sent <= 400 && last < deadline)
        const id = sent
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000),
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? [] }) })
        need(r.status === 200 && !r.headers.has('retry-after'))
        const a = await r.json()
        need(a?.id === id && a.jsonrpc === '2.0' && !a.error && a.result != null)
        return a.result
      },
    }, { retryCount: 0 }) })
  }
}

export async function prepare(store, jobPublic) {
  need(!fs.existsSync('public') && !fs.existsSync('data/cache/extras.bad.json') && jobPublic)
  const config = await import('../lib/config.mjs')
  const otherViews = inventory(store, config)
  const dir = await stageCurrent({ work: '.', wallets: config.BASE_WALLETS, otherViews, jobPublic,
    chains: Object.values(config.CHAINS), clientOf: bounded(), fetchView: fetch })
  fs.renameSync(dir, 'public')
}
