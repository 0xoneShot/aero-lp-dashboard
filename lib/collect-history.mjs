// A wallet scan cannot see every operation by an approved NFT operator.
// Independently query the manager by token ID, then compare both directions
// with the scanned receipts. Never insert a missing event into the ledger.
import { encodeFunctionData } from 'viem'
import { TOPIC, npmAbi, gaugeAbi, factoryAbi, clPoolAbi } from './abi.mjs'
import { ReconciliationError, reconcileClaimable } from './reconcile.mjs'
import { amountsForLiquidity } from './univ3.mjs'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'

const zero = '0x' + '0'.repeat(40)
const changes = [TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, TOPIC.DecreaseLiquidity, TOPIC.Collect]
const word = (data, i) => BigInt('0x' + data.slice(2 + 64 * i, 66 + 64 * i))
const addr = (topic) => '0x' + topic.slice(26)
const reject = () => { throw new ReconciliationError('Transfer reconciliation failed: unverified position history', 'HISTORY') }
const check = (ok) => { if (!ok) reject() }

// Shared by every chain during one update. Bound logical reads and wall time
// even if the gateway refuses a range. Nothing survives into a later pass.
export function collectReadBudget() {
  let left = 256, deadline
  return async (fn) => {
    deadline ??= performance.now() + 45_000
    const ms = deadline - performance.now()
    check(left-- > 0 && ms > 0)
    let timer
    try {
      return await Promise.race([fn(Math.min(ms, 6000)), new Promise((_, fail) => { timer = setTimeout(fail, ms) })])
    } finally { clearTimeout(timer) }
  }
}

const order = (a, b) => a.block - b.block || a.index - b.index || a.logIndex - b.logIndex
const integer = (n) => Number.isSafeInteger(n) && n >= 0
function entry(block, index, hash, logIndex, topics, data) {
  check(integer(block) && integer(index) && integer(logIndex) && /^0x[0-9a-f]{64}$/.test(hash))
  check(topics.every((s) => /^0x[0-9a-f]{64}$/i.test(s)))
  const kind = topics[0]
  if (kind === TOPIC.Transfer) {
    check(topics.length === 4 && topics.slice(1, 3).every((s) => /^0x0{24}/.test(s)) && data === '0x')
  } else {
    check(changes.includes(kind) && topics.length === 2 && /^0x[0-9a-f]+$/i.test(data) &&
      data.length === (kind === TOPIC.IncreaseLiquidityV3 ? 322 : 194))
  }
  return { block, index, hash, logIndex, topics: topics.map((s) => s.toLowerCase()), data: data.toLowerCase() }
}

