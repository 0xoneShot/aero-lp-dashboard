import test from 'node:test'
import assert from 'node:assert/strict'
import { TOPIC } from '../lib/abi.mjs'
import { collectHistory, collectReadBudget } from '../lib/collect-history.mjs'

const hex = (...values) => '0x' + values.map((v) => BigInt(v).toString(16).padStart(64, '0')).join('')
const [npm, owner, recipient, token0, token1] = ['1', '2', '3', '4', '5'].map((x) => '0x' + x.repeat(40))
const pair = { token0, token1, tickLower: -100, tickUpper: 100, pool: '0x' + '8'.repeat(40) }
const factory = '0x' + '9'.repeat(40)
const unit = 2n ** 96n
const gauge = '0x' + '6'.repeat(40), implementation = '0x' + '7'.repeat(40)
const movement = (from, to) => ({ address: npm, topics: [TOPIC.Transfer, hex(from), hex(to), hex(9)], data: '0x' })
const change = (topic, ...values) => ({ address: npm, topics: [topic, hex(9)], data: hex(...values) })
const tx = (block, index, ...logs) => ({
  block, index, hash: hex(block * 10 + index), to: npm, status: 'success',
  logs: logs.map((l, i) => ({ ...l, logIndex: 10 * index + i })),
})
const proofError = { message: 'Transfer reconciliation failed: unverified position history' }

function fixture({ sameBlock = false, laterClaim = false, burned = false, mixed = false, through = 110, exit } = {}) {
  const mint = tx(100, 0, movement(0, owner), change(TOPIC.IncreaseLiquidity, 50, 0, 500))
  const decrease = tx(sameBlock ? 102 : 101, 0, change(TOPIC.DecreaseLiquidity, 10, 0, 100))
  const receipt = tx(102, 3, change(TOPIC.Collect, recipient, 0, 107))
  const history = [mint, decrease]
  if (mixed) history.push(tx(102, 1, movement(owner, recipient)), tx(102, 2, movement(recipient, owner)))
  history.push(receipt)
  if (laterClaim) history.push(tx(102, 4, change(TOPIC.Collect, recipient, 0, 93)))
  if (exit) history.push(tx(105, 0, movement(owner, gauge), ...(exit === 'stake' ? [{
    address: gauge, topics: [TOPIC.GaugeDeposit, hex(owner), hex(owner), hex(9)], data: hex(40),
  }] : [])))
  if (burned) history.push(tx(105, 0, change(TOPIC.DecreaseLiquidity, 40, 0, 400),
    change(TOPIC.Collect, owner, 0, 400), movement(owner, 0)))
  const archive = history.flatMap((r) => r.logs.map((l) => ({
    ...structuredClone(l), transactionHash: r.hash, blockHash: hex(r.block), removed: false,
    blockNumber: hex(r.block), transactionIndex: hex(r.index), logIndex: hex(l.logIndex),
  })))
  const requests = [], states = []
  const target = { npm, tokenId: '9' }
  const event = { fees: [{ ...target, amount0: 0n, amount1: 7n }], owed: [{ ...target, amount0: 0n, amount1: -100n }] }
  const rows = history.map((r) => ({ block: r.block, owed0: 0n, owed1: r === decrease ? 100n : 0n }))
  const source = {
    chain: { scanFromBlock: 99, gaugeImpls: { [implementation]: true }, npms: { [npm]: { factory } } },
    through, receipts: Object.fromEntries(history.map((r) => [r.hash, r])),
    read: collectReadBudget(), owedAt: new Map([[npm + ':9', rows]]),
    closing: new Map([[owner, { block: through, positions: burned || exit === 'transfer' ? [] : [
      { ...target, ...pair, tickSpacing: 100, tick: 0, sqrtP: unit, inRange: true, liquidity: 40n, amount0: 0n, amount1: 0n,
        pending: exit === 'stake' ? 5n : 0n, staked: exit === 'stake', gauge: exit === 'stake' ? gauge : null, fees0: 0n, fees1: 0n },
    ] }], [recipient, { block: through, positions: [] }]]),
    logRequest(filter) {
      const from = Number(filter.fromBlock), to = Number(filter.toBlock)
      requests.push([from, to])
      assert.equal(filter.address, npm)
      return archive.filter((l) => l.address === filter.address && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to &&
        filter.topics.every((v, i) => !v || [v].flat().includes(l.topics[i])))
    },
    client: {
      simulateContract({ functionName, account, blockNumber: block, args }) {
        assert.equal(functionName, 'collect')
        assert.equal(account, owner)
        assert.equal(args[0].tokenId, 9n)
        assert.equal(block, BigInt(through))
        states.push([block, functionName])
        return { result: [0n, 0n] }
      },
      getCode: () => exit === 'stake' ? '0x363d3d373d3d3d363d73' + implementation.slice(2) + '0'.repeat(30) : undefined,
      readContract({ blockNumber: block, functionName, address, args }) {
        states.push([block, functionName])
        assert.ok(!burned || block < 105n)
        if (functionName === 'ownerOf') return exit && block >= 105n ? gauge : owner
        if (functionName === 'getPool') {
          assert.equal(address, factory)
          assert.deepEqual(args, [token0, token1, 100])
          return pair.pool
        }
        if (functionName === 'slot0') { assert.equal(address, pair.pool); return [unit, 0] }
        if (functionName === 'earned') return 7n
        if (functionName === 'deferredEmissions') return 2n
        if (functionName === 'stakedContains') return address === gauge && args[0] === owner && args[1] === 9n && block === BigInt(through)
        const held = block < decrease.block ? 50n : 40n
        const owed = block >= decrease.block && block < receipt.block ? (laterClaim ? 200n : 103n) : 0n
        return [0n, owner, token0, token1, 100, -100, 100, held, 0n, 0n, 0n, owed]
      },
    },
  }
  source.snapshots = new Map([...source.closing].map(([address, s]) => [address, { [through]: s }]))
  source.positionDebt = new WeakMap(source.closing.get(owner).positions.map((x) => [x, [0n, 0n]]))
  const verify = collectHistory(source)
  const run = (route) => verify({ receipt, tokenId: '9', owner, event, pair, route, routeBlock: route && hex(receipt.block) })
  return { run, source, event, archive, rows, requests, states }
}

