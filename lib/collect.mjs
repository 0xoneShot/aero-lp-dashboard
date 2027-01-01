import { TOPIC } from './abi.mjs'
import { toFunctionSelector, toEventSelector } from 'viem'
import { ReconciliationError } from './reconcile.mjs'
import { routeEventProof } from './collect-events.mjs'
import { proveMintStake, proveExit } from './mint-stake.mjs'
import { collectHistory, validBlockHash } from './collect-history.mjs'

const word = (x) => '0x' + BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')
const check = (ok, gate = 'SETTLEMENT', proof) => {
  if (!ok) throw new ReconciliationError('Transfer reconciliation failed: unverified direct collect', gate, proof)
}
const zeroBurn = '0x' + '0'.repeat(192)
const collect = toFunctionSelector('collect((uint256,address,uint128,uint128))')
const poolCollect = toFunctionSelector('collect(address,int24,int24,uint128,uint128)')
const payment = (t) => t.topics[0] === TOPIC.Transfer && t.topics.length === 3 &&
  t.topics[1] !== t.topics[2] && !/^0x0+$/i.test(t.data)

// The scanner trims third-party receipts. Re-read only a routed candidate.
// A burn can be absent from the projection, never a payment or a manager
// event. Do not repair the ledger or change the cached receipt here.
async function fullRoute(receipt, evidence, caller) {
  try {
    const { hash, block, index, from, to } = receipt
    const rc = await evidence.read(() => evidence.client.getTransactionReceipt({ hash }))
    check(rc.status === 'success' && rc.transactionHash === hash && rc.blockNumber === BigInt(block) &&
      rc.transactionIndex === index && rc.from.toLowerCase() === from && rc.to.toLowerCase() === to &&
      typeof rc.blockHash === 'string' && validBlockHash(rc.blockHash.toLowerCase()))
    let cursor = 0
    const logs = rc.logs.map((l) => {
      check(l.removed === false && l.transactionHash === hash && l.transactionIndex === index &&
        l.blockNumber === rc.blockNumber && l.blockHash === rc.blockHash)
      const stored = receipt.logs[cursor]
      const address = l.address.toLowerCase()
      if (stored?.logIndex === l.logIndex) {
        check(stored.address === address && stored.data === l.data &&
          stored.topics.length === l.topics.length && stored.topics.every((v, i) => v === l.topics[i]))
        cursor++
      } else check(!caller && l.topics[0] === TOPIC.PoolBurn)
      return { ...l, address }
    })
    check(cursor === receipt.logs.length)
    return { logs, blockHash: rc.blockHash.toLowerCase() }
  } catch { check(false, 'RECEIPT') }
}

