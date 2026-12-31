// Independent synthetic witness: a fixed inventory, receipts, two disjoint
// manager filters and per-token balances. Never obtain expectations from out/.
import { isDeepStrictEqual as same } from 'node:util'
import { rangeCoverage, auditRanges } from './ranges.mjs'
import { a, b } from '../replay.mjs'
const need = (ok, why) => { if (!ok) throw Error(why) }
const id = '0x' + '1'.padStart(64, '0')
const address = topic => '0x' + topic.slice(-40)
const word = (data, i) => BigInt('0x' + data.slice(2 + i * 64, 66 + i * 64))
const cents = x => Math.round(x * 100) / 100
const order = (x, y) => x.block - y.block || x.index - y.index || x.logIndex - y.logIndex
const fixed = { safe: 56036521, fresh: 56036527 }
const tag = n => '0x' + BigInt(n).toString(16).padStart(64, '0')
const indexed = (s, topics) => topics[0] === s.transfer && topics.length === 4 || s.kinds.includes(topics[0])

export function coverage(s, inventory = [id]) {
  need(s.calls <= 256 && s.calls === s.pages.length + Object.keys(s.raw).length + Object.keys(s.headers).length + Object.keys(s.opHeaders).length, 'SOURCE_BUDGET')
  need(same(s.cuts, fixed), 'CUTOFF')
  for (const n of [...Object.values(fixed), ...s.receipts.map(x => x.block)]) {
    const h = s.headers[n]
    need(h?.hash === tag(n + 1) && h.number === BigInt(n) && h.timestamp === 1798862401n + 2n * BigInt(n - fixed.fresh), 'HEADER')
  }
  for (const [rows, headers, origin] of [[s.receipts, s.headers, fixed.fresh], [s.op, s.opHeaders, 22600]]) {
    const seen = new Set(), logs = new Set()
    for (const r of rows) {
      const n = r.block, h = headers[n]
      need(h?.hash === tag(n + 1) && h.number === BigInt(n) &&
        h.timestamp === 1798862401n + 2n * BigInt(n - origin), 'HEADER')
      // The synthetic generator assigns index zero to the sole transaction
      // except the known independent pool payment in the mint block.
      need(r.status === 'success' && !seen.has(r.hash) && (!('blockHash' in r) || r.blockHash === h.hash) &&
        (!('transactionHash' in r) || r.transactionHash === r.hash) && (!('transactionIndex' in r) || r.transactionIndex === r.index) &&
        (!('blockNumber' in r) || BigInt(r.blockNumber) === h.number) && (r.index === 0 && r.hash === tag(n) ||
        rows === s.receipts && n === 56036502 && r.index === 1 && r.hash === tag(8888)), 'SOURCE_RECEIPT')
      seen.add(r.hash)
      let prev = -1
      for (const l of r.logs) {
        const key = n + ':' + l.logIndex
        need(Number.isSafeInteger(l.logIndex) && l.logIndex > prev && !logs.has(key) &&
          (!('blockHash' in l) || l.blockHash === h.hash) && (!('transactionIndex' in l) || l.transactionIndex === r.index) &&
          (!('transactionHash' in l) || l.transactionHash === r.hash) && (!('removed' in l) || l.removed === false) &&
          (!('blockNumber' in l) || BigInt(l.blockNumber) === h.number), 'SOURCE_LOG')
        logs.add(key)
        prev = l.logIndex
      }
    }
  }
  if (s.ranges) return rangeCoverage(s)
  const expected = [], actual = []
  for (const tx of s.receipts) for (const l of tx.logs) {
    if (l.address !== s.npm || !indexed(s, l.topics)) continue
    need(tx.status === 'success' && inventory.includes(l.topics.at(-1)), 'NFT_INVENTORY')
    expected.push({ ...l, block: tx.block, index: tx.index, hash: tx.hash })
  }
  expected.sort(order)
  let i = 0
  for (const id of inventory) {
    const mint = expected.find(l => l.topics.at(-1) === id)
    need(mint?.topics[0] === s.transfer && BigInt(mint.topics[1]) === 0n, 'MINT')
    for (const topics of [[s.transfer, null, null, id], [s.kinds, id]]) {
      for (let from = mint.block; from <= fixed.fresh; from += 10) {
        const p = s.pages[i++]
        need(p && p.from === from && p.to === Math.min(from + 9, fixed.fresh) && same(p.topics, topics), 'PAGE_GAP')
        need(Array.isArray(p.rows) && p.rows.length < 1000, 'PAGE_LIMIT')
        for (const l of p.rows) {
          const block = Number(l.blockNumber)
          need(block >= p.from && block <= p.to && l.removed === false && l.blockHash === s.headers[block]?.hash, 'PAGE_FORK')
          need(l.address === s.npm && topics.every((v, k) => !v || [v].flat().includes(l.topics[k])), 'PAGE_FILTER')
          actual.push({ address: l.address, topics: l.topics, data: l.data, block, index: Number(l.transactionIndex),
            hash: l.transactionHash, logIndex: Number(l.logIndex) })
        }
      }
    }
  }
  need(i === s.pages.length, 'PAGE_OVERLAP')
  const identities = new Set(actual.map(l => l.block + ':' + l.logIndex))
  need(identities.size === actual.length, 'INDEX_DUPLICATE')
  actual.sort(order)
  need(same(actual, expected), 'INDEX_RECEIPT')
}

