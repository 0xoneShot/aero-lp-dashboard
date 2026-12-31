// Only built-ins here. Loading config or prices in the runner could read local wallets or caches.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = (f) => fileURLToPath(new URL('../../' + f, import.meta.url))
export const [a, b] = ['a', 'b'].map((key) => '0x' + key.repeat(40))
const config = {
  startDay: '2027-01-02', scanFromBlock: 56014926,
  wallets: [{ key: 'a', address: a, label: 'Alpha' }, { key: 'b', address: b, label: 'Beta' }],
  chains: Object.fromEntries(['eth', 'op', 'arc'].map((k) => [k, { startTs: 1798819200, scanFromBlock: 1000 }])),
}

export function replay(t, scenario = 'normal') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aero-replay-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const file = (name) => path.join(cwd, name)
  const json = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'))
  const options = structuredClone(config)
  if (scenario === 'midnight') {
    options.startDay = '2027-01-01'
    options.scanFromBlock -= 43200
    options.chains.op = { scanFromBlock: 500, startTs: 1798818200 }
  }
  const env = { AERO_CONFIG: JSON.stringify(options), TMPDIR: cwd }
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
  const before = cache()
  const result = run([here('src/update.mjs')], {
    ...offline, AERO_FRESH: '1', GITHUB_ACTIONS: 'true', AERO_TEST_CHECK: here('test/invariants.test.mjs'),
  })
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
  const build = () => {
    assert.ok(ok, 'never build a failed pass')
    for (const dir of ['site', 'dashboard', 'node_modules']) fs.symlinkSync(here(dir), file(dir), 'dir')
    assert.equal(run([here('scripts/build-site.mjs')], env).status, 0)
    return file('public')
  }
  return { ok, build, json, hit: (name) => fs.existsSync(file(name)) }
}
