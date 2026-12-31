import test from 'node:test'
import assert from 'node:assert/strict'
import { TOPIC } from '../lib/abi.mjs'
import { collectHistory, collectReadBudget } from '../lib/collect-history.mjs'

const hex = (...values) => '0x' + values.map((v) => BigInt(v).toString(16).padStart(64, '0')).join('')
const [npm, owner, recipient, token0, token1] = ['1', '2', '3', '4', '5'].map((x) => '0x' + x.repeat(40))
const pair = { token0, token1, tickLower: -100, tickUpper: 100 }
const gauge = '0x' + '6'.repeat(40), implementation = '0x' + '7'.repeat(40)
const movement = (from, to) => ({ address: npm, topics: [TOPIC.Transfer, hex(from), hex(to), hex(9)], data: '0x' })
const change = (topic, ...values) => ({ address: npm, topics: [topic, hex(9)], data: hex(...values) })
const tx = (block, index, ...logs) => ({
  block, index, hash: hex(block * 10 + index), to: npm, status: 'success',
  logs: logs.map((l, i) => ({ ...l, logIndex: 10 * index + i })),
})
const proofError = { message: 'Transfer reconciliation failed: unverified position history' }

function fixture({ sameBlock = false, burned = false, mixed = false, through = 110, exit } = {}) {
  const mint = tx(100, 0, movement(0, owner), change(TOPIC.IncreaseLiquidity, 50, 0, 500))
  const decrease = tx(sameBlock ? 102 : 101, 0, change(TOPIC.DecreaseLiquidity, 10, 0, 100))
  const receipt = tx(102, 3, change(TOPIC.Collect, recipient, 0, 107))
  const history = [mint, decrease]
  if (mixed) history.push(tx(102, 1, movement(owner, recipient)), tx(102, 2, movement(recipient, owner)))
  history.push(receipt)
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
    chain: { scanFromBlock: 99, gaugeImpls: { [implementation]: true } }, through, receipts: Object.fromEntries(history.map((r) => [r.hash, r])),
    read: collectReadBudget(), owedAt: new Map([[npm + ':9', rows]]),
    closing: new Map([[owner, { positions: burned || exit === 'transfer' ? [] : [
      { ...target, liquidity: 40n, ...(exit === 'stake' ? { staked: true, gauge } : {}) },
    ] }], [recipient, { positions: [] }]]),
    logRequest(filter) {
      const from = Number(filter.fromBlock), to = Number(filter.toBlock)
      requests.push([from, to])
      assert.equal(filter.address, npm)
      return archive.filter((l) => l.address === filter.address && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to &&
        filter.topics.every((v, i) => !v || [v].flat().includes(l.topics[i])))
    },
    client: {
      getCode: () => exit === 'stake' ? '0x363d3d373d3d3d363d73' + implementation.slice(2) + '0'.repeat(30) : undefined,
      readContract({ blockNumber: block, functionName, address, args }) {
        states.push([block, functionName])
        assert.ok(!burned || block < 105n)
        if (functionName === 'ownerOf') return exit && block >= 105n ? gauge : owner
        if (functionName === 'stakedContains') return address === gauge && args[0] === owner && args[1] === 9n && block === BigInt(through)
        const held = block < decrease.block ? 50n : 40n
        const owed = block >= decrease.block && block < receipt.block ? 103n : 0n // includes 3 accrued fees
        return [0n, owner, token0, token1, 100, -100, 100, held, 0n, 0n, 0n, owed]
      },
    },
  }
  const verify = collectHistory(source)
  const run = () => verify({ receipt, tokenId: '9', owner, event, pair })
  return { run, source, event, archive, rows, requests, states }
}

test('use chain-local transaction order and validate both endpoints and the cutoff once per NFT', async () => {
  for (const sameBlock of [false, true]) {
    const { run, requests, states } = fixture({ sameBlock })
    await run()
    await run()
    assert.deepEqual(requests, [[100, 110], [100, 110]])
    assert.deepEqual(states, [101n, 102n, 110n].flatMap((n) => [[n, 'ownerOf'], [n, 'positions']]))
  }
  // A round trip in the settlement block is invisible at both endpoints.
  await assert.rejects(fixture({ mixed: true }).run(), proofError)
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
    (f) => { f.source.closing.set(recipient, f.source.closing.get(owner)) },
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
