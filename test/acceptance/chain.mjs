// Preloaded only in replay.mjs's disposable processes, including the real scan checks.
// Never forward a request. The only raw calls are log queries for quiet Ethereum blocks.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { ContractFunctionZeroDataError } from 'viem'
import { a, b } from './replay.mjs'

assert.equal(process.cwd(), process.env.TMPDIR)
assert.ok(process.env.AERO_CONFIG && process.env.SCENARIO)
globalThis.fetch = async (_, init) => {
  assert.equal(JSON.parse(init.body).method, 'eth_getLogs')
  return Response.json({ id: 1, jsonrpc: '2.0', result: [] })
}

const { CHAINS, WALLETS, USDC, WETH, ZERO, PRICE, BTC_FEED } = await import('../../lib/config.mjs')
const { clientOf } = await import('../../lib/rpc.mjs')
const { TOPIC } = await import('../../lib/abi.mjs')
const { VERSION } = await import('../../lib/scan.mjs')
const scenario = process.env.SCENARIO
const hit = (name) => fs.writeFileSync(name, '1')
const arrival = scenario === 'late' ? 22605 : scenario === 'on-time' ? 22600 : null

// 12:00:01 Beijing. ETH fresh = tip minus 3 blocks, OP = tip minus 10, Arc = safe minus 10.
// The safe ETH scan still has one block to go. Base and OP both extend past the cutoff.
const cutoff = 1798862401, base = 56036527
const safe = { base: base + 15, eth: 4599, op: 22608, arc: 87450 }
const tip = { eth: 4603, op: 22618 }
const time = {
  base: (n) => cutoff + 2 * (n - base), eth: (n) => cutoff + 12 * (n - 4600),
  op: (n) => cutoff + 2 * (n - 22600), arc: (n) => cutoff + Math.floor((n - 87400) / 2),
}
const now = Date.now, start = now()
Date.now = () => (cutoff + 37) * 1000 + (now() - start)
const pool = '0x' + 'c'.repeat(40), sender = '0x' + 'd'.repeat(40)
const npm = Object.keys(CHAINS.base.npms)[0]
const token = (chain, symbol) => Object.keys(chain.tokens).find((k) => chain.tokens[k].symbol === symbol)
const opUsd = token(CHAINS.op, 'USDC'), btc = token(CHAINS.base, 'cbBTC')
const btcFeeds = new Set([BTC_FEED, CHAINS.base.tokens[token(CHAINS.base, 'WBTC')].price])
const word = (v) => BigInt(v).toString(16).padStart(64, '0')
const hex = (...vs) => '0x' + vs.map(word).join('')
const send = (address, from, to, amount) => ({ address, topics: [TOPIC.Transfer, hex(from), hex(to)], data: hex(amount) })
const liquidity = 127843719288717n // entirely USDC above [-204000, -202000], worth $500
const tx = (block, from, to, logs) => ({
  block, from, to, hash: hex(block), index: 0, selector: '0x12345678', value: '0', status: 'success',
  gasCost: '0', eth: {}, logs: logs.map((l, logIndex) => ({ ...l, logIndex })),
})

if (process.env.SEED) {
  fs.mkdirSync('data/cache', { recursive: true })
  for (const c of Object.values(CHAINS)) {
    const txs = []
    if (c.key === 'base') {
      if (scenario !== 'omit-deposit') txs.push(tx(base - 100, sender, USDC, [send(USDC, sender, a, 200_000000)]))
      txs.push(tx(base - 50, a, npm, [
        send(USDC, a, pool, 500_000000),
        { address: npm, topics: [TOPIC.Transfer, hex(ZERO), hex(a), hex(1)], data: '0x' },
        { address: npm, topics: [TOPIC.IncreaseLiquidityV3, hex(1)], data: hex(liquidity, 0, 500_000000, 0, 0) },
      ]))
    }
    if (c.key === 'op' && arrival) {
      assert.ok(opUsd && arrival <= safe.op)
      txs.push(tx(arrival, sender, opUsd, [send(opUsd, sender, a, 91_000000)]))
      hit('op-deposit')
    }
    const wallets = {}
    for (const { key, address } of WALLETS) {
      const eth = String(c.key === 'base' && address === b ? 10n ** 18n : 0n)
      wallets[key] = { address, nonce: c.key === 'base' && address === a ? 1 : 0, eth, openingEth: eth, openingBlock: c.scanFromBlock }
    }
    fs.writeFileSync(c.files.scan, JSON.stringify({
      version: VERSION, scannedTo: safe[c.key] - (c.safeLag ?? 0), wallets, txs: Object.fromEntries(txs.map((x) => [x.hash, x])),
    }))
  }
}

for (const c of Object.values(CHAINS)) {
  const k = c.key
  Object.assign(clientOf(c), {
    async getBlock({ blockTag, blockNumber } = {}) {
      const n = Number(blockNumber ?? (blockTag ? safe[k] : tip[k]))
      let ts = time[k](n)
      if (scenario === 'stale' && k === 'eth' && n === tip.eth) { hit('stale'); ts -= 300 }
      return { number: BigInt(n), timestamp: BigInt(ts) }
    },
    async getTransactionCount() { return 0 },
    async getCode() { return '0x' },
    async getBalance({ address, blockNumber }) {
      if (k === 'eth' && address === a && blockNumber === 4600n && process.argv[1]?.endsWith('invariants.test.mjs')) {
        hit('rechecked')
        if (scenario === 'reorg') return 1n
      }
      return k === 'base' && address === b ? 10n ** 18n : 0n
    },
    async simulateContract({ functionName }) {
      assert.equal(functionName, 'collect')
      return { result: [0n, 7_000000n] }
    },
    async readContract({ functionName, address, args, blockNumber }) {
      const n = Number(blockNumber)
      switch (functionName) {
        case 'balanceOf':
          if (args[0] !== a) return 0n
          if (k === 'base' && address === USDC) return n < base - 100 ? 800_000000n : n < base - 50 ? 1000_000000n : 500_000000n
          if (k === 'op' && address === opUsd && arrival && n >= arrival) return 91_000000n
          if (k === 'base' && address === btc && ['priced', 'missing'].includes(scenario)) return 1_00000000n
          return 0n
        case 'allPoolsLength': return 0n
        case 'ownerOf': return a
        case 'positions': return [0n, ZERO, WETH, USDC, 100, -204000, -202000, liquidity]
        case 'getPool': return pool
        case 'slot0': return [address === PRICE.ethPool || address === pool ? (2n ** 96n) / 20000n : 0n, -198080]
        case 'getReserves':
          if (scenario === 'no-aero' && n === base) { hit('no-aero'); return [0n, 0n] }
          return [10n ** 18n, 1_000000n]
        case 'latestRoundData':
          if (scenario === 'missing' && btcFeeds.has('feed:' + address) && n === base) {
            hit('missing')
            throw new ContractFunctionZeroDataError({ functionName })
          }
          return [1n, 60000_00000000n]
        default: throw new Error('unmodelled chain read')
      }
    },
  })
}
