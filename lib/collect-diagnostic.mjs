// Public diagnostics for the existing routed-collect refusal. Every value
// returned here is a fixed label. None of these observations can settle an event.
import { decodeAbiParameters, encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { TOPIC } from './abi.mjs'
import { EXTRA_WALLETS } from './config.mjs'

const R = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const V = '0x382409fad8503fbcdbb27a4211551fa03e884078'
const cap = toEventSelector('GaugeCapSettled(address,uint128,uint128,uint128,uint256)')
const settle = toEventSelector('GaugeSettled(uint256,uint256)')
const tape = toEventSelector('ObservationRecorded(address,uint8,uint8,uint32)')
const approve = toEventSelector('Approval(address,address,uint256)')
const batch = toEventSelector('BatchExecuted(address)')
const swap = toEventSelector('Swap(address,address,int256,int256,uint160,uint128,int24)')
const poolFees = toEventSelector('CollectFees(address,uint128,uint128)')
const exec = toFunctionSelector('execute(bytes,bytes[],uint256)')
const word = (n) => '0x' + BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0')
const data = (...ns) => '0x' + ns.map((n) => word(n).slice(2)).join('')
const field = (l, k) => BigInt('0x' + l.data.slice(2 + 64 * k, 66 + 64 * k))
const match = (l, addr, body, ...topics) => l?.address === addr && l.data === body &&
  topics.length === l.topics.length && topics.every((v, i) => v === l.topics[i])
const decode = (types, raw) => {
  const abi = parseAbiParameters(types)
  const decoded = decodeAbiParameters(abi, raw)
  if (encodeAbiParameters(abi, decoded) !== raw) throw Error()
  return decoded
}

// Bound to the sole update step of a normal hourly job. A value containing
// a run ID stays inert for every other run even if the variable is left set.
export function collectDiagnosticEnabled(env, hasExtras) {
  const mode = env.AERO_COLLECT_DIAGNOSTIC
  const normal = env.GITHUB_EVENT_NAME === 'schedule' ||
    (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_ACTOR === 'github-actions[bot]')
  if (!normal || env.GITHUB_ACTIONS !== 'true' || env.FULL !== 'true' || env.GITHUB_JOB !== 'refresh' ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_REPOSITORY?.toLowerCase() !== '0xoneshot/aero-lp-dashboard' ||
      env.GITHUB_RUN_ATTEMPT !== '1' || env.AERO_FRESH === '1' || hasExtras) return false
  if (!/^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID ?? '')) return false
  return mode === 'scheduled' || mode === env.GITHUB_RUN_ID
}

const enabled = collectDiagnosticEnabled(process.env, EXTRA_WALLETS.length > 0)
export const collectDiagnosticActive = enabled
const routerEntry = (chain, to, selector) =>
  [8453, 10].includes(chain.id) && to === R && selector === exec && Boolean(chain.strategy[R])

