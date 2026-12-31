// A wallet scan cannot see every operation by an approved NFT operator.
// Independently query the manager by token ID, then compare both directions
// with the scanned receipts. Never insert a missing event into the ledger.
import { TOPIC, npmAbi, gaugeAbi } from './abi.mjs'
import { ReconciliationError } from './reconcile.mjs'
import { isDeepStrictEqual } from 'node:util'

const zero = '0x' + '0'.repeat(40)
const changes = [TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, TOPIC.DecreaseLiquidity, TOPIC.Collect]
const word = (data, i) => BigInt('0x' + data.slice(2 + 64 * i, 66 + 64 * i))
const addr = (topic) => '0x' + topic.slice(26)
const reject = () => { throw new ReconciliationError('Transfer reconciliation failed: unverified position history') }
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

async function history({ chain, receipts, through, logRequest, read }, npm, id) {
  const expected = []
  for (const [hash, tx] of Object.entries(receipts)) {
    for (const l of tx.logs) {
      if (l.address !== npm) continue
      const [kind] = l.topics
      if (kind === TOPIC.Transfer ? l.topics[3]?.toLowerCase() !== id : !changes.includes(kind) || l.topics[1]?.toLowerCase() !== id) continue
      check(tx.hash === hash && tx.status === 'success')
      expected.push(entry(tx.block, tx.index, hash, l.logIndex, l.topics, l.data))
    }
  }
  expected.sort(order)
  const mint = expected[0]
  check(mint && mint.topics[0] === TOPIC.Transfer && addr(mint.topics[1]) === zero &&
    mint.block > chain.scanFromBlock && integer(through) && through >= mint.block)
  const found = [], blockHashes = new Map()
  // Restrict both filters to one manager and one token. Larger address-filtered
  // requests may be refused. Fall back to the scanner's 1,000-block windows.
  async function query(topics, from, to, fallback = false) {
    const filter = { address: npm, topics, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }
    let logs
    try {
      logs = await read((ms) => logRequest(filter, ms, fallback))
    } catch (err) {
      if (err instanceof ReconciliationError || fallback) reject()
      for (let b = from; b <= to; b += 1000) await query(topics, b, Math.min(b + 999, to), true)
      return
    }
    check(Array.isArray(logs) && logs.length < 1000)
    for (const l of logs) {
      check(l.address.toLowerCase() === npm && l.removed === false &&
        [l.blockNumber, l.transactionIndex, l.logIndex].every((v) => /^0x[0-9a-f]+$/i.test(v)))
      const block = Number(l.blockNumber)
      check(/^0x[0-9a-f]{64}$/.test(l.blockHash) && (!blockHashes.has(block) || blockHashes.get(block) === l.blockHash))
      blockHashes.set(block, l.blockHash)
      check(block >= from && block <= to && (topics[0] === TOPIC.Transfer
        ? l.topics[0] === TOPIC.Transfer && l.topics[3].toLowerCase() === id
        : changes.includes(l.topics[0]) && l.topics[1].toLowerCase() === id))
      found.push(entry(block, Number(l.transactionIndex), l.transactionHash, Number(l.logIndex), l.topics, l.data))
    }
  }
  for (let b = mint.block; b <= through; b += 50_000) {
    const end = Math.min(b + 49_999, through)
    await query([TOPIC.Transfer, null, null, id], b, end)
    await query([changes, id], b, end)
  }
  found.sort(order)
  check(isDeepStrictEqual(found, expected))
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
      payments.set(l.hash, { holder, fees, delta: principal.map((x, k) => x - before[k]) })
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

// A later stake puts the NFT in a contract, not in its beneficiary's account.
// Match the final transfer to the gauge deposit and its live staking record.
async function verifyClosing({ chain, receipts, through, client, read, closing }, logs, last, npm, tokenId) {
  const { holder } = last
  let beneficiary = holder
  if (holder !== zero && !closing.has(holder)) {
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
  for (const [address, snapshot] of closing) {
    const held = snapshot.positions.filter((p) => p.npm === npm && p.tokenId === tokenId)
    if (address !== beneficiary) check(!held.length)
    else check(held.length === 1 && held[0].liquidity === last.liquidity &&
      (holder === beneficiary ? !held[0].staked : held[0].staked && held[0].gauge === holder))
  }
}

export function collectHistory(options) {
  const { through, client, owedAt, read } = options
  const verified = new Map(), observations = new Set()
  return async ({ receipt, tokenId, owner, event, pair }) => {
    try {
      const { block, hash, to: npm } = receipt
      const key = npm + ':' + tokenId
      if (!verified.has(key)) {
        const id = '0x' + BigInt(tokenId).toString(16).padStart(64, '0')
        const logs = await history(options, npm, id)
        verified.set(key, { logs, ...replay(logs, owedAt.get(key)) })
      }
      const { logs, states, payments } = verified.get(key)
      // A transfer in the settlement block cannot be valued at transaction
      // precision from end-of-block position reads.
      check(!logs.some((l) => l.block === block && l.topics[0] === TOPIC.Transfer))
      const payment = payments.get(hash)
      check(payment?.holder === owner)
      for (const [rows, amounts] of [[event.fees, payment.fees], [event.owed, payment.delta]]) {
        const items = rows.filter((x) => x.npm === npm && x.tokenId === tokenId)
        check(items.length <= 1 && (items[0]?.amount0 ?? 0n) === amounts[0] && (items[0]?.amount1 ?? 0n) === amounts[1])
      }
      const last = states.at(-1)
      // ownerOf no longer exists after a burn. Only an independently matched
      // final Transfer to zero with no liquidity or principal can end coverage.
      // Check the state just before the burn, never infer it from an RPC error.
      const end = last.holder === zero ? last.block - 1 : through
      check(end >= block)
      for (const at of new Set([block - 1, block, end])) {
        const state = states.findLast((s) => s.block <= at)
        check(state && (at > block || state.holder === owner))
        const index = key + ':' + at
        if (observations.has(index)) continue
        const call = (functionName) => read(() => client.readContract({
          address: npm, abi: npmAbi, functionName, args: [BigInt(tokenId)], blockNumber: BigInt(at),
        }))
        const actual = await call('ownerOf')
        check(actual.toLowerCase() === state.holder)
        const p = await call('positions')
        check(p[2].toLowerCase() === pair.token0 && p[3].toLowerCase() === pair.token1 &&
          Number(p[5]) === pair.tickLower && Number(p[6]) === pair.tickUpper && p[7] === state.liquidity &&
          [0, 1].every((k) => typeof p[10 + k] === 'bigint' && p[10 + k] >= state.principal[k]))
        observations.add(index)
      }
      // Endpoint reads must also agree with the position actually valued.
      if (!observations.has(key)) {
        await verifyClosing(options, logs, last, npm, tokenId)
        observations.add(key)
      }
    } catch { reject() } // Never propagate provider errors or receipt details.
  }
}
