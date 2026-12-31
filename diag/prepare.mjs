// Build an ephemeral copy of the audited source. No refresh wrapper, reports,
// alerts, pool comparisons or output paths. The production tree stays intact.
import fs from 'node:fs'
import assert from 'node:assert/strict'
const other = process.argv[2]
assert.ok(other && !fs.existsSync(other+'/src'))
const write = (file, source) => fs.writeFileSync(other+'/'+file,source)
const read = file => fs.readFileSync(file,'utf8')
fs.mkdirSync(other+'/src')
fs.cpSync('lib',other+'/lib',{recursive:true})
fs.mkdirSync(other+'/config')
write('config/overrides.json',read('config/overrides.json'))
function sub(src, before, after) {
  assert.equal(src.split(before).length,2)
  return src.replace(before,after)
}
const lines = read('src/run.mjs').split('\n')
assert.ok(lines[528].startsWith('// Hourly samples') && lines[599].startsWith('const pNowCurve') &&
  lines[699].includes('reconcileEvent(e') && lines[703] === '  }')
lines[114] = 'Object.assign(heads, globalThis.range.blocks)'
lines[139] = 'const head = globalThis.range.through.base; if (await timeline.atCutoff(earliest) < head) throw Error()'
lines[151] += '\nfor (const x of Object.values(ext)) if (x.through !== globalThis.range.through[x.chain.key]) throw Error()'
const probe = [...lines.slice(0,528), ...lines.slice(599,704), '}',''].join('\n')
assert.doesNotMatch(probe,/writeJson\(OUT|samplePools\(|sampleStockPools\(|sendAlert\(/)
write('src/probe.mjs',probe)
write('lib/rpc.mjs',sub(read('lib/rpc.mjs'),'createPublicClient({','createPublicClient({ ccipRead: false,'))
let ledger = read('lib/ledger.mjs').split('\n')
// Remember the actual branch that chose "internal"; do not change its result.
for (const [line,tag] of [
  [278,"lp.length || fees.length || owed.length ? 'LP_CONTEXT' : 'REWARD_CONTEXT'"],
  [279,"'ORDER_PROCEEDS'"],
  [311,"signs.size > 1 ? 'SWAP_NETTED' : 'SWAP_OPPOSITE_UNPRICED'"],
  [313,"STRATEGY[g.cp] ? 'STRATEGY_CONTRACT' : 'ORDER_CONTRACT'"],
]) ledger[line-1] = sub(ledger[line-1], "g.cls = 'internal'", "{ g.cls = 'internal'; g.cause = " + tag + " }")
write('lib/ledger.mjs',ledger.join('\n'))
const one = "if (sides(residual) === 1) reject('unexplained one-sided internal movement')"
write('lib/reconcile.mjs', "import { explain } from '../diag/explain.mjs'\n" +
  sub(read('lib/reconcile.mjs'),one,"if (sides(residual) === 1) globalThis.stopAt(explain(event, arguments[1], residual))"))
// Capture the first failing check before the generic history catch.
const hist = read('lib/collect-history.mjs').split('\n')
assert.ok(hist[13].startsWith('const check = '))
hist[13] = 'const check = (line, ok) => { if (!ok) globalThis.historyStop(line) }'
for (let i=14;i<hist.length;i++) hist[i] = hist[i].replace(/\bcheck\(/g,'check('+(i+1)+', ')
hist[69] = sub(hist[69],'reject()','globalThis.historyStop(70)')
hist[286] = sub(hist[286],'reject()','globalThis.historyStop(287)')
write('lib/collect-history.mjs',hist.join('\n'))