// The existing scan receives calldata before persisting only its selector.
// Keep at most one bounded, decoded candidate. A second candidate makes the
// scan evidence ambiguous, so drop it. No transaction is fetched for this.
let candidate, ambiguous = false, consumed = false
export function noteCollectInput(chain, requestedHash, tx, receipt) {
  if (!enabled || ambiguous) return
  try {
    const to = tx.to?.toLowerCase()
    if (!routerEntry(chain, to, tx.input?.slice(0, 10)) || tx.value !== 0n ||
        receipt.status !== 'success' || receipt.logs.length > 128) return
    const claim = receipt.logs.find((l) => l.topics[0] === TOPIC.Collect && chain.npms[l.address.toLowerCase()])
    if (!claim || !receipt.logs.some((l) => l.address.toLowerCase() === claim.address.toLowerCase() &&
        l.topics[0] === TOPIC.IncreaseLiquidityV3 && l.topics[1] === claim.topics[1])) return
    if (candidate) {
      candidate = undefined
      ambiguous = true
      return
    }
    const blockHash = receipt.blockHash?.toLowerCase()
    if (tx.hash !== requestedHash || receipt.transactionHash !== requestedHash ||
        !/^0x[0-9a-f]{64}$/.test(blockHash ?? '') || tx.blockHash?.toLowerCase() !== blockHash ||
        tx.blockNumber !== receipt.blockNumber || tx.transactionIndex !== receipt.transactionIndex ||
        tx.from.toLowerCase() !== receipt.from.toLowerCase() || to !== receipt.to.toLowerCase() ||
        (tx.chainId != null && tx.chainId !== chain.id) || tx.input.length > 4096) return
    let batchPlan
    try {
      const [commands, args, until] = decode('bytes,bytes[],uint256', '0x' + tx.input.slice(10))
      if (commands !== '0x2429' && commands !== '0x2529') batchPlan = { kind: 'OTHER_BATCH' }
      else {
        if (args.length !== 2) throw Error()
        const [gauge, position] = decode('address,bytes', args[1])
        // The reference words are compared with chain observations at refusal.
        batchPlan = { kind: commands, until, gauge: gauge.toLowerCase(), position, terms: args[0] }
      }
    } catch { batchPlan = { kind: 'MISMATCH' } }
    candidate = {
      hash: requestedHash, chainId: chain.id, blockHash, block: tx.blockNumber,
      index: tx.transactionIndex, from: tx.from.toLowerCase(), batchPlan,
    }
  } catch {
    candidate = undefined
    ambiguous = true
  }
}

function plan(frame, p, input) {
  const { chain, receipt: r, blockHash, gauge, npm, newNft, id, inc, claim, logs } = frame
  if (!routerEntry(chain, r.to, r.selector)) return 'OTHER'
  if (!input || !p || !inc || !gauge || input.hash !== r.hash || input.chainId !== chain.id) return 'NO_INPUT'
  if (input.blockHash !== blockHash || input.block !== claim.blockNumber || input.index !== r.index ||
      input.from !== r.from || !match(logs.at(-1), R, '0x', batch, word(r.from))) return 'MISMATCH'
  const { kind, until, gauge: target, position, terms } = input.batchPlan
  if (kind === 'OTHER_BATCH' || kind === 'MISMATCH') return kind
  if (newNft !== (kind === '0x2429') || until < r.ts || target !== gauge ||
      position !== (newNft ? word(0) : id)) return 'MISMATCH'
  const head = newNft ? [p.token0, p.token1, p.tickSpacing, p.tickLower, p.tickUpper] : [id]
  const amount0 = field(inc, 1), amount1 = field(inc, 2)
  const tail = newNft ? [R, 0] : []
  if (terms !== data(chain.npms[npm].factory, ...head, 0, amount0, 0, amount1, amount0 > 0n, amount1 > 0n, 0, 0, ...tail, until)) return 'OTHER_TERMS'
  return 'SIMPLE'
}

function custody(x) {
  const { deposits, staked, c, d, logs, caller, beneficiary, npm, id, gauge, newNft, inc, i, owner, recipient, receipt } = x
  if (!deposits.length) return 'ABSENT'
  const [dep] = deposits
  const nft = (l, a, b) => match(l, npm, '0x', TOPIC.Transfer, word(a), word(b), id)
  const allow = (l, a, b) => match(l, npm, '0x', approve, word(a), word(b), id)
  const moves = logs.filter((l) => l.topics[0] === TOPIC.Transfer && l.topics.length === 4)
  const approvals = logs.filter((l) => l.address === npm && l.topics[0] === approve)
  // linkDirectCollects also considers other recipients of concurrent transfers.
  // Do not confuse a competing recipient with a missing NFT or a stale snapshot.
  if (word(receipt.from) !== beneficiary || owner !== receipt.from || recipient !== owner) return 'TARGET_CONFLICT'
  if (deposits.length !== 1 || d <= c + 2 || caller !== word(R) ||
      !match(dep, gauge, dep.data, TOPIC.GaugeDeposit, caller, beneficiary, id) ||
      !allow(logs[c + 1], R, 0) || !nft(logs[c + 2], R, gauge) || moves.length !== 2 ||
      !nft(moves[0], newNft ? 0 : owner, R) || approvals.length !== (newNft ? 2 : 3) ||
      !allow(approvals.at(-2), R, gauge) || logs.indexOf(approvals.at(-2)) <= i || logs.indexOf(approvals.at(-2)) >= c - 2 ||
      (newNft ? (moves[0] !== logs[i - 1] || dep.data !== inc.data.slice(0, 66)) :
        (!allow(approvals[0], owner, 0) || logs.indexOf(approvals[0]) <= i ||
         logs[logs.indexOf(moves[0]) - 1] !== approvals[0] || logs.indexOf(approvals[1]) <= logs.indexOf(moves[0])))) return 'CONFLICT'
  return staked ? 'OBSERVED' : 'SNAPSHOT_GAP'
}

