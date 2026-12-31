import { routeDiagnostic } from './collect-events.mjs'

// The independent observations are balances read at fixed blocks. Only coins
// actually in the wallet belong here. Never use prices, P&L, or LP/escrow NAV
// to infer a payment. Errors can reach a public hourly log, so name no wallet,
// chain, block, asset or amount.
// These are the only publishable pairs. Use stable source symbols, never
// interpolate the error, stack, provider metadata or a caller-supplied code.
// Group checks that could otherwise single out an asset, direction or value.
const gates = new Map([
  ['VALUATION', 'lib/reconcile.mjs#reconcileClaimable'],
  ['COVERAGE', 'lib/reconcile.mjs#reconcileBalances'],
  ['BALANCE', 'lib/reconcile.mjs#reconcileBalances'],
  ['CLASSIFICATION', 'lib/reconcile.mjs#reconcileEvent'],
  ['RESIDUAL', 'lib/reconcile.mjs#reconcileEvent'],
  ['RECEIPT', 'lib/collect.mjs#fullRoute'],
  ['SETTLEMENT', 'lib/collect.mjs#linkDirectCollects'],
  ['ATTRIBUTION', 'lib/collect.mjs#linkDirectCollects'],
  ['CALL_CONTEXT', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_SET', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_METADATA', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_BATCH', 'lib/collect.mjs#linkDirectCollects'],
  ['BATCH_INPUT', 'lib/collect.mjs#linkDirectCollects'],
  ['BATCH_PLAN', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_APPROVAL', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_POSITION', 'lib/collect.mjs#linkDirectCollects'],
  ['EVENT_TOKEN', 'lib/collect.mjs#linkDirectCollects'],
  ['HISTORY', 'lib/collect-history.mjs#collectHistory'],
])

export class ReconciliationError extends Error {
  #label
  constructor(message, gate, proof) {
    super(message)
    if (gates.has(gate)) this.#label = gate + ' ' + gates.get(gate) + routeDiagnostic(proof, gate)
  }
  static diagnostic(error) {
    return error instanceof ReconciliationError && #label in error ? error.#label : undefined
  }
}
const reject = (reason, gate) => { throw new ReconciliationError('Transfer reconciliation failed: ' + reason, gate) }
const add = (map, asset, amount) => map.set(asset, (map.get(asset) ?? 0n) + amount)

// Never shrink known principal to match a short collect simulation. Per token,
// booked debt can include fees, and collect can add newly accrued fees.
export function reconcileClaimable(position, principal, booked = principal) {
  const claim = [position.fees0, position.fees1]
  for (const k of [0, 1]) {
    const amounts = [principal[k], booked[k], claim[k]]
    if (!amounts.every((v) => typeof v === 'bigint' && v >= 0n && v < 2n ** 128n) ||
        principal[k] > booked[k] || booked[k] > claim[k] || (position.staked && claim[k] !== 0n)) {
      reject('unverified position valuation', 'VALUATION')
    }
  }
  return principal
}

export function reconcileBalances({ wallet, chain, state, events, snapshots, blocks }) {
  const checkpoints = [...new Set(blocks)].sort((a, b) => a - b)
  const first = checkpoints[0], last = checkpoints.at(-1)
  const record = state.wallets[wallet.key]
  if (!record || record.behind || record.address !== wallet.address || record.openingBlock !== chain.scanFromBlock ||
      (first < chain.scanFromBlock && !checkpoints.includes(chain.scanFromBlock)) || !Number.isSafeInteger(state.scannedTo) || state.scannedTo < last ||
      (state.pending && !(state.pending.from > last))) reject('incomplete scan', 'COVERAGE')

  const native = chain.nativeToken
  const assets = Object.keys(chain.tokens)
  if (!native) assets.push('ETH')
  const observed = (block, asset) => {
    const snap = snapshots[block], raw = snap?.balances?.[asset]
    if (snap?.block !== block || typeof raw !== 'bigint' || raw < 0n) reject('incomplete balance snapshot', 'COVERAGE')
    return raw
  }
  const expected = new Map(assets.map((asset) => [asset, observed(first, asset)]))
  // Arc's transaction legs round to token units, while its balance is truncated.
  // Carry the full native precision (including gas) across every checkpoint.
  let nativeRaw = native ? BigInt(record.openingEth) : 0n
  const moves = events.filter((e) => e.chain === chain.key && e.chainBlock > first)
    .sort((a, b) => a.chainBlock - b.chainBlock)
  const raw = native ? Object.values(state.txs).filter((tx) => tx.block > first && tx.eth?.[wallet.address])
    .sort((a, b) => a.block - b.block) : []
  let i = 0, j = 0
  for (const block of checkpoints) {
    while (i < moves.length && moves[i].chainBlock <= block) {
      const e = moves[i++]
      const tx = state.txs[e.hash]
      if (tx?.block !== e.chainBlock || e.gas !== (tx.from === wallet.address ? BigInt(tx.gasCost) : 0n)) reject('inconsistent receipt', 'BALANCE')
      for (const g of e.legs) {
        // These payments moved directly from escrow or the gauge to someone
        // else. The source wallet never received or spent the tokens itself.
        if (g.fromOrder || g.viaClaim || g.asset === native?.address) continue
        if (!expected.has(g.asset)) reject('unexpected asset', 'BALANCE')
        add(expected, g.asset, g.amount)
      }
      if (!native) add(expected, 'ETH', -e.gas) // includes OP L1 fees
    }
    if (native) {
      while (j < raw.length && raw[j].block <= block) {
        const tx = raw[j++], change = tx.eth[wallet.address]
        const delta = change.legs.reduce((s, g) => g.cp === wallet.address ? s : s + BigInt(g.value), 0n)
          - (tx.from === wallet.address ? BigInt(tx.gasCost) : 0n)
        if (delta !== BigInt(change.delta)) reject('inconsistent native transfer', 'BALANCE')
        nativeRaw += delta
      }
      if (nativeRaw < 0n || snapshots[block]?.nativeRaw == null || BigInt(snapshots[block].nativeRaw) !== nativeRaw) reject('native balance mismatch', 'BALANCE')
      expected.set(native.address, nativeRaw / native.scale)
    }
    for (const asset of assets) if (expected.get(asset) !== observed(block, asset)) reject('wallet balance does not match recorded movements', 'BALANCE')
  }
  if (i !== moves.length || j !== raw.length) reject('missing closing checkpoint', 'COVERAGE')
}

// A complete set of wallet movements can still be misclassified. Check each
// transaction separately, before different transactions or chains can cancel.
// An internal swap may lose money or move prices. Require evidence of both
// directions, never a particular exchange rate.
export function reconcileEvent(event, { flows, liquidity, owed, fees, orders, wallet, chain }) {
  const { legs } = event
  const payments = flows.filter((f) => f.nft == null)
  for (const leg of legs) {
    if (!['transfer', 'between', 'bridge'].includes(leg.cls)) continue
    const index = payments.findIndex((p) => p.hash === event.hash && p.chain === event.chain && p.block === event.block &&
      p.kind === leg.cls && p.asset === leg.asset && p.amount === leg.amount && p.cp === leg.cp)
    if (index < 0) reject('payment missing from capital', 'CLASSIFICATION')
    payments.splice(index, 1)
  }
  if (payments.length) reject('unexpected capital movement', 'CLASSIFICATION')

  // Explicit operator corrections are the project's authority on intent.
  // They never bypass the wallet balance check.
  if (legs.some((g) => g.overridden) && !liquidity.length && !fees.length && !owed.length && !event.rewards.length) return
  // A fill against an unsupported token can be split, but cannot vouch for
  // any second priced asset or party. Do not let an exemption mask a payment.
  const fill = legs.find((g) => g.cls === 'internal' && g.unpricedSwap)
  if (fill && legs.some((g) => g.cls === 'internal' && !g.crossChain && !g.fromOrder && !g.bridgeFee &&
    (!g.unpricedSwap || g.cp !== fill.cp || g.asset !== fill.asset))) reject('ambiguous payment alongside swap', 'CLASSIFICATION')
  const residual = new Map(), parties = new Map()
  let paid = 0n
  for (const g of legs) {
    if (!['transfer', 'between', 'bridge', 'reward', 'internal'].includes(g.cls)) reject('unclassified payment', 'CLASSIFICATION')
    if (g.cls === 'reward') {
      if (g.asset !== chain.rewardToken || g.amount <= 0n) reject('invalid reward', 'CLASSIFICATION')
      paid += g.amount
    }
    if (g.cls !== 'internal' || g.crossChain || g.bridgeFee || g.unpricedSwap || g.fromOrder) continue
    add(residual, g.asset, g.amount)
    if (!parties.has(g.cp)) parties.set(g.cp, new Map())
    add(parties.get(g.cp), g.asset, g.amount)
  }
  const claimed = event.rewards.filter((r) => r.recipient === wallet.address).reduce((s, r) => s + r.amount, 0n)
  if (paid > claimed || claimed - paid > 1n) reject('reward does not match claim', 'CLASSIFICATION')

  // Reverse the position's side of a payment. A decrease creates owed
  // principal until it is collected, and only the excess is a fee.
  function pair(x, sign) {
    if (chain.tokens[x.token0]) add(residual, x.token0, sign * x.amount0)
    if (chain.tokens[x.token1]) add(residual, x.token1, sign * x.amount1)
  }
  for (const x of liquidity) pair(x, x.type === 'increase' ? 1n : -1n)
  for (const x of owed) pair(x, 1n)
  for (const x of fees) pair(x, -1n)
  for (const m of orders) add(residual, m.asset, m.amount)
  for (const g of legs) if (g.fromOrder || g.viaCollect) add(residual, g.asset, -g.amount)

  const sides = (map) => new Set([...map.values()].filter((x) => x !== 0n).map((x) => x > 0n)).size
  // A direct collect has no swap. Every asset must balance exactly.
  if (legs.some((g) => g.viaCollect) && (sides(residual) || orders.length ||
    legs.some((g) => !g.viaCollect || g.cls !== 'between' || g.amount >= 0n))) reject('unverified direct collect', 'RESIDUAL')
  if (sides(residual) === 1) reject('unexplained one-sided internal movement', 'RESIDUAL')

  // An otherwise complete swap cannot vouch for a separate one-way payment.
  // Keep split fills by the same party together. If excluding an unlinked
  // payer still leaves an exchange, the receipt alone cannot settle intent.
  if (sides(residual) === 2 && parties.size > 1) {
    const pools = new Set([...liquidity, ...owed, ...fees].map((x) => x.pool))
    for (const [cp, amounts] of parties) {
      if (sides(amounts) !== 1 || chain.strategy[cp] || chain.npms[cp] || pools.has(cp)) continue
      const rest = new Map(residual)
      for (const [asset, amount] of amounts) add(rest, asset, -amount)
      if (sides(rest) === 2) reject('ambiguous payment alongside swap', 'CLASSIFICATION')
    }
  }
}