// Slipstream f8717faa, NonfungiblePositionManager.collect emits the requested
// debit. CLPool._collect transfers and emits min(requested, pool debt).
// Return a cash observation only. It cannot authorize posting without history.
const slipstream = '0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53'
const metadata = toEventSelector('MetadataUpdate(uint256)')
export function directFeeCash(chain, receipt, event, pair, receipts, evidence) {
  const { from, block, hash, logs } = receipt
  const { pool, token0, token1, tickLower, tickUpper } = pair
  const [burn, first, second, payout, marker, claim] = logs
  check(chain.id === 8453 && chain.key === 'base' && receipt.to === slipstream &&
    chain.npms[slipstream]?.factory === '0xf8f2eb4940cfe7d13603dddd87f123820fc061ef' &&
    receipt === receipts[hash] && event.chain === chain.key && event.status === 'success' &&
    receipt.selector === collect && receipt.value === '0' && receipt.status === 'success' &&
    receipt.eth?.[from] && Object.entries(receipt.eth).every(([a, v]) => !v.legs.length &&
      BigInt(v.delta) === (a === from ? -event.gas : 0n)) &&
    event.own && event.hash === hash && event.chainBlock === block && event.gas === BigInt(receipt.gasCost) &&
    !event.lp.length && !event.owed.length && !event.bridge && !event.redirect && !event.rewards.length &&
    !event.nftMoves.length && event.fees.length === 1 && event.legs.length === 2 &&
    logs.length === 6 && logs.every((l, i) => l.logIndex === burn.logIndex + i))
  const [fee] = event.fees
  const id = word(fee.tokenId)
  const matches = (l, address, ...topics) => l.address === address && l.topics.length === topics.length &&
    topics.every((t, i) => l.topics[i] === t)
  const range = [word(slipstream), word(tickLower), word(tickUpper)]
  check(fee.npm === slipstream && BigInt(id) > 0n && new Set([slipstream, pool, token0, token1, from]).size === 5 &&
    matches(burn, pool, TOPIC.PoolBurn, ...range) && burn.data === zeroBurn &&
    matches(payout, pool, TOPIC.PoolCollect, ...range) && payout.data.length === 194 &&
    payout.data.slice(0, 66) === word(from) && matches(marker, slipstream, metadata) && marker.data === id &&
    matches(claim, slipstream, TOPIC.Collect, id) &&
    claim.data === word(from) + word(fee.amount0).slice(2) + word(fee.amount1).slice(2))
  const moments = evidence.snapshots.get(from)
  check(moments)
  const interval = Object.values(moments).sort((a, b) => a.block - b.block)
  const before = interval.findLast(x => x.block < block), after = interval.find(x => x.block >= block)
  check(before && after && after.block <= evidence.through &&
    moments[before.block] === before && moments[after.block] === after)
  // The normal balance reconciliation already ran. Require an isolated wallet
  // delta for BOTH coins, never a net that includes another transfer.
  for (const [key, t] of Object.entries(receipts)) {
    check(t.hash === key)
    if (t.hash === hash || t.block <= before.block || t.block > after.block) continue
    check(!t.logs.some(l => [token0, token1].includes(l.address) &&
      l.topics.slice(1).some(topic => topic.toLowerCase() === word(from))))
  }
  const cash = [token0, token1].map((coin, i) => {
    const value = BigInt('0x' + payout.data.slice(66 + i * 64, 130 + i * 64))
    const declared = fee['amount' + i], transfer = [first, second][i]
    check(chain.tokens[coin] && value > 0n && value <= declared && declared < 2n ** 128n &&
      matches(transfer, coin, TOPIC.Transfer, word(pool), word(from)) && transfer.data === word(value) &&
      event.legs.some(g => g.asset === coin && g.cp === pool && g.amount === value && g.cls === 'internal' &&
        !g.overridden && !g.fromOrder && !g.viaClaim && !g.crossChain && !g.unpricedSwap && !g.bridgeFee) &&
      typeof before.balances[coin] === 'bigint' && before.balances[coin] >= 0n &&
      after.balances[coin] === before.balances[coin] + value)
    return value
  })
  // Conservative scope: one shortfall on exactly one coin, never excess.
  check(fee.amount0 - cash[0] + fee.amount1 - cash[1] === 1n)
  return { ...fee, amount0: cash[0], amount1: cash[1] }
}

