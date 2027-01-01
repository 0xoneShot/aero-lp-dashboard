// Quick refresh only. Read the authenticated inventory, never the failed
// pass's output. Serial reads share one budget, including recovery.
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

// Only the state readers already used by lib/rpc.mjs receive wallet queries.
// Base has no configured state fallback. Never use price/log/trace-only URLs.
export function bounded() {
  let sent = 0, last = -Infinity
  const deadline = performance.now() + 95000
  const timeout = Symbol('timeout')
  return chain => {
    let url = chain.rpc.archive, recovered = false
    const headers = new Map(), fixed = new Map()
    async function send(method, params = []) {
      need(new URL(url).protocol === 'https:')
      while (performance.now() < last + 200) await wait(Math.ceil(last + 200 - performance.now()))
      last = performance.now()
      const left = Math.floor(deadline - last)
      need(++sent <= 400 && left > 0)
      const id = sent
      const signal = AbortSignal.timeout(Math.min(recovered ? 10000 : 6000, left))
      const timedOut = e => signal.aborted && e === signal.reason && e.name === 'TimeoutError'
      let r
      try {
        r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })
      } catch (e) {
        // Never route around an HTTP response, RPC error or explicit pause.
        if (timedOut(e)) throw timeout
        throw e
      }
      need(r.status === 200 && !r.headers.has('retry-after'))
      // A complete refusal may arrive before a stalled chunked stream ends.
      // Only retry an empty body or a known unfinished envelope, never a
      // parsed result, an error, or malformed JSON at EOF.
      const chunks = []
      try {
        for await (const chunk of r.body) chunks.push(chunk)
      } catch (e) {
        if (timedOut(e)) {
          const prefix = Buffer.concat(chunks).toString('utf8').trim()
          if (`{"jsonrpc":"2.0","id":${id},"result":`.startsWith(prefix)) throw timeout
        }
        throw e
      }
      const a = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
      need(!signal.aborted && performance.now() < deadline &&
        a?.id === id && a.jsonrpc === '2.0' && !a.error && a.result != null)
      if (method === 'eth_chainId') {
        need(typeof a.result === 'string' && /^0x[0-9a-f]+$/i.test(a.result) && BigInt(a.result) === BigInt(chain.id))
      }
      return a.result
    }

    function remember(tag, block) {
      const { number, hash, timestamp } = block
      need([number, hash, timestamp].every(x => typeof x === 'string'))
      need(/^0x[0-9a-f]+$/i.test(number) && /^0x[0-9a-f]+$/i.test(timestamp) &&
        /^0x[0-9a-f]{64}$/i.test(hash) && BigInt(hash) > 0n)
      if (tag !== 'safe' && tag !== 'latest') need(BigInt(number) === BigInt(tag))
      const height = BigInt(number), proof = hash.toLowerCase() + '/' + BigInt(timestamp)
      need(!headers.has(height) || headers.get(height) === proof)
      headers.set(height, proof)
    }
    return createPublicClient({ ccipRead: false, transport: custom({
      async request({ method, params }) {
        need(['eth_getBlockByNumber', 'eth_chainId', 'eth_getBalance', 'eth_call', 'eth_getCode'].includes(method))
        // Identical contract calls at a pinned height are shared by wallets.
        // Never cache block reads, including the final reorg check.
        const key = method === 'eth_call' && headers.has(BigInt(params[1])) && JSON.stringify(params)
        if (key && fixed.has(key)) return fixed.get(key)
        let result
        try {
          result = await send(method, params)
        } catch (e) {
          need(e === timeout && !recovered)
          recovered = true
          url = chain.rpc.fallbacks?.[0]?.url ?? url
          if (method !== 'eth_chainId') {
            await send('eth_chainId')
            for (const height of headers.keys()) {
              const tag = '0x' + height.toString(16)
              remember(tag, await send('eth_getBlockByNumber', [tag, false]))
            }
          }
          result = await send(method, params)
        }
        if (method === 'eth_getBlockByNumber') remember(params[0], result)
        if (key) fixed.set(key, result)
        return result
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
