// Hand-made transactions for situations the real history has not hit yet.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLedger, owedPrincipal, positionsAt, gaugesAt, isExternal, accountKind } from '../lib/ledger.mjs'
import { reconcileEvent, ReconciliationError } from '../lib/reconcile.mjs'
import { linkDirectCollects } from '../lib/collect.mjs'
import { costLinks } from '../lib/alerts.mjs'
import { escrowAt, cowOrder } from '../lib/orders.mjs'
import { TOPIC } from '../lib/abi.mjs'
import { USDC, WETH, AERO, ZERO } from '../lib/config.mjs'

// Two made-up wallets; the real ones are never named in the code.
const WA = '0x00000000000000000000000000000000000000a1'
const WB = '0x00000000000000000000000000000000000000b2'
const WALLETS = [{ key: 'a', label: 'A', address: WA }, { key: 'b', label: 'B', address: WB }]
const NPM = '0x4857db576ee0e45f10525ec59527bfd10beec60b'
const GAUGE = '0x14018f5afaeca44bb49d5036267d836723b57c91'
const FAKE = '0x000000000000000000000000000000000000dead'
const EOA = '0x00000000000000000000000000000000000000e0'
const POOL = '0x2a430bebd2082d8e05d56d64dede8944279bbc24'

const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0')
const num = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0')
const words = (...xs) => '0x' + xs.map((x) => (typeof x === 'string' ? pad(x) : num(x)).slice(2)).join('')
const transfer = (token, from, to, amt) => ({ address: token, topics: [TOPIC.Transfer, pad(from), pad(to)], data: num(amt) })
const nft = (from, to, id) => ({ address: NPM, topics: [TOPIC.Transfer, pad(from), pad(to), num(id)], data: '0x' })
const increase = (id, liq, a0, a1) => ({ address: NPM, topics: [TOPIC.IncreaseLiquidityV3, num(id)], data: words(liq, a0, a1, 0, 0) })
const decrease = (id, liq, a0, a1) => ({ address: NPM, topics: [TOPIC.DecreaseLiquidity, num(id)], data: words(liq, a0, a1) })
const collect = (id, to, a0, a1) => ({ address: NPM, topics: [TOPIC.Collect, num(id)], data: words(to, a0, a1) })
const claim = (gauge, account, id, recipient, amt) => ({ address: gauge, topics: [TOPIC.EmissionsClaimed, pad(account), num(id), pad(recipient)], data: num(amt) })
const deferredClaim = (account, recipient, amt) => ({ address: GAUGE, topics: [TOPIC.DeferredEmissionsClaimed, pad(account), pad(recipient)], data: num(amt) })
const deposit = (gauge, user, id) => ({ address: gauge, topics: [TOPIC.GaugeDeposit, pad(EOA), pad(user), num(id)], data: num(1) })

function ledgerOf(txs, { eoas = [], overrides = {}, wallets = WALLETS, seed = [] } = {}) {
  const state = {
    wallets: { a: { openingBlock: 0, openingEth: '0' }, b: { openingBlock: 0, openingEth: '0' } },
    txs: Object.fromEntries(txs.map((t, i) => [t.hash, { block: t.block ?? 100 + i, index: 0, ts: 0, from: t.from ?? EOA, to: t.to ?? EOA, selector: '0x12345678', value: '0', status: 'success', gasCost: '0', eth: {}, ...t, logs: t.logs.map((l, j) => ({ ...l, logIndex: j })) }])),
  }
  const eoa = new Set(eoas)
  return buildLedger(state, (a) => (eoa.has(a) ? 'eoa' : 'contract'), { gaugeOk: (a) => a === GAUGE, overrides, wallets, seed })
}
const legsOf = (L, k, hash) => L[k].events.find((e) => e.hash === hash)?.legs.map((g) => `${g.asset === 'ETH' ? 'ETH' : g.asset.slice(0, 6)}:${g.amount}:${g.cls}${g.review ? ':review' : ''}`) ?? []

test('direct collect needs matching ownership, ticks, token amounts, order and a unique payout', async () => {
  const pair = { pool: POOL, tickLower: 100, tickUpper: 200, token0: WETH, token1: USDC }
  const range = (topic) => [topic, pad(NPM), num(100), num(200)]
  const pool = { address: POOL, topics: range(TOPIC.PoolCollect), data: words(WB, 3, 7) }
  const manager = collect(1, WB, 3, 7)
  const pay0 = transfer(WETH, POOL, WB, 3), pay1 = transfer(USDC, POOL, WB, 7)
  const payout = [pay0, pay1, pool, manager]
  async function check(logs, { gauge, wallet = WA, actual = wallet, caller = WA, force, prior = [], other = [], single = false } = {}) {
    const tx = (block, from, list) => ({
      hash: num(block), from, to: NPM, block, index: 0, status: 'success', logs: list.map((l, logIndex) => ({ ...l, logIndex })),
    })
    const mint = tx(99, wallet, [transfer(USDC, wallet, POOL, 50), nft(ZERO, wallet, 1), increase(1, 10, 0, 50),
      ...(gauge ? [nft(wallet, gauge, 1), deposit(gauge, wallet, 1)] : [])])
    const history = [mint, ...prior.map((x) => tx(100, EOA, x.logs)), tx(101, caller, logs)]
    const receipts = Object.fromEntries(history.map((r) => [r.hash, r]))
    const overrides = { [num(101)]: force }
    const wallets = single ? WALLETS.filter((w) => w.address === wallet) : WALLETS
    const ledger = ledgerOf(history, { wallets, seed: other, overrides })
    for (const w of wallets) for (const e of ledger[w.key].events) Object.assign(e, { chain: 'base', chainBlock: e.block })
    const chain = { ...CHAINS.base, scanFromBlock: 98 }
    const evidence = {
      through: 102, owedAt: ledger.owedAt, read: (fn) => fn(),
      positionDebt: { get: () => [0n, 0n] },
      snapshots: new Map([[wallet, { 102: { block: 102, positions: [{ npm: NPM, tokenId: '1', ...pair, liquidity: prior.length ? 8n : 10n,
        tickSpacing: 100, tick: 0, sqrtP: 2n ** 96n, inRange: false, amount0: 0n, amount1: 0n, fees0: 0n, fees1: 0n,
        staked: false, gauge: null, pending: 0n }] } }]]),
      client: {
        simulateContract: () => ({ result: [0n, 0n] }),
        readContract: ({ functionName, blockNumber }) => {
          if (functionName === 'ownerOf') return actual
          if (functionName === 'getPool') return POOL
          if (functionName === 'slot0') return [2n ** 96n, 0]
          return [0n, ZERO, WETH, USDC, 100, 100, 200, prior.length ? 8n : 10n, 0n, 0n, 0n, prior.length && blockNumber === 100n ? 5n : 0n]
        },
      },
      logRequest: (filter) => history.flatMap((r) => r.logs.filter((l) => l.address === NPM &&
        filter.topics.every((s, i) => !s || [s].flat().includes(l.topics[i]))).map((l) => ({
        ...l, transactionHash: r.hash, blockNumber: num(r.block), blockHash: num(r.block + 1), transactionIndex: num(0), logIndex: num(l.logIndex), removed: false,
      }))),
    }
    await linkDirectCollects({ chain, wallets, ledger, receipts, pairOf: () => pair, overrides, evidence })
    for (const w of wallets) for (const e of ledger[w.key].events) {
      const paired = (xs) => xs.map((x) => ({ ...x, ...pair }))
      const flows = e.legs.filter((g) => isExternal(g.cls)).map((g) => ({ ...g, kind: g.cls, chain: 'base', hash: e.hash, block: e.block }))
      reconcileEvent(e, { chain, wallet: w, flows, liquidity: paired(e.lp), fees: paired(e.fees), owed: paired(e.owed), orders: [] })
    }
    return ledger
  }
  const direct = await check(payout)
  assert.deepEqual(direct.a.events.at(-1).legs.map((g) => [g.cls, g.cp, g.amount]), [['between', WB, -3n], ['between', WB, -7n]])
  assert.deepEqual(direct.b.events[0].legs.map((g) => [g.cls, g.cp, g.amount]), [['between', WA, 3n], ['between', WA, 7n]])
  const prior = [{ hash: 'before', logs: [decrease(1, 2, 0, 5)] }]
  const later = (await check(payout, { prior })).a.events.at(-1)
  assert.equal(later.owed[0].amount1, -5n)
  assert.deepEqual(later.fees.map((f) => [f.amount0, f.amount1]), [[3n, 2n]])
  // An approved operator sending the owner their own fees makes no transfer.
  const own = await check(payout, { wallet: WB })
  assert.deepEqual(own.b.events.at(-1).legs.map((g) => g.cls), ['internal', 'internal'])
  for (const caller of [WB, EOA]) {
    const options = { wallet: WB, caller, single: true }
    const solo = await check(payout, { ...options, prior })
    assert.deepEqual(solo.b.events.at(-1).fees.map((f) => [f.amount0, f.amount1]), [[3n, 2n]])
    await assert.rejects(check(payout, { ...options, actual: WA }), /unverified position history/)
    await assert.rejects(check([pay0, transfer(USDC, FAKE, WB, 7), pool, manager], options), /unverified direct collect/)
    await assert.rejects(check([pay0, pay1, pool], options), /unverified direct collect/)
  }
  for (const caller of [WA, EOA]) await assert.rejects(check(payout, { wallet: WB, actual: WA, caller }), /unverified position history/)
  for (const options of [{ gauge: GAUGE }, { force: { a: 'transfer' } }, { force: { b: 'transfer' } }]) {
    await assert.rejects(check(payout, options), /unverified direct collect/)
  }
  const burn = { address: POOL, topics: range(TOPIC.PoolBurn), data: words(2, 0, 5) }
  // An apparent operator collection cannot explain a different owner's decrease.
  await assert.rejects(check([burn, decrease(1, 2, 0, 5), pay0, pay1, pool, collect(2, WB, 3, 7)],
    { other: [{ wallet: WB, npm: NPM, tokenId: '2' }] }), /unverified direct collect/)
  for (const logs of [
    [pay0, pay1, { ...pool, address: FAKE }, manager], [pay0, pay1, { ...pool, data: words(WA, 3, 7) }, manager],
    [pay0, pay1, { ...pool, topics: [TOPIC.PoolCollect, pad(NPM), num(99), num(200)] }, manager],
    [pay0, pay1, { ...pool, topics: [TOPIC.PoolCollect, pad(FAKE), num(100), num(200)] }, manager],
    [pay0, transfer(USDC, POOL, WB, 6), pool, manager], [pay0, transfer(USDC, FAKE, WB, 7), pool, manager],
    [pay1, pool, manager], [pay0, pay1, manager, pool], [...payout, pool], [...payout, manager],
    [...payout, transfer(USDC, WA, EOA, 1)], [...payout, burn, decrease(1, 2, 0, 5)],
    [burn, decrease(1, 2, 0, 6), ...payout], [decrease(1, 2, 0, 5), ...payout],
  ]) await assert.rejects(check(logs), /unverified direct collect/)
})

test('a routed claim without a unique position remains unverified before checking its context', async () => {
  const hash = num(101), blockHash = num(102)
  const receipt = { hash, status: 'success', block: 101, index: 0, from: WA, to: EOA, value: '0' }
  const logs = [collect(1, WB, 0, 7), { address: POOL, topics: [TOPIC.PoolCollect], data: words(WB, 0, 7) }]
    .map((l, logIndex) => ({ ...l, logIndex, transactionHash: hash, transactionIndex: 0, blockNumber: 101n, blockHash, removed: false }))
  const proof = { ...receipt, logs, transactionHash: hash, transactionIndex: 0, blockNumber: 101n, blockHash }
  const evidence = { read: (fn) => fn(), client: { getTransactionReceipt: () => proof } }
  await assert.rejects(linkDirectCollects({
    chain: CHAINS.base, wallets: WALLETS, ledger: {}, receipts: { [hash]: { ...receipt, logs } }, evidence,
  }), (e) => ReconciliationError.diagnostic(e) === 'ATTRIBUTION lib/collect.mjs#linkDirectCollects')
})

test('manager payments need evidence even when no position topic survives', async () => {
  const movement = transfer(USDC, POOL, WB, 107)
  const receipt = { status: 'success', from: WA, to: NPM, logs: [movement] }
  const check = (changes) => linkDirectCollects({
    chain: CHAINS.base, wallets: WALLETS, receipts: { tx: { ...receipt, ...changes } }, ledger: {},
    evidence: { snapshots: new Map([[WA, { 101: { positions: [{ pool: POOL }] } }]]) },
  })
  for (const selector of ['0xfc6f7865', '0xac9650d8', '0x12345678']) {
    for (const from of [WA, WB, EOA]) await assert.rejects(check({ selector, from }), /unverified direct collect/)
    await check({ to: USDC, from: EOA, selector, logs: [transfer(USDC, EOA, WB, 107)] })
  }
  await assert.rejects(check({ to: EOA, logs: [movement, collect(1, WB, 0, 107)] }), /unverified direct collect/)
  await assert.rejects(check({ to: EOA, logs: [movement] }), /unverified direct collect/)
  await assert.rejects(check({ from: WB, to: POOL, selector: '0x4f1eb3d8' }), /unverified direct collect/)
  await check({ from: WB, to: POOL, selector: '0x12345678' })
  const spoof = { address: FAKE, topics: [TOPIC.PoolCollect, pad(NPM), num(100), num(200)], data: words(WB, 0, 107) }
  await check({ from: EOA, to: FAKE, selector: '0x4f1eb3d8', logs: [spoof, transfer(FAKE, FAKE, WB, 107)] })
  await assert.rejects(check({ from: EOA, to: FAKE, logs: [{ ...spoof, address: POOL }] }), /unverified direct collect/)
  await assert.rejects(check({ from: EOA, to: FAKE, logs: [spoof, transfer(USDC, FAKE, WB, 107)] }), /unverified direct collect/)
  await assert.rejects(check({ selector: '0xfc6f7865', logs: [] }), /unverified direct collect/)
  for (const logs of [[nft(WA, WB, 1)], [transfer(USDC, WA, POOL, 107)], [transfer(USDC, WA, WA, 1)], [transfer(USDC, POOL, WB, 0)]]) {
    await check({ selector: '0xac9650d8', logs })
  }
})

