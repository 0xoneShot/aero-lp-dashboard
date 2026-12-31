import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileBalances, reconcileEvent, reconcileClaimable, ReconciliationError } from '../lib/reconcile.mjs'

test('claimable amounts cover all principal and booked fees separately in each token', () => {
  const position = { fees0: 107n, fees1: 4n, staked: false }
  const principal = [93n, 3n]
  assert.deepEqual(reconcileClaimable(position, principal, [100n, 4n]), principal)
  for (const booked of [[92n, 4n], [96n, 5n], [108n, 3n], [100n, 2n], [undefined, 4n]]) {
    assert.throws(() => reconcileClaimable(position, principal, booked), ReconciliationError)
  }
  assert.throws(() => reconcileClaimable({ ...position, fees0: 92n }, principal), ReconciliationError)
  const staked = { fees0: 0n, fees1: 0n, staked: true, pending: 1000n }
  assert.throws(() => reconcileClaimable(staked, principal), ReconciliationError)
  assert.deepEqual(reconcileClaimable(staked, [0n, 0n]), [0n, 0n])
})

const wallet = { key: 'a', address: 'owner' }
const base = { key: 'base', scanFromBlock: 100, tokens: { usd: {}, weth: {} }, npms: {}, strategy: {} }
const record = { address: wallet.address, openingBlock: 100, openingEth: '0' }
const leg = (asset, amount, cp = 'venue') => ({ asset, amount, cp, cls: 'internal' })

test('separate wallet assets, gas and physical payments from escrow and redirected rewards', () => {
  const state = {
    wallets: { a: record }, scannedTo: 200,
    txs: { wrap: { from: 'owner', block: 110, gasCost: '3' } },
  }
  const snapshots = {
    100: { block: 100, balances: { ETH: 100n, weth: 0n, usd: 5n } },
    190: { block: 190, balances: { ETH: 47n, weth: 50n, usd: 5n } },
  }
  const events = [{
    chain: 'base', chainBlock: 110, hash: 'wrap', gas: 3n,
    legs: [leg('ETH', -50n), leg('weth', 50n), { ...leg('weth', -7n), fromOrder: true }, { ...leg('usd', -8n), viaClaim: true }],
  }]
  const check = () => reconcileBalances({ wallet, chain: base, state, events, snapshots, blocks: [100, 190] })
  check()
  // Same total ETH exposure is not sufficient.
  snapshots[190].balances = { ETH: 48n, weth: 49n, usd: 5n }
  assert.throws(check, ReconciliationError)
  snapshots[190].balances = { ETH: 47n, weth: 50n, usd: 5n }
  state.scannedTo = 189
  assert.throws(check, /incomplete scan/)
  state.scannedTo = 200
  state.pending = { from: 180, to: 200 }
  assert.throws(check, /incomplete scan/)
  state.pending = null
  delete snapshots[190].balances.usd
  assert.throws(check, /incomplete balance/)
})

test('native USDC uses raw units, even when a one-wei discrepancy cannot change the displayed amount', () => {
  const scale = 10n ** 12n, dollar = 10n ** 18n
  const chain = { ...base, key: 'arc', tokens: { usd: {} }, nativeToken: { address: 'usd', scale } }
  const start = 50n * dollar + 15n
  const state = {
    wallets: { a: { ...record, openingEth: String(start) } }, scannedTo: 200,
    txs: { spend: { from: 'owner', block: 125, gasCost: '25',
      eth: { owner: { delta: String(-10n * dollar - 25n), legs: [{ cp: 'payee', value: String(-10n * dollar) }] } } } },
  }
  const events = [{ chain: 'arc', chainBlock: 125, hash: 'spend', gas: 25n, legs: [leg('usd', -10_000000n)] }]
  const snapshots = {
    100: { block: 100, nativeRaw: String(start), balances: { usd: 50_000000n } },
    200: { block: 200, nativeRaw: 40n * dollar - 10n, balances: { usd: 39_999999n } },
  }
  const check = () => reconcileBalances({ wallet, chain, state, events, snapshots, blocks: [100, 200] })
  check()
  snapshots[200].nativeRaw++
  assert.throws(check, /native balance/)
})

test('capital has a one-for-one match, including duplicate payments and same-block transfers', () => {
  const payment = { ...leg('usd', 1n, 'sender'), cls: 'transfer' }
  const event = { hash: 'tx', chain: 'base', block: 120, legs: [payment, payment], rewards: [] }
  const flow = { hash: 'tx', chain: 'base', block: 120, asset: 'usd', amount: 1n, cp: 'sender', kind: 'transfer' }
  const check = (flows) => reconcileEvent(event, { flows, wallet, chain: base, liquidity: [], orders: [], owed: [], fees: [] })
  check([flow, flow])
  assert.throws(() => check([flow]), /missing from capital/)
  assert.throws(() => check([flow, { ...flow, hash: 'other' }]), /missing from capital/)
  assert.throws(() => check([flow, flow, flow]), /unexpected capital/)
})

test('position principal can be removed and collected later, with fees paid in the same transaction', () => {
  const pair = (amount) => ({ token0: 'usd', token1: 'weth', amount0: amount, amount1: 0n })
  const check = (legs, liquidity, owed, fees) => reconcileEvent({ legs, rewards: [] }, {
    chain: base, wallet, liquidity, owed, fees, orders: [], flows: [],
  })
  check([], [{ type: 'decrease', ...pair(100n) }], [pair(100n)], [])
  check([leg('usd', 107n)], [], [pair(-100n)], [pair(7n)])
  assert.throws(() => check([leg('usd', 108n)], [], [pair(-100n)], [pair(7n)]), /one-sided/)
})
