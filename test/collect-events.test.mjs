import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { routeEventProof } from '../lib/collect-events.mjs'
import { TOPIC } from '../lib/abi.mjs'
import { ReconciliationError } from '../lib/reconcile.mjs'

const manager = '0x4857db576ee0e45f10525ec59527bfd10beec60b'
const v1 = '0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53'
const router = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const [owner, recipient, pool, factory, other, weth] = '123456'.split('').map((v) => '0x' + v.repeat(40))
const words = (...xs) => '0x' + xs.map((v) => BigInt(v).toString(16).padStart(64, '0')).join('')
const selector = toFunctionSelector('execute(bytes,bytes[],uint256)')
const metadata = toEventSelector('MetadataUpdate(uint256)')
const batch = toEventSelector('BatchExecuted(address)')
const approval = toEventSelector('Approval(address,address,uint256)')
const hash = words(100), blockHash = words(101)
const footer = { address: router, topics: [batch, words(owner)], data: '0x' }
const marker = { address: manager, topics: [metadata], data: words(9) }
const decrease = { address: manager, topics: [TOPIC.DecreaseLiquidity, words(9)], data: words(11, 1, 4) }
const claim = { address: manager, topics: [TOPIC.Collect, words(9)], data: words(recipient, 2, 7) }
const withdrawal = [{ address: pool, topics: [TOPIC.PoolBurn], data: decrease.data }, marker, decrease]
const payout = [{ address: pool, topics: [TOPIC.PoolCollect], data: claim.data }, marker, claim]
const commands = (ops, inputs, deadline = 100n) => selector +
  encodeAbiParameters(parseAbiParameters('bytes, bytes[], uint256'), [ops, inputs, deadline]).slice(2)
const pay = words(factory, 9, recipient, 2, 7), remove = words(factory, 9, 11, 1, 4, 100, 0)
const input = commands('0x2627', [remove, pay])

// The sub-check receives the complete ordered logs. The surrounding scan,
// actual token payments and previous report retention run in acceptance/.
async function verify({ id = 8453, npm = manager, to = router, sender = owner, tx = {},
  logs = [...withdrawal, ...payout, footer], read = true, fail = false } = {}) {
  const chain = { id, npms: { [npm]: { factory } }, strategy: { [router]: true }, weth, tokens: { [weth]: {} } }
  const receipt = { hash, ts: 100, block: 99, index: 3, from: sender, to, selector }
  let requests = 0
  const evidence = { read: (fn) => { requests++; return fn() }, client: {
    getTransaction: ({ hash: key }) => {
      if (fail) throw Error('secret-canary\n::warning::injected')
      return { hash: key, blockHash, blockNumber: 99n, transactionIndex: 3, chainId: id, value: 0n, from: owner, to, input, ...tx }
    },
  } }
  const proof = await routeEventProof({ chain, receipt, logs, blockHash, npm, owner, recipient, evidence })
  assert.equal(requests, Number(read))
  return proof
}

test('only verified manager deployments can pair ERC-4906 to a routed position', async () => {
  for (const [id, npm] of [[8453, manager], [1, manager], [10, manager], [5042, manager], [8453, v1], [10, v1], [8453, other]]) {
    const logs = payout.map((l) => l.address === manager ? { ...l, address: npm } : l)
    const proof = await verify({ id, npm, logs, read: false, to: other })
    assert.equal(proof.gate, npm === other || (npm === v1 && id !== 8453) ? 'EVENT_SET' : null)
  }
})

test('no duplicated, detached, indexed, misplaced, truncated or cross-position markers', async () => {
  const [burn] = withdrawal, [paid] = payout
  for (const logs of [
    [paid, claim], [marker, paid, claim], [paid, marker, marker, claim], [paid, marker, claim, marker],
    [paid, { ...marker, data: words(9, 9) }, claim], [paid, { ...marker, topics: [metadata, words(9)] }, claim],
    [paid, { ...marker, data: words(8) }, claim], [burn, decrease, ...payout],
    [burn, marker, { ...decrease, topics: [TOPIC.DecreaseLiquidity, words(8)] }, ...payout],
    [...withdrawal, ...withdrawal, ...payout], [...payout, ...withdrawal],
  ]) assert.equal((await verify({ logs, read: false, to: other })).gate, 'EVENT_METADATA')
})