// After physical balances reconcile, before bridge matching. A direct payment
// from a position to a second configured wallet never hit its owner's wallet.
// Only link a single unambiguous collect, never infer a transfer from a deficit.
export async function linkDirectCollects({ chain, wallets, ledger, receipts, pairOf, overrides = {}, evidence }) {
  const corrections = []
  const verify = collectHistory({ ...evidence, chain, receipts })
  const recipients = new Map(wallets.map((w) => [word(w.address), w]))
  const managers = new Set(Object.keys(chain.npms).map(word))
  const pricedPayment = (l) => payment(l) && (chain.tokens[l.address] || l.address === chain.nativeToken?.transferLog)
  const checked = new Map()
  // A projected receipt missing both Collect logs can look exactly like a
  // swap, even with an unrelated outgoing payment. Independently rule out
  // a collect in the paying pool for this transaction. Never infer a credit.
  async function excludeCollect(pool, receipt) {
    const block = '0x' + receipt.block.toString(16), key = pool + ':' + block
    if (!checked.has(key)) {
      const filter = { address: pool, topics: [TOPIC.PoolCollect], fromBlock: block, toBlock: block }
      try {
        const rows = await evidence.read((ms) => evidence.logRequest(filter, ms, false))
        check(Array.isArray(rows) && rows.length < 1000 && rows.every((l) => l.removed === false &&
          l.address.toLowerCase() === pool && Number(l.blockNumber) === receipt.block && l.topics[0] === TOPIC.PoolCollect &&
          /^0x[0-9a-f]{64}$/i.test(l.transactionHash)))
        checked.set(key, new Set(rows.map((l) => l.transactionHash.toLowerCase())))
      } catch { check(false) }
    }
    check(!checked.get(key).has(receipt.hash.toLowerCase()))
  }
  const pools = new Set(), positions = new Set()
  for (const moments of evidence?.snapshots?.values() ?? []) {
    for (const s of Object.values(moments)) for (const p of s.positions) {
      check(/^0x[a-f0-9]{40}$/i.test(p.pool))
      pools.add(word(p.pool))
      positions.add(p.npm + ':' + p.tokenId)
    }
  }
  // A position opened and closed between two snapshots can be absent
  // from both. Reuse the same pair lookup as valuation for those IDs.
  for (const w of wallets) for (const e of ledger[w.key]?.events ?? []) {
    if (e.chain !== chain.key) continue
    for (const x of e.lp) {
      const key = x.npm + ':' + x.tokenId
      if (positions.has(key)) continue
      let pair
      try { pair = await evidence.read(() => pairOf(chain.key, x.npm, x.tokenId, e.chainBlock)) }
      catch { check(false) }
      check(/^0x[a-f0-9]{40}$/i.test(pair?.pool))
      pools.add(word(pair.pool))
      positions.add(key)
    }
  }
  for (const [hash, receipt] of Object.entries(receipts)) {
    const { to: entry, from } = receipt
    const caller = wallets.find((w) => w.address === from)
    const event = (w) => ledger[w.key]?.events.find((x) => x.chain === chain.key && x.hash === hash)
    // A router's address and selector do not identify an NFT. Only a known
    // manager's own Collect can nominate it for the full proof below.
    const routed = !chain.npms[entry]
    const npm = routed ? receipt.logs.find((l) => l.topics[0] === TOPIC.Collect && chain.npms[l.address] &&
      recipients.has(l.data.slice(0, 66).toLowerCase()))?.address : entry
    if (!npm) {
      for (const l of receipt.logs) {
        if (l.topics[0] === TOPIC.PoolCollect && managers.has(l.topics[1]?.toLowerCase())) {
          // Any contract can imitate the topic. Require a known pool or a
          // real tracked-token payment from the emitting address.
          const target = l.data.slice(0, 66).toLowerCase(), emitter = word(l.address)
          if (recipients.has(target)) check(!pools.has(emitter) && !receipt.logs.some((t) => pricedPayment(t) &&
            t.topics[1].toLowerCase() === emitter && t.topics[2].toLowerCase() === target))
        }
        if (!pricedPayment(l)) continue
        const recipient = recipients.get(l.topics[2].toLowerCase()), payer = l.topics[1].toLowerCase()
        if (!recipient) continue
        // A pool paying a different configured wallet in this wallet's
        // transaction is ambiguous even if a router dropped both claim logs.
        check(!(caller && caller !== recipient && pools.has(payer)))
        if (receipt.selector === poolCollect && entry) check(payer !== word(entry))
        if (pools.has(payer) && (!entry || word(entry) !== payer)) await excludeCollect('0x' + payer.slice(-40), receipt)
      }
      continue
    }

    // Start from the receipt, not the owner's ledger. Loss of the manager
    // event (or a wrong token id) must not turn the payout into a deposit.
    const { logs, blockHash } = routed ? await fullRoute(receipt, evidence, caller) : receipt
    const events = (topic) => logs.filter((l) => l.topics[0] === topic)
    const claims = events(TOPIC.Collect), payouts = events(TOPIC.PoolCollect)
    const decreases = events(TOPIC.DecreaseLiquidity), burns = events(TOPIC.PoolBurn)
    if (receipt.status === 'success' && receipt.selector === collect) check(claims.length === 1 && payouts.length === 1)
    const transfers = events(TOPIC.Transfer)
    const targets = [...claims, ...payouts].map((l) => recipients.get(l.data.slice(0, 66).toLowerCase()))
    // A manager can pay a wallet even when both Collect logs are lost.
    // Include positive receipts regardless of selector (including multicall),
    // operator or local classification. An NFT transfer is not an ERC-20 leg.
    for (const t of transfers) if (payment(t)) targets.push(recipients.get(t.topics[2].toLowerCase()))
    const [claim] = claims, [p] = payouts
    const to = targets.find((w) => w && w !== caller) ?? targets.find(Boolean)
    if (!to) continue
    if (routed && claims.length === 2 && payouts.length === 2) {
      const e = event(to)
      check(caller === to && hash === receipt.hash && !overrides[hash] && e?.lp.length === 1 &&
        wallets.every(w => w === to || !event(w)))
      const tokenId = e.lp[0].tokenId
      let pair, exit
      try {
        pair = await evidence.read(() => pairOf(chain.key,npm,tokenId,receipt.block))
        exit = await proveExit(chain,receipt,logs,npm,pair,e,evidence)
      } catch { check(false) }
      await verify({receipt,npm,tokenId,owner:to.address,event:e,pair,route:{exit},routeBlock:blockHash})
      continue
    }
    check(claims.length === 1 && payouts.length === 1)

    const sent = caller && event(caller), paid = event(to), forced = overrides[hash]
    const ownsPosition = (x) => x && (x.lp.length || x.fees.length || x.owed.length)
    // A caller can also be an approved operator. Ordinary and delegated
    // self-collections need the same evidence, but no between-wallet entry.
    let owner = ownsPosition(paid) ? to : caller
    let route
    if (routed) {
      // An authorized operator may pay gas without owning either end.
      // Reject a second position or any movement outside this single claim.
      const involved = wallets.filter((w) => ownsPosition(event(w)))
      check(involved.length === 1, 'ATTRIBUTION')
      check(entry && entry !== p.address && receipt.selector !== poolCollect && receipt.value === '0', 'CALL_CONTEXT')
      owner = involved[0]
      const isolated = () => wallets.every(w => {
        if (w === owner || w === to) return true
        const other = event(w)
        return !other || (!other.legs.length && !other.nftMoves.length && !other.rewards.length && !other.bridge)
      })
      // A newly minted position moves through the router into the gauge.
      // The zero Collect on deposit has no recipient payment to reclassify.
      if (isolated() && caller === owner && owner === to && receipt.hash === hash &&
          !forced?.[owner.key] && paid?.lp.length === 1 && paid.lp[0].type === 'increase' &&
          logs.at(-2)?.topics[0] === TOPIC.Transfer && logs.at(-2).topics[1] === word(entry) &&
          logs.at(-2).topics[2] === word(owner.address) && claim?.data === word(owner.address) + '0'.repeat(128)) {
        const tokenId = paid.lp[0].tokenId
        let pair
        try { pair = await evidence.read(() => pairOf(chain.key, npm, tokenId, receipt.block)) }
        catch { check(false) }
        const mintStake = await proveMintStake({ chain, receipt, logs, blockHash, npm, owner: owner.address, event: paid, pair, evidence })
        if (mintStake) {
          await verify({ receipt, npm, tokenId, owner: owner.address, event: paid, pair, route: { mintStake }, routeBlock: blockHash })
          continue
        }
      }
      route = await routeEventProof({ chain, receipt, logs, blockHash, npm, owner: owner.address, recipient: to.address, evidence })
      check(route.gate === null, route.gate, route)
      check(isolated())
    }
    check(owner)
    const self = owner === to, e = event(owner)
    check(receipt.status === 'success' && receipt.hash === hash && !forced?.[owner.key] && !forced?.[to.key] &&
      paid && e && paid.block === e.block &&
      [e, paid].every((x) => x.chainBlock === receipt.block && !x.nftMoves.length && !x.rewards.length && !x.bridge))
    if (self) {
      check(!paid.redirect && (!sent || sent === paid || (!ownsPosition(sent) && !sent.nftMoves.length && !sent.legs.length)))
    } else check(e.redirect?.held && e.redirect.recipient === to.address && (e.own || routed) && !e.legs.length)
    check(claim.address === npm && claim.topics.length === 2 &&
      claim.data.length === 194 && claim.data.slice(0, 66).toLowerCase() === word(to.address) &&
      logs.every((l, i) => Number.isSafeInteger(l.logIndex) && l.logIndex >= 0 && l.logIndex === logs[0].logIndex + i))
    const tokenId = BigInt(claim.topics[1]).toString()
    const positions = [...e.lp, ...e.fees, ...e.owed]
    check(positions.length && positions.every((x) => x.npm === npm && x.tokenId === tokenId) && e.lp.every((x) => x.type === 'decrease'))

    let pair
    try { pair = await evidence.read(() => pairOf(chain.key, npm, tokenId, receipt.block)) }
    catch { check(false) }
    const { pool, tickLower, tickUpper, token0, token1 } = pair
    const sameRange = (l) => l.address === pool && l.topics.length === 4 && l.topics[1].toLowerCase() === word(npm) &&
      l.topics[2].toLowerCase() === word(tickLower) && l.topics[3].toLowerCase() === word(tickUpper)
    check(BigInt(pool) !== 0n && sameRange(p) && p.logIndex < claim.logIndex)
    let cash, cashBlock
    if (p.data.toLowerCase() !== claim.data.toLowerCase()) {
      check(receipt.hash === hash && !routed && self && caller === owner && wallets.every(w => w === owner || !event(w)))
      cash = directFeeCash(chain, receipt, e, pair, receipts, evidence)
      cashBlock = (await fullRoute(receipt, evidence, caller)).blockHash
    }

    // A zero burn only updates fee growth. Every actual withdrawal must
    // precede collection and agree with the manager, including the principal.
    check(burns.every((l) => sameRange(l) && l.logIndex < p.logIndex && l.data.length === 194))
    const removed = burns.filter((l) => l.data !== zeroBurn)
    if (routed) {
      // At most one zero burn to update fees, after any principal removal.
      const pokes = burns.filter((l) => l.data === zeroBurn)
      route.poke = pokes.length > 0
      check(pokes.length <= 1 && pokes.every((l) => decreases.every((d) => d.logIndex < l.logIndex) &&
        transfers.every((t) => l.logIndex < t.logIndex)))
    }
    check(removed.length === decreases.length && decreases.length === e.lp.length && decreases.length <= 1)
    for (const d of decreases) check(d.address === npm && d.topics.length === 2 && d.topics[1] === claim.topics[1] &&
      removed[0].logIndex < d.logIndex && removed[0].data.toLowerCase() === d.data.toLowerCase() && e.lp[0].liquidity > 0n)

    const amounts = [token0, token1].map((asset, i) => ({
      asset, amount: BigInt('0x' + p.data.slice(66 + 64 * i, 130 + 64 * i)),
    })).filter((x) => x.amount > 0n)
    check(token0 !== token1 && amounts.length && transfers.length === amounts.length && paid.legs.length === amounts.length)
    for (const { asset, amount } of amounts) {
      const t = transfers.find((l) => l.address === asset)
      check(chain.tokens[asset] && amount < 2n ** 128n && t && t.logIndex < p.logIndex &&
        decreases.every((l) => l.logIndex < t.logIndex) &&
        t.topics.length === 3 && t.topics[1].toLowerCase() === word(pool) && t.topics[2].toLowerCase() === word(to.address) &&
        t.data.toLowerCase() === word(amount) && paid.legs.some((g) => g.asset === asset && g.amount === amount &&
          g.cp === pool && !g.overridden && (g.cls === 'transfer' || g.cls === 'internal')))
    }
    await verify({ receipt, npm, tokenId, owner: owner.address, event: e, pair, route, routeBlock: routed ? blockHash : cashBlock, directCash: !!cash })
    if (self) {
      check(paid.legs.every((g) => g.cls === 'internal'))
      if (cash) corrections.push([e, cash])
      continue
    }
    // Only now book the two ends together. Reuse the recipient's actual leg.
    for (const g of paid.legs) {
      e.legs.push({ asset: g.asset, amount: -g.amount, cp: to.address, cls: 'between', viaCollect: true })
      Object.assign(g, { cp: owner.address, cls: 'between', review: false })
    }
    paid.review = false
  }
  // Do not alter manager events, the principal timeline or the scan.
  for (const [event, cash] of corrections) event.fees = [cash]
}
