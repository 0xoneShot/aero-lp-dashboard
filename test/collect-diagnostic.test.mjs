import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { collectDiagnosticEnabled, consumeCollectDiagnostic, formatCollectDiagnostic } from '../lib/collect-diagnostic.mjs'

const env = {
  GITHUB_ACTIONS: 'true', FULL: 'true', GITHUB_ACTOR: 'github-actions[bot]', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_JOB: 'refresh', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: '0xoneShot/aero-lp-dashboard',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '123456789', AERO_COLLECT_DIAGNOSTIC: '123456789',
}

test('the exact run and first configured-wallet hourly attempt are the only one-shot scope', () => {
  assert.ok(collectDiagnosticEnabled(env, false))
  assert.ok(!collectDiagnosticEnabled(env, true))
  for (const patch of [
    { GITHUB_RUN_ID: '123456788' }, { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_ACTOR: 'manual-user' },
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/dev' }, { GITHUB_ACTIONS: 'false' },
    { AERO_FRESH: '1' }, { FULL: 'false' }, { GITHUB_JOB: 'other' }, { GITHUB_REPOSITORY: 'other/repo' },
    { AERO_COLLECT_DIAGNOSTIC: '' }, { AERO_COLLECT_DIAGNOSTIC: '123456789\n::error::' },
  ]) assert.ok(!collectDiagnosticEnabled({ ...env, ...patch }, false))
})

test('only the hourly update receives the variable and checkout uses the existing workflow', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/refresh.yml', import.meta.url), 'utf8')
  assert.equal(workflow.match(/AERO_COLLECT_DIAGNOSTIC/g).length, 2)
  assert.match(workflow, /AERO_PAD_SECONDS: 75\n          AERO_COLLECT_DIAGNOSTIC: \$\{\{ vars\.AERO_COLLECT_DIAGNOSTIC \}\}\n        run: npm run update > "\$RUNNER_TEMP\/update\.log" 2>&1/)
  assert.match(workflow, /concurrency:\n  group: refresh\n  cancel-in-progress: false/)
})

test('formatter discards unreviewed properties and never interpolates runtime input', () => {
  const row = { add: 'NEW', stake: 'OBSERVED', plan: 'NO_INPUT', flow: 'PAIRED', extra: 'VOTER' }
  const privateMarker = 'provider-private 12345\n::error::unexpected\n0x' + 'a'.repeat(64)
  assert.equal(formatCollectDiagnostic({ ...row, ignored: privateMarker }),
    'add=NEW stake=OBSERVED plan=NO_INPUT flow=PAIRED extra=VOTER')
  for (const key of Object.keys(row)) {
    assert.equal(formatCollectDiagnostic({ ...row, [key]: privateMarker }), 'INSUFFICIENT')
  }
  assert.equal(formatCollectDiagnostic({ ...row, get add() { throw Error(privateMarker) } }), 'INSUFFICIENT')
  assert.equal(consumeCollectDiagnostic({ logs: Array(129).fill({ data: '0x' }) }), 'INSUFFICIENT')
  assert.equal(consumeCollectDiagnostic(null), 'INSUFFICIENT')
})