test('use chain-local transaction order and validate both endpoints and the cutoff once per NFT', async () => {
  for (const sameBlock of [false, true]) {
    const { run, requests, states } = fixture({ sameBlock })
    await run()
    await run()
    assert.deepEqual(requests, [[100, 110], [100, 110]])
    assert.deepEqual(states, [...[101n, 102n, 110n].flatMap((n) => [[n, 'ownerOf'], [n, 'positions']]),
      [110n, 'getPool'], [110n, 'slot0'], [110n, 'collect']])
  }
  // A round trip in the settlement block is invisible at both endpoints.
  await assert.rejects(fixture({ mixed: true }).run(), proofError)
})

test('a later collection in the same block cannot erase the first batch cap', async () => {
  // Booked debt of 200 includes 100 principal. The first payment of 107
  // leaves only fees. A second transaction clears them before the block ends.
  const claim = (cap) => fixture({ laterClaim: true }).run({ terms: { limits: [0n, cap], all: false } })
  await claim(107n)
  await assert.rejects(claim(108n), proofError)
})

test('identity, ordering, owed principal, fees and closing holdings are independent requirements', async () => {
  for (const mutate of [
    (f) => f.archive.splice(0, 1),
    (f) => f.archive.push(f.archive.at(-1)),
    (f) => { f.archive[1].removed = true },
    (f) => { f.archive[2].transactionIndex = hex(1) },
    (f) => { f.archive[1].blockHash = hex(123) },
    (f) => { f.archive[2].data = hex(10, 0, 99) },
    (f) => { f.rows[1].owed1 = 0n },
    (f) => { f.event.fees[0].amount1 = 107n },
    (f) => { f.event.owed = [] },
    (f) => {
      const original = f.source.client.readContract
      f.source.client.readContract = (args) => {
        const result = original(args)
        if (args.functionName === 'positions' && args.blockNumber === 101n) result[11] = 99n
        return result
      }
    },
    (f) => { f.source.snapshots.set(recipient, f.source.snapshots.get(owner)) },
    (f) => { f.source.closing.get(owner).positions = [] },
    (f) => { f.source.client.readContract = () => { throw new Error('synthetic private provider response') } },
    (f) => { f.source.logRequest = () => { throw new Error('synthetic private provider response') } },
    (f) => { f.archive.push({ ...f.archive[0], ...movement(owner, recipient), blockNumber: hex(108) }) },
  ]) {
    const f = fixture()
    mutate(f)
    await assert.rejects(f.run(), proofError)
  }
})

