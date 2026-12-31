// Only the deployed managers and command libraries checked in docs/verification.md.
// An event signature, an arbitrary strategy label or a batch footer alone proves nothing.
import { decodeAbiParameters, encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { TOPIC } from './abi.mjs'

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

// Rejection labels only. Do not identify pools or gauges by a self-reported
// topic, and do not report a recognized family if other unknown logs remain.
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
  const extra = new Set(), markers = [], batches = [], actions = []
  for (const [i, l] of logs.entries()) {
    const kind = l.topics[0]
    if (kind === metadata && l.address === npm) markers.push(i)
    else if (kind === batch && l.address === router && chain.strategy[router]) batches.push(i)
    else if (kind === TOPIC.DecreaseLiquidity || kind === TOPIC.Collect) actions.push(i)
    else if (!settlement.has(kind)) extra.add(unsupported(chain, l))
  }
  if (extra.size) return { gate: extra.size === 1 ? [...extra][0] : 'EVENT_SET' }
  if (!chain.npms[npm] || !(npm === aero && [8453, 1, 10, 5042].includes(chain.id) ||
      npm === slipstream && chain.id === 8453)) return { gate: 'EVENT_SET' }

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
