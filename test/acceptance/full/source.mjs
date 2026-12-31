// Separate provider-shaped queries before either pass. No wallet scan result
// is sufficient to establish absence of operations by an approved third party.
import fs from 'node:fs'
import { config } from '../replay.mjs'
import { sourceRanges } from './ranges.mjs'
import { TOPIC } from '../../../lib/abi.mjs'

import { encode, sourceBudget } from './wire.mjs'

if (process.env.SEED !== '1' || process.env.AERO_CONFIG !== JSON.stringify(config) ||
    process.cwd() !== process.env.TMPDIR || fs.existsSync('data')) throw Error('SYNTHETIC_ONLY')
const { archive, npm, gauge, router, pool, opUsd, base } = await import('../chain.mjs')
const { rawRpc, clientOf } = await import('../../../lib/rpc.mjs')
const { CHAINS, USDC, WETH } = await import('../../../lib/config.mjs')

const scan = chain => JSON.parse(fs.readFileSync(chain.files.scan)).txs
const receipts = Object.values(scan(CHAINS.base))
for (const tx of archive) if (!receipts.some(r => r.hash === tx.hash)) receipts.push(tx)
const op = Object.values(scan(CHAINS.op))
const ids = new Map()
for (const tx of receipts) for (const l of tx.logs) {
  if (l.address === npm && l.topics[0] === TOPIC.Transfer && !BigInt(l.topics[1])) ids.set(l.topics[3], tx.block)
}
// Independent clock model in chain.mjs. Ethereum limits both passes.
const cuts = { safe: base - 6, fresh: base }
const url = CHAINS.base.rpc.logs[0], pages = [], headers = {}
const kinds = [TOPIC.IncreaseLiquidity, TOPIC.IncreaseLiquidityV3, TOPIC.DecreaseLiquidity, TOPIC.Collect]
let calls = 0
const budget = sourceBudget()
const segmented = process.env.SCENARIO === 'range-segments'
const ranges = segmented || process.env.SCENARIO === 'range-limit'
const raw = {}
if (ranges) {
  pages.push(...await sourceRanges(npm,TOPIC.Transfer,kinds,f=>{
    calls=budget()
    return rawRpc(url,'eth_getLogs',[f])
  },segmented))
  for(const {hash} of receipts) {
    calls=budget()
    raw[hash]=await clientOf(CHAINS.base).getTransactionReceipt({hash})
  }
} else for (const [id, start] of ids) {
  for (const topics of [[TOPIC.Transfer, null, null, id], [kinds, id]]) {
    for (let from = start; from <= cuts.fresh; from += 10) {
      const to = Math.min(from + 9, cuts.fresh)
      calls = budget()
      const rows = await rawRpc(url, 'eth_getLogs', [{ address: npm, topics,
        fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }])
      pages.push({ from, to, topics, rows })
    }
  }
}
for (const n of new Set([...Object.values(cuts), ...receipts.map(x => x.block)])) {
  calls = budget()
  headers[n] = await clientOf(CHAINS.base).getBlock({ blockNumber: BigInt(n) })
}
const opHeaders = {}
for (const n of new Set(op.map(x => x.block))) {
  calls = budget()
  opHeaders[n] = await clientOf(CHAINS.op).getBlock({ blockNumber: BigInt(n) })
}
fs.writeFileSync('source.json', encode({ ranges, segmented, raw, receipts, op, opHeaders, pages, headers, cuts, npm, gauge, router, pool,
  opUsd, USDC, WETH, kinds, transfer: TOPIC.Transfer, calls }), { mode: 0o600 })