function transfers({ chain, added, logs, inc, i, c, npm, receipt, pool, claim, payout, beneficiary }, p) {
  if (logs.some((l) => [TOPIC.WethDeposit, TOPIC.WethWithdrawal, TOPIC.DecreaseLiquidity, TOPIC.EmissionsClaimed,
    TOPIC.DeferredEmissionsClaimed, swap, poolFees].includes(l.topics[0]))) return 'OTHER_FUNDS'
  if (!added || !p || p.token0 === p.token1 || ![p.token0, p.token1].every((a) => Object.hasOwn(chain.tokens, a))) return 'UNBOUND'
  if (!receipt.eth?.[receipt.from] || Object.entries(receipt.eth).some(([a, v]) => v.legs.length ||
      BigInt(v.delta) !== (a === receipt.from ? -BigInt(receipt.gasCost) : 0n))) return 'CONFLICT'
  const burns = logs.filter((l) => l.topics[0] === TOPIC.PoolBurn)
  if (burns.length !== 1 || !match(burns[0], pool, data(0, 0, 0), TOPIC.PoolBurn, word(npm), ...payout.topics.slice(2)) ||
      logs.indexOf(burns[0]) <= i || logs.indexOf(burns[0]) >= c - 2) return 'CONFLICT'
  // Compare every transfer, never only the net. No extra token or hidden side payment.
  const actual = logs.filter((l) => l.topics[0] === TOPIC.Transfer && !(l.address === npm && l.topics.length === 4))
  const coins = [p.token0, p.token1]
  for (const [from, to, source, low, high] of [
    [receipt.from, R, inc, -1, i - 2], [R, pool, inc, -1, i - 2], [pool, beneficiary, claim, logs.indexOf(burns[0]), c - 2],
  ]) for (const [k, coin] of coins.entries()) {
    const amount = field(source, k + 1)
    if (amount === 0n) continue
    const l = actual.shift()
    if (!match(l, coin, word(amount), TOPIC.Transfer, word(from), word(to)) ||
        logs.indexOf(l) <= low || logs.indexOf(l) >= high) return 'CONFLICT'
  }
  return actual.length ? 'CONFLICT' : 'PAIRED'
}