test('only a matching first-level batch on a chain with verified command library can read input', async () => {
  assert.deepEqual(await verify({ id: 10 }), { gate: null, terms: { all: false, limits: [2n, 7n] } })
  assert.deepEqual(await verify({ logs: [...payout, footer], tx: { input: commands('0x27', [pay]) } }),
    { gate: null, terms: { all: false, limits: [2n, 7n] } })
  for (const bad of [
    { id: 1 }, { id: 5042 }, { sender: other }, { to: other }, { logs: payout },
    { logs: [...payout, footer, footer] }, { logs: [footer, ...payout] },
    { logs: [...payout, { ...footer, data: words(0) }] },
    { logs: [...payout, { ...footer, topics: [batch, words(other)] }] },
  ]) assert.equal((await verify({ ...bad, read: false })).gate, 'EVENT_BATCH')
})

test('the extra transaction read is bounded and cannot supply evidence for a different receipt', async () => {
  assert.deepEqual(await verify({ fail: true }), { gate: 'BATCH_INPUT' })
  for (const tx of [{ hash: words(0) }, { blockHash: words(0) }, { blockNumber: 98n }, { transactionIndex: 2 },
    { chainId: 1 }, { from: other }, { to: other }, { value: 1n }, { input: '0x' }]) {
    assert.deepEqual(await verify({ tx }), { gate: 'BATCH_INPUT' })
  }
})

test('reject sweeps, optional flags, incorrect terms, reordering, expiry and noncanonical inputs', async () => {
  for (const invalid of [
    input + '00', input.slice(0, -2), selector + 'ff'.repeat(96), selector + '00'.repeat(2048),
    commands('0x2627', [remove, pay], 99n), commands('0x2627', [remove, pay + '00']),
    commands('0x26a7', [remove, pay]), commands('0x262704', [remove, pay, '0x']),
    commands('0x2726', [pay, remove]), commands('0x27', [pay]), commands('0x2627', [remove]),
    ...[words(other, 9, recipient, 2, 7), words(factory, 8, recipient, 2, 7), words(factory, 0, recipient, 2, 7),
      words(factory, 9, other, 2, 7), words(factory, 9, recipient, 1, 7), words(factory, 9, recipient, 2, 6),
      words(factory, 9, recipient, 2n ** 128n, 7)].map((entry) => commands('0x2627', [remove, entry])),
    ...[words(other, 9, 11, 1, 4, 100, 0), words(factory, 8, 11, 1, 4, 100, 0), words(factory, 9, 10, 1, 4, 100, 0),
      words(factory, 9, 11, 2, 4, 100, 0), words(factory, 9, 11, 1, 5, 100, 0), words(factory, 9, 11, 1, 4, 99, 0),
      words(factory, 9, 11, 1, 4, 100, 2)].map((entry) => commands('0x2627', [entry, pay])),
  ]) assert.equal((await verify({ tx: { input: invalid } })).gate, 'BATCH_PLAN')
})

test('unknown emitters and mixed extra families stay unknown, recognized families only label rejections', async () => {
  const auth = { address: manager, topics: [approval, words(owner), words(router), words(9)], data: '0x' }
  const wrap = { address: weth, topics: [TOPIC.WethWithdrawal, words(owner)], data: words(2) }
  for (const [code, ...extra] of [
    ['EVENT_APPROVAL', auth], ['EVENT_TOKEN', wrap],
    ['EVENT_TOKEN', { address: weth, topics: [approval, words(owner), words(router)], data: words(3) }],
    ['EVENT_POSITION', { address: manager, topics: [TOPIC.IncreaseLiquidityV3, words(9)], data: words(1, 2, 3, 4, 5) }],
    ['EVENT_SET', auth, wrap], ['EVENT_SET', auth, { ...wrap, address: other }],
    ...[marker, footer, auth, wrap].map((l) => ['EVENT_SET', { ...l, address: other }]),
  ]) {
    const { gate } = await verify({ logs: [...payout, ...extra], read: false, to: other })
    assert.equal(gate, code)
    assert.equal(ReconciliationError.diagnostic(new ReconciliationError('secret-canary', gate)),
      code + ' lib/collect.mjs#linkDirectCollects')
  }
})
