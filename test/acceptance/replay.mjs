// Only built-ins here. Loading config or prices in the runner could read local wallets or caches.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = (f) => fileURLToPath(new URL('../../' + f, import.meta.url))
export const [a, b] = ['a', 'b'].map((key) => '0x' + key.repeat(40))
export const config = {
  startDay: '2027-01-02', scanFromBlock: 56014926,
  wallets: [{ key: 'a', address: a, label: 'Alpha' }, { key: 'b', address: b, label: 'Beta' }],
  chains: Object.fromEntries(['eth', 'op', 'arc'].map((k) => [k, { startTs: 1798819200, scanFromBlock: 1000 }])),
}

export function replay(t, scenario = 'normal', workflow = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aero-replay-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const file = (name) => path.join(cwd, name)
  const json = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'))
  const options = structuredClone(config)
  if (scenario === 'midnight' || scenario === 'offset-days') {
    options.startDay = '2027-01-01'
    options.scanFromBlock -= 43200
    options.chains.op = { scanFromBlock: 500, startTs: 1798818200 }
  }
  if (scenario === 'quiet') options.scanFromBlock += 10
  const env = { ...workflow, AERO_CONFIG: JSON.stringify(options), TMPDIR: cwd }
  const chain = new URL('./chain.mjs', import.meta.url)
  const offline = { ...env, SCENARIO: scenario, NODE_OPTIONS: '--import=' + chain.href }
  function run(args, vars) {
    const r = spawnSync(process.execPath, args, { cwd, env: vars, encoding: 'utf8', timeout: 30_000 })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    return r
  }
  assert.equal(run(['-e', ''], { ...offline, SEED: '1' }).status, 0, 'synthetic scan setup')
  const cache = () => Object.fromEntries(fs.readdirSync(file('data/cache')).map((f) => [f, fs.readFileSync(file('data/cache/' + f))]))
  const out = () => Object.fromEntries(fs.readdirSync(file('out')).map((f) => [f, fs.readFileSync(file('out/' + f))]))
  const before = cache()
  const fresh = (vars) => run([here('src/update.mjs')], {
    ...vars, AERO_FRESH: '1', GITHUB_ACTIONS: 'true', AERO_TEST_CHECK: here('test/invariants.test.mjs'),
  })
  const result = fresh(offline)
  assert.deepEqual(cache(), before, 'fresh reads must leave every safe cache byte unchanged')
  assert.equal(result.stderr, '')
  assert.ok([0, 1].includes(result.status))
  const ok = result.status === 0
  assert.equal(result.stdout, ok ? '[update] the fresh pass went through\n'
    : '[update] the fresh pass failed: once more\n[update] the fresh pass failed: nothing of it is published\n')
  if (ok) {
    const curve = run(['--test', here('test/curve.test.mjs')], env)
    assert.equal(curve.status, 0, 'published curve consistency')
  }
  function hourly() {
    assert.ok(ok)
    const pass = run([here('src/update.mjs')], { ...offline, GITHUB_ACTIONS: 'true' })
    assert.equal(pass.status, 0, 'hourly pass')
    // The optional comparison RPCs fail in this fixture. No warning text
    // or pipeline progress can ride along with the successful cutoff.
    assert.equal(pass.stderr, '')
    assert.match(pass.stdout, /^\[update\] wrote out\/ as of \d{4}-\d\d-\d\d \d\d:\d\d CST\n$/)
    assert.equal(run(['--test', here('test/invariants.test.mjs')], offline).status, 0, 'hourly scan invariants')
  }
  const build = () => {
    assert.ok(ok, 'never build a failed pass')
    for (const dir of ['site', 'dashboard', 'node_modules']) fs.symlinkSync(here(dir), file(dir), 'dir')
    assert.equal(run([here('scripts/build-site.mjs')], env).status, 0)
    return file('public')
  }
  // Simulate the next refresh in the same installation. An invalid attempt
  // must leave the complete last good output available to the site builder.
  function rejectNext(next, { hourly = false, diagnostic, reason = /wallet balance does not match recorded movements/ } = {}) {
    assert.ok(ok)
    const previous = out()
    const vars = { ...offline, SCENARIO: next, GITHUB_STEP_SUMMARY: file('step-summary') }
    assert.equal(Object.keys(previous).length, 7)
    assert.equal(run(['-e', ''], { ...vars, SEED: '1' }).status, 0)
    const saved = cache()
    const attempt = fresh(vars)
    assert.equal(attempt.status, 1)
    assert.equal(attempt.stderr, '')
    assert.equal(attempt.stdout, '[update] the fresh pass failed: once more\n[update] the fresh pass failed: nothing of it is published\n')
    assert.deepEqual(out(), previous)
    assert.deepEqual(cache(), saved)
    if (hourly) {
      const hourlyPass = run([here('src/update.mjs')], { ...vars, GITHUB_ACTIONS: 'true' })
      assert.equal(hourlyPass.status, 1)
      assert.match(hourlyPass.stderr, /Accounting unavailable: transfer reconciliation failed/)
      assert.doesNotMatch(hourlyPass.stderr, /wallet balance does not match|ambiguous payment|one-sided internal|unverified direct collect|position history|position valuation/)
      if (diagnostic) {
        // The Actions step concatenates both streams. Only these exact lines
        // may reach it, and the CLI must never create a separate job summary.
        assert.equal(hourlyPass.stdout, '')
        assert.equal(hourlyPass.stderr, 'Accounting unavailable: transfer reconciliation failed [' + diagnostic + ']\n' +
          '(the whole text is in the encrypted cache: data/cache/last-error.json)\n')
        assert.ok(!fs.existsSync(vars.GITHUB_STEP_SUMMARY))
      }
      assert.match(json('data/cache/last-error.json').text, reason)
      assert.deepEqual(out(), previous)
      const kept = cache()
      for (const key of Object.keys(saved).filter((k) => k.startsWith('scan'))) assert.deepEqual(kept[key], saved[key])
      assert.deepEqual(kept['snapshots.json'], saved['snapshots.json'])
    }
  }
  function rejectGateway() {
    assert.ok(ok)
    const previous = out()
    const vars = { ...offline, SCENARIO: 'gateway-error' }
    assert.equal(run(['-e', ''], { ...vars, SEED: '1' }).status, 0)
    const saved = cache()
    const attempt = fresh(vars)
    assert.equal(attempt.status, 1)
    assert.equal(attempt.stderr, '')
    assert.equal(attempt.stdout, '[update] the fresh pass failed: once more\n[update] the fresh pass failed: nothing of it is published\n')
    assert.deepEqual(cache(), saved)
    assert.deepEqual(out(), previous)
    const pass = run([here('src/update.mjs')], { ...vars, GITHUB_ACTIONS: 'true' })
    assert.equal(pass.status, 1)
    assert.deepEqual(out(), previous)
    const record = json('data/cache/last-error.json').text
    assert.ok(record.includes('502: gateway-canary') && record.includes('pool-id=874931'), 'real RPC parser reached')
    const leaked = /gateway-canary|7\.21|demo-secret|header-canary|at fake|pool-id|874931|acacacac|::warning::|https?:|file:\/\//
    for (const stream of [pass.stdout, pass.stderr]) assert.equal(leaked.test(stream), false, 'gateway data on public stream')
    assert.equal(pass.stdout, '')
    assert.equal(pass.stderr, 'Update unavailable: unexpected failure\n(the whole text is in the encrypted cache: data/cache/last-error.json)\n')
  }
  // Stop the actual local update only once the scan validation child is waiting
  // for its archive balance. Its candidate would report $17 instead of $7.
  async function interruptNext(signal) {
    assert.ok(ok)
    const previous = out(), saved = cache()
    const vars = { ...offline, SCENARIO: 'changed', AERO_FRESH: '1', AERO_TEST_CHECK: here('test/invariants.test.mjs') }
    const p = spawn(process.execPath, [here('src/update.mjs')], { cwd, env: { ...vars, HOLD_CHECK: '1' }, stdio: 'ignore' })
    const exited = once(p, 'exit')
    const deadline = Date.now() + 25_000
    try {
      while (!fs.existsSync(file('checking'))) {
        assert.ok(p.exitCode === null && !p.signalCode && Date.now() < deadline, 'did not reach scan validation')
        await wait(25)
      }
      assert.ok(!isDeepStrictEqual(cache(), saved), 'the fresh scan was not exercised')
      const stages = fs.readdirSync(file('out')).filter((name) => name.startsWith('.fresh-'))
      assert.equal(stages.length, 1)
      assert.equal(json('out/' + stages[0] + '/summary.json').find((r) => r.scope === 'a').pnl_usd, 17)
      for (const [name, bytes] of Object.entries(previous)) assert.ok(fs.readFileSync(file('out/' + name)).equals(bytes), name)
      assert.ok(p.kill(signal))
      assert.deepEqual(await exited, [signal === 'SIGINT' ? 130 : 143, null])
    } finally {
      if (p.exitCode === null && !p.signalCode) { p.kill('SIGTERM'); await exited }
      fs.rmSync(file('checking'), { force: true })
    }
    assert.deepEqual(cache(), saved)
    assert.deepEqual(out(), previous)
    assert.ok(!fs.readdirSync(cwd).some((name) => name.startsWith('aero-kept-')))
    assert.equal(run([here('src/update.mjs')], vars).status, 0)
    assert.equal(json('out/summary.json').find((r) => r.scope === 'a').pnl_usd, 17)
    assert.deepEqual(cache(), saved)
  }
  // Independently check why the pass failed. The public fresh log must not
  // distinguish these causes. The diagnostic child still runs in scratch.
  function rejectedFor(reason) {
    assert.equal(ok, false)
    const child = run([here('src/update.mjs')], { ...offline, AERO_FRESH: '1', AERO_UPDATE_CHILD: '1' })
    assert.equal(child.status, 1)
    assert.ok(child.stderr.includes('Transfer reconciliation') && child.stderr.includes(reason), 'wrong rejection reason')
  }
  return { ok, build, json, hourly, rejectGateway, rejectNext, interruptNext, rejectedFor, hit: (name) => fs.existsSync(file(name)) }
}