test('only a matched terminal burn after clearing principal and liquidity ends ownership', async () => {
  const f = fixture({ burned: true })
  await f.run()
  assert.deepEqual(f.states.at(-1), [104n, 'positions'])
  const bad = fixture({ burned: true })
  bad.archive.at(-3).data = hex(39, 0, 400)
  bad.source.receipts[hex(1050)].logs[0].data = hex(39, 0, 400)
  await assert.rejects(bad.run(), proofError)
})

test('the valued snapshot must agree with independent manager, pool and collect reads at the cutoff', async () => {
  for (const [field, value] of Object.entries({
    token0: token1, token1: token0, pool: gauge, tickSpacing: 10, tickLower: -200, tickUpper: 200,
    sqrtP: unit + 1n, tick: 1, liquidity: 39n, amount0: 1n, amount1: 1n, inRange: false, pending: 1n, fees0: 1n, fees1: 1n,
  })) {
    const f = fixture()
    f.source.closing.get(owner).positions[0][field] = value
    await assert.rejects(f.run(), proofError, field)
  }
  const stale = fixture()
  stale.source.closing.get(owner).block--
  await assert.rejects(stale.run(), proofError)
  const debt = fixture()
  debt.source.positionDebt.set(debt.source.closing.get(owner).positions[0], [0n, 1n])
  await assert.rejects(debt.run(), proofError)
  const moved = fixture({ exit: 'stake' })
  moved.source.closing.get(owner).positions[0].pending = 7n
  await assert.rejects(moved.run(), proofError)
})

test('a prior day retains its own principal, liquidity and range until collection', async () => {
  for (const change of [{}, { fees1: 99n }, { tickUpper: 200 }, { liquidity: 50n }]) {
    const f = fixture()
    const position = { ...f.source.closing.get(owner).positions[0], fees1: 107n, ...change }
    f.source.snapshots.get(owner)[101] = { block: 101, positions: [position] }
    if (Object.keys(change).length) await assert.rejects(f.run(), proofError)
    else await f.run()
  }
})

test('a later stake must be valued exactly once for the verified beneficiary, unlike an external transfer', async () => {
  await fixture({ exit: 'transfer' }).run()
  await fixture({ exit: 'stake' }).run()
  for (const mutate of [
    (s) => { s.closing.get(owner).positions = [] },
    (s) => { s.closing.get(recipient).positions = s.closing.get(owner).positions.splice(0) },
    (s) => { s.receipts[hex(1050)].logs.pop() },
    (s) => { s.client.getCode = () => undefined },
    (s) => {
      const original = s.client.readContract
      s.client.readContract = (p) => p.functionName === 'stakedContains' ? false : original(p)
    },
  ]) {
    const f = fixture({ exit: 'stake' })
    mutate(f.source)
    await assert.rejects(f.run(), proofError)
  }
})

test('range refusal covers both filters without gaps or retries beyond the shared budget', async () => {
  const long = fixture({ through: 50_100 })
  await long.run()
  assert.deepEqual(long.requests, [[100, 50_099], [100, 50_099], [50_100, 50_100], [50_100, 50_100]])
  const f = fixture({ through: 2100 })
  const normal = f.source.logRequest
  f.source.logRequest = (filter, ms, fallback) => {
    if (!fallback) throw new Error('range limit')
    return normal(filter)
  }
  await f.run()
  const chunks = [[100, 1099], [1100, 2099], [2100, 2100]]
  assert.deepEqual(f.requests, [...chunks, ...chunks])
  const exhausted = fixture({ through: 7_000_000 })
  await assert.rejects(exhausted.run(), proofError)
  assert.equal(exhausted.requests.length, 256)
})

test('a shared deadline caps individual log timeouts and stops new reads', async (t) => {
  let time = 1
  t.mock.method(performance, 'now', () => time)
  const read = collectReadBudget()
  assert.equal(await read((ms) => ms), 6000)
  time += 44_500
  assert.equal(await read((ms) => ms), 500)
  time += 500
  let started = false
  await assert.rejects(read(() => { started = true }), proofError)
  assert.equal(started, false)
})

