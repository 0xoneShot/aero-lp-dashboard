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
const src = read('src/run.mjs')
const cut = '// One snapshot per wallet and moment for every chain'
assert.equal(src.split(cut).length,2)
const probe = sub(src.split(cut)[0], 'const baseHead = heads.base', 'await globalThis.bindHeads(heads)\nconst baseHead = heads.base')
assert.match(probe,/await linkDirectCollects\(/)
assert.doesNotMatch(probe,/writeJson\(OUT|samplePools\(|sampleStockPools\(|sendAlert\(/)
write('src/probe.mjs',probe)
write('lib/rpc.mjs',sub(read('lib/rpc.mjs'),'createPublicClient({','createPublicClient({ ccipRead: false,'))
// Use the actual failed proof before its receipt frame is discarded. No change
// to any accounting decision. No mocked GitHub environment or force-update.
write('lib/collect-events.mjs',sub(sub(read('lib/collect-events.mjs'),
  "gate === 'EVENT_SET' && route && collectDiagnosticActive", "gate === 'EVENT_SET' && route"),
  'const result = consumeCollectDiagnostic({ ...frame, ...route, chain, npm, logs })',
  "globalThis.pendingFrame = { ...frame, ...route, chain, npm, logs }; const result = 'INSUFFICIENT'"))
const refuse = 'check(route.gate === null, route.gate, route)'
write('lib/collect.mjs', sub(read('lib/collect.mjs'), refuse,
  "if (route.gate === 'EVENT_SET' && globalThis.pendingFrame) await globalThis.prove(globalThis.pendingFrame,evidence,receipts)\n      "+refuse))
write('lib/collect-diagnostic.mjs',read('lib/collect-diagnostic.mjs')+'\nexport { custody, side, transfers }\n')
