import { CODES } from './event-diagnosis.mjs'

// Only fixed codes leave the sandbox. Numbers here are source lines of the pinned revision.
const gates = new Map([
  [17, ['unverified position valuation', 'VALUATION_COVERAGE']],
  [29, ['incomplete scan', 'SCAN_COVERAGE']],
  [36, ['incomplete balance snapshot', 'SNAPSHOT_COVERAGE']],
  [52, ['inconsistent receipt', 'RECEIPT_MATCH']],
  [57, ['unexpected asset', 'UNEXPECTED_ASSET']],
  [67, ['inconsistent native transfer', 'NATIVE_RECEIPT']],
  [70, ['native balance mismatch', 'NATIVE_BALANCE']],
  [73, ['wallet balance does not match recorded movements', 'TOKEN_BALANCE']],
  [75, ['missing closing checkpoint', 'CLOSING_CHECKPOINT']],
  [89, ['payment missing from capital', 'CAPITAL_MISSING']],
  [92, ['unexpected capital movement', 'CAPITAL_EXTRA']],
  [101, ['ambiguous payment alongside swap', 'SWAP_UNPRICED_AMBIGUITY']],
  [105, ['unclassified payment', 'UNCLASSIFIED']],
  [107, ['invalid reward', 'REWARD_TYPE']],
  [116, ['reward does not match claim', 'REWARD_MATCH']],
  [133, ['unverified direct collect', 'COLLECT_RESIDUAL']],
  [134, ['unexplained one-sided internal movement', 'EVENT']],
  [145, ['ambiguous payment alongside swap', 'SWAP_SPLIT_AMBIGUITY']],
])
const collects = new Map([
  [24, 'POOL_IDENTITY'], [35, 'ROUTED_MANAGER_COLLECT'], [40, 'ROUTED_POOL_COLLECT'],
  [48, 'POOL_PAYOUT_OTHER_RECIPIENT'], [49, 'POOL_CALL_MANAGER_PAYOUT'],
  [59, 'COLLECT_RECEIPT_COUNT'], [69, 'COLLECT_PAIR_COUNT'], [77, 'COLLECT_CALLER'],
  [80, 'COLLECT_ELIGIBILITY'], [84, 'COLLECT_MIXED_CALLER'], [85, 'COLLECT_REDIRECT'],
  [86, 'COLLECT_CLAIM'], [91, 'COLLECT_POSITION_SET'], [95, 'COLLECT_PAIR_READ'],
  [99, 'COLLECT_POOL_MATCH'], [103, 'COLLECT_BURN'], [105, 'COLLECT_DECREASE_COUNT'],
  [106, 'COLLECT_PRINCIPAL'], [112, 'COLLECT_PAYMENT_COUNT'], [115, 'COLLECT_PAYMENT_MATCH'],
  [123, 'SELF_COLLECT_CLASS'],
])
const history = [
  'HISTORY_BUDGET','HISTORY_RECEIPT','HISTORY_LOG_READ','HISTORY_LOG_MATCH',
  'HISTORY_OWNERSHIP','HISTORY_PRINCIPAL','HISTORY_VALUATION','HISTORY_CLOSING',
  'HISTORY_OWNER_READ','HISTORY_POSITION','HISTORY_SETTLEMENT','HISTORY_UNRESOLVED',
]
export function historyCode(line) {
  if (line === 23) return history[0]
  if (line >= 33 && line <= 63) return history[1]
  if (line >= 64 && line <= 92) return history[2]
  if (line === 93) return history[3]
  if (line >= 99 && line <= 118) return history[4]
  if (line >= 119 && line <= 136) return history[5]
  if (line >= 142 && line <= 178) return history[6]
  if (line >= 183 && line <= 230) return history[7]
  if ([251,253,266,273].includes(line)) return history[8]
  if ([248,276].includes(line)) return history[9]
  if (line === 256) return history[10]
  return history[11]
}

export function classify(record) {
  const { at, text } = JSON.parse(record)
  if (typeof text !== 'string' || text.length > 65536 || JSON.stringify({at,text}) + '\n' !== record ||
      new Date(at).toISOString() !== at || at < '2026-12-31T07:47:06.000Z' || at > '2026-12-31T07:51:21.999Z') throw Error()
  const [message, first, second] = text.split('\n', 3)
  const prefix = 'Error: Transfer reconciliation failed: '
  if (!message.startsWith(prefix)) throw Error()
  const reason = message.slice(prefix.length)
  if (/^    at reject \(file:\/\/\/[^()\r\n]+\/lib\/reconcile\.mjs:6:\d+\)$/.test(first)) {
    const m = /^    at (?:reconcileEvent|reconcileBalances|observed|reconcileClaimable) \(file:\/\/\/[^()\r\n]+\/lib\/reconcile\.mjs:(\d+):\d+\)$/.exec(second)
    const gate = m && gates.get(Number(m[1]))
    if (gate && reason === gate[0]) return gate[1]
  }
  if (reason === 'unverified direct collect' && /^    at check \(file:\/\/\/[^()\r\n]+\/lib\/collect\.mjs:7:\d+\)$/.test(first)) {
    const m = /^    at linkDirectCollects \(file:\/\/\/[^()\r\n]+\/lib\/collect\.mjs:(\d+):\d+\)$/.exec(second)
    if (m && collects.has(Number(m[1]))) return collects.get(Number(m[1]))
  }
  if (reason === 'unverified position history' && /^    at reject \(file:\/\/\/[^()\r\n]+\/lib\/collect-history\.mjs:13:\d+\)$/.test(first) &&
      /^    at (?:[^()]+ \()?file:\/\/\/[^()\r\n]+\/lib\/collect-history\.mjs:287:\d+\)?$/.test(second)) return 'HISTORY'
  throw Error()
}
export const more = new Set(['EVENT','HISTORY'])
const allowed = new Set([...CODES,...history,...collects.values(),...[...gates.values()].map(x => x[1]),
  'SWAP_OPPOSITE_UNPRICED','SWAP_NETTED','ORDER_PROCEEDS','ORDER_CONTRACT','STRATEGY_CONTRACT',
  'REWARD_CONTEXT','LP_CONTEXT','OVERRIDE_CLASS','NO_MATCH','DIFFERENT_GATE','UNAVAILABLE',
  'CUTOFF_UNVERIFIED','RPC_UNAVAILABLE','CHECKPOINT_UNAVAILABLE'])
export function clean({code, matched=false, anchored=false, exact=false, opposed=false}) {
  if (!allowed.has(code) || more.has(code) || ![matched,anchored,exact,opposed].every(x => typeof x === 'boolean')) throw Error()
  return JSON.stringify({code,matched,anchored,exact,opposed})
}
export function output(text) {
  const result = clean(JSON.parse(text))
  if (result !== text) throw Error()
  return result
}