// The independent query cannot substitute for production actually running
// both filters in EACH update. Failed attempts advance neither cursor.
function phaseCoverage(s, phase, reads) {
  const end = fixed[phase]
  const start = s.pages[0].from
  const required = [[s.transfer, null, null, id], [s.kinds, id]]
  const cursor = [start, start]
  for (const r of reads) {
    if (r.phase !== phase || r.key[1] !== 'eth_getLogs') continue
    const [f] = r.key[2]
    if (f.address !== s.npm) continue
    const i = required.findIndex(t => same(t, f.topics))
    const from = Number(f.fromBlock), to = Number(f.toBlock)
    need(i >= 0 && cursor[i] === from && from <= to && to <= end, 'PHASE_RANGE')
    if (r.error || r.value.status !== 200) continue
    const answer = JSON.parse(r.value.body)
    if (answer.error) continue
    const expected = s.pages.filter(p => same(p.topics, f.topics)).flatMap(p => p.rows)
      .filter(l => from <= Number(l.blockNumber) && Number(l.blockNumber) <= to)
    need(same(answer.result, expected), 'PHASE_INDEX')
    cursor[i] = to + 1
  }
  need(cursor.every(x => x === end + 1), 'PHASE_MISSING')
}

function transfers(s, txs, coin, account) {
  return txs.flatMap(r => r.logs).filter(l => l.address === coin && l.topics.length === 3 && l.topics[0] === s.transfer)
    .flatMap(l => address(l.topics[1]) === account ? [-BigInt(l.data)] : address(l.topics[2]) === account ? [BigInt(l.data)] : [])
}
const sum = list => list.reduce((x, y) => x + y, 0n)
export function audit(s, phase, data, reads) {
  coverage(s)
  if (s.ranges) return auditRanges(s, phase, data, reads)
  const n = fixed[phase], fresh = phase === 'fresh', opBlock = fresh ? 22600 : 22594
  const at = (method, match, expected, why, chain = 'base') => {
    const got = reads.filter(({ key: [c, m, args] }) => c === chain && method === m && match(args[0]))
    need(got.length && got.every(r => !r.error && same(r.value, expected)), why)
  }
  const balance = (token, who, block, value, chain = 'base') => at('readContract', q => q.address === token &&
    q.functionName === 'balanceOf' && q.args[0] === who && Number(q.blockNumber) === block, value, 'TOKEN_BALANCE', chain)
  const txs = s.receipts.filter(x => x.block <= n), ls = txs.flatMap(r => r.logs)
  const byKind = k => ls.filter(l => l.address === s.npm && l.topics[0] === s.kinds[k])
  const split = !!byKind(2).length, stake = ls.some(l => l.address === s.npm && l.topics[0] === s.transfer && address(l.topics[2]) === s.gauge)
  need(Number(split) + Number(stake) + Number(s.op.length === 1) === 1, 'SCENARIO')
  const weth = stake ? 77087342386058217n : 0n
  const gas = split || stake ? 4000000000000n : 0n
  const movements = transfers(s, txs, s.USDC, a)
  const expected = stake ? [200n, -502n, 2n] : split ? [200n, -500n] : [200n, -500n, -100n]
  need(same(movements, expected.map(x => x * 1000000n)), 'USDC_LEGS')
  need(same(transfers(s, txs, s.WETH, a), stake ? [-weth] : []), 'WETH_LEGS')
  const closing = 800000000n + sum(movements)
  balance(s.USDC, a, 56014926, 800000000n)
  balance(s.USDC, a, n, closing)
  balance(s.WETH, a, 56014926, weth)
  balance(s.WETH, a, n, 0n)
  balance(s.USDC, b, n, split ? 107000000n : 0n)
  for (const [block, amount] of [[56014926, gas], [n, 0n]]) {
    at('getBalance', q => q.address === a && Number(q.blockNumber) === block, amount, 'GAS_BALANCE')
  }
  for (const blockNumber of [56014926, n]) {
    at('getBalance', q => q.address === b && Number(q.blockNumber) === blockNumber, 10n ** 18n, 'SECOND_BALANCE')
  }
  if (stake || split) {
    phaseCoverage(s, phase, reads)
    const tx = txs.find(r => r.block === 56036502 && r.index === 0)
    const raw = reads.filter(r => r.key[0] === 'base' && r.key[1] === 'getTransactionReceipt' && r.key[2][0].hash === tx.hash)
    need(raw.length > 0 && raw.every(({ value: r }) => r.status === 'success' && r.transactionHash === tx.hash &&
      r.transactionIndex === tx.index && r.blockHash === s.headers[tx.block].hash && r.blockNumber === BigInt(tx.block) &&
      r.logs.every(l => l.removed === false && l.blockHash === r.blockHash && l.blockNumber === r.blockNumber &&
        l.transactionIndex === tx.index && l.transactionHash === tx.hash) && r.from === tx.from && r.to === tx.to &&
      r.gasUsed * r.effectiveGasPrice === gas && same(r.logs.map(({ address, topics, data, logIndex }) => ({ address, topics, data, logIndex })), tx.logs)), 'RECEIPT')
  }
  const [add] = byKind(1)
  need(byKind(1).length === 1 && word(add.data, 1) === weth && word(add.data, 2) === 500000000n, 'MINT_AMOUNTS')
  const idAt = q => q.address === s.npm && q.args[0] === 1n && Number(q.blockNumber) === n
  at('readContract', q => q.functionName === 'ownerOf' && idAt(q), stake ? s.gauge : a, 'OWNER')
  const positions = reads.filter(r => r.key[1] === 'readContract' && r.key[2][0].functionName === 'positions' && idAt(r.key[2][0]))
  const liquidity = word(add.data, 0) - sum(byKind(2).map(l => word(l.data, 0)))
  need(positions.length && positions.every(({ value: p }) => p[2] === s.WETH && p[3] === s.USDC && p[7] === liquidity && !p[10] && !p[11]), 'LIQUIDITY')
  if (stake) {
    need(same(transfers(s, txs, s.USDC, s.router), [502000000n, -500000000n, -2000000n]) &&
      same(transfers(s, txs, s.WETH, s.router), [weth, -weth]), 'REFUND')
    need(same(transfers(s, txs, s.USDC, s.pool), [500000000n, -3000000n]), 'POOL_BALANCE')
    for (const [method, answer] of [['stakedContains', true], ['earned', 5n * 10n ** 18n], ['deferredEmissions', 0n]]) {
      at('readContract', q => q.functionName === method && q.address === s.gauge && q.args[0] === a && Number(q.blockNumber) === n, answer, 'GAUGE')
    }
  }
  const removed = sum(byKind(2).map(l => word(l.data, 2))), paid = sum(byKind(3).map(l => word(l.data, 2)))
  need(removed === (split ? 100000000n : 0n) && paid === (split ? 107000000n : 0n) && sum(transfers(s, txs, s.USDC, b)) === paid, 'PRINCIPAL')
  let transit = 0, arrival = 0
  if (s.op.length) {
    need(s.op[0].block === 22600 && sum(transfers(s, s.op, s.opUsd, a)) === 99000000n, 'BRIDGE_RECEIPT')
    arrival = fresh ? 99 : 0
    transit = fresh ? 0 : 100
    balance(s.opUsd, a, opBlock, BigInt(arrival) * 1000000n, 'op')
    at('simulateContract', q => q.address === s.npm && q.functionName === 'collect' && Number(q.blockNumber) === n,
      { result: [0n, 7000000n] }, 'UNCLAIMED')
  }
  // Constant fixture prices. No market movement. The inter-wallet payment
  // changes the owner's net deposits, never the combined deposits.
  const fee = s.op.length ? 7 : Number(paid - removed) / 1e6, reward = stake ? 5 : 0, gasUsd = Number(gas) * 2500 / 1e18
  const opening = 800 + Number(weth) * 2500 / 1e18 + gasUsd, invested = cents(opening + 200 - Number(paid) / 1e6)
  const lp = cents(500 + Number(weth) * 2500 / 1e18 - Number(removed) / 1e6)
  const cash = Number(closing) / 1e6 + transit + arrival
  const value = cents(cash + lp + reward + (s.op.length ? fee : 0))
  const profit = cents(reward + fee - gasUsd - (arrival ? 1 : 0))
  const byA = name => data[name].filter(x => x.scope === 'a')
  for (const name of ['summary', 'daily']) {
    const rows = data[name], owner = byA(name), total = rows.find(x => x.scope === 'total')
    need(owner.length === 1 && rows.length === 3 && rows.find(r => r.scope === 'b')?.pnl_usd === 0, 'SCOPE')
    const [r] = owner
    need(r.value_usd === value && r.wallet_usd === cash && r.lp_usd === lp && r.invested_usd === invested &&
      r.pnl_usd === profit && total.pnl_usd === profit && total.invested_usd === cents(opening + 200 + 2500) &&
      total.value_usd === cents(value + 2500 + Number(paid) / 1e6), 'REPORT_TOTALS')
    const second = rows.find(x => x.scope === 'b'), bValue = cents(2500 + Number(paid) / 1e6)
    need(second.value_usd === bValue && second.invested_usd === bValue &&
      rows.every(x => cents(x.value_usd - x.invested_usd) === x.pnl_usd) &&
      ['value_usd','invested_usd','pnl_usd'].every(k => cents(r[k] + second[k]) === total[k]), 'SCOPE_TOTALS')
    need(name === 'daily' ? r.earn_fee_usd === fee && r.earn_aero_usd === reward :
      r.gas_usd === gasUsd && r.earn_total_usd === fee + reward && Date.parse(r.as_of) === Number(s.headers[n].timestamp) * 1000, 'REPORT_CUTOFF')
  }
  const [p] = byA('positions')
  need(data.positions.length === 1 && p.token_id === '1' && p.value_usd === lp && p.pending_usd === reward &&
    p.fees_usd === (s.op.length ? 7 : 0) && p.status === (stake ? '质押中' : '未质押'), 'POSITION')
  const holdings = byA('holdings')
  need(cents(holdings.reduce((v, r) => v + r.value_usd, 0)) === value &&
    same(holdings.filter(r => r.place === '挂单或跨链途中').map(r => r.value_usd), transit ? [100] : []), 'HOLDINGS')
  need(same(byA('attribution').map(r => r.usd), [invested, 0, reward, fee, 0, gasUsd ? -gasUsd : 0, arrival ? -1 : 0, value]), 'ATTRIBUTION')
  need(same(byA('flows').filter(r => r.kind !== 'opening').map(r => r.usd), split ? [200, -107] : [200]), 'NET_FLOWS')
  const events = kind => byA('events').filter(r => r.kind === kind).map(r => r.usd)
  need(same(events('资金转入'), [200]) && same(events('取回本金'), split ? [100] : []) && same(events('收取手续费'), split ? [7] : []) &&
    same(events('跨链转出'), s.op.length ? [-100] : []) && same(events('跨链转入'), arrival ? [99] : []), 'EVENTS')
}
