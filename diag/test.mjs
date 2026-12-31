import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const at = '2026-12-31T08:51:01.000Z'
const text = 'Error: Transfer reconciliation failed: unverified direct collect\n    at check (file:///test/lib/collect.mjs:7:39)\n    at linkDirectCollects (file:///test/lib/collect.mjs:147:7)'
const row = (msg,ts=at) => JSON.stringify({at:ts,text:msg})+'\n'
const privateText = '::warning:: synthetic-only 0x'+'abc1'.repeat(16)+' 102050'
const key = createHash('sha256').update('aero-lp-dashboard cache v1\nfixture').digest()
const label = 'ROUTE_SHAPE lib/collect.mjs:147'
function test(record,expected='UNAVAILABLE',bad=false) {
  const raw = Buffer.from(JSON.stringify({'a.json':privateText,'last-error.json':record,'z.json':'\n"\\'}))
  const data = Buffer.alloc(1024*1024,32)
  raw.copy(data)
  const iv = randomBytes(12)
  const enc = createCipheriv('aes-256-gcm',key,iv)
  const body = Buffer.concat([enc.update(data),enc.final()])
  if (bad) body[0] ^= 1
  const input = Buffer.concat([Buffer.from('fixture\0'),iv,enc.getAuthTag(),body])
  const result = spawnSync('bash',['diag/box.sh'],{input,timeout:20000})
  assert.equal(result.status,0)
  assert.equal(result.stderr.length,0)
  assert.equal(result.stdout.toString(),expected)
}
test(row(text),label)
test(row(text+'\n'+privateText),label)
test(row(text.replace('147:', '105:')), 'POOL_MANAGER_LINK lib/collect.mjs:105')
test(row(text.replace('147:', '9999:')))
test(row(text.replace('direct collect',privateText)))
test(row(text,'2026-12-31T08:45:00.000Z'))
test('{')
test(null)
test(row(text),undefined,true)
test(row('Error: Transfer reconciliation failed: unverified position history\n    at reject (file:///test/lib/collect-history.mjs:13:9)\n    at file:///test/lib/collect-history.mjs:299:15'), 'POSITION_HISTORY lib/collect-history.mjs:299')
test(row('Error: Transfer reconciliation failed: unexplained one-sided internal movement\n    at reject (file:///test/lib/reconcile.mjs:6:9)\n    at reconcileEvent (file:///test/lib/reconcile.mjs:134:8)'), 'ONE_SIDED_INTERNAL lib/reconcile.mjs:134')
for (const input of [label,label+'\n',privateText,'','unknown']) {
  const r = spawnSync(process.execPath,['diag/filter.mjs'],{input})
  assert.equal(r.status,0)
  assert.equal(r.stdout.toString(),input===label?label:'UNAVAILABLE')
}
