import assert from 'node:assert/strict'
import test from 'node:test'
import { replay } from './replay.mjs'

const normal = {
  FULL: 'true', GITHUB_ACTOR: 'github-actions[bot]', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_JOB: 'refresh', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: '0xoneShot/aero-lp-dashboard',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '123456789', AERO_COLLECT_DIAGNOSTIC: '123456789',
}
const gate = 'EVENT_SET lib/collect.mjs#linkDirectCollects role=MIXED family=MIXED multiple=true unknown=true funds=true constraint=MIXED_UNKNOWN primary=LIQUIDITY context=CL_PARTIAL'
const diagnostic = ({ add = 'EXISTING', stake = 'OBSERVED', plan = 'SIMPLE', flow = 'PAIRED', extra = 'NONE' } = {}) =>
  gate + ' add=' + add + ' stake=' + stake + ' plan=' + plan + ' flow=' + flow + ' extra=' + extra

test('first matching scheduled refusal uses the actual scanned input and complete receipt', async (t) => {
  const run = replay(t, 'normal', normal)
  assert.ok(run.ok)
  const cases = [
    ['existing', diagnostic()], ['inrange', diagnostic({ add: 'NEW', extra: 'VOTER' })],
    ['existing-payment', diagnostic({ stake: 'TARGET_CONFLICT', flow: 'CONFLICT' })],
    ['stake-unmapped', diagnostic({ add: 'NEW', extra: 'UNMAPPED' })],
    ['existing-hidden', diagnostic({ flow: 'CONFLICT' })],
    ['existing-bad-total', diagnostic({ stake: 'SNAPSHOT_GAP' })],
    ['existing-ambiguous-input', diagnostic({ plan: 'NO_INPUT' })],
    ['existing-unbound-input', diagnostic({ plan: 'NO_INPUT' })],
    ['existing-wrong-id', diagnostic({ plan: 'MISMATCH' })],
    ['existing-extra-command', diagnostic({ plan: 'OTHER_BATCH' })],
    ['inrange-imitation', diagnostic({ add: 'NEW', extra: 'CONFLICT' })],
    ['inrange-tape', diagnostic({ add: 'NEW', extra: 'VOTER_TAPE_UNBOUND' })],
    ['existing-bad-mint', diagnostic({ add: 'UNBOUND', flow: 'UNBOUND', extra: 'UNMAPPED' })],
    ['existing-oversize', gate + ' collect=INSUFFICIENT'],
  ]
  for (const [variant, label] of cases) await t.test(variant, () => {
    const scenario = 'direct-collect-route-batch-' + variant
    run.rejectNext(scenario, { hourly: true, diagnostic: label, reason: /unverified direct collect/ })
    assert.ok(run.hit('safe-' + scenario + '-receipt-proof'))
    assert.ok(!run.hit('safe-' + scenario + '-batch-proof'))
  })
})

test('a supported collect still produces the same normal reports when armed', (t) => {
  const run = replay(t, 'direct-collect-route-batch', normal)
  assert.ok(run.ok)
  run.hourly()
  for (const file of ['summary', 'daily']) {
    const total = run.json('out/' + file + '.json').find((row) => row.scope === 'total')
    assert.deepEqual([total.value_usd, total.pnl_usd], [3507, 6.99])
  }
})

for (const [name, overrides, label] of [
  ['different run', { GITHUB_RUN_ID: '123456790' }, gate],
  ['rerun of selected run', { GITHUB_RUN_ATTEMPT: '2' }, gate],
  ['ordinary push', { GITHUB_EVENT_NAME: 'push', AERO_COLLECT_DIAGNOSTIC: 'scheduled' }, gate],
  ['normal GitHub schedule with standing configuration', { GITHUB_EVENT_NAME: 'schedule', AERO_COLLECT_DIAGNOSTIC: 'scheduled' }, diagnostic()],
]) test(name, (t) => {
  const run = replay(t, 'normal', { ...normal, ...overrides })
  run.rejectNext('direct-collect-route-batch-existing', { hourly: true, diagnostic: label, reason: /unverified direct collect/ })
})
