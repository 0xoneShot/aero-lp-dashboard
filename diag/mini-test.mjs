// Offline only, before any credential binding. Both cases use disposable scan files and the real truncated probe.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mode = process.argv[2]
if (!mode) {
  for (const name of ['baseline', 'one-sided']) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-synthetic-'))
    try {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], {
        cwd, env: { TMPDIR: cwd }, timeout: 30000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      })
      if (child.status !== 0 || child.stdout !== 'PASS') throw Error('synthetic probe failed')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }
} else {
  assert.ok(['baseline','one-sided'].includes(mode))
  assert.equal(process.cwd(), process.env.TMPDIR)
  assert.ok(path.basename(process.cwd()).startsWith('isolated-synthetic-'))
  assert.equal(fs.readdirSync('.').length, 0)
  let attempted = false
  const deny = () => { attempted = true; throw Error('offline only') }
  net.Socket.prototype.connect = deny
  globalThis.fetch = deny
  process.env.SEED = '1'
  process.env.SCENARIO = 'normal'
  process.env.AERO_CONFIG = JSON.stringify({
    startDay: '2027-01-02', scanFromBlock: 56014926,
    wallets: ['a','b'].map(key => ({ key, address: '0x' + key.repeat(40), label: key.toUpperCase() })),
    chains: Object.fromEntries(['eth','op','arc'].map(key => [key, { startTs: 1798819200, scanFromBlock: 1000 }])),
  })
  await import('../test/acceptance/chain.mjs')
  delete process.env.SEED
  // The earliest head is 12 seconds before the reference block. Arc has two blocks in that second.
  globalThis.range = {
    blocks: { base: 56036542, eth: 4599, op: 22608, arc: 87440 },
    through: { base: 56036521, eth: 4599, op: 22594, arc: 87377 },
  }
  if (mode === 'one-sided') {
    const { CHAINS, USDC } = await import('../lib/config.mjs')
    const chain = CHAINS.base
    const cp = Object.keys(chain.strategy).find(a => !chain.bridges[a] && !chain.bridgeCps?.[a] &&
      !chain.npms[a] && !chain.tokens[a] && !chain.orderFactories[a] && !chain.ethflow[a])
    assert.ok(cp)
    const scan = JSON.parse(fs.readFileSync(chain.files.scan, 'utf8'))
    const tx = Object.values(scan.txs).find(t => t.block === 56036427)
    assert.equal(tx.logs.length, 1)
    assert.equal(tx.logs[0].address, USDC)
    assert.equal(BigInt(tx.logs[0].data), 200_000000n)
    // Change only the transfer counterparty. The balances, amount, recipient and LP event all stay fixed.
    tx.logs[0].topics[1] = '0x' + cp.slice(2).padStart(64, '0')
    fs.writeFileSync(chain.files.scan, JSON.stringify(scan))
  }
  const stopped = Symbol()
  let result, calls = 0
  globalThis.stopAt = value => { calls++; result = value; throw stopped }
  try { await import('../src/probe.mjs') }
  catch (e) { if (e !== stopped) throw Error('unexpected probe failure') }
  assert.equal(attempted, false)
  assert.ok(!fs.existsSync('out') || fs.readdirSync('out').length === 0)
  if (mode === 'baseline') assert.equal(calls, 0)
  else {
    assert.equal(calls, 1)
    assert.ok(['STRATEGY_CONTRACT','STRATEGY_LEGS'].includes(result.code))
    assert.equal(result.exact, true)
    assert.equal(result.opposed, false)
  }
  process.stdout.write('PASS')
}