// Only combine the token-ID slot of one manager's filters. Each ID
// still needs both complete indexes and its own receipt and debt replay.
export async function history({ chain, receipts, through, logRequest, read, prefix }, npm, ids, blockHashes) {
  const expected = new Map([...ids].map(id => [id, []]))
  const found = new Map([...ids].map(id => [id, []]))
  for (const [hash, tx] of Object.entries(receipts)) {
    for (const l of tx.logs) {
      if (l.address !== npm) continue
      const [kind] = l.topics
      if (kind !== TOPIC.Transfer && !changes.includes(kind)) continue
      const id = l.topics[kind === TOPIC.Transfer ? 3 : 1]?.toLowerCase()
      if (!ids.has(id)) continue
      check(tx.hash === hash && tx.status === 'success')
      expected.get(id).push(entry(tx.block, tx.index, hash, l.logIndex, l.topics, l.data))
    }
  }
  const starts = new Map()
  for (const [id, logs] of expected) {
    logs.sort(order)
    const mint = logs[0]
    check(mint && mint.topics[0] === TOPIC.Transfer && addr(mint.topics[1]) === zero &&
      mint.block > chain.scanFromBlock && integer(through) && through >= mint.block)
    starts.set(id, mint.block)
  }
  // Never advance the cursor on a failed request. Keep a working gateway
  // and window for this group only. A large range refusal should not cost
  // 50 small reads if the gateway accepts an intermediate window.
  let width = 50_000, fallback = false
  async function query(topics, from, end) {
    let attempt = 0
    for (;;) {
      const to = Math.min(from + width - 1, end, prefix?.boundary(npm, topics, from) ?? end)
      const filter = { address: npm, topics, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }
      let logs
      try {
        logs = await (prefix?.reader(filter) ?? read)(async ms => {
          if (attempt) {
            const delay = 300 * attempt
            check(ms > delay)
            const until = performance.now() + ms
            await wait(delay)
            ms = Math.floor(until - performance.now())
            check(ms > 0)
          }
          return logRequest(filter, ms, fallback)
        })
      } catch (err) {
        if (!err || err instanceof ReconciliationError) reject()
        fallback = !fallback
        const span = to - from + 1
        // Shrink a rejected initial request. Try both endpoints for
        // intermediate windows and allow one last retry on the smallest.
        const tries = span <= 1000 ? 3 : width === 50_000 ? 1 : 2
        if (++attempt < tries) continue
        if (span <= 1000) reject()
        width = span > 10_000 ? 10_000 : 1000
        attempt = 0
        continue
      }
      // Never retry a returned result to obtain a different history.
      accept(logs, topics, from, to)
      return prefix ? prefix.commit(filter, logs) : to + 1
    }
  }
  function accept(logs, topics, from, to) {
    check(Array.isArray(logs) && logs.length < 1000)
    for (const l of logs) {
      check(l.address.toLowerCase() === npm && l.removed === false &&
        [l.blockNumber, l.transactionIndex, l.logIndex].every((v) => /^0x[0-9a-f]+$/i.test(v)))
      const block = Number(l.blockNumber)
      check(validBlockHash(l.blockHash) && (!blockHashes.has(block) || blockHashes.get(block) === l.blockHash))
      blockHashes.set(block, l.blockHash)
      const transfer = topics[0] === TOPIC.Transfer
      const id = l.topics[transfer ? 3 : 1].toLowerCase()
      check(block >= from && block <= to && ids.has(id) && starts.get(id) <= from &&
        (transfer ? l.topics[0] === TOPIC.Transfer : changes.includes(l.topics[0])))
      found.get(id).push(entry(block, Number(l.transactionIndex), l.transactionHash, Number(l.logIndex), l.topics, l.data))
    }
  }
  // Split before each new mint. Even a shortened retry covers exactly
  // the same IDs, and neither index ever queries pre-mint blocks.
  const boundaries = [...new Set(starts.values())].sort((a, b) => a - b)
  for (let b = boundaries.shift(); b <= through;) {
    const end = Math.min(b + 49_999, boundaries.length ? boundaries[0] - 1 : through)
    const active = [...ids].filter(id => starts.get(id) <= b)
    const slot = active.length === 1 ? active[0] : active
    for (const topics of [[TOPIC.Transfer, null, null, slot], [changes, slot]]) {
      let from = b
      while (from <= end) from = await query(topics, from, end)
    }
    b = end + 1
    if (b === boundaries[0]) boundaries.shift()
  }
  for (const [id, logs] of found) {
    logs.sort(order)
    check(isDeepStrictEqual(logs, expected.get(id)))
  }
  return found
}

// Replay in chain order, not receipt discovery order. Bucket principal in the
// two original tokens. tokensOwed can also contain fees, so it is an upper bound.
function replay(logs, owedAt) {
  const states = [], payments = new Map()
  let holder = zero, liquidity = 0n, principal = [0n, 0n]
  let prev, before, fees
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i], [kind, from, to] = l.topics
    if (prev?.block === l.block) {
      check(l.logIndex > prev.logIndex && (l.index === prev.index) === (l.hash === prev.hash))
    }
    if (prev?.hash !== l.hash) { before = [...principal]; fees = [0n, 0n] }
    if (kind === TOPIC.Transfer) {
      check(addr(from) === holder && (i === 0 || holder !== zero))
      holder = addr(to)
      if (holder === zero) check(i > 0 && i === logs.length - 1 && liquidity === 0n && principal.every((x) => !x))
    } else if (kind === TOPIC.Collect) {
      for (let k = 0; k < 2; k++) {
        const amount = word(l.data, k + 1)
        const returned = principal[k] < amount ? principal[k] : amount
        principal[k] -= returned
        fees[k] += amount - returned
      }
      payments.set(l.hash, { holder, fees, liquidity, delta: principal.map((x, k) => x - before[k]) })
    } else {
      const remove = kind === TOPIC.DecreaseLiquidity
      const amount = word(l.data, 0)
      check(amount > 0n && amount < 2n ** 128n)
      liquidity += remove ? -amount : amount
      check(liquidity >= 0n && liquidity < 2n ** 128n)
      if (remove) principal = principal.map((x, k) => x + word(l.data, k + 1))
    }
    if (logs[i + 1]?.hash !== l.hash) {
      const row = owedAt[states.length]
      check(row?.block === l.block && row.owed0 === principal[0] && row.owed1 === principal[1])
      states.push({ block: l.block, holder, liquidity, principal: [...principal] })
    }
    prev = l
  }
  check(states.length === owedAt.length)
  return { states, payments }
}