// Classify all leftovers, including unexpected events of a recognized family.
// ObservationRecorded has a mutable target, so a matching shape never authenticates it.
function side({ chain, logs, i, c, d, added, staked, gauge, npm, receipt, inc, deposits, claim, payout }, p) {
  const known = new Set([claim, payout, logs[c - 1], ...deposits])
  if (added) for (const l of [logs[i - 2], logs[i - 1], inc]) known.add(l)
  const rest = logs.filter((l) => !known.has(l) && ![TOPIC.Transfer, TOPIC.PoolBurn].includes(l.topics[0]) &&
    !(l.address === npm && l.topics[0] === approve) &&
    !(p && [p.token0, p.token1].includes(l.address) && l.topics[0] === approve && l.topics.length === 3 &&
      l.topics[1] === word(R) && l.topics[2] === word(npm) && /^0x[0-9a-f]{64}$/.test(l.data)) &&
    !(l === logs.at(-1) && match(l, R, '0x', batch, word(receipt.from))))
  if (!rest.length) return 'NONE'
  if (rest.some((l) => ![cap, settle, tape].includes(l.topics[0]))) return 'UNMAPPED'
  if (!staked || ![8453, 10].includes(chain.id) || d !== c + 3 + rest.length ||
      !rest.every((l, k) => logs[c + 3 + k] === l)) return 'CONFLICT'
  let j = 0
  const a = rest[j]
  if (a.topics[0] === cap) {
    if (!match(a, V, a.data, cap, word(gauge)) || !/^0x(?:0{32}[a-f0-9]{32}){3}[a-f0-9]{64}$/.test(a.data)) return 'CONFLICT'
    j++
  }
  const b = rest[j]
  if (b?.topics[0] === settle) {
    if (!match(b, gauge, b.data, settle) || !/^0x[a-f0-9]{128}$/.test(b.data) ||
        !field(b, 1) || field(b, 1) > field(b, 0)) return 'CONFLICT'
    j++
  }
  if (a.topics[0] === cap && field(a, 0) && (b?.topics[0] !== settle || field(b, 1) < field(a, 0))) return 'CONFLICT'
  if (j < rest.length) {
    const records = rest.slice(j)
    if (records.length > 2 || !records.every((l) => match(l, l.address, l.data, tape, word(gauge)) &&
        /^0x0{63}[01]0{62}[a-f0-9]{2}0{56}[a-f0-9]{8}$/.test(l.data) && field(l, 2) === BigInt(receipt.ts))) return 'CONFLICT'
    return a.topics[0] === cap ? 'VOTER_TAPE_UNBOUND' : 'TAPE_UNBOUND'
  }
  return a.topics[0] === cap ? 'VOTER' : 'GAUGE'
}

const choices = {
  add: ['NEW', 'EXISTING', 'UNBOUND'],
  stake: ['ABSENT', 'TARGET_CONFLICT', 'CONFLICT', 'OBSERVED', 'SNAPSHOT_GAP'],
  plan: ['NO_INPUT', 'SIMPLE', 'MISMATCH', 'OTHER', 'OTHER_BATCH', 'OTHER_TERMS'],
  flow: ['PAIRED', 'CONFLICT', 'OTHER_FUNDS', 'UNBOUND'],
  extra: ['NONE', 'UNMAPPED', 'TAPE_UNBOUND', 'VOTER_TAPE_UNBOUND', 'VOTER', 'GAUGE', 'CONFLICT'],
}
export function formatCollectDiagnostic(row) {
  try {
    return Object.keys(choices).map((field) => {
      const key = choices[field].indexOf(row[field])
      if (key < 0) throw Error()
      return field + '=' + choices[field][key]
    }).join(' ')
  } catch { return 'INSUFFICIENT' }
}

export function consumeCollectDiagnostic(x) {
  if (consumed) return 'INSUFFICIENT'
  consumed = true
  const input = candidate
  candidate = undefined
  // Carry only the final fixed label beyond the lifetime of this call.
  ambiguous = true
  try {
    const { snapshots, beneficiary, claim, pool, id, npm, logs, newNft, added } = x
    if (logs.length > 128 || logs.some((l) => l.data.length > 4098)) return 'INSUFFICIENT'
    const moments = Object.values(snapshots.get('0x' + beneficiary.slice(26)) ?? {})
    if (moments.length > 256 || moments.some((s) => s.positions.length > 256)) return 'INSUFFICIENT'
    const tokenId = BigInt(id).toString()
    const p = moments.filter((s) => BigInt(s.block) >= claim.blockNumber)
      .flatMap((s) => s.positions).find((s) => s.npm === npm && s.tokenId === tokenId && s.pool === pool)
    if (!p) return 'INSUFFICIENT'
    return formatCollectDiagnostic({ add: added ? newNft ? 'NEW' : 'EXISTING' : 'UNBOUND',
      stake: custody(x), plan: plan(x, p, input), flow: transfers(x, p), extra: side(x, p) })
  } catch { return 'INSUFFICIENT' }
}
