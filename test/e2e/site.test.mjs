// Exercise the real build in a disposable directory. It replaces public/ on every run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decryptView, deriveView } from '../../lib/views.mjs'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

test('a single-wallet page excludes other scopes and alert-only cost links', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aero-site-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  for (const dir of ['site', 'dashboard', 'node_modules']) {
    fs.symlinkSync(here('../../' + dir), path.join(cwd, dir), 'dir')
  }
  const wallets = ['a', 'b'].map((key) => ({ key, label: key, address: '0x' + key.repeat(40) }))
  const summary = [{ scope: 'a', cost_from: { with: ['b'] } }, { scope: 'b' }]
  const daily = [{ scope: 'a', value: 7 }, { scope: 'b', value: 13 }]
  fs.mkdirSync(path.join(cwd, 'out'))
  for (const [id, rows] of Object.entries({ summary, daily })) {
    fs.writeFileSync(path.join(cwd, 'out', id + '.json'), JSON.stringify(rows))
  }
  execFileSync(process.execPath, [here('../../scripts/build-site.mjs')], {
    cwd, env: { AERO_CONFIG: JSON.stringify({ startDay: '2026-01-01', scanFromBlock: 1, wallets }) },
  })

  const [a, b] = wallets.map((w) => w.address)
  const { name } = await deriveView([a])
  const body = fs.readFileSync(path.join(cwd, 'public/data', name + '.json'), 'utf8')
  await assert.rejects(decryptView([b], body), { name: 'OperationError' })
  const view = await decryptView([a], body)
  assert.deepEqual(view.summary, [{ scope: 'a' }])
  assert.deepEqual(view.daily, [daily[0]])
})