test('principal removed in one transaction and collected in a later one is not a fee', () => {
  const L = ledgerOf([
    { hash: '0x01', from: WB, logs: [nft(ZERO, WB, 7), increase(7, 1000, 10n ** 18n, 2000_000000n)] },
    { hash: '0x02', from: WB, logs: [decrease(7, 1000, 10n ** 18n, 2000_000000n)] },
    { hash: '0x03', from: WB, logs: [collect(7, WB, 10n ** 18n + 5n, 2000_000000n + 3_000000n), transfer(WETH, POOL, WB, 10n ** 18n + 5n), transfer(USDC, POOL, WB, 2003_000000n)] },
  ])
  const fees = L.b.events.flatMap((e) => e.fees)
  assert.deepEqual(fees.map((f) => [f.amount0, f.amount1]), [[5n, 3_000000n]])
  assert.deepEqual(owedPrincipal(L.owedAt, NPM, '7', 101), { block: 101, owed0: 10n ** 18n, owed1: 2000_000000n })
  assert.equal(owedPrincipal(L.owedAt, NPM, '7', 102).owed0, 0n)
})

test('a position moved between the wallets is a transfer between them, and later fees belong to the new owner', () => {
  const L = ledgerOf([
    { hash: '0x11', from: WA, logs: [nft(ZERO, WA, 8), increase(8, 1000, 1n, 1n)] },
    { hash: '0x12', from: WA, logs: [nft(WA, WB, 8)] },
    { hash: '0x13', from: WB, logs: [collect(8, WB, 0n, 25_000000n), transfer(USDC, POOL, WB, 25_000000n)] },
  ])
  assert.deepEqual(L.a.events.find((e) => e.hash === '0x12').nftMoves.map((m) => [m.dir, m.cls]), [['out', 'between']])
  assert.deepEqual(L.b.events.find((e) => e.hash === '0x12').nftMoves.map((m) => [m.dir, m.cls]), [['in', 'between']])
  assert.equal(L.a.events.flatMap((e) => e.fees).length, 0)
  assert.deepEqual(L.b.events.flatMap((e) => e.fees).map((f) => f.amount1), [25_000000n])
})

test('a position first seen arriving from outside is money in; one returned by a gauge or sent by the other wallet is not', () => {
  const L = ledgerOf([
    { hash: '0x21', logs: [nft(EOA, WA, 31)] }, // minted before the scanned history, by someone else
    { hash: '0x22', from: WA, logs: [nft(GAUGE, WA, 32)] }, // the wallet's own position, unstaked
    { hash: '0x23', from: WB, logs: [nft(WB, WA, 33)] }, // from the other wallet
    { hash: '0x24', from: WA, logs: [nft(WA, EOA, 31)] },
  ])
  const moves = (k, h) => L[k].events.find((e) => e.hash === h)?.nftMoves.map((m) => [m.dir, m.cls, m.cp]) ?? []
  assert.deepEqual(moves('a', '0x21'), [['in', 'transfer', EOA]])
  assert.deepEqual(moves('a', '0x22'), [])
  assert.deepEqual(moves('a', '0x23'), [['in', 'between', WB]])
  assert.deepEqual(moves('b', '0x23'), [['out', 'between', WA]])
  assert.deepEqual(moves('a', '0x24'), [['out', 'transfer', EOA]])
})

test('an outsider collecting and then sending a position in one transaction: money in, and the collect is not our fee', () => {
  const L = ledgerOf([
    { hash: '0x26', logs: [collect(34, EOA, 5n, 7n), nft(EOA, WA, 34)] },
    { hash: '0x27', from: WA, logs: [collect(34, WA, 0n, 9_000000n), transfer(USDC, POOL, WA, 9_000000n)] },
  ])
  assert.deepEqual(L.a.events.find((e) => e.hash === '0x26').nftMoves.map((m) => [m.dir, m.cls]), [['in', 'transfer']])
  assert.deepEqual(L.a.events.flatMap((e) => e.fees).map((f) => [f.amount0, f.amount1]), [[0n, 9_000000n]])
})

test('unpriced tokens: an order filled by a settlement contract counts, airdrop spam and fake sends do not', () => {
  const NV = '0xb20000000000000000000078ee7ce2fe4908108c', SPAM = '0x00000000000000000000000000000000000005aa'
  const SETTLE = '0x2ad5004c60e16e54d5007c80ce329adde5b51ef5' // 1inch settlement, in STRATEGY
  const L = ledgerOf([
    { hash: '0x31', logs: [transfer(NV, SETTLE, WA, 25n * 10n ** 8n)] }, // someone else's transaction fills WA's order
    { hash: '0x32', logs: [transfer(SPAM, FAKE, WA, 10n ** 21n)] },
    { hash: '0x33', logs: [transfer(SPAM, WA, FAKE, 10n ** 21n)] }, // a fake "sent from you"
  ])
  assert.deepEqual(L.a.unpriced, [NV])
  assert.deepEqual(L.a.warnings.map((w) => w.hash), ['0x31'])
})

test('a reward event without the AERO actually paid is ignored', () => {
  const L = ledgerOf([{ hash: '0x21', logs: [claim(GAUGE, WA, 1, WA, 10n ** 30n)] }])
  assert.equal(L.a.events.flatMap((e) => e.rewards).length, 0)
  assert.equal(L.a.warnings.length, 1)
})

test('reward events from a contract that is not a gauge are ignored', () => {
  const L = ledgerOf([{ hash: '0x22', logs: [claim(FAKE, WA, 1, WA, 5n), transfer(AERO, ZERO, WA, 5n)] }])
  assert.equal(L.a.events.flatMap((e) => e.rewards).length, 0)
})

test('deferred rewards paid later count as claimed', () => {
  const L = ledgerOf([{ hash: '0x23', from: WA, logs: [deferredClaim(WA, WA, 40n * 10n ** 18n), transfer(AERO, ZERO, WA, 40n * 10n ** 18n)] }])
  assert.deepEqual(L.a.events[0].rewards.map((r) => r.amount), [40n * 10n ** 18n])
  assert.deepEqual(legsOf(L, 'a', '0x23'), [`0x3f5b:${40n * 10n ** 18n}:reward`])
})

test('a reward claimed to the other wallet is earned by the claimer and moved between them', () => {
  const A = 7n * 10n ** 18n
  const L = ledgerOf([{ hash: '0x24', from: WA, logs: [claim(GAUGE, WA, 1, WB, A), transfer(AERO, ZERO, WB, A)] }])
  assert.deepEqual(L.a.events[0].rewards.map((r) => r.amount), [A])
  assert.deepEqual(legsOf(L, 'a', '0x24'), [`0x3f5b:${-A}:between`])
  assert.deepEqual(legsOf(L, 'b', '0x24'), [`0x3f5b:${A}:between`])
})

test('a fake gauge cannot add a position', () => {
  const L = ledgerOf([{ hash: '0x31', logs: [nft(EOA, FAKE, 999), deposit(FAKE, WA, 999)] }])
  assert.equal(L.a.positions.length, 0)
})

test('money in from an unknown contract counts as money in and is flagged', () => {
  const L = ledgerOf([{ hash: '0x41', logs: [transfer(USDC, FAKE, WB, 10_000_000000n)] }])
  assert.deepEqual(legsOf(L, 'b', '0x41'), ['0x8335:10000000000:transfer:review'])
  assert.equal(L.b.events[0].review, true)
})

test('money from an exchange account is money in; a swap with a market maker is not', () => {
  const L = ledgerOf([
    { hash: '0x42', logs: [transfer(USDC, EOA, WB, 1500_000000n)] },
    { hash: '0x43', from: WB, logs: [transfer(WETH, WB, EOA, 10n ** 18n), transfer(USDC, EOA, WB, 2300_000000n)] },
  ], { eoas: [EOA] })
  assert.deepEqual(legsOf(L, 'b', '0x42'), ['0x8335:1500000000:transfer'])
  assert.deepEqual(legsOf(L, 'b', '0x43'), [`0x4200:${-(10n ** 18n)}:internal`, '0x8335:2300000000:internal'])
})

test('a one-way transfer through a known router is a move inside the strategy', () => {
  const L = ledgerOf([{ hash: '0x44', from: WA, logs: [transfer(USDC, '0x2ad5004c60e16e54d5007c80ce329adde5b51ef5', WA, 10664_683864n)] }])
  assert.deepEqual(legsOf(L, 'a', '0x44'), ['0x8335:10664683864:internal'])
})

test('a hand correction overrides the rules', () => {
  const L = ledgerOf([{ hash: '0x45', logs: [transfer(USDC, FAKE, WB, 5n)] }], { overrides: { '0x45': { b: 'internal' } } })
  assert.deepEqual(legsOf(L, 'b', '0x45'), ['0x8335:5:internal'])
})

test('native ETH legs: a tagged send to a wallet with no code names the sender', () => {
  const L = ledgerOf([{ hash: '0x51', from: EOA, to: WB, eth: { [WB]: { delta: '2000000000000000000', legs: [{ cp: EOA, value: '2000000000000000000' }] } }, logs: [] }], { eoas: [EOA] })
  assert.deepEqual(legsOf(L, 'b', '0x51'), ['ETH:2000000000000000000:transfer'])
})

import { assignEth } from '../lib/scan.mjs'

test('ETH split: a tagged send to an account with no code needs no trace', async () => {
  const rec = { hash: '0x61', block: 1, from: EOA, to: WB, selector: '0x7a290ba4', value: '2000', status: 'success', gasCost: '0', eth: {} }
  await assignEth([rec], WB, 2000n, false)
  assert.deepEqual(rec.eth[WB], { delta: '2000', legs: [{ cp: EOA, value: '2000' }] })
})

test('ETH split: a reverted own transaction only pays gas', async () => {
  const rec = { hash: '0x62', block: 1, from: WB, to: POOL, selector: '0x12345678', value: '500', status: 'reverted', gasCost: '7', eth: {} }
  await assignEth([rec], WB, -7n, false)
  assert.deepEqual(rec.eth[WB], { delta: '-7', legs: [] })
})

test('ETH split: a payment from someone else\'s transaction in the same block is reported, then counted once that transaction is known', async () => {
  const own = (hash, index, gas) => ({ hash, block: 1, index, from: WB, to: POOL, selector: '0x12345678', value: '0', status: 'success', gasCost: gas, eth: {} })
  const relayed = { hash: '0x65', block: 1, index: 0, from: EOA, to: POOL, selector: '0x04cf862f', value: '0', status: 'success', gasCost: '50', eth: {} }
  const paying = { '0x63': { from: POOL, to: WB, value: '900', type: 'CALL' }, '0x64': { from: WB, to: POOL, value: '100', type: 'CALL' }, '0x65': { from: POOL, to: WB, value: '333', type: 'CALL' } }
  const trace = async (h) => paying[h]
  const recs = [own('0x63', 1, '10'), own('0x64', 2, '20')]
  await assert.rejects(assignEth(recs, WB, 1103n, false, trace), (e) => e.unexplained === 333n)
  await assignEth([relayed, ...recs], WB, 1103n, false, trace)
  assert.deepEqual(relayed.eth[WB], { delta: '333', legs: [{ cp: POOL, value: '333' }], traced: true })
  assert.equal(recs[0].eth[WB].delta, '890')
  assert.equal(recs[1].eth[WB].delta, '-120')
})

// Native-ETH limit orders: the ETH sits in a contract made for the order until a fill or a refund.
const FACTORY = '0xe12e0f117d23a5ccc57f8935cd8c4e80cd91ff01'
const ORDER = '0x00000000000000000000000000000000000c1013'
const RESOLVER = '0x00000000000000000000000000000000000ad3b6'
const TAKER = '0x0000000000000000000000000000000000007a4e'
const SETTLEMENT = '0x2ad5004c60e16e54d5007c80ce329adde5b51ef5'
const ETH2 = 2n * 10n ** 18n
const ethLeg = (w, cp, v) => ({ [w]: { delta: v.toString(), legs: [{ cp, value: v.toString() }] } })
const wethDeposit = (dst, amt) => ({ address: WETH, topics: [TOPIC.WethDeposit, pad(dst)], data: num(amt) })
const wethWithdrawal = (src, amt) => ({ address: WETH, topics: [TOPIC.WethWithdrawal, pad(src)], data: num(amt) })
const orderCreated = (factory, maker, order, amt) => ({ address: factory, topics: [TOPIC.NativeOrderCreated], data: words(maker, 0xabcn, order, amt) })
const createOrder = (hash, factory = FACTORY, maker = WA) => ({ hash, from: WA, to: factory, eth: ethLeg(WA, factory, -ETH2), logs: [wethDeposit(ORDER, ETH2), orderCreated(factory, maker, ORDER, ETH2)] })