// Collect pays min(cap, debt). Carry the prior block's booked debt forward
// as a lower bound: fees can add to it, withdrawals add principal, only
// collects can reduce it. A later collect can hide an earlier remainder.
function verifyLimits(logs, receipt, limits, before, after) {
  const block = logs.filter((l) => l.block === receipt.block)
  for (const k of [0, 1]) {
    let debt = before[10 + k]
    for (const l of block) {
      if (l.topics[0] === TOPIC.DecreaseLiquidity) debt += word(l.data, 1 + k)
      if (l.topics[0] !== TOPIC.Collect) continue
      const paid = word(l.data, 1 + k)
      debt = debt > paid ? debt - paid : 0n
      if (l.hash === receipt.hash && (debt > 0n || (l === block.at(-1) && after[10 + k] > 0n))) check(paid === limits[k])
    }
    check(after[10 + k] >= debt)
  }
}

// Bind the actual valuation to the same position, pool and block. A matching
// liquidity number alone cannot verify the token amounts or the range.
function verifyAmounts(x, pair, spacing, state) {
  check(x.token0 === pair.token0 && x.token1 === pair.token1 && x.pool === pair.pool &&
    x.tickLower === pair.tickLower && x.tickUpper === pair.tickUpper && x.tickSpacing === spacing &&
    x.liquidity === state.liquidity && typeof x.sqrtP === 'bigint' && x.sqrtP > 0n)
  const expected = amountsForLiquidity(x.sqrtP, x.tickLower, x.tickUpper, x.liquidity)
  check(x.amount0 === expected.amount0 && x.amount1 === expected.amount1 && x.inRange === expected.inRange)
  reconcileClaimable(x, state.principal)
}

async function verifyValuation({ chain, client, through, read, positionDebt, closingCall: call }, x, address, pair, last, pos) {
  const blockNumber = BigInt(through), id = BigInt(x.tokenId)
  check(isDeepStrictEqual(positionDebt.get(x), [pos[10], pos[11]]))
  verifyAmounts(x, pair, Number(pos[4]), last)
  const pool = await call(chain.npms[x.npm].factory, factoryAbi, 'getPool', [pos[2], pos[3], pos[4]])
  check(pool.toLowerCase() === x.pool)
  const [sqrtP, tick] = await call(x.pool, clPoolAbi, 'slot0')
  check(sqrtP === x.sqrtP && Number(tick) === x.tick)
  if (x.staked) {
    // A staked NFT has no collect simulation. Gauge income cannot replace
    // outstanding principal, which verifyAmounts already requires to be zero.
    const earned = await call(x.gauge, gaugeAbi, 'earned', [address, [id]])
    const deferred = await call(x.gauge, gaugeAbi, 'deferredEmissions', [address])
    check(x.pending === (earned > deferred ? earned - deferred : 0n))
  } else {
    reconcileClaimable(x, last.principal, [pos[10], pos[11]])
    check(x.pending === 0n)
    if (!x.liquidity && !pos[10] && !pos[11]) check(!x.fees0 && !x.fees1)
    else {
      const max = 2n ** 128n - 1n
      const { result } = await read(() => client.simulateContract({
        address: x.npm, abi: npmAbi, functionName: 'collect', account: address, blockNumber,
        args: [{ tokenId: id, recipient: address, amount0Max: max, amount1Max: max }],
      }))
      check(result[0] === x.fees0 && result[1] === x.fees1)
    }
  }
}

