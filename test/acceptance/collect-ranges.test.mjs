import test from 'node:test'
import assert from 'node:assert/strict'
import { replay } from './replay.mjs'

test('nine positions under a 1000-block provider limit fit the shared budget with complete histories', t => {
  const restricted = replay(t, 'range-limit'), wide = replay(t, 'range-wide')
  assert.ok(restricted.ok && wide.ok)
  for (const [pass, cutoff] of [['fresh', 56036527], ['safe', 56036521]]) {
    if (pass === 'safe') {
      restricted.hourly()
      wide.hourly()
    }
    const pages = restricted.json(pass + '-pages.json')
    assert.equal(pages.length, 104) // Two groups; includes all six refused requests.
    assert.equal(pages.filter(p => p[4]).length, 6)
    for (let id = 1; id <= 9; id++) for (const kind of ['transfer', 'change']) {
      let next = 56015027 + 140 * (id - 1)
      for (const [type, from, to, ids, refused] of pages) {
        if (refused || type !== kind || !ids.includes(id)) continue
        assert.equal(from, next)
        assert.ok(to >= from && to - from < 1000)
        next = to + 1
      }
      assert.equal(next, cutoff + 1)
    }
    for (const name of ['attribution', 'daily', 'events', 'flows', 'holdings', 'positions', 'summary']) {
      const file = 'out/' + name + '.json'
      assert.deepEqual(restricted.json(file), wide.json(file))
    }
    // A starts with $5000; nine $500 LPs pay $7 each directly to B.
    // The $63 is internal between accounts, and income once in total.
    for (const name of ['daily', 'summary']) {
      const rows = restricted.json('out/' + name + '.json')
      assert.deepEqual(rows.map(r => [r.scope, r.invested_usd, r.value_usd, r.pnl_usd]),
        [['a', 4937, 5000, 63], ['b', 2563, 2563, 0], ['total', 7500, 7563, 63]])
    }
    const events = restricted.json('out/events.json').filter(x => x.kind === '收取手续费')
    assert.equal(events.length, 9)
    assert.ok(events.every(x => x.usd === 7 && x.scope === 'a'))
  }
})

test('a broken member, provider or last page preserves all seven reports and safe scans', async t => {
  const run = replay(t, 'range-wide')
  for (const fault of ['missing', 'duplicate', 'fork', 'alien', 'down', 'owner', 'tail']) {
    await t.test(fault, () => run.rejectNext('range-' + fault, {
      hourly: true, reason: /unverified position history/, diagnostic: 'HISTORY lib/collect-history.mjs#collectHistory',
    }))
  }
})
