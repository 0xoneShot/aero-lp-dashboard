// Stands in for src/run.mjs in test/e2e/update.test.mjs: does to the working directory what a pass does (writes
// under data/cache and out/), then ends as STUB says. Nothing here reads a chain.
//   STUB=ok        ends well
//   STUB=fail      throws
//   STUB=fail-once throws the first time it runs in this working directory, ends well after
//   STUB=hang      never ends (its process id is left in the file `pid`, so a test can tell whether it was ended)
//   STUB=exit      ends the process itself, with a code of its own (7)
//   STUB=unsettled waits for what never comes, with nothing left to do (Node ends such a process with 13)
import fs from 'node:fs'
import path from 'node:path'
import { reportDirectory } from '../../../lib/fresh.mjs'

const mode = process.env.STUB ?? 'ok'
fs.mkdirSync('data/cache', { recursive: true })
const out = reportDirectory()
fs.mkdirSync(out, { recursive: true })
// What the pass leaves in the cache: a scan moved on, and a file that was not there.
const scan = JSON.parse(fs.readFileSync('data/cache/scan.json', 'utf8'))
// Use the same atomic replacement as lib/scan.mjs. A checkpoint retains
// an open descriptor to the old scan until the pass is accepted.
fs.writeFileSync('data/cache/scan.json.tmp', JSON.stringify({ ...scan, scannedTo: (scan.scannedTo ?? 0) + 100 }))
fs.renameSync('data/cache/scan.json.tmp', 'data/cache/scan.json')
fs.writeFileSync('data/cache/written-by-the-pass.json', '{}')
// A count of the runs, kept outside the cache (which a fresh pass puts back).
const runs = (fs.existsSync('runs') ? Number(fs.readFileSync('runs', 'utf8')) : 0) + 1
fs.writeFileSync('runs', String(runs))
fs.appendFileSync('envs', JSON.stringify({ fresh: process.env.AERO_FRESH ?? null, pause: process.env.AERO_PAUSE_EXTRAS ?? null, child: process.env.AERO_UPDATE_CHILD ?? null, step: process.env.STEP_EXTRA_MINUTES ?? null, catchUp: process.env.CATCH_UP_MINUTES ?? null }) + '\n')
console.error(`[stub] pass ${runs} read to ${scan.scannedTo + 100}`)
if (mode === 'noisy' || mode === 'rejection') {
  // Provider warnings and direct writes can precede either success or failure.
  console.warn('gateway-header-canary')
  console.log('::warning::stdout-canary')
  process.stderr.write('    at private-fixture (synthetic:12345:1)\n')
  process.stdout.write('Accounting unavailable: transfer reconciliation failed [spoofed]\n')
}
if (mode === 'rejection') {
  const { ReconciliationError } = await import('../../../lib/reconcile.mjs')
  const trap = 'private-fixture 99999999 0xabcdef0123456789\n::warning::secret'
  const gate = process.env.STUB_GATE
  const proof = gate === 'EVENT_SET' ? await (async () => {
    const { routeEventProof } = await import('../../../lib/collect-events.mjs')
    return routeEventProof({
      chain: { npms: {}, tokens: {} },
      logs: [{ address: '0x' + 'cd'.repeat(20), topics: ['0x' + '34'.repeat(32)], data: trap }],
    })
  })() : { gate, role: trap, family: trap, constraint: trap }
  const error = new ReconciliationError(trap, gate, proof)
  error.detail = trap
  error.code = 'spoofed'
  error.stack += '\n    at fake (file:///private-fixture/lib/reconcile.mjs:134:1)'
  throw error
}
if (mode === 'hang') { fs.writeFileSync('pid', String(process.pid)); console.log('[stub] hanging'); await new Promise(() => { setInterval(() => {}, 1000) }) }
if (mode === 'exit') process.exit(7)
if (mode === 'unsettled') await new Promise(() => {})
if (mode === 'fail' || (mode === 'fail-once' && runs === 1)) throw new Error('stub: the pass failed at block 99999999 with 0xabcdef0123456789')
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify([{ scope: 'total', run: runs, scanned: scan.scannedTo + 100 }]))
for (const name of ['daily', 'attribution', 'positions', 'holdings', 'events', 'flows']) fs.writeFileSync(path.join(out, name + '.json'), '[]')
console.error('[stub] wrote out/')