test('both indexes cover every block after a range refusal and a failed backup', async () => {
  const f = fixture({ through: 500_100 })
  const normal = f.source.logRequest, attempts = [], covered = [[], []]
  f.source.logRequest = (filter, ms, fallback) => {
    const a = Number(filter.fromBlock), b = Number(filter.toBlock)
    attempts.push([a, b, fallback])
    if (b - a >= 10_000 || fallback) throw Error('range or provider unavailable')
    const list = covered[filter.topics[0] === TOPIC.Transfer ? 0 : 1]
    list.push([a, b])
    return normal(filter)
  }
  await f.run()
  assert.deepEqual(attempts.slice(0, 3), [[100, 50_099, false], [100, 10_099, true], [100, 10_099, false]])
  assert.equal(attempts.length, 104)
  for (const list of covered) {
    let next = 100
    for (const [from, to] of list) {
      assert.equal(from, next)
      assert.ok(to >= from && to - from < 10_000)
      next = to + 1
    }
    assert.equal(next, 500_101)
  }
})

test('failure in the middle retries only the uncovered window, including its boundaries', async () => {
  const f = fixture({ through: 2100 })
  const normal = f.source.logRequest, tries = []
  f.source.logRequest = (filter, ms, fallback) => {
    const from = Number(filter.fromBlock), to = Number(filter.toBlock)
    tries.push([from, to, fallback])
    if (to - from >= 1000 || (from === 1100 && fallback)) throw Error('unavailable')
    return normal(filter)
  }
  await f.run()
  assert.deepEqual(tries, [[100, 2100, false], [100, 1099, true], [1100, 2099, true], [1100, 2099, false],
    [2100, 2100, false], [100, 1099, false], [1100, 2099, false], [2100, 2100, false]])
})

test('do not shop for another response on malformed, missing, extra or contradictory evidence', async () => {
  for (const bad of [null, [], 'invalid', { truncated: true }, 'removed', 'duplicate', 'foreign']) {
    const f = fixture()
    const normal = f.source.logRequest
    let transfers = 0
    f.source.logRequest = filter => {
      const logs = normal(filter)
      if (filter.topics[0] !== TOPIC.Transfer || ++transfers > 1) return logs
      if (bad === 'removed') return [{ ...logs[0], removed: true }]
      if (bad === 'duplicate') return [...logs, ...logs]
      if (bad === 'foreign') return [{ ...logs[0], transactionHash: hex(999) }]
      return bad
    }
    await assert.rejects(f.run(), proofError)
    assert.equal(transfers, 1)
  }
})

test('retry waits and repeated reads stay inside the original shared deadline and call limit', async t => {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  for (const exhaust of ['calls', 'time']) {
    const f = fixture()
    if (exhaust === 'calls') for (let i = 0; i < 255; ++i) await f.source.read(() => 1)
    let issued = 0
    f.source.logRequest = () => {
      issued++
      if (exhaust === 'time') time += 44_900
      throw Error('unavailable')
    }
    await assert.rejects(f.run(), proofError)
    assert.equal(issued, 1)
  }
})

test('four chains with colliding IDs share only the budget, never pages or block identity', async () => {
  const shared = collectReadBudget()
  let reads = 0
  for (const id of [8453, 1, 10, 5042]) {
    // Two positions per chain, same heights, distinct transactions. Both
    // burn after settlement, so empty pages through the cutoff still count.
    const { source, archive, requests, event, rows } = fixture({ through: 1_200_099, burned: true })
    source.chain.id = id
    source.read = fn => { reads++; return shared(fn) }
    for (const tx of Object.values(source.receipts)) {
      const copy = structuredClone(tx)
      copy.index += 5
      copy.hash = hex(copy.block * 10 + copy.index)
      for (const l of copy.logs) {
        l.logIndex += 50
        l.topics[l.topics.length - 1] = hex(10)
        archive.push({ ...l, transactionHash: copy.hash, transactionIndex: hex(copy.index), logIndex: hex(l.logIndex),
          blockNumber: hex(copy.block), blockHash: hex(copy.block), removed: false })
      }
      source.receipts[copy.hash] = copy
    }
    for (const l of archive) l.blockHash = hex(id * 1000 + Number(l.blockNumber))
    source.owedAt.set(npm + ':10', rows)
    const verify = collectHistory(source)
    for (const tokenId of ['9', '10']) {
      const receipt = source.receipts[hex(tokenId === '9' ? 1023 : 1028)]
      const item = x => ({ ...x, tokenId })
      await verify({ receipt, tokenId, owner, pair, event: { fees: event.fees.map(item), owed: event.owed.map(item) } })
    }
    assert.equal(requests.length, 48)
    assert.deepEqual(requests.slice(-2), [[1_150_100, 1_200_099], [1_150_100, 1_200_099]])
  }
  assert.equal(reads, 240)
})
