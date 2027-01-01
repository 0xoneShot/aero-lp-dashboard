// No ledger, scans, price feeds or network defaults. The caller supplies a
// read-only client and the previously verified site's pool hints.
import { createHash } from 'node:crypto'
import { formatUnits, parseAbi } from 'viem'
import { npmAbi, factoryAbi, gaugeAbi, clPoolAbi, erc20Abi } from './abi.mjs'
import { headOf } from './fresh.mjs'
import { amountsForLiquidity, sqrtRatioAtTick, priceFromSqrt, priceAtTick } from './univ3.mjs'

const need = ok => { if (!ok) throw Error('CURRENT_UNAVAILABLE') }
const zero = '0x' + '0'.repeat(40)
const poolFactory = parseAbi(['function factory() view returns (address)'])
const addr = x => {
  need(/^0x[0-9a-f]{40}$/i.test(x) && x !== zero)
  return x.toLowerCase()
}
function count(n) {
  need(typeof n === 'bigint' && n >= 0n && n <= 64n)
  return Number(n)
}
// This digest binds a scheduling hint to an authenticated view. It never
// substitutes for reading the chain. No result from another block counts.
function bind(chain, npm, factory, wallet, block, cursor) {
  return createHash('sha256').update(JSON.stringify(['pool-walk-v1', chain.id, chain.key,
    npm, factory, wallet.key, addr(wallet.address), block.number, block.hash, block.at, cursor])).digest('hex')
}

