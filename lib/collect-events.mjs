// Only the deployed managers and command libraries checked in docs/verification.md.
// An event signature, an arbitrary strategy label or a batch footer alone proves nothing.
import { decodeAbiParameters, encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { TOPIC } from './abi.mjs'
import { collectDiagnosticActive, consumeCollectDiagnostic } from './collect-diagnostic.mjs'

const aero = '0x4857db576ee0e45f10525ec59527bfd10beec60b'
const slipstream = '0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53'
const router = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const metadata = toEventSelector('MetadataUpdate(uint256)')
const batch = toEventSelector('BatchExecuted(address)')
const approval = toEventSelector('Approval(address,address,uint256)')
const approvalAll = toEventSelector('ApprovalForAll(address,address,bool)')
const execute = toFunctionSelector('execute(bytes,bytes[],uint256)')
const outer = parseAbiParameters('bytes, bytes[], uint256')
const collect = parseAbiParameters('address, (uint256,address,uint128,uint128)')
const remove = parseAbiParameters('address, (uint256,uint128,uint256,uint256,uint256), bool')
const settlement = new Set([TOPIC.PoolBurn, TOPIC.Transfer, TOPIC.PoolCollect])
const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0')
const field = (log, i) => BigInt('0x' + log.data.slice(2 + 64 * i, 66 + 64 * i))
const uint = (s) => /^0x[0-9a-f]{64}$/i.test(s)
const address = (s) => /^0x0{24}[0-9a-f]{40}$/i.test(s)

// Keep the original rejection codes. An event topic alone cannot identify a contract.
function unsupported(chain, l) {
  const [kind, a, b, id] = l.topics
  const n = l.topics.length
  if (chain.npms[l.address]) {
    if (kind === approval && n === 4 && address(a) && address(b) && uint(id) && l.data === '0x') return 'EVENT_APPROVAL'
    if (kind === approvalAll && n === 3 && address(a) && address(b) && /^0x0{63}[01]$/.test(l.data)) return 'EVENT_APPROVAL'
    if (n === 2 && uint(a) && ((l.address === aero && kind === TOPIC.IncreaseLiquidityV3 && /^0x[0-9a-f]{320}$/i.test(l.data)) ||
        (l.address === slipstream && kind === TOPIC.IncreaseLiquidity && /^0x[0-9a-f]{192}$/i.test(l.data)))) return 'EVENT_POSITION'
  }
  if (chain.tokens[l.address] && kind === approval && n === 3 && address(a) && address(b) && uint(l.data)) return 'EVENT_TOKEN'
  if (l.address === chain.weth && [TOPIC.WethDeposit, TOPIC.WethWithdrawal].includes(kind) &&
      n === 2 && address(a) && uint(l.data)) return 'EVENT_TOKEN'
  return 'EVENT_SET'
}

// The original gate is decided before any diagnostic work. Keep only a
// bounded label against the exact proof, never the receipt or exception text.
const details = new WeakMap()
export function routeDiagnostic(proof, gate) {
  return details.has(proof) && proof.gate === gate ? details.get(proof) : ''
}

const observations = toEventSelector('IncreaseObservationCardinalityNext(uint16,uint16)')
const swap = toEventSelector('Swap(address,address,int256,int256,uint160,uint128,int24)')
const fees = toEventSelector('CollectFees(address,uint128,uint128)')
const descriptor = toEventSelector('TokenDescriptorChanged(address)')
const batchMetadata = toEventSelector('BatchMetadataUpdate(uint256,uint256)')
const familiar = new Set([metadata, batch, approval, approvalAll, TOPIC.WethDeposit, TOPIC.WethWithdrawal,
  TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, observations, swap, fees, descriptor, batchMetadata])
// Fixed priority, independent of receipt order. Never publish a combination
// of financial families, multiplicities, identifiers or a raw event signature.
const financial = ['LIQUIDITY', 'POOL_SWAP', 'POOL_FEES', 'WRAP']
const mint = toEventSelector('Mint(address,address,int24,int24,uint128,uint256,uint256)')
const settled = toEventSelector('GaugeSettled(uint256,uint256)')
const mixedTopics = new Set([...familiar, mint, settled, TOPIC.GaugeDeposit])
const int24 = (v) => BigInt.asUintN(256, BigInt.asIntN(24, v)) === v

// Use only existing position observations on this chain. A PoolCollect
// topic by itself cannot establish the role of an untrusted emitter.
function observedPool(logs, npm, snapshots) {
  const claim = logs.find((l) => l.topics[0] === TOPIC.Collect && l.address === npm)
  const payout = logs.find((l) => l.topics[0] === TOPIC.PoolCollect)
  if (!uint(claim?.topics[1]) || payout?.topics.length !== 4 || payout.topics[1] !== word(npm)) return
  const id = BigInt(claim.topics[1]).toString()
  const tick = (v) => word(BigInt.asUintN(256, BigInt(v)))
  let pool
  for (const moments of snapshots?.values() ?? []) for (const s of Object.values(moments)) {
    for (const p of s.positions) {
      if (p.npm !== npm || p.tokenId !== id) continue
      if (p.pool !== payout.address || tick(p.tickLower) !== payout.topics[2] || tick(p.tickUpper) !== payout.topics[3]) return
      pool = p.pool
    }
  }
  return pool
}

// All names below are constants. A recognized ABI shape is not permission
// to settle, and an unknown shape can still have financial effects.
function familyOf(role, code, log, chain) {
  const { topics, data } = log
  if (typeof data !== 'string' || !Array.isArray(topics) || !topics.every((t) => typeof t === 'string')) return
  const [kind, a, b] = topics
  const n = topics.length
  if (code === 'EVENT_TOKEN') {
    if (kind === approval && Object.hasOwn(chain.tokens, log.address)) return 'TOKEN_APPROVAL'
    if (log.address === chain.weth && (kind === TOPIC.WethDeposit || kind === TOPIC.WethWithdrawal)) return 'WRAP'
  }
  if (role === 'MANAGER') {
    if (code === 'EVENT_POSITION' && field(log, 0) < 2n ** 128n &&
        (kind === TOPIC.IncreaseLiquidity || (int24(field(log, 3)) && int24(field(log, 4))))) return 'LIQUIDITY'
    if (code === 'EVENT_APPROVAL') return 'MANAGER_APPROVAL'
    if (kind === metadata && n === 1 && uint(data)) return 'METADATA'
    if ((kind === descriptor && n === 2 && address(a) && data === '0x') ||
        (kind === batchMetadata && n === 1 && data === word(0) + 'f'.repeat(64))) return 'DESCRIPTOR'
  }
  if (role === 'POOL') {
    if (kind === observations && n === 1 && /^0x(?:0{60}[a-f0-9]{4}){2}$/i.test(data) &&
        field(log, 0) < field(log, 1)) return 'OBSERVATION'
    if (kind === swap && n === 3 && address(a) && address(b) && /^0x[a-f0-9]{320}$/i.test(data) &&
        field(log, 2) < 2n ** 160n && field(log, 3) < 2n ** 128n && int24(field(log, 4))) return 'POOL_SWAP'
    if (kind === fees && n === 2 && address(a) && /^0x(?:0{32}[a-f0-9]{32}){2}$/i.test(data)) return 'POOL_FEES'
  }
}

// Limited shape hints for the previously unrecognized part of a mixed
// rejection. Never used for accounting. A CL pool's Mint does not carry an
// NFT ID, and an arbitrary Deposit topic does not identify a gauge.
function mixedContext(unknowns, chain, npm, logs, pool, snapshots, onPartial) {
  const fallback = unknowns.every((l) => mixedTopics.has(l.topics[0])) ? 'ROLE_OR_ABI' : 'UNKNOWN'
  if (!pool || npm !== aero || ![8453, 1, 10, 5042].includes(chain.id) ||
      !logs.every((l, i) => Number.isSafeInteger(l.logIndex) && l.logIndex >= 0 && l.logIndex === logs[0].logIndex + i)) return fallback
  const match = (l, emitter, data, ...topics) => l?.address === emitter && l.data === data &&
    l.topics.length === topics.length && topics.every((v, i) => l.topics[i] === v)
  const c = logs.findIndex((l) => l.address === npm && l.topics[0] === TOPIC.Collect)
  const claim = logs[c], id = claim?.topics[1], payout = logs[c - 2]
  if (!uint(id) || id === word(0) || claim.topics.length !== 2 || !/^0x0{24}[0-9a-f]{40}(?:0{32}[0-9a-f]{32}){2}$/i.test(claim.data) ||
      !match(logs[c - 1], npm, id, metadata) || payout?.topics[0] !== TOPIC.PoolCollect ||
      payout.address !== pool || claim.data !== payout.data) return fallback

  // The V3 manager mints pool liquidity before either creating the NFT
  // or updating its metadata. Bind both amounts, liquidity and both ticks.
  const [,, lower, upper] = payout.topics
  const increases = logs.filter((l) => l.address === npm && l.topics[0] === TOPIC.IncreaseLiquidityV3)
  const [inc] = increases, i = logs.indexOf(inc), marker = logs[i - 1]
  const created = marker?.topics[2]
  const newNft = address(created) && created !== word(0) && match(marker, npm, '0x', TOPIC.Transfer, word(0), created, id)
  const added = increases.length === 1 && i >= 2 && i < c - 2 && inc.topics.length === 2 && inc.topics[1] === id &&
    /^0x0{32}[0-9a-f]{288}$/i.test(inc.data) && field(inc, 0) > 0n && int24(field(inc, 3)) && int24(field(inc, 4)) &&
    inc.data.slice(194) === lower.slice(2) + upper.slice(2) && (newNft || match(marker, npm, id, metadata)) &&
    match(logs[i - 2], pool, word(npm) + inc.data.slice(2, 194), mint, word(npm), lower, upper)

  // CLGauge.depositFor collects to the beneficiary, then takes the NFT.
  // Only an existing post-collect staked observation can bind the
  // emitter. Gauge settlement can occur during pool.stake, before Deposit.
  const deposits = unknowns.filter((l) => l.topics[0] === TOPIC.GaugeDeposit)
  const [deposit] = deposits, d = logs.indexOf(deposit), gauge = deposit?.address
  const caller = deposit?.topics[1], beneficiary = claim.data.slice(0, 66)
  let staked = false
  if (deposits.length === 1 && d > c + 2 && address(caller) && caller !== word(0) && beneficiary !== word(0) &&
      /^0x[0-9a-f]{40}$/i.test(gauge) && BigInt(gauge) !== 0n && /^0x0{32}[0-9a-f]{32}$/i.test(deposit.data) &&
      match(deposit, gauge, deposit.data, TOPIC.GaugeDeposit, caller, beneficiary, id) &&
      match(logs[c + 1], npm, '0x', approval, caller, word(0), id) &&
      match(logs[c + 2], npm, '0x', TOPIC.Transfer, caller, word(gauge), id)) {
    for (const s of Object.values(snapshots.get('0x' + beneficiary.slice(26)) ?? {})) {
      if (!Number.isSafeInteger(s.block) || !(BigInt(s.block) >= claim.blockNumber)) continue
      if (s.positions.some((p) => p.npm === npm && p.tokenId === BigInt(id).toString() && p.pool === pool &&
          p.staked === true && p.gauge === gauge && word(p.liquidity) === deposit.data)) staked = true
    }
  }
  if (!added && !staked) return fallback
  const reward = logs[c + 3]
  const accrual = staked && d === c + 4 && /^0x[0-9a-f]{128}$/i.test(reward.data) &&
    match(reward, gauge, reward.data, settled) && field(reward, 0) >= field(reward, 1) && field(reward, 1) > 0n
  const matched = new Set([added && logs[i - 2], staked && deposit, accrual && reward].filter(Boolean))
  let context
  if (unknowns.length !== matched.size || !unknowns.every((l) => matched.has(l))) context = 'CL_PARTIAL'
  else if (added && staked) {
    const moves = logs.filter((l) => l.address === npm && l.topics[0] === TOPIC.Transfer)
    context = moves.length === 2 && newNft && created === caller && inc.data.slice(0, 66) === deposit.data ? 'CL_PAIR' : 'CL_PARTIAL'
  } else context = added ? 'POOL_MINT' : 'GAUGE_DEPOSIT'
  if (context === 'CL_PARTIAL') onPartial?.({ added, newNft, staked, inc, i, claim, payout, c, id, deposits, d, caller, beneficiary, gauge, pool, snapshots })
  return context
}

function summarize(rejected, chain, npm, logs, snapshots, onPartial) {
  const pool = observedPool(logs, npm, snapshots)
  const roles = new Set(), families = new Set(), unknowns = []
  for (const [l, code] of rejected) {
    const role = typeof l.address !== 'string' ? 'OTHER' : Object.hasOwn(chain.npms, l.address) ? 'MANAGER' :
      pool && l.address === pool ? 'POOL' : l.address === router && chain.strategy[router] ? 'ROUTER' : 'OTHER'
    roles.add(role)
    const family = familyOf(role, code, l, chain)
    if (family) families.add(family)
    else unknowns.push(l)
  }
  const unknown = unknowns.length > 0, mismatch = unknowns.some((l) => familiar.has(l.topics[0]))
  const primary = financial.find((f) => families.has(f)), funds = Boolean(primary)
  const role = roles.size === 1 ? [...roles][0] : 'MIXED'
  const family = families.size === 0 ? 'NONE' : families.size === 1 ? [...families][0] : 'MIXED'
  // All unknowns are one bucket. Do not disclose their count or signatures.
  const multiple = families.size + Number(unknown) > 1
  const constraint = !unknown ? (multiple ? 'MIXED_KNOWN' : 'SINGLE_KNOWN') :
    multiple ? 'MIXED_UNKNOWN' : mismatch ? 'ROLE_OR_ABI' : 'UNKNOWN_ONLY'
  const detail = family === 'MIXED' && funds && unknown
    ? ` primary=${primary} context=${mixedContext(unknowns, chain, npm, logs, pool, snapshots, primary === 'LIQUIDITY' ? onPartial : undefined)}` : ''
  return ` role=${role} family=${family} multiple=${multiple} unknown=${unknown} funds=${funds} constraint=${constraint}` + detail
}

function rejectedProof(gate, rejected, chain, npm, logs, evidence, route) {
  const proof = Object.freeze({ gate })
  try {
    let diagnostic = ''
    const onPartial = gate === 'EVENT_SET' && route && collectDiagnosticActive ? (frame) => {
      const result = consumeCollectDiagnostic({ ...frame, ...route, chain, npm, logs })
      diagnostic = result === 'INSUFFICIENT' ? ' collect=INSUFFICIENT' : ' ' + result
    } : undefined
    details.set(proof, rejected.length ? summarize(rejected, chain, npm, logs, evidence?.snapshots, onPartial) + diagnostic :
      ' role=OTHER family=NONE multiple=false unknown=true funds=false constraint=MANAGER_DEPLOYMENT')
  } catch {
    // Diagnostic failures must not replace the original accounting exception.
    details.set(proof, ' role=OTHER family=NONE multiple=false unknown=true funds=false constraint=UNAVAILABLE')
  }
  return proof
}

function canonical(abi, data) {
  const values = decodeAbiParameters(abi, data)
  if (encodeAbiParameters(abi, values) !== data) throw Error()
  return values
}

// Commands 0x27 or 0x26 followed by 0x27, no optional flag, in-flight NFT,
// custody, sweep, nested frame or implicit position. No closure funds arise
// from a direct collect to a wallet. Check both the plan and the receipt.
function plan(input, ts, factory, claim, decrease, recipient) {
  if (!Number.isSafeInteger(ts) || ts <= 0) return false
  const [commands, inputs, deadline] = canonical(outer, '0x' + input.slice(10))
  if (deadline < ts || commands !== (decrease ? '0x2627' : '0x27') || inputs.length !== (decrease ? 2 : 1)) return false
  const [poolFactory, [id, target, max0, max1]] = canonical(collect, inputs.at(-1))
  if (id === 0n || word(id) !== claim.topics[1] || poolFactory.toLowerCase() !== factory ||
      target.toLowerCase() !== recipient || recipient === router || BigInt(recipient) === 0n ||
      max0 < field(claim, 1) || max1 < field(claim, 2)) return false
  const limits = [max0, max1]
  if (!decrease) return { limits, all: false }
  const [source, [position, liquidity, min0, min1, until], all] = canonical(remove, inputs[0])
  // The all flag overrides the requested liquidity. Independent history
  // must then show an empty position at this exact collect, not at day end.
  if (source.toLowerCase() !== factory || position !== id || until < ts || (!all && liquidity !== field(decrease, 0)) ||
      min0 > field(decrease, 1) || min1 > field(decrease, 2)) return false
  return { limits, all }
}

// Called only after fullRoute has matched the scan against the complete receipt.
// No filtering or reordering: all payment, history and balance proofs still apply.
export async function routeEventProof({ chain, receipt, logs, blockHash, npm, owner, recipient, evidence }) {
  const extra = new Set(), rejected = [], markers = [], batches = [], actions = []
  for (const [i, l] of logs.entries()) {
    const kind = l.topics[0]
    if (kind === metadata && l.address === npm) markers.push(i)
    else if (kind === batch && l.address === router && chain.strategy[router]) batches.push(i)
    else if (kind === TOPIC.DecreaseLiquidity || kind === TOPIC.Collect) actions.push(i)
    else if (!settlement.has(kind)) {
      const code = unsupported(chain, l)
      extra.add(code)
      rejected.push([l, code])
    }
  }
  if (extra.size) return rejectedProof(extra.size === 1 ? [...extra][0] : 'EVENT_SET', rejected, chain, npm, logs, evidence,
    { receipt, blockHash, owner, recipient })
  if (!chain.npms[npm] || !(npm === aero && [8453, 1, 10, 5042].includes(chain.id) ||
      npm === slipstream && chain.id === 8453)) return rejectedProof('EVENT_SET', rejected, chain, npm, logs, evidence)

  // The verified manager always emits ERC-4906 immediately before BOTH
  // operations. Require a bijection, including the preceding pool event.
  const claim = logs[actions.at(-1)], decrease = actions.length === 2 ? logs[actions[0]] : null
  if (actions.length > 2 || claim?.topics[0] !== TOPIC.Collect || claim.topics[1] === word(0) ||
      (decrease && decrease.topics[0] !== TOPIC.DecreaseLiquidity) ||
      markers.length !== actions.length || !actions.every((i, j) => {
        const action = logs[i], marker = logs[i - 1], pool = logs[i - 2]
        return markers[j] === i - 1 && marker.topics.length === 1 && uint(marker.data) &&
          marker.data === claim.topics[1] && action.address === npm && action.topics[1] === marker.data &&
          pool?.topics[0] === (action === claim ? TOPIC.PoolCollect : TOPIC.PoolBurn)
      })) return { gate: 'EVENT_METADATA' }

  if (receipt.to !== router && !batches.length) return { gate: null }
  const end = logs.at(-1)
  if (receipt.to !== router || batches.length !== 1 || batches[0] !== logs.length - 1 ||
      logs.at(-2) !== claim || end.topics.length !== 2 || end.data !== '0x' ||
      end.topics[1] !== word(receipt.from) || owner !== receipt.from || receipt.selector !== execute ||
      ![8453, 10].includes(chain.id)) return { gate: 'EVENT_BATCH' }

  // The scan stores only the selector. Re-read the exact transaction using
  // the same shared read budget. Do not persist calldata or expose RPC text.
  let input
  try {
    const tx = await evidence.read(() => evidence.client.getTransaction({ hash: receipt.hash }))
    if (tx.hash !== receipt.hash || tx.blockNumber !== BigInt(receipt.block) || tx.blockHash?.toLowerCase() !== blockHash ||
        tx.transactionIndex !== receipt.index || tx.from.toLowerCase() !== receipt.from || tx.to.toLowerCase() !== router ||
        tx.value !== 0n || (tx.chainId != null && tx.chainId !== chain.id) ||
        tx.input.slice(0, 10) !== receipt.selector) return { gate: 'BATCH_INPUT' }
    // The two canonical layouts are 13 and 22 ABI words after the selector.
    if (tx.input.length !== 10 + 64 * (decrease ? 22 : 13)) return { gate: 'BATCH_PLAN' }
    input = tx.input.toLowerCase()
  } catch { return { gate: 'BATCH_INPUT' } }
  try {
    const terms = plan(input, receipt.ts, chain.npms[npm].factory, claim, decrease, recipient)
    if (terms) return { gate: null, terms }
  } catch { /* includes malformed or noncanonical ABI */ }
  return { gate: 'BATCH_PLAN' }
}
