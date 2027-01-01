// Preloaded only in replay.mjs's disposable processes, including the real scan checks.
// Never forward a request. Model log queries for quiet blocks and synthetic Base receipts.
import fs from 'node:fs'
import net from 'node:net'
import assert from 'node:assert/strict'
import { ContractFunctionZeroDataError, encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { a, b } from './replay.mjs'

assert.equal(process.cwd(), process.env.TMPDIR)
assert.ok(process.env.AERO_CONFIG && process.env.SCENARIO)
net.Socket.prototype.connect = () => process.exit(90)
let historyReads = 0
globalThis.fetch = async (url, init) => {
  const { method, params: [filter] } = JSON.parse(init.body)
  assert.equal(method, 'eth_getLogs')
  if (scenario === 'gateway-error') {
    hit('gateway-502')
    return new Response('gateway-canary 7.21 USD demo-secret\n    at fake (pool-id=874931 tx=0x' + 'ac'.repeat(32) + ')\n::warning::injected', {
      status: 502, headers: { 'x-test-token': 'header-canary' },
    })
  }
  const from = Number(filter.fromBlock), through = Number(filter.toBlock)
  if (filter.address === pool && filter.topics[0] === TOPIC.PoolCollect) {
    assert.equal(from, through)
    hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-pool-check')
    if (variant === 'unavailable') throw Error('synthetic evidence unavailable')
  }
  if (ranges && filter.address === npm) {
    const ids = [filter.topics.at(-1)].flat()
    assert.ok(ids.length <= 8 && new Set(ids).size === ids.length && ids.every(id => idsExpected.includes(id)))
    const refused = scenario !== 'range-wide' && through - from >= 1000
    pages.push([filter.topics[0] === TOPIC.Transfer ? 'transfer' : 'change', from, through, ids.map(Number), refused])
    fs.writeFileSync(process.env.AERO_FRESH ? 'fresh-pages.json' : 'safe-pages.json', JSON.stringify(pages))
    if (scenario === 'range-down' && ids.length > 1) throw Error('synthetic index unavailable')
    if (refused) return new Response('', { status: 502 })
  } else if (filter.address === npm && !process.env.SEED) {
    assert.ok(collect && from >= mint.block && through <= base && through - from < 1000)
    const type = filter.topics[3] === hex(1) ? 'transfers' : 'positions'
    assert.equal(filter.topics[type === 'transfers' ? 3 : 1], hex(1))
    hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-' + type)
    if (variant?.startsWith('batch-refund-index-') && type === 'transfers') {
      const attempt = historyReads++
      const endpoint = CHAINS.base.rpc.logs.indexOf(url)
      hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-attempt-' + attempt + '-' + endpoint)
      // The original short interval fails on both configured gateways.
      if (attempt < 2 || variant === 'batch-refund-index-down') {
        return new Response('history-canary 7.21 USD\n::error::injected', { status: 502 })
      }
      if (variant === 'batch-refund-index-gap') return Response.json({ jsonrpc: '2.0', id: 1, result: [] })
    }
  }
  if (filter.address === npm && variant === 'batch-refund-history') return Response.json({ id: 1, jsonrpc: '2.0', result: [] })
  const result = archive.filter((r) => from <= r.block && r.block <= through).flatMap((r) =>
    r.logs.filter((l) => (!filter.address || filter.address === l.address) &&
      filter.topics.every((topic, i) => !topic || [topic].flat().includes(l.topics[i])))
      .map((l) => ({ ...l, transactionHash: r.hash, transactionIndex: '0x' + r.index.toString(16),
        logIndex: '0x' + l.logIndex.toString(16), removed: false, blockHash: hex(r.block + 1),
        blockNumber: '0x' + r.block.toString(16) })))
  if (scenario === 'range-tail' && filter.address === npm && filter.topics.at(-1) === hex(9) && through >= base - 17) result.length = 0
  if (ranges && filter.address === npm) {
    const i = result.findIndex(l => l.topics[1] === hex(6) && l.topics[0] === TOPIC.IncreaseLiquidityV3)
    if (i >= 0) {
      if (scenario === 'range-missing') result.splice(i, 1)
      if (scenario === 'range-duplicate') result.push(result[i])
      if (scenario === 'range-fork') result[i].blockHash = hex(55)
      if (scenario === 'range-alien') result[i].topics = [TOPIC.IncreaseLiquidityV3, hex(9)]
    }
  }
  if (result.length) hit('logs')
  return Response.json({ id: 1, jsonrpc: '2.0', result })
}

const { CHAINS, COMPARE_CHAINS, WALLETS, USDC, WETH, AERO, ZERO, PRICE, BTC_FEED } = await import('../../lib/config.mjs')
const { clientOf } = await import('../../lib/rpc.mjs')
const { TOPIC } = await import('../../lib/abi.mjs')
const { VERSION } = await import('../../lib/scan.mjs')
const { noteCollectInput } = await import('../../lib/collect-diagnostic.mjs')
const { SAMPLE_VERSION } = await import('../../lib/pools.mjs')
const scenario = process.env.SCENARIO
if (scenario === 'gateway-error') {
  // Keep every RPC retry, shorten only its backoff inside this disposable process.
  const timer = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => timer(fn, [300, 600, 1200, 2400, 4800, 9600].includes(ms) ? 1 : ms, ...args)
}
const hit = (name) => fs.writeFileSync(name, '1')
const arrival = { late: 22605, 'on-time': 22600, midnight: 1000, 'off-grid': 22600 }[scenario]
const bridge = { 'bridge-pending': 22605, 'bridge-settled': 22600 }[scenario]

// 12:00:01 Beijing. ETH fresh = tip minus 3 blocks, OP = tip minus 10, Arc = safe minus 10.
// The safe ETH scan still has one block to go. Base and OP both extend past the cutoff.
const cutoff = 1798862401, base = 56036527
const safe = { base: base + 15, eth: 4599, op: 22608, arc: 87450 }
if (scenario === 'bridge-pending' || scenario === 'outgoing') safe.base = base - 1
const tip = { eth: 4603, op: 22618 }
const time = {
  base: (n) => cutoff + 2 * (n - base), eth: (n) => cutoff + 12 * (n - 4600) + (scenario === 'off-grid' ? 1 : 0),
  op: (n) => cutoff + 2 * (n - 22600) + (scenario === 'midnight' ? -1 : scenario === 'off-grid' ? 1 : 0), arc: (n) => cutoff + Math.floor((n - 87400) / 2),
}
const now = Date.now, start = now()
Date.now = () => (cutoff + 37) * 1000 + (now() - start)
const pool = '0x' + 'c'.repeat(40), sender = '0x' + 'd'.repeat(40)
const npm = Object.keys(CHAINS.base.npms)[0]
const gauge = '0x' + 'f'.repeat(40)
const staked = scenario === 'accrued'
const rawSwap = /^scan-(in|out|split)-(in|out)$/.exec(scenario)
const ranges = scenario.startsWith('range-')
const pages = []
const collect = ranges || scenario.startsWith('direct-collect')
const raw = Boolean(rawSwap || (collect && !ranges))
const swaps = rawSwap || ['swap', 'mixed-swap', 'mixed-dust', 'routed-swap'].includes(scenario)
const noTx = scenario === 'quiet' || scenario === 'empty'
const token = (chain, symbol) => Object.keys(chain.tokens).find((k) => chain.tokens[k].symbol === symbol)
const opUsd = token(CHAINS.op, 'USDC'), btc = token(CHAINS.base, 'cbBTC')
const wbtc = token(CHAINS.base, 'WBTC'), wbtcFeed = CHAINS.base.tokens[wbtc].price
const across = (c) => Object.keys(c.bridges).find((addr) => c.bridges[addr] === 'Across')
const word = (v) => BigInt(v).toString(16).padStart(64, '0')
const hex = (...vs) => '0x' + vs.map(word).join('')
const segmented = scenario.startsWith('range-segments')
const idsExpected = ranges ? Array.from({ length: segmented ? 17 : 9 }, (_, i) => hex(i + 1)) : []
const send = (address, from, to, amount) => ({ address, topics: [TOPIC.Transfer, hex(from), hex(to)], data: hex(amount) })
// Normal: $500 in USDC above [-204000, -202000]. WBTC: one coin below
// [64000, 66000], L = ceil(1e8 / (1.0001**-32000 - 1.0001**-33000)).
const btcLp = scenario.startsWith('lp-wbtc-')
const liquidity = btcLp ? 25776698334n : 127843719288717n
const tx = (block, from, to, logs) => ({
  block, from, to, hash: hex(block), index: 0, selector: '0x12345678', value: '0', status: 'success',
  gasCost: '0', eth: {}, logs: logs.map((l, logIndex) => ({ ...l, logIndex })),
})

// Leave the transaction outside the saved scan. Discover it through nonce, logs and receipt.
// Opening gas covers exactly one $0.01 fee. A split fill pays the same total as a single fill.
const dust = '0x' + 'e1'.repeat(20)
const gas = 4_000_000_000_000n
// Remove $100 of liquidity (ceil(1e8 / (1.0001**-101000 - 1.0001**-102000))).
// The manager directs the pool to pay this and $7 in fees straight to B.
const route = scenario.startsWith('direct-collect-route')
const variant = route ? scenario.slice('direct-collect-route-'.length) : null
const terminal = variant === 'burn'
const empty = terminal || variant === 'batch-all'
const all = variant === 'batch-all' || variant === 'batch-not-empty'
const removed = empty ? liquidity : 25568743857769n
const principal = empty ? 500_000000n : 100_000000n
const masked = ['masked', 'unavailable'].includes(variant)
const batch = variant?.startsWith('batch')
// A V3 stake has two different sources of custody. An existing NFT has to
// move from its owner to the router; a new NFT is minted there directly.
const existingStake = variant?.startsWith('batch-existing')
const refund = variant?.startsWith('batch-refund')
const inRange = refund || variant?.startsWith('batch-inrange')
const opening = inRange || ['batch-stake', 'batch-stake-extra', 'batch-stake-unmapped'].includes(variant)
const stake = existingStake || opening
const thirdParty = ['batch-stake-extra', 'batch-existing-payment', 'batch-refund-payment'].includes(variant) ? 20_000000n : 0n
const adding = existingStake || variant === 'batch-topup'
const self = ['self', 'fees', 'batch-fees'].includes(variant) || masked || opening || adding
const destination = self ? a : b
const operator = ['delegate', 'hidden', 'delegate-truncated'].includes(variant)
const metarouter = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const router = batch ? metarouter : '0x' + '91'.repeat(20)
const feesOnly = ranges || scenario === 'direct-collect-fees' || ['fees', 'batch-fees'].includes(variant) || opening || adding
const truncated = scenario === 'direct-collect-truncated'
const partialClaim = ['batch-partial', 'batch-cap'].includes(variant) || ['direct-collect-partial', 'direct-collect-short', 'direct-collect-short-fees', 'direct-collect-falling-debt'].includes(scenario)
const split = truncated || variant === 'split' || ['direct-collect-split', 'direct-collect-missed-decrease', 'direct-collect-bad-liquidity'].includes(scenario)
const wrongOwner = variant === 'owner' || ['direct-collect-wrong-owner', 'direct-collect-owner-conflict'].includes(scenario)
const payout = opening ? 0n : feesOnly || partialClaim ? 7_000000n : principal + 7_000000n
const poolTopic = toEventSelector('Collect(address,address,int24,int24,uint128,uint128)')
const burnTopic = toEventSelector('Burn(address,int24,int24,uint128,uint256,uint256)')
const tick = (v) => hex(BigInt.asUintN(256, BigInt(v)))
const extra = scenario === 'direct-collect-extra' || ['extra', 'batch-extra'].includes(variant) ? 1n : 0n
// Real managers emit ERC-4906 immediately before each corresponding action.
const metadata = { address: npm, topics: [toEventSelector('MetadataUpdate(uint256)')], data: hex(1) }
const completed = { address: metarouter, topics: [toEventSelector('BatchExecuted(address)'), hex(a)], data: '0x' }
const approval = toEventSelector('Approval(address,address,uint256)')
const managerApproval = { address: npm, topics: [approval, hex(a), hex(router), hex(1)], data: '0x' }
const allowance = { address: WETH, topics: [approval, hex(a), hex(router)], data: hex(987654321) }
const wrap = { address: WETH, topics: [TOPIC.WethDeposit, hex(sender)], data: hex(987654321) }
const unknown = { address: router, topics: [hex(999)], data: hex(999) }
const rejectedExtras = {
  approval: [managerApproval], 'unknown-log': [unknown],
  'mixed-known': [managerApproval, allowance], 'mixed-unknown': [managerApproval, unknown],
  'mixed-funds': [managerApproval, wrap], 'same-gate': [allowance, wrap],
  'mixed-wrap': [managerApproval, wrap, unknown],
  'mixed-swap': [managerApproval, { address: pool,
    topics: [toEventSelector('Swap(address,address,int256,int256,uint160,uint128,int24)'), hex(router), hex(sender)],
    data: hex(1, (1n << 256n) - 1n, 2n ** 96n, liquidity, 0) }, unknown],
  'injected-log': [{ address: router, topics: [hex(997)], data: 'private-canary 987654321\n::error::injected' }],
}
// Two different CL paths. The manager emits IncreaseLiquidity on both.
// A new position staked via depositFor collects before the gauge takes custody.
const funding = opening ? 500_000000n : 100_000000n
// floor(funding / (1.0001 ** -101000 - 1.0001 ** -102000)) in raw units.
// At sqrtP = floor(2^96 / 20000) the in-range mint consumes both coins.
// L = floor(y*Q96/(sqrtP-pa)); x = ceil(L*Q96*(pb-sqrtP)/(sqrtP*pb)).
const token0In = inRange ? 77087342386058217n : 0n
// Desired spend exceeds what the pool takes. The router returns the remainder.
const change = refund ? 2_000000n : 0n
const requested = funding + change
const upper = inRange ? -196000 : -202000
const delta = inRange ? 39029809842227n : opening ? 127843719288844n : 25568743857768n
const range = [tick(-204000), tick(upper)]
const permit = (token, amount) => ({ address: token, topics: [approval, hex(router), hex(npm)], data: hex(amount) })
const authorize = (target) => ({ address: npm, topics: [approval, hex(router), hex(target), hex(1)], data: '0x' })
const add = [
  ...(inRange ? [send(WETH, a, router, token0In)] : []),
  send(USDC, a, router, requested), permit(WETH, token0In), permit(USDC, requested),
  ...(inRange ? [send(WETH, router, pool, token0In)] : []), send(USDC, router, pool, funding),
  { address: pool, topics: [toEventSelector('Mint(address,address,int24,int24,uint128,uint256,uint256)'), hex(npm), ...range],
    data: hex(npm, delta, token0In, funding + (variant === 'batch-existing-bad-mint' ? 1n : 0n)) },
  opening ? { address: npm, topics: [TOPIC.Transfer, hex(ZERO), hex(router), hex(1)], data: '0x' } : metadata,
  { address: npm, topics: [TOPIC.IncreaseLiquidityV3, hex(1)], data: hex(delta, token0In, funding, ...range) },
  permit(WETH, 0), permit(USDC, 0),
]
// Publicly verified LeafVoter emitter on Base. All gauge and wallet data
// here, including the optional unbound tape, are synthetic.
const cap = {
  address: ['batch-inrange-imitation', 'batch-refund-voter'].includes(variant) ? dust : '0x382409fad8503fbcdbb27a4211551fa03e884078',
  topics: [toEventSelector('GaugeCapSettled(address,uint128,uint128,uint128,uint256)'), hex(gauge)],
  data: hex(3, 0, 1, 4),
}
const settled = { address: gauge, topics: [toEventSelector('GaugeSettled(uint256,uint256)')], data: hex(11, 3) }
const observation = {
  address: dust, topics: [toEventSelector('ObservationRecorded(address,uint8,uint8,uint32)'), hex(gauge)],
  data: hex(0, 1, cutoff - 50),
}
const deposit = {
  address: gauge, topics: [TOPIC.GaugeDeposit, hex(router), hex(a), hex(1)],
  data: hex(delta + (existingStake ? liquidity : 0n) + (['batch-existing-bad-total', 'batch-refund-units'].includes(variant) ? 1n : 0n)),
}
const decrease = [
  { address: pool, topics: [burnTopic, hex(npm), tick(-204000), tick(-202000)], data: hex(removed, 0, principal) },
  ...(scenario === 'direct-collect-no-decrease' ? [] : [
    ...(route ? [metadata] : []),
    { address: npm, topics: [TOPIC.DecreaseLiquidity, hex(1)], data: hex(removed, 0, principal) },
  ]),
]
const trade = collect ? tx(base - 25, operator ? sender : a, route ? router : npm, [
  ...(opening || adding ? add : []),
  ...(existingStake ? [
    { address: npm, topics: [approval, hex(a), hex(ZERO), hex(1)], data: '0x' },
    { address: npm, topics: [TOPIC.Transfer, hex(a), hex(router), hex(1)], data: '0x' },
  ] : []),
  ...(stake ? [authorize(variant === 'batch-existing-bad-approval' ? dust : gauge)] : []),
  ...(masked ? [send(WETH, a, sender, 40_000000000000000n)] : []),
  ...((feesOnly || split) ? [] : decrease),
  ...(empty || all ? [] : [{ address: pool, topics: [burnTopic, hex(npm), ...range], data: hex(0, 0, 0) }]),
  ...(payout ? [send(USDC, pool, destination, payout)] : []),
  ...(variant === 'outgoing' ? [send(USDC, a, sender, 1n)] : []),
  ...(variant === 'hidden' ? [send(USDC, sender, dust, 1n)] : []),
  ...(extra ? [send(USDC, sender, b, extra)] : []),
  ...(scenario === 'direct-collect-missing' ? [] : [{
    address: variant === 'pool' ? dust : pool, topics: [poolTopic, hex(npm), tick(-204000), tick(variant === 'ticks' ? -201000 : upper)],
    data: hex(variant === 'recipient' ? a : destination, 0, payout),
  }]),
  ...(scenario === 'direct-collect-no-manager' || variant === 'missing' ? [] : [
    ...(route && variant !== 'no-marker' ? [{
      ...metadata, address: variant === 'imitation' ? dust : npm, data: hex(variant === 'cross-marker' ? 2 : 1),
    }] : []),
    ...(variant === 'double-marker' ? [metadata] : []),
    { address: variant === 'manager' ? router : npm, topics: [TOPIC.Collect, hex(scenario === 'direct-collect-wrong-id' || variant === 'id' ? 2 : 1)], data: hex(destination, 0, payout) },
    ...(variant === 'duplicate' ? [{ address: npm, topics: [TOPIC.Collect, hex(1)], data: hex(destination, 0, payout) }] : []),
  ]),
  ...(stake ? [
    authorize(ZERO), { address: npm, topics: [TOPIC.Transfer, hex(router), hex(gauge), hex(1)], data: '0x' },
    ...(inRange ? (['batch-inrange-order', 'batch-refund-order'].includes(variant) ? [settled, cap] : [cap, settled]) : []),
    ...(variant === 'batch-inrange-tape' ? [observation] : []),
    deposit,
    ...(['batch-existing-duplicate', 'batch-refund-duplicate'].includes(variant) ? [deposit] : []),
    ...(variant === 'batch-existing-hidden' ? [send(dust, sender, router, 1n)] : []),
    ...(variant === 'batch-existing-wrap' ? [wrap] : []),
    ...(variant === 'batch-existing-oversize' ? [{ ...unknown, data: '0x' + 'a'.repeat(4098) }] : []),
  ] : []),
  ...(variant === 'batch-refund-side' ? [send(USDC, sender, a, 1n), send(USDC, a, sender, 1n)] : []),
  ...(refund ? [send(USDC, router, a, change)] : []),
  ...(variant === 'batch-refund-extra' ? [send(dust, sender, router, 1n)] : []),
  ...(variant === 'batch-refund-unknown' ? [unknown] : []),
  ...(thirdParty ? [send(USDC, sender, b, thirdParty)] : []),
  ...(variant === 'batch-stake-unmapped' ? rejectedExtras['injected-log'] : []),
  ...(batch ? [completed] : []),
  ...(variant === 'batch-duplicate' ? [completed] : []),
  ...(rejectedExtras[variant] ?? []),
  ...(terminal ? [{ address: npm, topics: [TOPIC.Transfer, hex(a), hex(ZERO), hex(1)], data: '0x' }] : []),
]) : rawSwap && tx(base - 25, a, pool, [
  send(WETH, a, pool, 10n ** 18n),
  send(USDC, pool, a, rawSwap[1] === 'split' ? 2300_000000 : 2500_000000),
  rawSwap[1] === 'out' ? send(USDC, a, sender, 200_000000) : send(USDC, rawSwap[1] === 'split' ? pool : sender, a, 200_000000),
  rawSwap[2] === 'out' ? send(dust, a, pool, 1n) : send(dust, pool, a, 1n),
])

// Independent ABI encoding of an outer batch, including the nested static tuples.
function batchInput() {
  const factory = CHAINS.base.npms[npm].factory, deadline = BigInt(cutoff)
  const max = (1n << 128n) - 1n
  const claim = encodeAbiParameters(parseAbiParameters('address, (uint256,address,uint128,uint128)'),
    [factory, [1n, variant === 'batch-target' ? a : destination, max, variant === 'batch-partial' ? payout : max]])
  const remove = encodeAbiParameters(parseAbiParameters('address, (uint256,uint128,uint256,uint256,uint256), bool'),
    [factory, [1n, all ? 0n : removed, 0n, 0n, deadline], all])
  const commands = variant === 'batch-existing-extra-command' ? '0x252904' : existingStake ? '0x2529' : opening ? '0x2429' : adding ? '0x2527' : variant === 'batch-sweep' ? '0x262704' : feesOnly ? '0x27' : '0x2627'
  const spend = [0, token0In, 0, variant === 'batch-refund-short' ? requested - 1n : requested, inRange ? 1 : 0, 1, 0, refund ? 1 : 0]
  const inputs = opening ? [hex(factory, WETH, USDC, 100, ...range, ...spend, router, 0, deadline),
    encodeAbiParameters(parseAbiParameters('address, bytes'), [gauge, hex(0)])] :
    existingStake ? [hex(factory, 1, ...spend, deadline),
      encodeAbiParameters(parseAbiParameters('address, bytes'), [gauge, hex(variant === 'batch-existing-wrong-id' ? 2 : 1)])] :
    adding ? [hex(factory, 1, ...spend, deadline), claim] : feesOnly ? [claim] : [remove, claim]
  if (variant === 'batch-sweep' || variant === 'batch-existing-extra-command') inputs.push(hex(USDC, a, 0))
  return toFunctionSelector('execute(bytes,bytes[],uint256)') +
    encodeAbiParameters(parseAbiParameters('bytes, bytes[], uint256'), [commands, inputs, deadline]).slice(2)
}

// Independent position index includes actions that a wallet-topic scan misses.
const mixedLp = scenario === 'mixed-lp' || scenario === 'mixed-lp-router'
const mint = tx(base - 50, a, scenario === 'mixed-lp-router' ? Object.keys(CHAINS.base.strategy)[0] : npm, [
  ...(mixedLp ? [send(USDC, sender, a, 200_000000)] : []),
  btcLp ? send(wbtc, a, pool, 1_00000000) : send(USDC, a, pool, 500_000000),
  { address: npm, topics: [TOPIC.Transfer, hex(ZERO), hex(a), hex(1)], data: '0x' },
  { address: npm, topics: [TOPIC.IncreaseLiquidityV3, hex(1)], data: hex(liquidity, btcLp ? 1_00000000 : 0, btcLp ? 0 : 500_000000, BigInt(tick(-204000)), BigInt(tick(-202000))) },
  ...(staked ? [
    { address: npm, topics: [TOPIC.Transfer, hex(a), hex(gauge), hex(1)], data: '0x' },
    { address: gauge, topics: [TOPIC.GaugeDeposit, hex(a), hex(a), hex(1)], data: '0x' },
  ] : []),
])
const earlier = tx(base - 30, sender, npm, decrease)
const moved = tx(base - 35, sender, npm, [
  { address: npm, topics: [TOPIC.Transfer, hex(a), hex(b), hex(1)], data: '0x' },
])
// A separate swap in the same block changes the pool, never the payer or router.
const other = { block: trade?.block, index: 1, status: 'success', from: sender, to: pool,
  hash: hex(8888), logs: [{ ...send(USDC, pool, sender, 3_000000n), logIndex: 128 }] }
const archive = [...(opening ? [] : [mint]), ...(split && scenario !== 'direct-collect-bad-liquidity' ? [earlier] : []),
  ...(scenario === 'direct-collect-wrong-owner' ? [moved] : []), ...(raw ? [trade] : []), ...(refund && variant !== 'batch-refund-pool-gap' ? [other] : []),
  ...(variant === 'batch-refund-other-holder' ? [{ ...other, logs: [
    { address: npm, topics: [TOPIC.Transfer, hex(gauge), hex(dust), hex(1)], data: '0x', logIndex: 129 },
  ] }] : [])]

// Stagger mints across a page boundary. The nine direct collections
// each pay the second wallet $7 and leave the original $500 LP intact.
if (ranges) {
  const copy = (r, block, id) => tx(block, a, npm, r.logs.map(l => l.address !== npm ? l :
    { ...l, topics: [...l.topics.slice(0, -1), id] }))
  archive.splice(0, archive.length, ...idsExpected.flatMap((id, i) =>
    [copy(mint, base - 21500 + 140 * i, id), copy(trade, base - 25 + i, id)]))
  for (const r of archive) r.ts = time.base(r.block)
}

if (process.env.SEED) {
  fs.mkdirSync('data/cache', { recursive: true })
  if (scenario === 'unused' || scenario === 'priced') {
    // Neither synthetic wallet has a position in this comparison pool.
    const sample = {
      chain: 'base', address: '0x' + 'e'.repeat(40), tickSpacing: 100, quoteSymbol: 'cbBTC', quoteDecimals: 8,
      wethFirst: true, samples: {}, tvl: { weth: '1000000000000000000', quote: '100000000' },
    }
    fs.writeFileSync('data/cache/btc-pools.json', JSON.stringify({ version: SAMPLE_VERSION, pools: { ['base:' + sample.address]: sample } }))
  }
  for (const c of Object.values(CHAINS)) {
    const txs = []
    if (c.key === 'base' && ranges) txs.push(...archive)
    else if (c.key === 'base' && !noTx) {
      if (scenario !== 'omit-deposit' && !mixedLp) txs.push(tx(base - 100, sender, USDC, [send(USDC, sender, a, 200_000000)]))
      if (scenario === 'withdraw') txs.push(tx(base - 25, a, USDC, [send(USDC, a, sender, 125_000000)]))
      if (scenario === 'unpriced-fill') txs.push(tx(base - 25, a, pool, [
        send(USDC, a, pool, 100_000000), send(USDC, a, pool, 25_000000), send(dust, pool, a, 3n),
      ]))
      if (scenario === 'between') txs.push(tx(base - 25, a, USDC, [send(USDC, a, b, 125_000000)]))
      if (scenario === 'external-incoming') txs.push(tx(base - 25, sender, USDC, [send(USDC, sender, b, 107_000000)]))
      if (scenario === 'reward') txs.push(tx(base - 25, a, gauge, [
        { address: gauge, topics: [TOPIC.DeferredEmissionsClaimed, hex(a), hex(a)], data: hex(5n * 10n ** 18n) },
        send(AERO, ZERO, a, 5n * 10n ** 18n),
      ]))
      if (swaps && !raw) txs.push(tx(base - 25, a, pool, [
        send(WETH, a, scenario === 'routed-swap' ? Object.keys(CHAINS.base.strategy)[0] : pool, 10n ** 18n),
        send(USDC, pool, a, 2500_000000),
        send(USDC, scenario === 'swap' ? pool : sender, a, 20_000000),
        ...(scenario === 'mixed-dust' ? [send(dust, a, pool, 1n)] : []),
      ]))
      if (!opening) txs.push(mint)
      if (scenario === 'direct-collect-split' || truncated || variant === 'split') txs.push(earlier)
    }
    if (bridge && ['base', 'op'].includes(c.key)) {
      const router = across(c)
      assert.ok(router)
      const marker = { address: router, topics: [hex(42)], data: '0x' }
      txs.push(c.key === 'base'
        ? tx(base - 20, a, router, [send(USDC, a, router, 100_000000), marker])
        : tx(bridge, router, opUsd, [send(opUsd, router, a, 99_000000), marker]))
    }
    if (c.key === 'op' && scenario === 'outgoing') txs.push(tx(22605, a, opUsd, [send(opUsd, a, sender, 91_000000)]))
    if (c.key === 'op' && arrival) {
      assert.ok(opUsd && arrival <= safe.op)
      txs.push(tx(arrival, sender, opUsd, [send(opUsd, sender, a, 91_000000)]))
      hit('op-deposit')
    }
    const wallets = {}
    for (const { key, address } of WALLETS) {
      const eth = String(c.key !== 'base' ? 0n : address === b ? 10n ** 18n : raw && !operator ? gas : 0n)
      wallets[key] = { address, nonce: c.key === 'base' && address === a ? 1 : 0, eth, openingEth: eth, openingBlock: c.scanFromBlock }
    }
    if (scenario === 'partial' && c.key === 'op') wallets.a.behind = { cursor: c.scanFromBlock }
    fs.writeFileSync(c.files.scan, JSON.stringify({
      version: VERSION, scannedTo: raw && c.key === 'base' ? trade.block - 1 : safe[c.key] - (c.safeLag ?? 0) - (['omit-deposit', 'gateway-error'].includes(scenario) && c.key === 'eth' ? 1 : 0),
      wallets, txs: Object.fromEntries(txs.map((x) => [x.hash, x])),
    }))
  }
}

// The hourly pass can also sample comparison-only networks. Keep them offline.
for (const c of Object.values(COMPARE_CHAINS)) clientOf(c).getBlockNumber = async () => { throw new Error('comparison unavailable') }
for (const c of Object.values(CHAINS)) {
  const k = c.key
  let closingReads = 0, receiptReads = 0, transactionReads = 0
  Object.assign(clientOf(c), {
    async getBlock({ blockTag, blockNumber } = {}) {
      const n = Number(blockNumber ?? (blockTag ? safe[k] : tip[k]))
      if (k === 'base' && variant === 'batch-existing-ambiguous-input' && n === trade.block) {
        const otherHash = hex(n + 2 ** 32)
        const blockHash = hex(n + 1)
        const identity = { from: trade.from, to: trade.to, blockNumber: BigInt(n), blockHash, transactionIndex: 1 }
        // Supply another otherwise eligible scan input before the real entry
        // reaches its refusal. It must only invalidate the single memory slot.
        noteCollectInput(c, otherHash, { ...identity, hash: otherHash, value: 0n, input: batchInput() },
          { ...identity, transactionHash: otherHash, status: 'success', logs: trade.logs })
      }
      let ts = time[k](n)
      if (scenario === 'stale' && k === 'eth' && n === tip.eth) { hit('stale'); ts -= 300 }
      return { number: BigInt(n), hash: hex(n + 1), timestamp: BigInt(ts), transactions: ranges && k === 'base' ? archive.filter(t => t.block === n).map(t => t.hash) : raw && k === 'base' && n === trade.block ? [trade] : [] }
    },
    async getTransactionCount({ address, blockNumber }) {
      return k === 'base' && address === a ? (raw && !operator && blockNumber >= trade.block ? 2 : 1) : 0
    },
    async getTransaction({ hash }) {
      assert.equal(hash, trade.hash)
      transactionReads++
      if (scenario === 'direct-collect-route-batch-existing' && process.env.AERO_COLLECT_DIAGNOSTIC && transactionReads > 1) process.exit(92)
      if (batch) {
        if (receiptReads > 1) hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-batch-proof')
        return { hash, blockNumber: BigInt(trade.block), blockHash: hex(trade.block + (['batch-fork', 'batch-existing-unbound-input', 'batch-refund-fork'].includes(variant) ? 2 : 1)), transactionIndex: trade.index,
          chainId: CHAINS.base.id, from: trade.from, to: trade.to, input: batchInput(), value: 0n }
      }
      const input = truncated ? toFunctionSelector('collect((uint256,address,uint128,uint128))') :
        variant === 'context' ? toFunctionSelector('collect(address,int24,int24,uint128,uint128)') : trade.selector
      return { from: trade.from, to: trade.to, input, value: 0n }
    },
    async getTransactionReceipt({ hash }) {
      if (ranges && k === 'base') {
        const r = archive.find(t => t.hash === hash)
        const identity = { transactionHash: hash, transactionIndex: r.index, blockHash: hex(r.block + 1), blockNumber: BigInt(r.block) }
        return { ...identity, from: r.from, to: r.to, status: 'success', gasUsed: 0n, effectiveGasPrice: 1n,
          logs: r.logs.map(l => ({ ...structuredClone(l), ...identity, removed: false })) }
      }
      assert.equal(hash, trade.hash)
      hit(process.env.AERO_FRESH ? 'fresh-receipt' : 'safe-receipt')
      // The independent index still contains both Collect events.
      const recheck = ++receiptReads > 1
      const blockHash = hex(trade.block + (variant === 'fork' ? 2 : 1))
      if (route && recheck) hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-receipt-proof')
      const thin = (variant === 'batch-refund-receipt' && recheck) || truncated || masked || terminal || (['truncated', 'delegate-truncated'].includes(variant) && !recheck)
      const logs = (thin ? trade.logs.filter((l) => l.topics[0] === TOPIC.Transfer) : trade.logs)
        .map(l => ({ ...l, transactionHash: hash, transactionIndex: 0, removed: false, blockNumber: BigInt(trade.block), blockHash }))
      return { logs, transactionHash: hash, from: trade.from, to: variant === 'entry' && recheck ? dust : trade.to,
        blockHash, status: 'success', transactionIndex: 0, blockNumber: BigInt(trade.block), gasUsed: 100000n, effectiveGasPrice: 40000000n }
    },
    async getCode({ address }) {
      if (address === gauge) return '0x363d3d373d3d3d363d73' + Object.keys(CHAINS.base.gaugeImpls)[0].slice(2) + (refund && variant !== 'batch-refund-clone' ? '5af43d82803e903d91602b57fd5bf3' : '0'.repeat(30))
      return '0x'
    },
    async getBalance({ address, blockNumber }) {
      if (raw && !operator && k === 'base' && address === a && blockNumber < trade.block) return gas
      if (k === 'arc' && address === a && blockNumber === 87401n) hit('last-at-cutoff')
      if (k === 'eth' && address === a && blockNumber === 4600n && process.argv[1]?.endsWith('invariants.test.mjs')) {
        hit('rechecked')
        if (process.env.HOLD_CHECK) {
          hit('checking')
          await new Promise(() => setInterval(() => {}, 1000))
        }
        if (scenario === 'reorg') return 1n
      }
      return k === 'base' && address === b ? 10n ** 18n : 0n
    },
    async simulateContract({ functionName }) {
      assert.equal(functionName, 'collect')
      if (partialClaim) return { result: [0n, ({
        'direct-collect-short': 0n, 'direct-collect-short-fees': 99_999999n, 'direct-collect-falling-debt': 93_000000n,
      })[scenario] ?? 100_000000n] }
      if (collect) return { result: [0n, 0n] }
      return { result: [scenario.startsWith('fees-') ? 100000n : 0n, scenario === 'changed' ? 17_000000n : 7_000000n] }
    },
    async readContract({ functionName, address, args, blockNumber }) {
      const n = Number(blockNumber)
      if (opening && address === npm && n < trade.block && ['ownerOf', 'positions'].includes(functionName)) {
        throw new ContractFunctionZeroDataError({ functionName })
      }
      switch (functionName) {
        case 'pool': return pool
        case 'gauge': return variant === 'batch-refund-impostor' ? dust : gauge
        case 'balanceOf':
          if (ranges && k === 'base' && address === USDC) {
            const done = archive.filter(r => r.block <= n && r.logs.some(l => l.topics[0] === TOPIC.Collect)).length
            const opened = archive.filter(r => r.block <= n && r.logs.some(l => l.topics[0] === TOPIC.IncreaseLiquidityV3)).length
            if (args[0] === a) return BigInt((segmented ? 9000 : 5000) - opened * 500) * 1000000n
            if (args[0] === b) return BigInt(done * 7) * 1000000n
          }
          if (refund && k === 'base') {
            if (args[0] === router) return variant === 'batch-refund-dust' && n < trade.block ? 1n : 0n
            if (args[0] === pool) return n < trade.block ? 0n : address === WETH ? token0In : funding - 3_000000n
          }
          if (scenario === 'external-incoming' && args[0] === b && k === 'base' && address === USDC && n >= base - 25) return 107_000000n
          if (collect && k === 'base' && address === USDC && n >= trade.block) {
            if (thirdParty && args[0] === b) return thirdParty
            if (args[0] === destination) return (self ? 500_000000n : 0n) + payout + extra - (adding ? funding : 0n)
            if (variant === 'outgoing' && args[0] === a) return 500_000000n - 1n
          }
          if (args[0] === b && k === 'base' && address === USDC && scenario === 'between' && n >= base - 25) return 125_000000n
          if (args[0] !== a) return 0n
          if (scenario === 'omit-op' && k === 'op' && address === opUsd && n === 22600) return 1n
          if (k === 'base') {
            if (scenario === 'unpriced-fill' && address === dust && n >= base - 25) return 3n
            if (rawSwap && address === dust) return (n < trade.block) === (rawSwap[2] === 'out') ? 1n : 0n
            if (address === USDC) {
              if (noTx) return scenario === 'empty' ? 0n : 800_000000n
              if (opening && n >= base - 100) return 1000_000000n
              if (scenario === 'offset-days' && n >= base - 21701 && n < base - 21501) return 1000_000000n
              if (['withdraw', 'omit-withdraw', 'between', 'unpriced-fill'].includes(scenario) && n >= base - 25) return 375_000000n
              if (rawSwap && n >= trade.block) return { in: 3200_000000n, out: 2800_000000n, split: 3000_000000n }[rawSwap[1]]
              if (swaps && n >= base - 25) return 3020_000000n
            }
            if (inRange && address === WETH && n < trade.block) return token0In
            if (masked && address === WETH && n < trade.block) return 40_000000000000000n
            if (address === WETH && swaps && n < base - 25) return 10n ** 18n
            if (address === AERO && scenario === 'reward' && n >= base - 25) return 5n * 10n ** 18n
          }
          if (bridge && k === 'base' && address === USDC && n >= base - 20) return 400_000000n
          if (bridge && k === 'op' && address === opUsd && n >= bridge) return 99_000000n
          if (scenario === 'outgoing' && k === 'op' && address === opUsd && n < 22605) return 91_000000n
          if (btcLp && k === 'base' && address === wbtc && n < base - 50) return 1_00000000n
          if (btcLp && k === 'base' && address === USDC && n >= base - 50) return 1000_000000n
          if (k === 'base' && address === USDC) return n < base - 100 ? 800_000000n : n < base - 50 ? 1000_000000n : 500_000000n
          if (k === 'op' && address === opUsd && arrival && n >= arrival) return 91_000000n
          if (k === 'base' && address === btc && ['priced', 'rising', 'missing', 'opening', 'recovered', 'zero-quote', 'negative', 'nonfinite'].includes(scenario)) return 1_00000000n
          return 0n
        case 'symbol': return 'UNKNOWN'
        case 'allPoolsLength': return 0n
        case 'ownerOf':
          if (scenario === 'range-owner' && args[0] === 6n && n === base - 21) return b
          if (terminal && n >= trade.block) throw Error('burned')
          if (collect && n === trade.block - 1) hit('owner-before')
          if (collect && n === trade.block) hit('owner-after')
          if (variant === 'batch-refund-owner' && n === trade.block) return b
          if (wrongOwner && n >= moved.block) return b
          return staked || (stake && n >= trade.block) ? gauge : a
        case 'stakedContains': return !refund || (n >= trade.block && !(variant === 'batch-refund-stake' && n === trade.block))
        case 'deferredEmissions': return 0n
        case 'earned': return 5n * 10n ** 18n
        case 'positions':
          if (collect) {
            const reduced = !feesOnly && n >= (split ? earlier.block : trade.block)
            let owed = (split && reduced && n < trade.block) || (partialClaim && n >= trade.block) ? 100_000000n : 0n
            // The safe Ethereum tip is 12 seconds (six Base blocks) earlier.
            const closing = n === (process.env.AERO_FRESH ? base : base - 6)
            if (closing) closingReads++
            const conflict = scenario === 'direct-collect-conflict' && closing && closingReads === 1
            if (scenario === 'direct-collect-falling-debt' && closing && closingReads > 1) owed = 93_000000n
            if (conflict) hit(process.env.AERO_FRESH ? 'fresh-conflict' : 'safe-conflict')
            if (n === trade.block && variant === 'tokens') return [0n, ZERO, USDC, WETH, 100, -204000, -202000, liquidity - removed, 0n, 0n, 0n, 0n]
            const units = opening ? delta : adding && n >= trade.block ? liquidity + delta : reduced ? liquidity - removed : liquidity
            return [0n, ZERO, WETH, USDC, 100, -204000, conflict ? -201000 : upper, units, 0n, 0n, 0n, owed]
          }
          if (btcLp) return [0n, ZERO, wbtc, USDC, 100, 64000, 66000, liquidity, 0n, 0n, 0n, 0n]
          return [0n, ZERO, scenario.startsWith('fees-') ? wbtc : WETH, USDC, 100, -204000, -202000, liquidity, 0n, 0n, 0n, 0n]
        case 'getPool':
          if (route && n === trade.block) {
            hit((process.env.AERO_FRESH ? 'fresh-' : 'safe-') + scenario + '-factory')
            if (variant === 'factory' || variant === 'batch-refund-factory') return dust
          }
          return pool
        case 'slot0':
          if (btcLp && address === pool) return [1940685714182491852533977682922n, 63972] // sqrt(600) * 2**96
          return [address === PRICE.ethPool || address === pool ? (2n ** 96n) / 20000n : 0n, -198080]
        case 'getReserves':
          if (scenario === 'no-aero' && n === base) { hit('no-aero'); return [0n, 0n] }
          return [10n ** 18n, 1_000000n]
        case 'latestRoundData':
          if (scenario === 'rising' && 'feed:' + address === BTC_FEED && n === base) return [1n, 62000_00000000n]
          if ('feed:' + address === BTC_FEED && n === base && ['missing', 'zero-quote', 'negative', 'nonfinite', 'unused'].includes(scenario)) {
            hit('missing')
            if (scenario === 'nonfinite') return [1n, Infinity]
            if (scenario === 'negative') return [1n, -1n]
            if (scenario === 'zero-quote') return [1n, 0n]
            throw new ContractFunctionZeroDataError({ functionName })
          }
          if ('feed:' + address === wbtcFeed && n === base && ['missing', 'fees-missing', 'lp-wbtc-missing', 'unused'].includes(scenario)) {
            hit('missing-wbtc')
            throw new ContractFunctionZeroDataError({ functionName })
          }
          if ('feed:' + address === BTC_FEED && n === 56014926 && ['opening', 'recovered'].includes(scenario)) {
            if (process.env.SEED) throw new ContractFunctionZeroDataError({ functionName })
            hit('retried')
            if (scenario === 'opening') throw new ContractFunctionZeroDataError({ functionName })
          }
          return [1n, 60000_00000000n]
        default: throw new Error('unmodelled chain read')
      }
    },
  })
}

// Persist a historical row with one absent feed using the production cache format.
if (process.env.SEED && ['opening', 'recovered'].includes(scenario)) {
  const { pricesAt, savePrices } = await import('../../lib/prices.mjs')
  assert.equal((await pricesAt(56014926))[BTC_FEED], null)
  await savePrices(56014926)
}

// Synthetic source only. The offline player never imports this module.
export { archive, npm, pool, gauge, router, opUsd, base }
