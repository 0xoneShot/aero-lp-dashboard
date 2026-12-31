import { TOPIC } from './abi.mjs'
import { ReconciliationError } from './reconcile.mjs'
import { collectHistory } from './collect-history.mjs'

const word = (x) => '0x' + BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')
const check = (ok) => { if (!ok) throw new ReconciliationError('Transfer reconciliation failed: unverified direct collect') }

// After physical balances reconcile, before bridge matching. A direct payment
// from a position to a second configured wallet never hit its owner's wallet.
// Only link a single unambiguous collect, never infer a transfer from a deficit.
export async function linkDirectCollects({ chain, wallets, ledger, receipts, pairOf, overrides = {}, evidence }) {
  const verify = collectHistory({ ...evidence, chain, receipts })
  const recipients = new Map(wallets.map((w) => [word(w.address), w]))
  for (const [hash, receipt] of Object.entries(receipts)) {
    const { logs, to: npm, from } = receipt
    if (!chain.npms[npm]) continue
    const caller = wallets.find((w) => w.address === from)

    // Start from the receipt, not the owner's ledger. Loss of the manager
    // event (or a wrong token id) must not turn the payout into a deposit.
    const events = (topic) => logs.filter((l) => l.topics[0] === topic)
    const claims = events(TOPIC.Collect), payouts = events(TOPIC.PoolCollect)
    const decreases = events(TOPIC.DecreaseLiquidity), burns = events(TOPIC.PoolBurn)
    if (!(claims.length || payouts.length || (caller && (decreases.length || burns.length)))) continue
    const transfers = events(TOPIC.Transfer)
    const targets = [...claims, ...payouts].map((l) => recipients.get(l.data.slice(0, 66).toLowerCase()))
    for (const t of transfers) if (t.topics.length === 3) targets.push(recipients.get(t.topics[2].toLowerCase()))
    const [claim] = claims, [p] = payouts
    const to = targets.find((w) => w && w !== caller) ?? targets.find(Boolean)
    if (!to) continue

    const event = (w) => ledger[w.key].events.find((x) => x.chain === chain.key && x.hash === hash)
    const sent = caller && event(caller), paid = event(to), forced = overrides[hash]
    const ownsPosition = (x) => x && (x.lp.length || x.fees.length || x.owed.length)
    // A caller can also be an approved operator. Ordinary and delegated
    // self-collections need the same evidence, but no between-wallet entry.
    const self = ownsPosition(paid)
    check(caller || self)
    const owner = self ? to : caller
    const e = self ? paid : sent
    check(receipt.status === 'success' && receipt.hash === hash && !forced?.[owner.key] && !forced?.[to.key] &&
      paid && e && paid.block === e.block &&
      [e, paid].every((x) => x.chainBlock === receipt.block && !x.nftMoves.length && !x.rewards.length && !x.bridge))
    if (self) {
      check(!paid.redirect && (!sent || sent === paid || (!ownsPosition(sent) && !sent.nftMoves.length && !sent.legs.length)))
    } else check(e.redirect?.held && e.redirect.recipient === to.address && e.own && !e.legs.length)
    check(claims.length === 1 && payouts.length === 1 && claim.address === npm && claim.topics.length === 2 &&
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
    check(BigInt(pool) !== 0n && sameRange(p) && p.data.toLowerCase() === claim.data.toLowerCase() && p.logIndex < claim.logIndex)

    // A zero burn only updates fee growth. Every actual withdrawal must
    // precede collection and agree with the manager, including the principal.
    check(burns.every((l) => sameRange(l) && l.logIndex < p.logIndex && l.data.length === 194))
    const removed = burns.filter((l) => l.data !== '0x' + '0'.repeat(192))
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
    await verify({ receipt, tokenId, owner: owner.address, event: e, pair })
    if (self) {
      check(paid.legs.every((g) => g.cls === 'internal'))
      continue
    }
    // Only now book the two ends together. Reuse the recipient's actual leg.
    for (const g of paid.legs) {
      e.legs.push({ asset: g.asset, amount: -g.amount, cp: to.address, cls: 'between', viaCollect: true })
      Object.assign(g, { cp: owner.address, cls: 'between', review: false })
    }
    paid.review = false
  }
}