// A later stake puts the NFT in a contract, not in its beneficiary's account.
// Match the final transfer to the gauge deposit and its live staking record.
async function verifyClosing(options, proof, npm, tokenId, pos) {
  const { chain, receipts, through, client, read, snapshots, positionDebt } = options
  const { logs, states, pair, spacing } = proof
  const last = states.at(-1)
  const { holder } = last
  let beneficiary = holder
  if (holder !== zero && !snapshots.has(holder)) {
    const blockNumber = BigInt(through)
    const code = await read(() => client.getCode({ address: holder, blockNumber }))
    const gauge = code?.length === 92 && code.startsWith('0x363d3d373d3d3d363d73') && chain.gaugeImpls['0x' + code.slice(22, 62)]
    const move = logs.findLast((l) => l.topics[0] === TOPIC.Transfer)
    const deposits = receipts[move.hash].logs.filter((l) => l.address === holder &&
      l.topics[0] === TOPIC.GaugeDeposit && l.topics[3]?.toLowerCase() === move.topics[3])
    check(deposits.length === (gauge ? 1 : 0))
    if (gauge) {
      const [deposit] = deposits
      check(deposit.logIndex > move.logIndex && /^0x0{24}[a-f0-9]{40}$/i.test(deposit.topics[2]))
      beneficiary = addr(deposit.topics[2].toLowerCase())
      check(beneficiary !== holder && beneficiary !== zero && await read(() => client.readContract({
        address: holder, abi: gaugeAbi, functionName: 'stakedContains', args: [beneficiary, BigInt(tokenId)], blockNumber,
      })) === true)
    }
  }
  for (const [address, moments] of snapshots) {
    // Older daily valuations use their own block's replay state. Do not
    // project today's debt, holder or liquidity backwards onto cached days.
    for (const [block, day] of Object.entries(moments)) {
      if (Number(block) === through) continue
      check(day.block === Number(block) && day.block < through)
      const state = states.findLast((s) => s.block <= day.block)
      const held = day.positions.filter((p) => p.npm === npm && p.tokenId === tokenId)
      if (state?.holder === address) check(held.length === 1 && !held[0].staked)
      if (!held.length) continue
      const [x] = held
      check(held.length === 1 && state && state.holder !== zero &&
        (state.holder === address || (x.staked && x.gauge === state.holder && !snapshots.has(state.holder))))
      verifyAmounts(x, pair, spacing, state)
      if (!x.staked && positionDebt.has(x)) reconcileClaimable(x, state.principal, positionDebt.get(x))
    }
    const snapshot = moments[through]
    check(snapshot.block === through)
    const held = snapshot.positions.filter((p) => p.npm === npm && p.tokenId === tokenId)
    if (address !== beneficiary) check(!held.length)
    else {
      check(held.length === 1 && (holder === beneficiary ? held[0].staked === false && held[0].gauge === null :
        held[0].staked === true && held[0].gauge === holder))
      await verifyValuation(options, held[0], address, pair, last, pos)
    }
  }
}

