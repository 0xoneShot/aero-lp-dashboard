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
  [134, ['unexplained one-sided internal movement', 'ONE_SIDED_INTERNAL']],
  [145, ['ambiguous payment alongside swap', 'SWAP_SPLIT_AMBIGUITY']],
])
const collects = new Map([
  [38,'ROUTE_RECEIPT'], [63,'POOL_RECEIPT'], [65,'POOL_CLAIM_CONFLICT'], [70,'SNAPSHOT_POOL'],
  [84,'POSITION_READ'], [85,'POSITION_POOL'], [105,'POOL_MANAGER_LINK'], [113,'POOL_PAYOUT'],
  [114,'POOL_ENTRY'], [126,'MANAGER_PAIR'], [136,'CLAIM_COUNT'], [147,'ROUTE_SHAPE'],
  [153,'ROUTE_PARTICIPANTS'], [156,'CLAIM_OWNER'], [158,'CLAIM_ELIGIBILITY'],
  [162,'CLAIM_CALLER'], [163,'CLAIM_RECIPIENT'], [164,'CLAIM_ORDER'], [169,'CLAIM_POSITION'],
  [173,'PAIR_READ'], [177,'POOL_MATCH'], [181,'BURN_MATCH'], [183,'WITHDRAWAL_COUNT'],
  [184,'PRINCIPAL_MATCH'], [190,'PAYMENT_COUNT'], [193,'PAYMENT_MATCH'], [201,'CLAIM_CLASS'],
])
const labels = (entries, file) => [...entries].map(([n,code]) => code+' lib/'+file+'.mjs:'+n)
export const allowed = new Set([...labels([...gates].map(([n,[,code]])=>[n,code]), 'reconcile'),
  ...labels(collects, 'collect'), 'POSITION_HISTORY lib/collect-history.mjs:299'])
export function classify(record) {
  const {at,text} = JSON.parse(record)
  if (typeof at !== 'string' || typeof text !== 'string' || JSON.stringify({at,text})+'\n' !== record ||
    new Date(at).toISOString() !== at || at < '2026-12-31T08:47:59.000Z' || at > '2026-12-31T08:53:44.999Z') throw Error()
  const [message,first,second] = text.split('\n',3)
  const prefix = 'Error: Transfer reconciliation failed: '
  if (!message.startsWith(prefix)) throw Error()
  const reason = message.slice(prefix.length)
  if (/^    at reject \(file:\/\/\/[^()\r\n]+\/lib\/reconcile\.mjs:6:\d+\)$/.test(first)) {
    const m = /^    at (?:reconcileEvent|reconcileBalances|observed|reconcileClaimable) \(file:\/\/\/[^()\r\n]+\/lib\/reconcile\.mjs:(\d+):\d+\)$/.exec(second)
    const gate = m && gates.get(Number(m[1]))
    if (gate && reason === gate[0]) return gate[1]+" lib/reconcile.mjs:"+Number(m[1])
  }
  if (reason === 'unverified direct collect' && /^    at check \(file:\/\/\/[^()\r\n]+\/lib\/collect\.mjs:7:\d+\)$/.test(first)) {
    const m = /^    at (?:linkDirectCollects|fullRoute|excludeCollect) \(file:\/\/\/[^()\r\n]+\/lib\/collect\.mjs:(\d+):\d+\)$/.exec(second)
    if (m && collects.has(Number(m[1]))) return collects.get(Number(m[1]))+" lib/collect.mjs:"+Number(m[1])
  }
  if (reason === 'unverified position history' && /^    at reject \(file:\/\/\/[^()\r\n]+\/lib\/collect-history\.mjs:13:\d+\)$/.test(first) &&
      /^    at (?:[^()]+ \()?file:\/\/\/[^()\r\n]+\/lib\/collect-history\.mjs:299:\d+\)?$/.test(second)) return 'POSITION_HISTORY lib/collect-history.mjs:299'
  throw Error()
}