// Only the site builder supplies the authenticated previous batch. With
// no discovery context the lower-level reader retains its hints-only mode.
export async function currentChain(chain, client, wallets, hints, now = Date.now, previous = [], discovery) {
  need(await client.getChainId() === chain.id)
  const number = await headOf(client, chain, true)
  need(Number.isSafeInteger(number) && number > 0)
  const blockNumber = BigInt(number)
  const head = () => client.getBlock({ blockNumber })
  const first = await head(), at = Number(first.timestamp) * 1000
  const recent = () => { const age = now() - at; need(age >= 0 && age <= 180000) }
  recent()
  need(first.number === blockNumber && /^0x[0-9a-f]{64}$/i.test(first.hash) && BigInt(first.hash) > 0n)
  const before = discovery?.proof
  if (before) {
    need(before.chain === chain.key && Number.isSafeInteger(before.number) && before.number > 0 &&
      before.number <= number && before.at <= at)
    if (before.number === number) need(before.hash === first.hash && before.at === at)
  }
  const read = (address, abi, functionName, ...args) =>
    client.readContract({ address, abi, functionName, args, blockNumber })
  const portfolios = []
  const seen = new Set()
  // Gauge bytecode is identical for wallets reading this exact chain and block.
  const codes = new Map()
  for (const wallet of wallets) {
    const owner = addr(wallet.address), balances = [], positions = []
    function balance(n, symbol, decimals) {
      need(typeof n === 'bigint' && n >= 0n)
      if (n) balances.push(formatUnits(n, decimals) + ' ' + symbol)
    }
    balance(await client.getBalance({ address: owner, blockNumber }), chain.nativeToken ? 'USDC' : 'ETH', 18)
    for (const [token, t] of Object.entries(chain.tokens)) {
      if (token !== chain.nativeToken?.address) balance(await read(token, erc20Abi, 'balanceOf', owner), t.symbol, t.decimals)
    }
    const last = previous.find(p => p.scope === wallet.key)
    const prior = [...(last?.positions ?? []), ...(last?.coverage?.unsupported ?? [])]
    const unseen = new Set(prior.filter(p => p.staked).map(p => p.gauge))
    const limited = [], unsupported = []
    for (const [npm, { factory, label }] of Object.entries(chain.npms)) {
      let walk
      async function inspect(id, gauge, sourcePool) {
        const key = npm + '/' + id
        need(typeof id === 'bigint' && id > 0n && !seen.has(key))
        seen.add(key)
        need(addr(await read(npm, npmAbi, 'ownerOf', id)) === (gauge ?? owner))
        if (gauge) need(await read(gauge, gaugeAbi, 'stakedContains', owner, id) === true)
        const [, , t0, t1, spacing, lo, hi, L] = await read(npm, npmAbi, 'positions', id)
        need(typeof L === 'bigint' && L >= 0n)
        if (!L) return
        need([lo, hi, spacing].every(Number.isInteger) && spacing > 0 && lo < hi &&
          lo >= -887272 && hi <= 887272 && !(lo % spacing) && !(hi % spacing) && addr(t0) < addr(t1))
        const pool = addr(await read(factory, factoryAbi, 'getPool', t0, t1, spacing))
        need(!gauge || pool === sourcePool)
        if (walk && gauge) walk.retained.add(pool)
        const a = chain.tokens[addr(t0)], b = chain.tokens[addr(t1)]
        if (!a || !b) {
          // Ownership and positive liquidity are proven, decimals are not.
          // No external metadata lookup, price, token amount or USD inference.
          unsupported.push({ manager: label, id: String(id), staked: !!gauge, gauge,
            tokens: [a?.symbol ?? null, b?.symbol ?? null] })
          return
        }
        const [sqrt, tick] = await read(pool, clPoolAbi, 'slot0')
        need(typeof sqrt === 'bigint' && Number.isInteger(tick) && tick >= -887272 && tick < 887272 &&
          sqrt >= sqrtRatioAtTick(tick) && sqrt <= sqrtRatioAtTick(tick + 1))
        const { amount0, amount1 } = amountsForLiquidity(sqrt, lo, hi, L)
        const price = t => priceAtTick(t, a.decimals, b.decimals)
        positions.push({ manager: label, id: String(id), staked: !!gauge, gauge, inRange: lo <= tick && tick < hi,
          amounts: formatUnits(amount0, a.decimals) + ' ' + a.symbol + ' / ' + formatUnits(amount1, b.decimals) + ' ' + b.symbol,
          units: b.symbol + '/' + a.symbol, spot: priceFromSqrt(sqrt, a.decimals, b.decimals), low: price(lo), high: price(hi) })
      }
      const held = count(await read(npm, npmAbi, 'balanceOf', owner))
      for (let i = 0; i < held; i++) await inspect(await read(npm, npmAbi, 'tokenOfOwnerByIndex', owner, BigInt(i)))
      const size = await read(factory, factoryAbi, 'allPoolsLength')
      need(typeof size === 'bigint' && size >= 0n)
      const pools = new Set()
      if (size > 32n) {
        const known = new Set((hints.get(wallet.key) ?? []).filter(p => (p.chain ?? 'base') === chain.key).map(p => addr(p.pool_address)))
        need(known.size <= 32)
        for (const p of known) if (addr(await read(p, poolFactory, 'factory')) === factory) pools.add(p)
        if (discovery) {
          const prev = last?.coverage?.limited?.find(f => f.manager === label)
          const old = prev?.cursor
          if (prev && discovery.revision === 3) {
            need(before && old && prev.binding === bind(chain,npm,factory,wallet,before,old))
            need(Number.isSafeInteger(old.index) && old.index >= 0 && old.index < old.size &&
              Number.isSafeInteger(old.size) && String(old.size) === prev.total && old.size > 32 &&
              Array.isArray(old.pinned) && old.pinned.length <= 64 && new Set(old.pinned).size === old.pinned.length)
            for (const p of old.pinned) {
              need(addr(await read(addr(p),poolFactory,'factory')) === factory)
              pools.add(addr(p))
            }
          } else need(!old)
          need(size <= BigInt(Number.MAX_SAFE_INTEGER))
          const total = Number(size), same = before?.number === number
          const index = !old || old.size > total ? total - 1 : same ? old.index :
            old.index ? old.index - 1 : total - 1
          const sample = addr(await read(factory, factoryAbi, 'allPools', BigInt(index)))
          need(addr(await read(sample,poolFactory,'factory')) === factory)
          if (same && old) need(sample === old.pool && total === old.size)
          if (old && old.size === total && old.index !== index) need(sample !== old.pool)
          walk = { index, sample, extra: !pools.has(sample), retained: new Set(), skipped: false }
          pools.add(sample)
        }
      } else {
        for (let i = 0n; i < size; i++) pools.add(addr(await read(factory, factoryAbi, 'allPools', i)))
        need(pools.size === Number(size))
      }
      for (const pool of walk ? [...pools].sort() : pools) {
        const g = await read(pool, clPoolAbi, 'gauge')
        if (g === zero) continue
        const gauge = addr(g)
        if (!codes.has(gauge)) codes.set(gauge, await client.getCode({ address: gauge, blockNumber }))
        const code = codes.get(gauge)
        const impl = /^0x363d3d373d3d3d363d73([a-f0-9]{40})5af43d82803e903d91602b57fd5bf3$/.exec(code ?? '')
        const trusted = impl && chain.gaugeImpls['0x' + impl[1]]
        // An unfamiliar implementation at a previously unknown pool is not
        // permission to query it. Existing hints and proven stakes stay strict.
        if (!trusted && walk?.extra && pool === walk.sample && !unseen.has(gauge)) {
          walk.skipped = true
          continue
        }
        need(trusted && addr(await read(gauge, gaugeAbi, 'pool')) === pool)
        const ids = await read(gauge, gaugeAbi, 'stakedValues', owner)
        need(Array.isArray(ids) && ids.length <= 64)
        // A silently truncated list must not erase a previously proven stake.
        for (const p of prior.filter(p => p.gauge === gauge)) {
          const id = BigInt(p.id)
          if (!ids.includes(id)) need(await read(gauge, gaugeAbi, 'stakedContains', owner, id) === false)
        }
        unseen.delete(gauge)
        for (const id of ids) await inspect(id, gauge, pool)
      }
      if (size > 32n) {
        const record = { manager: label, checked: pools.size - Number(walk?.skipped ?? false), total: String(size) }
        if (walk) {
          const pinned = [...walk.retained].sort()
          need(pinned.length <= 64)
          record.cursor = { index: walk.index, size: Number(size), pool: walk.sample, pinned, skipped: walk.skipped }
          record.binding = bind(chain,npm,factory,wallet,{number,hash:first.hash,at},record.cursor)
        }
        limited.push(record)
      }
    }
    need(!unseen.size)
    const partial = limited.length > 0 || unsupported.length > 0
    portfolios.push({ scope: wallet.key, balances, positions, partial,
      ...(partial ? { coverage: { limited, unsupported } } : {}) })
  }
  const end = await head()
  need(end.number === first.number && end.timestamp === first.timestamp && end.hash === first.hash)
  recent()
  return { chain: chain.key, label: chain.label, number, hash: first.hash, at, portfolios }
}