test('a native-ETH order filled later: both sides are moves inside the strategy, and the ETH waiting counts as held', () => {
  const L = ledgerOf([
    createOrder('0x71'),
    { hash: '0x72', from: EOA, to: SETTLEMENT, logs: [transfer(WETH, ORDER, TAKER, ETH2), transfer(USDC, SETTLEMENT, WA, 5000_000000n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0x71'), [`ETH:${-ETH2}:internal`])
  assert.deepEqual(legsOf(L, 'a', '0x72'), ['0x8335:5000000000:internal'])
  assert.equal(escrowAt(L.a.escrow, 99), 0n)
  assert.equal(escrowAt(L.a.escrow, 100), ETH2)
  assert.equal(escrowAt(L.a.escrow, 101), 0n)
  assert.deepEqual(L.b.escrow, [])
})

test('a native-ETH order refunded by a resolver or cancelled by the wallet: the ETH coming back is not money in', () => {
  const L = ledgerOf([
    createOrder('0x73'),
    { hash: '0x74', from: EOA, to: RESOLVER, eth: ethLeg(WA, RESOLVER, ETH2 - 10n ** 15n), logs: [wethWithdrawal(ORDER, ETH2)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0x74'), [`ETH:${ETH2 - 10n ** 15n}:internal`])
  assert.equal(escrowAt(L.a.escrow, 101), 0n)
  const M = ledgerOf([createOrder('0x75'), { hash: '0x76', from: WA, to: ORDER, eth: ethLeg(WA, ORDER, ETH2), logs: [wethWithdrawal(ORDER, ETH2)] }])
  assert.deepEqual(legsOf(M, 'a', '0x76'), [`ETH:${ETH2}:internal`])
})

test('an order contract counts only from the real factory and for its maker', () => {
  for (const tx of [createOrder('0x77', FAKE), createOrder('0x77', FACTORY, WB)]) {
    const L = ledgerOf([tx, { hash: '0x78', from: EOA, to: RESOLVER, eth: ethLeg(WA, RESOLVER, ETH2), logs: [wethWithdrawal(ORDER, ETH2)] }])
    assert.deepEqual(legsOf(L, 'a', '0x78'), [`ETH:${ETH2}:transfer:review`])
    assert.equal(escrowAt(L.a.escrow, 100), 0n)
  }
})

test('a CoW order of native ETH and its fill are moves inside the strategy', () => {
  const ETHFLOW = '0xba3cb449bd2b4adddbc894d8697f5170800eadec', GPV2 = '0x9008d19f58aabd9ed0d60971565aa8510560ab41'
  const L = ledgerOf([
    { hash: '0x79', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [] },
    { hash: '0x7a', from: EOA, to: GPV2, logs: [transfer(USDC, GPV2, WA, 5000_000000n)] },
    { hash: '0x7b', from: EOA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, ETH2), logs: [] },
  ])
  assert.deepEqual(['0x79', '0x7a', '0x7b'].map((h) => legsOf(L, 'a', h)), [[`ETH:${-ETH2}:internal`], ['0x8335:5000000000:internal'], [`ETH:${ETH2}:internal`]])
})

test('a position is read for the blocks it exists in, with the gauges it could be in by then', () => {
  const L = ledgerOf([
    { hash: '0x81', block: 100, from: WA, logs: [nft(ZERO, WA, 9), increase(9, 1000, 1n, 1n)] },
    { hash: '0x82', block: 102, from: WA, logs: [nft(WA, GAUGE, 9), deposit(GAUGE, WA, 9)] },
    { hash: '0x83', block: 105, from: WA, logs: [nft(GAUGE, WA, 9), decrease(9, 1000, 1n, 1n), collect(9, WA, 1n, 1n), nft(WA, ZERO, 9)] },
    // Already staked before the scan: handed back by the gauge, so read from the start.
    { hash: '0x84', block: 103, from: WB, logs: [nft(GAUGE, WB, 10)] },
    // Bought from an outsider: nobody's here before it arrived.
    { hash: '0x85', block: 104, from: EOA, logs: [nft(EOA, WB, 11)] },
  ])
  const ids = (k, b) => positionsAt(L[k].positions, b).map((p) => `${p.tokenId}:${p.gauges.length}`)
  assert.deepEqual([99, 100, 101, 102, 104, 105].map((b) => ids('a', b)), [[], ['9:0'], ['9:0'], ['9:1'], ['9:1'], []])
  assert.deepEqual([50, 103, 104].map((b) => ids('b', b)), [['10:1'], ['10:1'], ['10:1', '11:0']])
})

test('a native-ETH order filled by a resolver that pays the wallet itself: the proceeds are not money in', () => {
  const L = ledgerOf([
    createOrder('0x91'),
    { hash: '0x92', from: EOA, to: RESOLVER, logs: [transfer(WETH, ORDER, RESOLVER, ETH2), transfer(USDC, RESOLVER, WA, 5000_000000n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0x92'), ['0x8335:5000000000:internal'])
  assert.equal(escrowAt(L.a.escrow, 101), 0n)
})

test('a native-ETH order paid out to someone else is money leaving: a bridge for a cross-chain order, flagged otherwise', () => {
  const ESCROW = '0x00000000000000000000000000000000000e5c01', XFACTORY = '0x03a25b3215a0e5c15cf23ac4d2e5cf86c0ff7efa'
  const cross = { address: XFACTORY, topics: ['0x1140dcf80f027f65ebd1c2e98c33e3ebf7ef025d944a079256037cd55271bf98'], data: words(WA) }
  const L = ledgerOf([createOrder('0x93'), { hash: '0x94', from: EOA, to: RESOLVER, logs: [transfer(WETH, ORDER, ESCROW, ETH2), cross] }])
  assert.deepEqual(legsOf(L, 'a', '0x94'), [`0x4200:${-ETH2}:bridge`])
  assert.equal(escrowAt(L.a.escrow, 101), 0n)
  const M = ledgerOf([createOrder('0x95'), { hash: '0x96', from: EOA, to: RESOLVER, logs: [transfer(WETH, ORDER, ESCROW, ETH2)] }])
  assert.deepEqual(legsOf(M, 'a', '0x96'), [`0x4200:${-ETH2}:transfer:review`])
})

test('a token without a price bought by a native-ETH order is reported, not taken for spam', () => {
  const ODD = '0x00000000000000000000000000000000000000dd'
  const L = ledgerOf([createOrder('0x97'), { hash: '0x98', from: EOA, to: RESOLVER, logs: [transfer(WETH, ORDER, RESOLVER, ETH2), transfer(ODD, RESOLVER, WA, 7n)] }])
  assert.deepEqual(L.a.unpriced, [ODD])
  assert.equal(L.a.warnings.filter((w) => w.kind === 'unpriced').length, 1)
})

// A CoW order of native ETH: placed with EthFlow, filled (or refunded) by others, followed by its id.
const ETHFLOW = '0xba3cb449bd2b4adddbc894d8697f5170800eadec', GPV2 = '0x9008d19f58aabd9ed0d60971565aa8510560ab41'
const SELL = '0xf3b277728b3fee749481eb3e0b3b48980dbbab78658fc419025cb16eee346775', ERC20 = '0x5a28e9363bb942b639270062aa6bb295f434bcdfc42c97267bf003f272060dc9'
const placement = { address: ETHFLOW, topics: [TOPIC.CowOrderPlacement, pad(WA)], data: words(WETH, USDC, WA, ETH2, 5000_000000n, 0xffffffffn, 0n, 0n, SELL, 0n, ERC20, ERC20) }
const uidBytes = (uid) => (uid.slice(2) + '0'.repeat(128 - (uid.length - 2)))
const cowTrade = (uid, sold) => ({ address: GPV2, topics: [TOPIC.CowTrade, pad(ETHFLOW)], data: words(WETH, USDC, sold, 1n, 0n, 0xc0n, 56n) + uidBytes(uid) })
const cowRefund = (uid) => ({ address: ETHFLOW, topics: [TOPIC.CowOrderRefund, pad(EOA)], data: words(0x20n, 56n) + uidBytes(uid) })

test('a CoW order of native ETH counts as held until it is filled or refunded', () => {
  const { uid, amount } = cowOrder(placement)
  assert.equal(amount, ETH2)
  assert.equal(uid.length, 2 + 112)
  const L = ledgerOf([
    { hash: '0xa1', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [placement] },
    { hash: '0xa2', from: EOA, to: GPV2, logs: [cowTrade(uid, ETH2 / 2n), transfer(USDC, GPV2, WA, 2500_000000n)] },
    { hash: '0xa3', from: EOA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, ETH2 / 2n), logs: [cowRefund(uid)] },
  ])
  assert.deepEqual([99, 100, 101, 102].map((b) => escrowAt(L.a.escrow, b)), [0n, ETH2, ETH2 / 2n, 0n])
  assert.deepEqual(['0xa1', '0xa2', '0xa3'].map((h) => legsOf(L, 'a', h)), [[`ETH:${-ETH2}:internal`], ['0x8335:2500000000:internal'], [`ETH:${ETH2 / 2n}:internal`]])
  // Someone else's order with the same EthFlow is not the wallet's.
  const other = { ...placement, topics: [TOPIC.CowOrderPlacement, pad(EOA)] }
  assert.deepEqual(ledgerOf([{ hash: '0xa4', from: EOA, to: ETHFLOW, logs: [other] }]).a.escrow, [])
})

test('the gauges a wallet\'s positions had joined stay listed after the positions are burned', () => {
  const L = ledgerOf([
    { hash: '0xb1', block: 100, from: WA, logs: [nft(ZERO, WA, 12), increase(12, 1000, 1n, 1n)] },
    { hash: '0xb2', block: 101, from: WA, logs: [nft(WA, GAUGE, 12), deposit(GAUGE, WA, 12)] },
    { hash: '0xb3', block: 102, from: WA, logs: [nft(GAUGE, WA, 12), decrease(12, 1000, 1n, 1n), collect(12, WA, 1n, 1n), nft(WA, ZERO, 12)] },
  ])
  assert.deepEqual([100, 101, 102, 200].map((b) => gaugesAt(L.a.positions, b)), [[], [GAUGE], [GAUGE], [GAUGE]])
  assert.deepEqual(positionsAt(L.a.positions, 102), [])
})

test('a CoW order paying another receiver is money leaving the wallet, or a transfer to the other wallet', () => {
  const to = (receiver) => ({ ...placement, data: words(WETH, USDC, receiver, ETH2, 5000_000000n, 0xffffffffn, 0n, 0n, SELL, 0n, ERC20, ERC20) })
  const out = to(TAKER), { uid } = cowOrder(out)
  const L = ledgerOf([
    { hash: '0xc1', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [out] },
    { hash: '0xc2', from: EOA, to: GPV2, logs: [cowTrade(uid, ETH2), transfer(USDC, GPV2, TAKER, 5000_000000n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0xc2'), [`0x4200:${-ETH2}:transfer:review`])
  assert.equal(escrowAt(L.a.escrow, 101), 0n)
  const both = to(WB), b = cowOrder(both)
  const M = ledgerOf([
    { hash: '0xc3', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [both] },
    { hash: '0xc4', from: EOA, to: GPV2, logs: [cowTrade(b.uid, ETH2), transfer(USDC, GPV2, WB, 5000_000000n)] },
  ])
  assert.deepEqual([legsOf(M, 'a', '0xc4'), legsOf(M, 'b', '0xc4')], [[`0x4200:${-ETH2}:between`], ['0x8335:5000000000:between']])
  assert.equal(M.b.events.find((e) => e.hash === '0xc4').legs[0].cp, WA)
})

test('a cancelled cross-chain order: the WETH coming back counts the way it left, and the refund is not money in', () => {
  const ESCROW = '0x00000000000000000000000000000000000e5c02', XFACTORY = '0x03a25b3215a0e5c15cf23ac4d2e5cf86c0ff7efa'
  const cross = { address: XFACTORY, topics: ['0x1140dcf80f027f65ebd1c2e98c33e3ebf7ef025d944a079256037cd55271bf98'], data: words(WA) }
  const L = ledgerOf([
    createOrder('0xd1'),
    { hash: '0xd2', from: EOA, to: RESOLVER, logs: [transfer(WETH, ORDER, ESCROW, ETH2), cross] },
    { hash: '0xd3', from: EOA, to: ESCROW, logs: [transfer(WETH, ESCROW, ORDER, ETH2)] },
    { hash: '0xd4', from: EOA, to: RESOLVER, eth: ethLeg(WA, RESOLVER, ETH2), logs: [wethWithdrawal(ORDER, ETH2)] },
  ])
  assert.deepEqual(['0xd2', '0xd3', '0xd4'].map((h) => legsOf(L, 'a', h)), [[`0x4200:${-ETH2}:bridge`], [`0x4200:${ETH2}:bridge`], [`ETH:${ETH2}:internal`]])
  assert.deepEqual([100, 101, 102, 103].map((b) => escrowAt(L.a.escrow, b)), [ETH2, 0n, ETH2, 0n])
})

test('two CoW orders of one wallet filled together: the one paying another receiver is still money leaving', () => {
  const to = (receiver, amt) => ({ ...placement, data: words(WETH, USDC, receiver, amt, 5000_000000n, 0xffffffffn, receiver === TAKER ? 1n : 0n, 0n, SELL, 0n, ERC20, ERC20) })
  const away = to(TAKER, ETH2), home = to(WA, ETH2)
  const L = ledgerOf([
    { hash: '0xe1', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [away] },
    { hash: '0xe2', from: WA, to: ETHFLOW, eth: ethLeg(WA, ETHFLOW, -ETH2), logs: [home] },
    { hash: '0xe3', from: EOA, to: GPV2, logs: [cowTrade(cowOrder(away).uid, ETH2), cowTrade(cowOrder(home).uid, ETH2), transfer(USDC, GPV2, WA, 5000_000000n), transfer(USDC, GPV2, TAKER, 5000_000000n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0xe3').sort(), ['0x4200:-2000000000000000000:transfer:review', '0x8335:5000000000:internal'])
  assert.equal(escrowAt(L.a.escrow, 102), 0n)
})

// Ethereum: xAERO rewards paid by the emissions handler, and xAERO redeemed into AERO on Base.
import { CHAINS } from '../lib/config.mjs'
import { matchCrossChain } from '../lib/crosschain.mjs'
const ETHC = CHAINS.eth, XAERO = ETHC.rewardToken, HANDLER = ETHC.rewardPayers[1], ETH_GAUGE = '0x9de929252c9017fe8a4cd5986475a658ad87ce33'
const LEAF = ETHC.bridgeLogs[0].address, REDEEMED = ETHC.bridgeLogs[0].topic0
const BASE_MAILBOX = CHAINS.base.bridgeLogs[0].address, PROCESS = CHAINS.base.bridgeLogs[0].topic0
const ledgerOn = (chain, txs) => {
  const state = { wallets: { a: { openingBlock: 0, openingEth: '0' }, b: { openingBlock: 0, openingEth: '0' } },
    txs: Object.fromEntries(txs.map((t, i) => [t.hash, { block: 100 + i, index: 0, ts: 1000 + i * 100, from: EOA, to: EOA, selector: '0x12345678', value: '0', status: 'success', gasCost: '0', eth: {}, ...t, logs: t.logs.map((l, j) => ({ ...l, logIndex: j })) }])) }
  return buildLedger(state, () => 'contract', { gaugeOk: (a) => a === ETH_GAUGE, wallets: WALLETS, chain })
}

test('on Ethereum, xAERO paid by the emissions handler for a claim is a reward', () => {
  const L = ledgerOn(ETHC, [{ hash: '0xf1', from: WA, logs: [claim(ETH_GAUGE, WA, 9, WA, 5n * 10n ** 18n), transfer(XAERO, ZERO, HANDLER, 5n * 10n ** 18n), transfer(XAERO, HANDLER, WA, 5n * 10n ** 18n)] }])
  assert.deepEqual(legsOf(L, 'a', '0xf1'), [`0x9e14:${5n * 10n ** 18n}:reward`])
  assert.equal(L.a.events[0].rewards[0].amount, 5n * 10n ** 18n)
})

test('xAERO redeemed on Ethereum and the AERO minted on Base are one move between the chains', () => {
  const X = 46n * 10n ** 18n
  const eth = ledgerOn(ETHC, [{ hash: '0xf2', from: WA, to: LEAF, logs: [transfer(XAERO, WA, ZERO, X), { address: LEAF, topics: [REDEEMED, pad(WA), pad(WA)], data: num(X) }] }])
  const base = ledgerOn(CHAINS.base, [{ hash: '0xf3', from: EOA, to: BASE_MAILBOX, ts: 1190, logs: [{ address: BASE_MAILBOX, topics: [PROCESS, num(1), pad(EOA), pad(EOA)], data: '0x' }, transfer(AERO, ZERO, WA, X), transfer(AERO, ZERO, EOA, X / 20n)] }])
  assert.deepEqual([legsOf(eth, 'a', '0xf2'), legsOf(base, 'a', '0xf3')], [[`0x9e14:${-X}:bridge`], [`0x3f5b:${X}:bridge`]])
  const events = [...eth.a.events.map((e) => ({ ...e, chain: 'eth' })), ...base.a.events.map((e) => ({ ...e, chain: 'base' }))]
  const canon = (a) => (a === XAERO ? AERO : a)
  const transit = matchCrossChain(events, canon, () => 18)
  assert.deepEqual(events.map((e) => e.legs[0].cls), ['internal', 'internal'])
  assert.deepEqual(transit.map((m) => [m.asset, m.amount]), [[AERO, X], [AERO, -X]])
})

test('Aero\'s own Hyperlane messages do not make a transaction cross-chain; a warp route does', () => {
  const MB = '0xc005dc82818d67af737725bd4bf75435d065d239', DISPATCH = '0x769f711d20c679153d382254f59892613b58a97cc876b249134ac25c80f9c814'
  const ADAPTER = '0x4aaff8cfb43e2cefbbbf4c133c934db6ba7e4c14', WARP = '0x00000000000000000000000000000000000c0ffe'
  const L = ledgerOn(ETHC, [
    { hash: '0xf4', from: WA, logs: [transfer(ETHC.usdc, WA, '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98', 5n), { address: MB, topics: [DISPATCH, pad(ADAPTER), num(8453), pad(EOA)], data: '0x' }] },
    { hash: '0xf5', from: WA, logs: [transfer(ETHC.usdc, WA, '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98', 5n), { address: MB, topics: [DISPATCH, pad(WARP), num(8453), pad(EOA)], data: '0x' }] },
  ])
  assert.deepEqual([legsOf(L, 'a', '0xf4'), legsOf(L, 'a', '0xf5')], [['0xa0b8:-5:internal'], ['0xa0b8:-5:bridge']])
})

test('a position already staked when a chain\'s scan starts is the wallet\'s, even if only claimed from afterwards', () => {
  const META = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98', NPM_E = '0x4857db576ee0e45f10525ec59527bfd10beec60b'
  const nftE = (from, to, id) => ({ address: NPM_E, topics: [TOPIC.Transfer, pad(from), pad(to), num(id)], data: '0x' })
  const seed = [{ wallet: WA, npm: NPM_E, tokenId: '6015', gauge: ETH_GAUGE }]
  const state = { wallets: { a: { openingBlock: 0, openingEth: '0' }, b: { openingBlock: 0, openingEth: '0' } }, txs: {} }
  const L = buildLedger(state, () => 'contract', { gaugeOk: (a) => a === ETH_GAUGE, wallets: WALLETS, chain: ETHC, seed })
  assert.deepEqual(L.a.positions.map((p) => [p.tokenId, p.gauges, p.born]), [['6015', [ETH_GAUGE], null]])
  assert.deepEqual(positionsAt(L.a.positions, 26306626).map((p) => p.tokenId), ['6015'])
  // Withdrawn later through the Metarouter: the NFT goes gauge -> Metarouter -> burned, the tokens to the wallet.
  const txs = [{ hash: '0xe1', block: 26306700, from: WA, to: META, logs: [
    { address: ETH_GAUGE, topics: [TOPIC.GaugeWithdraw, pad(META), pad(WA), num(6015)], data: num(1) },
    nftE(ETH_GAUGE, META, 6015), { address: NPM_E, topics: [TOPIC.DecreaseLiquidity, num(6015)], data: words(1000, 10n ** 18n, 2000_000000n) },
    { address: NPM_E, topics: [TOPIC.Collect, num(6015)], data: words(WA, 10n ** 18n, 2000_000000n) }, nftE(META, ZERO, 6015),
    transfer(ETHC.weth, '0xd661623947ef2ead12d577b47021c167d163b0c5', WA, 10n ** 18n), transfer(ETHC.usdc, '0xd661623947ef2ead12d577b47021c167d163b0c5', WA, 2000_000000n),
  ] }]
  const M = buildLedger({ ...state, txs: Object.fromEntries(txs.map((t) => [t.hash, { index: 0, ts: 0, selector: '0x', value: '0', status: 'success', gasCost: '0', eth: {}, ...t, logs: t.logs.map((l, j) => ({ ...l, logIndex: j })) }])) },
    () => 'contract', { gaugeOk: (a) => a === ETH_GAUGE, wallets: WALLETS, chain: ETHC, seed })
  assert.deepEqual(legsOf(M, 'a', '0xe1').sort(), [`0xa0b8:2000000000:internal`, `0xc02a:${10n ** 18n}:internal`])
  assert.equal(M.a.events[0].lp[0].type, 'decrease')
})

test('a payment partly refunded by the contract it went to stays one-way', () => {
  const NPM_U = '0x03a520b32c04bf3beef7beb72e919cf822ed34f1', POOLU = '0x00000000000000000000000000000000000000a5'
  const L = ledgerOf([{ hash: '0xe2', from: WB, to: NPM_U, eth: { [WB]: { delta: '0', legs: [{ cp: NPM_U, value: (-3n * 10n ** 18n).toString() }, { cp: NPM_U, value: (10n ** 16n).toString() }] } }, logs: [transfer(USDC, WB, POOLU, 18_000000n)] }])
  assert.deepEqual(legsOf(L, 'b', '0xe2').sort(), [`0x8335:-18000000:transfer:review`, `ETH:${-3n * 10n ** 18n}:transfer:review`, `ETH:${10n ** 16n}:transfer:review`].sort())
  // A router swap with an ETH refund and USDC coming back is still a swap.
  const R = '0x6131b5fae19ea4f9d964eac0408e4408b66337b5'
  const S = ledgerOf([{ hash: '0xe3', from: WB, to: R, eth: { [WB]: { delta: '0', legs: [{ cp: R, value: (-3n * 10n ** 18n).toString() }, { cp: R, value: (10n ** 16n).toString() }] } }, logs: [transfer(USDC, POOL, WB, 7000_000000n)] }])
  assert.ok(legsOf(S, 'b', '0xe3').every((x) => x.endsWith(':internal')))
})

test('principal removed in one transaction and collected in the next is recorded as owed, then paid', () => {
  const L = ledgerOf([
    { hash: '0xe4', from: WB, logs: [nft(ZERO, WB, 21), increase(21, 1000, 10n ** 18n, 0n)] },
    { hash: '0xe5', from: WB, logs: [decrease(21, 1000, 10n ** 18n, 0n)] },
    { hash: '0xe6', from: WB, logs: [collect(21, WB, 10n ** 18n, 0n), transfer(WETH, POOL, WB, 10n ** 18n)] },
  ])
  const owed = (h) => L.b.events.find((e) => e.hash === h).owed.map((o) => [o.amount0, o.amount1])
  assert.deepEqual([owed('0xe5'), owed('0xe6')], [[[10n ** 18n, 0n]], [[-(10n ** 18n), 0n]]])
  assert.deepEqual(legsOf(L, 'b', '0xe6'), [`0x4200:${10n ** 18n}:internal`])
})

test('the ETH sent with an xAERO redeem is its fee, a cost, not money leaving', () => {
  const X = 46n * 10n ** 18n
  const eth = ledgerOn(ETHC, [{ hash: '0xe7', from: WA, to: LEAF, eth: { [WA]: { delta: '0', legs: [{ cp: LEAF, value: (-44n * 10n ** 12n).toString() }, { cp: LEAF, value: (2n * 10n ** 12n).toString() }] } },
    logs: [transfer(XAERO, WA, ZERO, X), { address: LEAF, topics: [REDEEMED, pad(WA), pad(WA)], data: num(X) }] }])
  assert.deepEqual(legsOf(eth, 'a', '0xe7').sort(), [`0x9e14:${-X}:bridge`, `ETH:${-44n * 10n ** 12n}:internal`, `ETH:${2n * 10n ** 12n}:internal`].sort())
})

test('coins paid out by a Relay router or solver with no bridge log are a bridge arrival', () => {
  const ROUTER = '0x0729e2a4716d9f7dd17858d5d504426d228697f7', SOLVER = '0xf70da97812cb96acdf810712aa562db8dfa3dbef'
  const L = ledgerOn(ETHC, [
    { hash: '0xd5', from: EOA, to: ROUTER, logs: [transfer(ETHC.weth, ROUTER, WA, 12n * 10n ** 18n)] },
    { hash: '0xd6', from: SOLVER, to: ETHC.usdc, logs: [transfer(ETHC.usdc, SOLVER, WA, 415_000000n)] },
  ])
  assert.deepEqual([legsOf(L, 'a', '0xd5'), legsOf(L, 'a', '0xd6')], [[`0xc02a:${12n * 10n ** 18n}:bridge`], ['0xa0b8:415000000:bridge']])
  assert.equal(L.a.events[0].bridge, 'Relay')
})

test('coins handed to LI.FI\'s contract with nothing back are a bridge; a swap through it stays a swap', () => {
  const LIFI = '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae'
  const L = ledgerOn(ETHC, [
    { hash: '0xd7', from: WA, to: LIFI, logs: [transfer(ETHC.weth, WA, LIFI, 3n * 10n ** 18n)] },
    { hash: '0xd8', from: WA, to: LIFI, logs: [transfer(ETHC.weth, WA, LIFI, 10n ** 18n), transfer(ETHC.usdc, LIFI, WA, 2250_000000n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0xd7'), [`0xc02a:${-3n * 10n ** 18n}:bridge`])
  assert.equal(L.a.events.find((e) => e.hash === '0xd7').bridge, 'LI.FI')
  assert.deepEqual(legsOf(L, 'a', '0xd8').sort(), [`0xc02a:${-(10n ** 18n)}:internal`, '0xa0b8:2250000000:internal'].sort())
})

test('a cross-chain swap through Bungee (AERO on Base to USDC on Ethereum) pairs into an internal swap with nothing to check', () => {
  const OPEN_ROUTER = '0x50cfe7c1938db66a1a6d2e86d36f39fbef3d5c4a'
  const RFQ_VAULT = '0x97caca78ac2a94c67643d07843f85afaa44a3ea5'
  const DEPOSIT = '0x4794ca0cccec06c04b75a414e5ff1bd4594b69f002410d24a64b80fb2c22d456'
  const FULFILLED = '0x91170d66098c018af5b9550ca3307975a6933fc4c2491ea3d53ca41e31397af2'
  const A = 400n * 10n ** 18n, U = 160_000000n
  const base = ledgerOn(CHAINS.base, [
    { hash: '0xb5', from: WA, logs: [transfer(AERO, WA, OPEN_ROUTER, A), { address: RFQ_VAULT, topics: [DEPOSIT], data: words(0x1n, USDC, U) }] },
    // Same-chain swap through OpenRouter (no bridge vault log): stays a plain internal swap.
    { hash: '0xb6', from: WA, logs: [transfer(AERO, WA, OPEN_ROUTER, A), transfer(USDC, OPEN_ROUTER, WA, U)] },
  ])
  const eth = ledgerOn(ETHC, [
    { hash: '0xb7', from: EOA, to: RFQ_VAULT, ts: 1030, logs: [transfer(ETHC.usdc, RFQ_VAULT, WA, U - 100000n), { address: RFQ_VAULT, topics: [FULFILLED], data: words(0x1n, ETHC.usdc, U - 100000n, WA) }] },
  ])
  assert.deepEqual(legsOf(base, 'a', '0xb5'), [`0x3f5b:${-A}:bridge`])
  assert.deepEqual(legsOf(base, 'a', '0xb6').sort(), [`0x3f5b:${-A}:internal`, `0x8335:${U}:internal`].sort())
  assert.deepEqual(legsOf(eth, 'a', '0xb7'), [`0xa0b8:${U - 100000n}:bridge`])
  const events = [...base.a.events.filter((e) => e.hash === '0xb5').map((e) => ({ ...e, chain: 'base' })), ...eth.a.events.map((e) => ({ ...e, chain: 'eth' }))]
  const canon = (a) => (a === ETHC.usdc ? USDC : a)
  const dec = (a) => (canon(a) === USDC ? 6 : 18)
  const usd = (g) => (Math.abs(Number(g.amount)) / 10 ** dec(g.asset)) * (g.asset === AERO ? 0.4 : 1)
  matchCrossChain(events, canon, dec, { usd })
  assert.deepEqual(events.map((e) => [e.legs[0].cls, e.legs[0].crossSwap, e.review]), [['internal', true, false], ['internal', true, false]])
})

test('a little ETH from an unknown contract is money in with nothing to check; more of it, or a little going out, is flagged', () => {
  const pay = (hash, value) => ({ hash, from: EOA, to: FAKE, eth: { [WA]: { delta: String(value), legs: [{ cp: FAKE, value: String(value) }] } }, logs: [] })
  const L = ledgerOf([pay('0xd9', 2n * 10n ** 15n - 1n), pay('0xdb', 2n * 10n ** 15n), pay('0xdc', -(10n ** 15n))])
  assert.deepEqual(legsOf(L, 'a', '0xd9'), [`ETH:${2n * 10n ** 15n - 1n}:transfer`])
  assert.equal(L.a.events.find((e) => e.hash === '0xd9').review, false)
  assert.deepEqual(legsOf(L, 'a', '0xdb'), [`ETH:${2n * 10n ** 15n}:transfer:review`])
  assert.deepEqual(legsOf(L, 'a', '0xdc'), [`ETH:${-(10n ** 15n)}:transfer:review`])
})

test('WBTC has a price: a swap into cbBTC is a swap, not cbBTC from nowhere', () => {
  const WBTC = '0x0555e30da8f98308edb960aa94c0db47230d2b9c', CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', ROUTER = '0x00000000000000000000000000000000000000c3'
  const L = ledgerOf([{ hash: '0xda', from: WA, to: ROUTER, logs: [transfer(WBTC, WA, ROUTER, 2300000n), transfer(CBBTC, FAKE, WA, 2298400n)] }])
  assert.deepEqual(legsOf(L, 'a', '0xda'), ['0x0555:-2300000:internal', '0xcbb7:2298400:internal'])
  assert.deepEqual(L.a.warnings, [])
})

test('Ethereum WBTC has a price and shares canon with Base WBTC', () => {
  const ETH_WBTC = '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', BASE_WBTC = '0x0555e30da8f98308edb960aa94c0db47230d2b9c'
  const ROUTER = '0x00000000000000000000000000000000000000c3'
  assert.equal(ETHC.tokens[ETH_WBTC]?.symbol, 'WBTC')
  assert.equal(ETHC.tokens[ETH_WBTC]?.decimals, 8)
  assert.equal(ETHC.tokens[ETH_WBTC]?.canon, BASE_WBTC)
  const L = ledgerOn(ETHC, [{ hash: '0xde', from: WA, to: ROUTER, logs: [transfer(ETHC.weth, WA, ROUTER, 10n ** 18n), transfer(ETH_WBTC, FAKE, WA, 3000000n)] }])
  assert.deepEqual(legsOf(L, 'a', '0xde'), ['0xc02a:-1000000000000000000:internal', '0x2260:3000000:internal'])
  assert.deepEqual(L.a.warnings, [])
  assert.deepEqual(L.a.unpriced, [])
})

test('a staked position first seen when a router unstakes it for the wallet was the wallet\'s: not money in', () => {
  const ROUTER = '0x00000000000000000000000000000000000000f0'
  const unstake = { address: GAUGE, topics: [TOPIC.GaugeWithdraw, pad(ROUTER), pad(WA), num(41)], data: num(1) }
  const L = ledgerOf([{ hash: '0x2a', from: WA, logs: [nft(GAUGE, ROUTER, 41), unstake, nft(ROUTER, WA, 41)] }])
  assert.deepEqual(L.a.events.find((e) => e.hash === '0x2a')?.nftMoves ?? [], [])
})

test('money from another tracked wallet links the two for the cost alerts; money from anyone else links nothing', () => {
  // As src/run.mjs books the flows: every leg counted as money in or out, by its class.
  const flowsOf = (L, k) => L[k].events.flatMap((e) => e.legs.filter((g) => isExternal(g.cls)).map((g) => ({ kind: g.cls, cp: g.cp })))
  const keyAt = { [WA]: 'a', [WB]: 'b' }
  const L = ledgerOf([{ hash: '0xd1', from: WA, logs: [transfer(WETH, WA, WB, 10n ** 18n)] }], { eoas: [WA, WB] })
  assert.deepEqual(costLinks(flowsOf(L, 'b'), keyAt, 'b', ['a', 'b']), ['a'])
  assert.deepEqual(costLinks(flowsOf(L, 'a'), keyAt, 'a', ['a', 'b']), ['b'])
  const M = ledgerOf([{ hash: '0xd2', from: EOA, logs: [transfer(WETH, EOA, WB, 10n ** 18n)] }], { eoas: [EOA] })
  assert.deepEqual(flowsOf(M, 'b').map((f) => f.kind), ['transfer'])
  assert.deepEqual(costLinks(flowsOf(M, 'b'), keyAt, 'b', ['a', 'b']), [])
  // A left out of this update: b's books, built without it, book the move as a transfer; still a link then.
  const N = ledgerOf([{ hash: '0xd1', from: WA, logs: [transfer(WETH, WA, WB, 10n ** 18n)] }], { eoas: [WA, WB], wallets: [WALLETS[1]] })
  assert.deepEqual(flowsOf(N, 'b').map((f) => [f.kind, f.cp]), [['transfer', WA]])
  assert.deepEqual(costLinks(flowsOf(N, 'b'), keyAt, 'b', ['a', 'b'], { present: new Set(['b']) }), ['a'])
  assert.deepEqual(costLinks(flowsOf(N, 'b'), keyAt, 'b', ['a', 'b'], { present: new Set(['a', 'b']) }), [])
})

import { usdCurve, orderOf, openingDeposit } from '../lib/curve.mjs'
import { sqrtRatioAtTick, amountsForLiquidity } from '../lib/univ3.mjs'

// An order is known by what its mint took (lib/curve.mjs openingDeposit and orderOf, as src/run.mjs reads them):
// a 2000–2500 range on Base (WETH first), its liquidity added with both coins at 2200, with ETH only at 1900
// (the range above the price) or USDC only at 2600 (below it). The records begin after block 60.
test('an order is read from the opening deposit: a later one-coin top-up, a range from before the records or from outside is none', () => {
  const tickOf = (P) => Math.round(Math.log(P * 1e-12) / Math.log(1.0001))
  const lower = Math.round(tickOf(2000) / 100) * 100, upper = Math.round(tickOf(2500) / 100) * 100, L = 4n * 10n ** 14n
  const dep = (P) => { const d = amountsForLiquidity(sqrtRatioAtTick(tickOf(P)), lower, upper, L); return [d.amount0, d.amount1] }
  const both = dep(2200), ethOnly = dep(1900), usdOnly = dep(2600), OPEN = 60
  assert.ok(both.every((x) => x > 0n) && ethOnly[1] === 0n && ethOnly[0] > 0n && usdOnly[0] === 0n && usdOnly[1] > 0n)
  // What `key` holds as token `id` reads as at the price P.
  const read = (txs, key, id, P, seed = []) => {
    const Lg = ledgerOf(txs, { seed })
    // As src/run.mjs: the wallets' IncreaseLiquidity events after the records begin, with their chain block.
    const events = WALLETS.flatMap((w) => Lg[w.key].events.filter((e) => e.block > OPEN).flatMap((e) => e.lp.map((x) => ({ ...x, block: e.block, chainBlock: e.block, chain: 'base' }))))
    const positions = Lg[key].positions.map((p) => ({ ...p, chain: 'base' }))
    const x = { npm: NPM, tokenId: String(id), chain: 'base', token0: WETH, token1: USDC, tickLower: lower, tickUpper: upper, liquidity: 2n * L, sqrtP: sqrtRatioAtTick(tickOf(P)), fees0: 0n, fees1: 0n, inRange: P >= 2000 && P < 2500 }
    return orderOf(openingDeposit(x, positions, events), usdCurve(x, { eth: (a) => a === WETH, usd: (a) => a === USDC }))
  }
  const mint = (hash, block, from, id, [a0, a1]) => ({ hash, block, from, logs: [nft(ZERO, from, id), increase(id, L, a0, a1)] })
  const add = (hash, block, from, id, [a0, a1]) => ({ hash, block, from, logs: [increase(id, L, a0, a1)] })
  // Opened by the holder in the records: with USDC only below the price a buy, with ETH only above it a sell, with
  // both none; a later ETH-only top-up while the price is below it changes nothing.
  assert.equal(read([mint('0x01', 100, WB, 1, usdOnly)], 'b', 1, 2600), 'buy')
  assert.equal(read([mint('0x02', 100, WB, 2, ethOnly)], 'b', 2, 1900), 'sell')
  assert.equal(read([mint('0x03', 100, WB, 3, both), add('0x04', 200, WB, 3, ethOnly)], 'b', 3, 1900), null)
  assert.equal(read([mint('0x05', 100, WB, 4, usdOnly), add('0x06', 200, WB, 4, ethOnly)], 'b', 4, 1900), 'buy')
  // Several additions in the mint's block are one opening.
  assert.equal(read([mint('0x07', 100, WB, 5, usdOnly), add('0x08', 100, WB, 5, usdOnly)], 'b', 5, 2600), 'buy')
  assert.equal(read([mint('0x09', 100, WB, 6, usdOnly), add('0x0a', 100, WB, 6, ethOnly)], 'b', 6, 2600), null)
  // Opened by the other wallet and moved on: still known by its mint.
  assert.equal(read([mint('0x0b', 100, WA, 7, usdOnly), { hash: '0x0c', block: 150, from: WA, logs: [nft(WA, WB, 7)] }], 'b', 7, 2600), 'buy')
  assert.equal(read([mint('0x0d', 100, WA, 8, both), { hash: '0x0e', block: 150, from: WA, logs: [nft(WA, WB, 8)] }, add('0x0f', 200, WB, 8, ethOnly)], 'b', 8, 1900), null)
  // Not known: held before the records (seeded), minted before they begin (even with one coin), or received from an
  // outside address; an ETH-only top-up of one is never taken for its opening.
  assert.equal(read([add('0x10', 200, WB, 9, ethOnly)], 'b', 9, 1900, [{ wallet: WB, npm: NPM, tokenId: '9' }]), null)
  assert.equal(read([mint('0x11', 50, WB, 10, usdOnly), add('0x12', 200, WB, 10, ethOnly)], 'b', 10, 1900), null)
  assert.equal(read([{ hash: '0x13', block: 100, from: EOA, logs: [nft(EOA, WB, 11)] }, add('0x14', 200, WB, 11, ethOnly)], 'b', 11, 1900), null)
  assert.equal(read([{ hash: '0x15', block: 100, from: EOA, logs: [nft(EOA, WB, 12)] }], 'b', 12, 2600), null)
  // Not even a top-up in the very block it arrived in, a transaction after the one that brought it.
  const arrive = (id) => ({ hash: `0x2${id}`, block: 300, index: 0, from: EOA, logs: [nft(EOA, WB, id)] })
  assert.equal(read([arrive(13), { ...add('0x30', 300, WB, 13, usdOnly), index: 1 }], 'b', 13, 2600), null)
  assert.equal(read([arrive(14), { ...add('0x31', 300, WB, 14, ethOnly), index: 1 }], 'b', 14, 1900), null)
  assert.equal(ledgerOf([arrive(15), { ...add('0x32', 300, WB, 15, usdOnly), index: 1 }]).b.positions.find((p) => p.tokenId === '15')?.born, 300)
})

test('swaps against an unpriced token in a wallet\'s own transaction are internal swaps, never money in or out', () => {
  const STOCK = '0x000000000000000000000000000000000000570c'
  const ZEROX = '0x0000000000001ff3684f28c67538d4d072c22734' // 0x on Base, in STRATEGY
  const SETTLE = '0x2ad5004c60e16e54d5007c80ce329adde5b51ef5' // 1inch settlement, in STRATEGY
  const L = ledgerOf([
    // Wallet buys an unpriced token through an unknown pool/router: internal + unpricedSwap, no review.
    { hash: '0xe1', from: WA, logs: [transfer(USDC, WA, FAKE, 1200_000000n), transfer(STOCK, FAKE, WA, 10n * 10n ** 8n)] },
    // Wallet sells it back through 0x (in STRATEGY): still marked unpricedSwap so the block check skips it.
    { hash: '0xe2', from: WA, logs: [transfer(STOCK, WA, ZEROX, 10n * 10n ** 8n), transfer(USDC, ZEROX, WA, 950_000000n)] },
    // Someone else's transaction with an unknown contract and a fake spam token: NOT an internal swap.
    { hash: '0xe3', from: EOA, logs: [transfer(USDC, FAKE, WA, 500_000000n), transfer(STOCK, WA, FAKE, 10n ** 8n)] },
    // Solver-filled order through a known settlement contract trading priced vs unpriced: internal + unpricedSwap.
    { hash: '0xe4', from: EOA, logs: [transfer(USDC, WA, SETTLE, 400_000000n), transfer(STOCK, SETTLE, WA, 3n * 10n ** 8n)] },
  ])
  assert.deepEqual(legsOf(L, 'a', '0xe1'), ['0x8335:-1200000000:internal'])
  assert.deepEqual(legsOf(L, 'a', '0xe2'), ['0x8335:950000000:internal'])
  assert.deepEqual(legsOf(L, 'a', '0xe3'), ['0x8335:500000000:transfer:review'])
  assert.deepEqual(legsOf(L, 'a', '0xe4'), ['0x8335:-400000000:internal'])
  assert.equal(L.a.events.find((e) => e.hash === '0xe1').legs[0].unpricedSwap, true)
  assert.equal(L.a.events.find((e) => e.hash === '0xe2').legs[0].unpricedSwap, true)
  assert.equal(L.a.events.find((e) => e.hash === '0xe3').legs[0].unpricedSwap, undefined)
  assert.equal(L.a.events.find((e) => e.hash === '0xe4').legs[0].unpricedSwap, true)
  assert.deepEqual(L.a.unpriced, [STOCK])
})

test('unpriced exceptions require a net opposite movement and cannot spread to another payer or payee', () => {
  const token = '0x' + 'e1'.repeat(20)
  const sell = transfer(USDC, WA, FAKE, 250_000000n)
  const receive = transfer(token, FAKE, WA, 1n)
  const event = (...logs) => ledgerOf([{ hash: '0xf1', from: WA, logs }]).a.events[0]
  const check = (e) => reconcileEvent(e, { chain: CHAINS.base, wallet: WALLETS[0], flows: [], liquidity: [], fees: [], owed: [], orders: [] })
  check(event(sell, receive))
  for (const other of [[transfer(token, EOA, WA, 1n)], [receive, transfer(token, WA, FAKE, 1n)]]) {
    const e = event(sell, ...other)
    assert.ok(!e.legs[0].unpricedSwap)
    assert.throws(() => check(e), /one-sided internal/)
  }
  for (const extra of [transfer(USDC, WA, EOA, 2n), transfer(WETH, EOA, WA, 2n)]) {
    const e = event(sell, receive, extra)
    assert.deepEqual(e.legs.map((g) => !!g.unpricedSwap), [true, false])
    assert.throws(() => check(e), /ambiguous payment/)
    e.legs[1].unpricedSwap = true // even a mistaken whole-receipt exemption must fail
    assert.throws(() => check(e), /ambiguous payment/)
  }
})

test('Hyperlane message IDs pair discounted cross-chain swaps and small ETH bridges; messaging ETH fees and router dust are bridge fees', () => {
  const DISPATCH = '0x769f711d20c679153d382254f59892613b58a97cc876b249134ac25c80f9c814'
  const PROCESS = '0x0d381c2a574ae8f04e213db7cfb4df8df712cdbd427d9868ffef380660ca6574'
  const BASE_MB = CHAINS.base.bridgeMsgs.mailbox, ETH_MB = ETHC.bridgeMsgs.mailbox
  const DID = CHAINS.base.bridgeMsgs.dispatchId, PID = CHAINS.base.bridgeMsgs.processId
  const META = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98' // Aero Metarouter, in STRATEGY on both chains
  const XAERO = ETHC.rewardToken
  const MSG1 = '0x' + '1a'.repeat(32), MSG2 = '0x' + '2b'.repeat(32)

  // 1) Ethereum -> Base cross-chain swap (xAERO -> USDC at 91% of Base AERO price), with tiny ETH messaging fee + router USDC dust refund.
  const eth = ledgerOn(ETHC, [
    { hash: '0xf1', block: 100, ts: 1000, from: WA,
      eth: { [WA]: { delta: '-50000000000000', legs: [{ cp: META, value: '-50000000000000' }] } },
      logs: [
        transfer(XAERO, WA, META, 200n * 10n ** 18n),
        transfer(ETHC.usdc, META, WA, 2n), // tiny swap rounding dust refunded by Metarouter
        { address: ETH_MB, topics: [DISPATCH, pad(FAKE)], data: '0x' },
        { address: ETH_MB, topics: [DID, MSG1], data: '0x' },
      ] },
    // Arrival of small ETH gas bridge from Base (57% after relayer fee).
    { hash: '0xf4', block: 120, ts: 1600, from: EOA,
      eth: { [WA]: { delta: '2000000000000000', legs: [{ cp: FAKE, value: '2000000000000000' }] } },
      logs: [
        { address: ETH_MB, topics: [PROCESS, pad(FAKE)], data: '0x' },
        { address: ETH_MB, topics: [PID, MSG2], data: '0x' },
      ] },
  ])
  const base = ledgerOn(CHAINS.base, [
    // Arrival of xAERO -> USDC swap on Base (only 91% of $100 -> below heuristic SWAP_FLOOR).
    { hash: '0xf2', block: 105, ts: 1120, from: EOA,
      logs: [
        transfer(USDC, FAKE, WA, 91_000000n),
        { address: BASE_MB, topics: [PROCESS, pad(FAKE)], data: '0x' },
        { address: BASE_MB, topics: [PID, MSG1], data: '0x' },
      ] },
    // Pure small ETH bridge from Base -> Ethereum (0.0035 ETH; NOT swallowed as messaging fee).
    { hash: '0xf3', block: 110, ts: 1500, from: WA,
      eth: { [WA]: { delta: '-3500000000000000', legs: [{ cp: FAKE, value: '-3500000000000000' }] } },
      logs: [
        { address: BASE_MB, topics: [DISPATCH, pad(FAKE)], data: '0x' },
        { address: BASE_MB, topics: [DID, MSG2], data: '0x' },
      ] },
  ])
  const e1 = eth.a.events.find((e) => e.hash === '0xf1')
  assert.deepEqual(e1.msgOut, [MSG1])
  assert.deepEqual(legsOf(eth, 'a', '0xf1'), [`${XAERO.slice(0, 6)}:-200000000000000000000:bridge`, `${ETHC.usdc.slice(0, 6)}:2:internal`, 'ETH:-50000000000000:internal'])
  assert.equal(e1.legs.find((g) => g.asset === 'ETH').bridgeFee, true)
  assert.equal(e1.legs.find((g) => g.asset === ETHC.usdc).bridgeFee, true)
  assert.deepEqual(legsOf(base, 'a', '0xf3'), ['ETH:-3500000000000000:bridge'])
  assert.deepEqual(base.a.events.find((e) => e.hash === '0xf3').msgOut, [MSG2])
  assert.deepEqual(base.a.events.find((e) => e.hash === '0xf2').msgIn, [MSG1])
  assert.deepEqual(eth.a.events.find((e) => e.hash === '0xf4').msgIn, [MSG2])

  const all = [
    ...eth.a.events.map((e) => ({ ...e, chain: 'eth' })),
    ...base.a.events.map((e) => ({ ...e, chain: 'base' })),
  ]
  const canon = (a) => (a === XAERO ? AERO : a === ETHC.usdc ? USDC : a)
  const dec = (a) => (canon(a) === USDC ? 6 : 18)
  const usd = (g) => (Math.abs(Number(g.amount)) / 10 ** dec(g.asset)) * (canon(g.asset) === AERO ? 0.5 : canon(g.asset) === 'ETH' ? 2000 : 1)
  matchCrossChain(all, canon, dec, { usd })
  assert.deepEqual(all.find((e) => e.hash === '0xf1').legs.find((g) => g.asset === XAERO).cls, 'internal')
  assert.equal(all.find((e) => e.hash === '0xf1').legs.find((g) => g.asset === XAERO).crossSwap, true)
  assert.equal(all.find((e) => e.hash === '0xf2').legs[0].cls, 'internal')
  assert.equal(all.find((e) => e.hash === '0xf2').legs[0].crossSwap, true)
  assert.equal(all.find((e) => e.hash === '0xf3').legs[0].cls, 'internal')
  assert.equal(all.find((e) => e.hash === '0xf3').legs[0].crossSwap, false)
  assert.equal(all.find((e) => e.hash === '0xf4').legs[0].cls, 'internal')
  assert.equal(all.find((e) => e.hash === '0xf4').legs[0].crossSwap, false)
})

// src/run.mjs runs the update when loaded, so what the test above stands in for is held as text (without its
// comments): it reads each event's own chain block, a position's opening among the wallets it is counted with,
// and publishes the wallets' own holdings and pnl_pct as the page reads them.
import fs from 'node:fs'
test('src/run.mjs reads orders as the test above does, and publishes what the page\'s 仓位 card and pnl % read', () => {
  const run = fs.readFileSync(new URL('../src/run.mjs', import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '')
  // Whole lines, so a change to what they choose (which wallets a position is looked up among, the books of the
  // other chains, ETH left out of the rest) has to change this test too.
  for (const text of ['chainBlock: e.chainBlock, ts: e.ts', 'openingDeposit(x, bookPositions(key), increasesFor(key))', 'order: orderOf(openingOf(k, x), c)',
    'const bookPositions = (key) => [...ledger[key].positions, ...Object.values(extLedger).flatMap((X) => X[key]?.positions ?? [])]',
    "const extra = WALLETS.find((w) => w.key === key)?.extra ? 'all' : 'base'",
    "if (!peerIncreases.has(extra)) peerIncreases.set(extra, (extra === 'all' ? WALLETS : BASE_READY).flatMap((w) => walletData[w.key].lpEvents.filter((y) => y.type === 'increase')))",
    "const restHeld = (s) => [...Object.entries(s.balances), ...(s.escrow ?? [])].reduce((a, [t, raw]) => a + (hodlKey(t) === 'ETH' ? 0 : valueOf(t, raw, pNowCurve)), 0)",
    'eth_units_wallet: r6(wallEth), wallet_rest_usd: r2(keys.reduce((a, k) => a + restHeld(snaps[k][head]), 0))', 'pnl_pct: invested > 0 ? r6(pnl / invested) : null',
    'hodl_eth: r6(hodlEthUnits), hodl_rest_usd: r2(hodl - hodlEthUnits * pNow.eth), hodl_stable_usd: hodlStable',
    'all_eth: r6(n.c.ethHodl), all_eth_usd: allEth, vs_eth_usd: r2(value - allEth)',
    "for (const leg of e.legs) if (leg.cls === 'internal' && !leg.unpricedSwap)",
    'held: sc.wallets.some((k) => unpricedHeld.has(`${k}:${chain}:${address}`))'])
    assert.ok(run.includes(text), `src/run.mjs no longer says: ${text}`)
})

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ALL_TOKENS, COMPARE_CHAINS } from '../lib/config.mjs'

test('on OP, xAERO rewards, Hyperlane redeem, Aero adapter vs warp route, and WBTC/tBTC/USD₮0/USDC.e pricing work', () => {
  const OPC = CHAINS.op, OP_XAERO = OPC.rewardToken, OP_HANDLER = OPC.rewardPayers[1]
  const OP_LEAF = OPC.bridgeLogs[0].address, OP_MB = OPC.bridgeMsgs.mailbox
  const DISPATCH = OPC.bridgeLogs[1].topic0, ADAPTER = OPC.bridgeLogs[1].notTopic1
  const DID = OPC.bridgeMsgs.dispatchId, PID = CHAINS.base.bridgeMsgs.processId
  const META = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
  const OP_WBTC = '0x68f180fcce6836688e9084f035309e29bf0a2095'
  const OP_TBTC = '0x6c84a8f1c29108f47a79964b5fe888d4f4d0de40'
  const OP_USDCE = '0x7f5c764cbc14f9669b88837ca1490cca17c31607'
  const OP_USDT0 = '0x01bff41798a0bcf287b996046ca68b395dbc1071'
  const MSG = '0x' + '5c'.repeat(32), X = 25n * 10n ** 18n

  const op = ledgerOn(OPC, [
    // xAERO claim paid by OP emissions handler
    { hash: '0x01', from: WA, logs: [claim(ETH_GAUGE, WA, 1, WA, 5n * 10n ** 18n), transfer(OP_XAERO, ZERO, OP_HANDLER, 5n * 10n ** 18n), transfer(OP_XAERO, OP_HANDLER, WA, 5n * 10n ** 18n)] },
    // xAERO redeem on OP with ETH messaging fee + DispatchId
    { hash: '0x02', block: 101, ts: 1000, from: WA, to: OP_LEAF,
      eth: { [WA]: { delta: '-50000000000000', legs: [{ cp: OP_LEAF, value: '-60000000000000' }, { cp: OP_LEAF, value: '10000000000000' }] } },
      logs: [transfer(OP_XAERO, WA, ZERO, X), { address: OP_LEAF, topics: [REDEEMED, pad(WA), pad(WA)], data: num(X) }, { address: OP_MB, topics: [DID, MSG], data: '0x' }] },
    // Aero Hyperlane adapter stays internal; a warp route marks bridge
    { hash: '0x03', from: WA, logs: [transfer(OPC.usdc, WA, META, 5n), { address: OP_MB, topics: [DISPATCH, pad(ADAPTER), num(8453), pad(EOA)], data: '0x' }] },
    { hash: '0x04', from: WA, logs: [transfer(OPC.usdc, WA, META, 5n), { address: OP_MB, topics: [DISPATCH, pad(FAKE), num(8453), pad(EOA)], data: '0x' }] },
    // WBTC, tBTC, USD₮0, USDC.e swaps are all priced with zero warnings
    { hash: '0x05', from: WA, logs: [transfer(OP_USDCE, WA, META, 1000_000000n), transfer(OP_WBTC, META, WA, 1000000n)] },
    { hash: '0x06', from: WA, logs: [transfer(OP_USDT0, WA, META, 1000_000000n), transfer(OP_TBTC, META, WA, 10n ** 16n)] },
  ])
  const base = ledgerOn(CHAINS.base, [
    { hash: '0x07', block: 110, ts: 1180, from: EOA, to: BASE_MAILBOX, logs: [
      { address: BASE_MAILBOX, topics: [PROCESS, num(10), pad(EOA), pad(EOA)], data: '0x' },
      { address: BASE_MAILBOX, topics: [PID, MSG], data: '0x' },
      transfer(AERO, ZERO, WA, X),
    ] },
  ])
  assert.deepEqual(legsOf(op, 'a', '0x01'), [`${OP_XAERO.slice(0, 6)}:${5n * 10n ** 18n}:reward`])
  assert.deepEqual(legsOf(op, 'a', '0x02').sort(), [`${OP_XAERO.slice(0, 6)}:${-X}:bridge`, 'ETH:-60000000000000:internal', 'ETH:10000000000000:internal'].sort())
  assert.ok(op.a.events.find((e) => e.hash === '0x02').legs.filter((g) => g.asset === 'ETH').every((g) => g.bridgeFee))
  assert.deepEqual([legsOf(op, 'a', '0x03'), legsOf(op, 'a', '0x04')], [[`${OPC.usdc.slice(0, 6)}:-5:internal`], [`${OPC.usdc.slice(0, 6)}:-5:bridge`]])
  assert.deepEqual(legsOf(op, 'a', '0x05').sort(), [`${OP_USDCE.slice(0, 6)}:-1000000000:internal`, `${OP_WBTC.slice(0, 6)}:1000000:internal`].sort())
  assert.deepEqual(legsOf(op, 'a', '0x06').sort(), [`${OP_TBTC.slice(0, 6)}:${10n ** 16n}:internal`, `${OP_USDT0.slice(0, 6)}:-1000000000:internal`].sort())
  assert.deepEqual(op.a.warnings, [])
  assert.deepEqual(op.a.unpriced, [])

  const pair = [
    { ...op.a.events.find((e) => e.hash === '0x02'), chain: 'op' },
    { ...base.a.events[0], chain: 'base' },
  ]
  matchCrossChain(pair, (a) => (a === OP_XAERO ? AERO : a), () => 18)
  const opLeg = pair[0].legs.find((g) => g.asset === OP_XAERO)
  assert.deepEqual([opLeg.cls, opLeg.crossSwap, opLeg.peerChain], ['internal', false, 'base'])
  assert.deepEqual([pair[1].legs[0].cls, pair[1].legs[0].crossSwap, pair[1].legs[0].peerChain], ['internal', false, 'op'])
})

test('on Arc, assignEth reads native USDC moves straight from EIP-7708 0xffff…fffe logs and never calls trace', async () => {
  const ARCC = CHAINS.arc, SYS = ARCC.nativeToken.transferLog, ARC_USDC = ARCC.usdc
  const S = 10n ** 12n, GAS = 2n * 10n ** 15n // $0.002 gas
  const noTrace = async () => { throw new Error('trace must not be called on Arc') }
  const mk = (overrides) => ({ hash: '0x1', block: 500, from: WA, to: FAKE, selector: '0x', value: '0', status: 'success', gasCost: String(GAS), logs: [], eth: {}, ...overrides })

  // 1) Plain native send
  const r1 = mk({ value: String(10_000000n * S), logs: [transfer(SYS, WA, FAKE, 10_000000n * S)] })
  await assignEth([r1], WA, -(10_000000n * S + GAS), false, noTrace, SYS)
  assert.deepEqual(r1.eth[WA], { delta: String(-(10_000000n * S + GAS)), legs: [{ cp: FAKE, value: String(-10_000000n * S) }] })

  // 2) ERC-20 0x3600…0000 swap/LP with tx.value === '0' (both 0x3600 and 0xffff…fffe logs present)
  const r2 = mk({ selector: '0x12345678', value: '0', logs: [transfer(ARC_USDC, WA, FAKE, 25_000000n), transfer(SYS, WA, FAKE, 25_000000n * S)] })
  await assignEth([r2], WA, -(25_000000n * S + GAS), false, noTrace, SYS)
  assert.deepEqual(r2.eth[WA], { delta: String(-(25_000000n * S + GAS)), legs: [{ cp: FAKE, value: String(-25_000000n * S) }] })

  // 3) EIP-7702 account (hasCode = true, to === WA, non-empty selector): still no trace
  const r3 = mk({ from: EOA, to: WA, selector: '0xabcdef01', gasCost: String(GAS), logs: [transfer(SYS, WA, FAKE, 5_000000n * S)] })
  await assignEth([r3], WA, -5_000000n * S, true, noTrace, SYS)
  assert.deepEqual(r3.eth[WA], { delta: String(-5_000000n * S), legs: [{ cp: FAKE, value: String(-5_000000n * S) }] })

  // 4) Multiple txs in one block: one sends 10 USDC + gas, another receives 30 USDC
  const r4a = mk({ hash: '0x4a', logs: [transfer(SYS, WA, FAKE, 10_000000n * S)] })
  const r4b = mk({ hash: '0x4b', from: EOA, to: FAKE, logs: [transfer(SYS, FAKE, WA, 30_000000n * S)] })
  await assignEth([r4a, r4b], WA, 20_000000n * S - GAS, false, noTrace, SYS)
  assert.equal(r4a.eth[WA].delta, String(-(10_000000n * S + GAS)))
  assert.equal(r4b.eth[WA].delta, String(30_000000n * S))

  // 5) Reverted tx (only gas charged, no system Transfer) & self-transfer (ignored)
  const r5 = mk({ status: 'reverted', value: String(50_000000n * S), logs: [] })
  await assignEth([r5], WA, -GAS, false, noTrace, SYS)
  assert.deepEqual(r5.eth[WA], { delta: String(-GAS), legs: [] })
  const r6 = mk({ to: WA, value: String(5_000000n * S), logs: [transfer(SYS, WA, WA, 5_000000n * S)] })
  await assignEth([r6], WA, -GAS, false, noTrace, SYS)
  assert.deepEqual(r6.eth[WA], { delta: String(-GAS), legs: [] })

  // 6) Unexplained balance change throws with unexplained difference
  const r7 = mk({ logs: [] })
  await assert.rejects(
    assignEth([r7], WA, 7_000000n * S - GAS, false, noTrace, SYS),
    (e) => e.unexplained === 7_000000n * S,
  )
})

test('on Arc, buildLedger books native USDC once in 6 decimals, handles fees/dust/xAERO/WETH/cirBTC, and bridges with Base', () => {
  const ARCC = CHAINS.arc, SYS = ARCC.nativeToken.transferLog, S = ARCC.nativeToken.scale
  const ARC_USDC = ARCC.usdc, ARC_WETH = ARCC.weth, ARC_XAERO = ARCC.rewardToken
  const ARC_CIRBTC = ARCC.btc[0].address, ARC_HANDLER = ARCC.rewardPayers[1]
  const ARC_LEAF = ARCC.bridgeLogs[0].address, ARC_MB = ARCC.bridgeMsgs.mailbox
  const DISPATCH = ARCC.bridgeLogs[1].topic0, DID = ARCC.bridgeMsgs.dispatchId, PID = CHAINS.base.bridgeMsgs.processId
  const META = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98', CCTP = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d'
  const MSG = '0x' + '6d'.repeat(32), X = 30n * 10n ** 18n

  const arc = ledgerOn(ARCC, [
    // 1) Swap USDC -> WETH with BOTH 0x3600 (6 dec) and 0xffff…fffe (18 dec) logs + rec.eth: booked ONCE as 6-dec USDC, no unpriced warning
    { hash: '0xa1', from: WA, to: META,
      eth: { [WA]: { delta: String(-2000_000000n * S), legs: [{ cp: META, value: String(-2000_000000n * S) }] } },
      logs: [transfer(ARC_USDC, WA, META, 2000_000000n), transfer(SYS, WA, META, 2000_000000n * S), transfer(ARC_WETH, META, WA, 10n ** 18n)] },
    // 2) LeafVoter Redeemed with native USDC messaging fee -> fee is internal + bridgeFee, xAERO burn is bridge
    { hash: '0xa2', block: 101, ts: 1000, from: WA, to: ARC_LEAF,
      eth: { [WA]: { delta: String(-250000n * S), legs: [{ cp: ARC_LEAF, value: String(-250000n * S) }] } },
      logs: [transfer(ARC_XAERO, WA, ZERO, X), transfer(SYS, WA, ARC_LEAF, 250000n * S),
        { address: ARC_LEAF, topics: [REDEEMED, pad(WA), pad(WA)], data: num(X) },
        { address: ARC_MB, topics: [DID, MSG], data: '0x' }] },
    // 3) Hyperlane token bridge with <$10 USDC messaging fee -> fee is internal + bridgeFee
    { hash: '0xa3', from: WA,
      eth: { [WA]: { delta: String(-1_500000n * S), legs: [{ cp: FAKE, value: String(-1_500000n * S) }] } },
      logs: [transfer(ARC_WETH, WA, FAKE, 10n ** 18n), transfer(SYS, WA, FAKE, 1_500000n * S),
        { address: ARC_MB, topics: [DISPATCH, pad(FAKE), num(8453), pad(EOA)], data: '0x' }] },
    // 4) Dust rule: <$5 incoming native USDC from unknown contract is non-review; >=$5 or outgoing <$5 is review
    { hash: '0xa4', from: EOA, to: FAKE, eth: { [WA]: { delta: String(4_999999n * S), legs: [{ cp: FAKE, value: String(4_999999n * S) }] } }, logs: [transfer(SYS, FAKE, WA, 4_999999n * S)] },
    { hash: '0xa5', from: EOA, to: FAKE, eth: { [WA]: { delta: String(5_000000n * S), legs: [{ cp: FAKE, value: String(5_000000n * S) }] } }, logs: [transfer(SYS, FAKE, WA, 5_000000n * S)] },
    { hash: '0xa6', from: WA, to: FAKE, eth: { [WA]: { delta: String(-1_000000n * S), legs: [{ cp: FAKE, value: String(-1_000000n * S) }] } }, logs: [transfer(SYS, WA, FAKE, 1_000000n * S)] },
    // 5) xAERO reward claim from Arc emissions handler
    { hash: '0xa7', from: WA, logs: [claim(ETH_GAUGE, WA, 2, WA, 8n * 10n ** 18n), transfer(ARC_XAERO, ZERO, ARC_HANDLER, 8n * 10n ** 18n), transfer(ARC_XAERO, ARC_HANDLER, WA, 8n * 10n ** 18n)] },
    // 6) CCTP USDC bridge arrival on Arc (booked via native USDC leg)
    { hash: '0xa8', block: 108, ts: 2120, from: EOA, to: CCTP,
      eth: { [WA]: { delta: String(999_000000n * S), legs: [{ cp: CCTP, value: String(999_000000n * S) }] } },
      logs: [transfer(ARC_USDC, ZERO, WA, 999_000000n), transfer(SYS, ZERO, WA, 999_000000n * S), { address: CCTP, topics: [TOPIC.Transfer], data: '0x' }] },
    // 7) WETH <-> cirBTC swap on Arc
    { hash: '0xa9', from: WA, logs: [transfer(ARC_WETH, WA, META, 10n ** 18n), transfer(ARC_CIRBTC, META, WA, 2500000n)] },
  ])
  const base = ledgerOn(CHAINS.base, [
    // Arrival of Arc xAERO -> Base AERO
    { hash: '0xb1', block: 110, ts: 1180, from: EOA, to: BASE_MAILBOX, logs: [
      { address: BASE_MAILBOX, topics: [PROCESS, num(5042), pad(EOA), pad(EOA)], data: '0x' },
      { address: BASE_MAILBOX, topics: [PID, MSG], data: '0x' },
      transfer(AERO, ZERO, WA, X),
    ] },
    // Departure of Base USDC -> Arc USDC via CCTP
    { hash: '0xb2', block: 120, ts: 2000, from: WA, to: '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', logs: [
      transfer(USDC, WA, ZERO, 1000_000000n),
      { address: '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', topics: [TOPIC.Transfer], data: '0x' },
    ] },
  ])
  assert.deepEqual(legsOf(arc, 'a', '0xa1').sort(), ['0x128c:1000000000000000000:internal', '0x3600:-2000000000:internal'].sort())
  assert.deepEqual(legsOf(arc, 'a', '0xa2').sort(), [`${ARC_XAERO.slice(0, 6)}:${-X}:bridge`, '0x3600:-250000:internal'].sort())
  assert.equal(arc.a.events.find((e) => e.hash === '0xa2').legs.find((g) => g.asset === ARC_USDC).bridgeFee, true)
  assert.deepEqual(legsOf(arc, 'a', '0xa3').sort(), ['0x128c:-1000000000000000000:bridge', '0x3600:-1500000:internal'].sort())
  assert.equal(arc.a.events.find((e) => e.hash === '0xa3').legs.find((g) => g.asset === ARC_USDC).bridgeFee, true)
  assert.deepEqual(legsOf(arc, 'a', '0xa4'), ['0x3600:4999999:transfer'])
  assert.equal(arc.a.events.find((e) => e.hash === '0xa4').review, false)
  assert.deepEqual(legsOf(arc, 'a', '0xa5'), ['0x3600:5000000:transfer:review'])
  assert.deepEqual(legsOf(arc, 'a', '0xa6'), ['0x3600:-1000000:transfer:review'])
  assert.deepEqual(legsOf(arc, 'a', '0xa7'), [`${ARC_XAERO.slice(0, 6)}:${8n * 10n ** 18n}:reward`])
  assert.deepEqual(legsOf(arc, 'a', '0xa8'), ['0x3600:999000000:bridge'])
  assert.deepEqual(legsOf(arc, 'a', '0xa9').sort(), ['0x128c:-1000000000000000000:internal', '0x171a:2500000:internal'].sort())
  assert.deepEqual(arc.a.warnings, [])
  assert.deepEqual(arc.a.unpriced, [])

  // Cross-chain match: xAERO redeem (Arc -> Base) & USDC bridge (Base -> Arc)
  const all = [...arc.a.events.map((e) => ({ ...e, chain: 'arc' })), ...base.a.events.map((e) => ({ ...e, chain: 'base' }))]
  const canon = (a) => ALL_TOKENS[a]?.canon ?? a
  const dec = (a) => ALL_TOKENS[a]?.decimals ?? 18
  matchCrossChain(all, canon, dec)
  const redeemArc = all.find((e) => e.hash === '0xa2').legs.find((g) => g.asset === ARC_XAERO)
  const redeemBase = all.find((e) => e.hash === '0xb1').legs[0]
  assert.deepEqual([redeemArc.cls, redeemArc.crossSwap, redeemArc.peerChain], ['internal', false, 'base'])
  assert.deepEqual([redeemBase.cls, redeemBase.crossSwap, redeemBase.peerChain], ['internal', false, 'arc'])
  const usdcBase = all.find((e) => e.hash === '0xb2').legs[0]
  const usdcArc = all.find((e) => e.hash === '0xa8').legs[0]
  assert.deepEqual([usdcBase.cls, usdcBase.crossSwap, usdcBase.peerChain], ['internal', false, 'arc'])
  assert.deepEqual([usdcArc.cls, usdcArc.crossSwap, usdcArc.peerChain], ['internal', false, 'base'])
})

test('on Arc, snapshot reads native USDC from eth_getBalance / 1e12 with no ETH key and skips balanceOf on 0x3600…0000', () => {
  const snapUrl = fileURLToPath(new URL('../lib/snapshot.mjs', import.meta.url))
  const cfgUrl = fileURLToPath(new URL('../lib/config.mjs', import.meta.url))
  const script = `
    const calls = []
    const ARC_USDC = '0x3600000000000000000000000000000000000000'
    const ARC_WETH = '0x128cc466b61f542da60c70e3aa11c10e19b84edb'
    const ARC_CIRBTC = '0x171a4217b86a807a64eb94757db6849fb4bdbaa0'
    const hex32 = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0')
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body), list = Array.isArray(body) ? body : [body]
      const res = list.map((r) => {
        if (r.method === 'eth_getBalance') {
          calls.push(['eth_getBalance', r.params[0].toLowerCase()])
          return { jsonrpc: '2.0', id: r.id, result: '0x' + (123_456789n * 10n ** 12n + 500_000_000_000n).toString(16) }
        }
        if (r.method === 'eth_call') {
          const to = r.params[0].to.toLowerCase()
          calls.push(['eth_call', to])
          const val = to === ARC_WETH ? 2n * 10n ** 18n : to === ARC_CIRBTC ? 50000000n : 0n
          return { jsonrpc: '2.0', id: r.id, result: hex32(val) }
        }
        return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: 'unexpected ' + r.method } }
      })
      return new Response(JSON.stringify(Array.isArray(body) ? res : res[0]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const { snapshot } = await import(${JSON.stringify(snapUrl)})
    const { CHAINS } = await import(${JSON.stringify(cfgUrl)})
    const s = await snapshot({ address: ${JSON.stringify(WA)} }, [], 34801000, [], CHAINS.arc)
    const balances = Object.fromEntries(Object.entries(s.balances).map(([k, v]) => [k, v.toString()]))
    console.log(JSON.stringify({ balances, calls }))
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, AERO_CONFIG: '{"wallets":[]}' }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const { balances, calls } = JSON.parse(r.stdout)
  assert.equal('ETH' in balances, false)
  assert.equal(balances['0x3600000000000000000000000000000000000000'], '123456789')
  assert.equal(balances['0x128cc466b61f542da60c70e3aa11c10e19b84edb'], String(2n * 10n ** 18n))
  assert.equal(balances['0x171a4217b86a807a64eb94757db6849fb4bdbaa0'], '50000000')
  assert.equal(balances['0x20077cc0d5e385a0fe9c91bbc7dc744f51559307'], '0')
  assert.ok(!calls.some(([m, to]) => m === 'eth_call' && to === '0x3600000000000000000000000000000000000000'))
})

test('CHAINS, COMPARE_CHAINS, ALL_TOKENS, and price FEEDS stay consistent and preserve prices.json sources', () => {
  const chains = Object.values(CHAINS)
  assert.deepEqual(Object.keys(CHAINS), ['base', 'eth', 'op', 'arc'])
  assert.ok(!('op' in COMPARE_CHAINS) && !('arc' in COMPARE_CHAINS))
  assert.equal(new Set(chains.map((c) => c.key)).size, chains.length)
  assert.equal(new Set(chains.map((c) => c.id)).size, chains.length)
  assert.equal(new Set(chains.map((c) => c.files.scan)).size, chains.length)
  assert.equal(new Set(chains.map((c) => c.files.timeline)).size, chains.length)
  for (const k of Object.keys(CHAINS)) assert.equal(k in COMPARE_CHAINS, false)

  // Shared token addresses across chains must agree on decimals and price source.
  const seen = new Map()
  for (const c of chains) {
    for (const [addr, meta] of Object.entries(c.tokens)) {
      if (seen.has(addr)) {
        const prev = seen.get(addr)
        assert.equal(meta.decimals, prev.decimals, `${c.key} ${addr} decimals`)
        assert.equal(meta.price, prev.price, `${c.key} ${addr} price`)
      } else seen.set(addr, meta)
    }
  }

  // No new Chainlink feed: entries introduced outside Base's 3 feeds (preserves data/cache/prices.json SOURCES).
  const baseFeeds = [...new Set(Object.values(CHAINS.base.tokens).map((t) => t.price).filter((p) => p.startsWith('feed:')))]
  const allFeeds = [...new Set(Object.values(ALL_TOKENS).map((t) => t.price).filter((p) => p.startsWith('feed:')))]
  assert.equal(baseFeeds.length, 3)
  assert.deepEqual(allFeeds, baseFeeds)
})

test('a cross-chain swap through Symbiosis (OP USDC to Arc cirBTC paid by KyberSwap) classifies as bridge and pairs cleanly', () => {
  const SYMBIOSIS_BRIDGE = '0x5523985926aa12ba58dc5ad00ddca99678d7227e'
  const SYMBIOSIS_PORTAL_OP = '0x292fc50e4eb66c3f6514b9e402dbc25961824d62'
  const SYMBIOSIS_PORTAL_ARC = '0xe75c7e85fe6add07077467064ad15847e6ba9877'
  const BUNGEE_OPEN = '0x50cfe7c1938db66a1a6d2e86d36f39fbef3d5c4a'
  const KYBER_EXEC = '0x8f10b468b06c6fd214b65f87778827f7d113f996' // in CHAINS.arc.strategy
  const OPC = CHAINS.op, ARCC = CHAINS.arc, ARC_CIRBTC = ARCC.btc[0].address

  // Symbiosis bridge contract is configured on every tracked chain.
  for (const c of Object.values(CHAINS)) assert.equal(c.bridges[SYMBIOSIS_BRIDGE], 'Symbiosis', c.key)

  const op = ledgerOn(OPC, [{
    hash: '0xc1', block: 200, ts: 2000, from: WA, to: BUNGEE_OPEN,
    logs: [
      transfer(OPC.usdc, WA, BUNGEE_OPEN, 500_000000n),
      { address: SYMBIOSIS_PORTAL_OP, topics: [TOPIC.Transfer, pad(WA)], data: '0x' },
      { address: SYMBIOSIS_BRIDGE, topics: [TOPIC.Transfer, pad(WA)], data: '0x' },
    ],
  }])
  const arc = ledgerOn(ARCC, [{
    hash: '0xc2', block: 300, ts: 2045, from: EOA, to: SYMBIOSIS_BRIDGE,
    logs: [
      // Delivered by KyberSwap executor (in strategy), alongside Symbiosis Portal log: must classify as bridge, not internal.
      transfer(ARC_CIRBTC, KYBER_EXEC, WA, 998000n),
      { address: SYMBIOSIS_PORTAL_ARC, topics: [TOPIC.Transfer, pad(WA)], data: '0x' },
    ],
  }])

  assert.deepEqual(legsOf(op, 'a', '0xc1'), [`${OPC.usdc.slice(0, 6)}:-500000000:bridge`])
  assert.equal(op.a.events[0].bridge, 'Symbiosis')
  assert.equal(op.a.events[0].review, false)
  assert.deepEqual(legsOf(arc, 'a', '0xc2'), [`${ARC_CIRBTC.slice(0, 6)}:998000:bridge`])
  assert.equal(arc.a.events[0].bridge, 'Symbiosis')
  assert.equal(arc.a.events[0].review, false)

  const all = [
    ...op.a.events.map((e) => ({ ...e, chain: 'op' })),
    ...arc.a.events.map((e) => ({ ...e, chain: 'arc' })),
  ]
  const canon = (a) => ALL_TOKENS[a]?.canon ?? a
  const dec = (a) => ALL_TOKENS[a]?.decimals ?? 18
  const usd = (g) => (Math.abs(Number(g.amount)) / 10 ** dec(g.asset)) * (g.asset === ARC_CIRBTC ? 50000 : 1)
  const transit = matchCrossChain(all, canon, dec, { usd })
  assert.equal(transit.length, 2)
  assert.deepEqual(
    all.map((e) => [e.chain, e.legs[0].cls, e.legs[0].crossSwap, e.legs[0].peerChain, e.review]),
    [['op', 'internal', true, 'arc', false], ['arc', 'internal', true, 'op', false]],
  )
})

test('accountKind recognizes EOAs, EIP-7702 delegates, and ERC-1967 SingleOwnerMSCA smart wallets', async () => {
  const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
  const MSCA_IMPL = '0x000000000000000000000000d206ac7fef53d83ed4563e770b28dba90d0d9ec8'
  const OTHER_IMPL = '0x00000000000000000000000000000000000000000000000000000000deadbeef'
  const PROXY_CODE = '0x60806040527f' + IMPL_SLOT.slice(2) + '54'
  const storageCalls = []
  const mkClient = (code, slot) => ({
    async getCode() { return code },
    async getStorageAt(args) {
      storageCalls.push(args)
      if (slot instanceof Error) throw slot
      return slot
    },
  })

  // Plain EOA and EIP-7702 delegated EOA: 'eoa' without touching getStorageAt.
  assert.equal(await accountKind(mkClient('0x'), EOA, 100), 'eoa')
  assert.equal(await accountKind(mkClient(undefined), EOA, 100), 'eoa')
  assert.equal(await accountKind(mkClient('0xef0100' + '11'.repeat(20)), EOA, 100), 'eoa')
  assert.equal(storageCalls.length, 0)

  // Non-proxy contract: 'contract' without calling getStorageAt.
  assert.equal(await accountKind(mkClient('0x6080604052'), FAKE, 100), 'contract')
  assert.equal(storageCalls.length, 0)

  // ERC-1967 proxy pointing to Circle SingleOwnerMSCA: 'eoa'.
  assert.equal(await accountKind(mkClient(PROXY_CODE, MSCA_IMPL), FAKE, 123), 'eoa')
  assert.deepEqual(storageCalls.at(-1), { address: FAKE, slot: IMPL_SLOT, blockNumber: 123n })

  // ERC-1967 proxy pointing to an unknown implementation: 'contract'.
  assert.equal(await accountKind(mkClient(PROXY_CODE, OTHER_IMPL), FAKE, 123), 'contract')

  // ERC-1967 proxy when getStorageAt fails: safely falls back to 'contract'.
  assert.equal(await accountKind(mkClient(PROXY_CODE, new Error('rpc timeout')), FAKE, 123), 'contract')
})