export function collectHistory(options) {
  const { through, client, owedAt, read } = options
  const verified = new Map(), observations = new Map()
  // Local to one chain, scan and cutoff. Never share state reads with
  // valuation or let a second manager or pass inherit a previous proof.
  const indexed = new Map(), blockHashes = new Map()
  // The independent closing checks often query the same factory and pool.
  // Only reuse successful calls on this client at this one pinned height.
  // Simulations, transaction-time observations and the original snapshot
  // remain separate sources.
  const closing = new Map()
  async function closingCall(address, abi, functionName, args = []) {
    const key = address + ':' + encodeFunctionData({ abi, functionName, args })
    if (!closing.has(key)) {
      const result = await read(() => client.readContract({ address, abi, functionName, args, blockNumber: BigInt(through) }))
      closing.set(key, result)
    }
    return closing.get(key)
  }
  const recipients = new Set([...options.snapshots?.keys() ?? []].map(a => '0x' + a.slice(2).padStart(64, '0')))
  async function index(npm, id) {
    if (!indexed.has(npm)) indexed.set(npm, new Map())
    const rows = indexed.get(npm)
    if (!rows.has(id)) {
      const ids = new Set([id])
      outer: for (const tx of Object.values(options.receipts)) {
        for (const l of tx.logs) {
          if (l.address !== npm || l.topics[0] !== TOPIC.Collect || !recipients.has(l.data.slice(0, 66).toLowerCase())) continue
          const other = l.topics[1]?.toLowerCase()
          if (/^0x[0-9a-f]{64}$/.test(other) && !rows.has(other)) ids.add(other)
          if (ids.size === 8) break outer
        }
      }
      const batch = await history(options, npm, ids, blockHashes)
      for (const [token, logs] of batch) rows.set(token, logs)
    }
    return rows.get(id)
  }
  return async ({ receipt, npm = receipt.to, tokenId, owner, event, pair, route, routeBlock, directCash }) => {
    try {
      const { block, hash } = receipt
      const key = npm + ':' + tokenId
      if (!verified.has(key)) {
        const id = '0x' + BigInt(tokenId).toString(16).padStart(64, '0')
        const logs = await index(npm, id)
        verified.set(key, { logs, blockHashes, ...replay(logs, owedAt.get(key)), pair })
      }
      const proof = verified.get(key)
      const { logs, states, payments } = proof
      check(isDeepStrictEqual(pair, proof.pair))
      const payment = payments.get(hash)
      const mint = route?.mintStake, exit = route?.exit
      if (mint) {
        // Only the exact creation and deposit can touch this ID in its
        // first block. During the zero collect the router still holds it.
        const first = logs.filter(l => l.block === block)
        check(logs[0].block === block && first.length === 4 && first.every(l => l.hash === hash) &&
          first[0].topics[0] === TOPIC.Transfer && addr(first[0].topics[1]) === zero && addr(first[0].topics[2]) === mint.router &&
          first[1].topics[0] === TOPIC.IncreaseLiquidityV3 && first[2].topics[0] === TOPIC.Collect &&
          first[3].topics[0] === TOPIC.Transfer && addr(first[3].topics[1]) === mint.router && addr(first[3].topics[2]) === mint.gauge &&
          payment?.holder === mint.router && payment.liquidity === event.lp[0].liquidity && states[0].holder === mint.gauge)
      } else if (exit) { verifyExit(proof, receipt, exit, payment) } else {
        // An ordinary settlement cannot prove transaction-time ownership across a transfer.
        check(!logs.some(l => l.block === block && l.topics[0] === TOPIC.Transfer))
        check(payment?.holder === owner)
      }
      for (const [rows, amounts] of [[event.fees, payment.fees], [event.owed, payment.delta]]) {
        const items = rows.filter((x) => x.npm === npm && x.tokenId === tokenId)
        check(items.length <= 1 && (items[0]?.amount0 ?? 0n) === amounts[0] && (items[0]?.amount1 ?? 0n) === amounts[1])
      }
      const last = states.at(-1)
      // ownerOf no longer exists after a burn. Only an independently matched
      // final Transfer to zero with no liquidity or principal can end coverage.
      // Check the state just before the burn, never infer it from an RPC error.
      const end = last.holder === zero ? last.block - 1 : through
      check(exit ? end === block - 1 : end >= block)
      for (const at of new Set(exit ? [end] : mint ? [block, end] : [block - 1, block, end])) {
        const state = states.findLast((s) => s.block <= at)
        check(state && (at > block || state.holder === (mint?.gauge ?? exit?.gauge ?? owner)))
        const index = key + ':' + at
        if (observations.has(index)) continue
        const call = (functionName) => read(() => client.readContract({
          address: npm, abi: npmAbi, functionName, args: [BigInt(tokenId)], blockNumber: BigInt(at),
        }))
        const actual = await call('ownerOf')
        check(actual.toLowerCase() === state.holder)
        const p = await call('positions')
        proof.spacing ??= Number(p[4])
        check(p[2].toLowerCase() === pair.token0 && p[3].toLowerCase() === pair.token1 &&
          Number.isSafeInteger(proof.spacing) && proof.spacing > 0 && Number(p[4]) === proof.spacing &&
          Number(p[5]) === pair.tickLower && Number(p[6]) === pair.tickUpper && p[7] === state.liquidity &&
          [0, 1].every((k) => typeof p[10 + k] === 'bigint' && p[10 + k] >= state.principal[k] && p[10 + k] < 2n ** 128n))
        observations.set(index, p)
      }
      // For a router the transaction target cannot vouch for the pool.
      // Bind the complete receipt to the independent index and resolve the
      // factory at settlement even when the NFT no longer exists at closing.
      if (directCash || routeBlock !== undefined) {
        check(validBlockHash(routeBlock) && proof.blockHashes.get(block) === routeBlock)
        const p = observations.get(key + ':' + (exit ? end : block))
        if (mint) {
          check(Number(p[4]) === mint.spacing && p[10] === 0n && p[11] === 0n)
          // If still in its first stake at an earlier close, this wallet
          // must actually have valued that NFT, even if later withdrawn.
          const next = logs.find(l => l.block > block && l.topics[0] === TOPIC.Transfer)
          for (const day of Object.values(options.snapshots.get(owner))) {
            if (day.block < block || (next && day.block >= next.block)) continue
            check(day.positions.some(x => x.npm === npm && x.tokenId === tokenId && x.staked && x.gauge === mint.gauge))
          }
        }
        if (route?.poke || exit) check(exit ? p[10] === 0n && p[11] === 0n : payment.liquidity > 0n)
        if (route?.terms) {
          const { all, limits } = route.terms
          if (all) check(payment.liquidity === 0n)
          verifyLimits(logs, receipt, limits, observations.get(key + ':' + (block - 1)), p)
        }
        if (directCash) {
          const sameBlock = logs.filter(l => l.block === block)
          const prior = states.findLast(s => s.block < block)
          const before = observations.get(key + ':' + (block - 1))
          check(!route && sameBlock.length === 1 && sameBlock[0].hash === hash &&
            sameBlock[0].topics[0] === TOPIC.Collect && prior?.holder === owner && prior.liquidity > 0n &&
            prior.principal.every(x => x === 0n) && payment.delta.every(x => x === 0n) &&
            before[10] <= payment.fees[0] && before[11] <= payment.fees[1] &&
            p[10] === 0n && p[11] === 0n)
        }
        const pool = await read(() => client.readContract({
          address: options.chain.npms[npm].factory, abi: factoryAbi, functionName: 'getPool',
          args: [p[2], p[3], p[4]], blockNumber: BigInt(block),
        }))
        check(pool.toLowerCase() === pair.pool)
      }
      // Endpoint reads must also agree with the position actually valued.
      if (!proof.checked) {
        await verifyClosing({ ...options, closingCall }, proof, npm, tokenId, observations.get(key + ':' + through))
        proof.checked = true
      }
    } catch { reject() } // Never propagate provider errors or receipt details.
  }
}

// Burned NFTs have no end-of-block ownerOf. Require the complete manager
// index and pre-block custody in addition to the gauge's staking records.
function verifyExit({logs,states}, receipt, exit, payment) {
  const block = logs.filter(l => l.block === receipt.block)
  const before = states.at(-2), last = states.at(-1)
  const sequence = [TOPIC.Collect, TOPIC.Transfer, TOPIC.DecreaseLiquidity, TOPIC.Collect, TOPIC.Transfer]
  if (!(block.length === sequence.length && block.every((l,i) => l.hash === receipt.hash && l.topics[0] === sequence[i]) &&
    before?.block < receipt.block && before.holder === exit.gauge && before.liquidity === exit.liquidity &&
    before.principal.every(n => n === 0n) && last.block === receipt.block && last.holder === zero &&
    payment?.holder === exit.router && payment.liquidity === 0n &&
    [...payment.fees,...payment.delta].every(n => n === 0n))) reject()
}

export function validBlockHash(hash) {
  return typeof hash === 'string' && /^0x[0-9a-f]{64}$/.test(hash) && hash !== '0x' + '0'.repeat(64)
}
