import test from 'node:test'
import assert from 'node:assert/strict'
import { toEventSelector, toFunctionSelector } from 'viem'
import { CHAINS } from '../lib/config.mjs'
import { TOPIC as T } from '../lib/abi.mjs'
import { settlements } from '../diag/settlements.mjs'
import { buildLedger } from '../lib/ledger.mjs'
import { linkDirectCollects } from '../lib/collect.mjs'
import { reconcileEvent, ReconciliationError } from '../lib/reconcile.mjs'

const w = (...ns) => '0x' + ns.map(n => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0')).join('')
const [owner, pool, other] = ['1','2','3'].map(n => '0x' + n.repeat(40))
const npm = '0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53'
const chain = { ...CHAINS.base, scanFromBlock: 99 }
const [token0, token1] = Object.keys(chain.tokens).sort()
const pair = { pool, token0, token1, tickLower: -100, tickUpper: 100 }
const wallet = { address: owner, key: 'a' }
const log = (address, data, kind, ...args) => ({ address, data, topics: [kind, ...args.map(n => w(n))] })
const tx = (block, ...logs) => ({ block, hash: w(block), index: 0, status: 'success', from: owner, to: npm,
  gasCost: '1', value: '0', eth: { [owner]: { legs: [], delta: '-1' } },
  logs: logs.map((l, logIndex) => ({ ...l, logIndex })) })

function fixture(a = 8, b = 11) {
  const mint = tx(100, log(npm, '0x', T.Transfer, 0, owner, 9), log(npm, w(40, 10, 20), T.IncreaseLiquidity, 9))
  const claim = tx(102, log(pool, w(0,0,0), T.PoolBurn, npm, -100, 100),
    log(token0, w(7), T.Transfer, pool, owner), log(token1, w(11), T.Transfer, pool, owner),
    log(pool, w(owner,7,11), T.PoolCollect, npm, -100, 100),
    log(npm, w(9), toEventSelector('MetadataUpdate(uint256)')), log(npm, w(owner,a,b), T.Collect, 9))
  claim.selector = toFunctionSelector('collect((uint256,address,uint128,uint128))')
  const receipts = { [mint.hash]: mint, [claim.hash]: claim }
  const ledger = buildLedger({ txs: receipts, wallets: { a: { openingBlock: 99, openingEth: '1' } } },
    () => 'contract', { chain, wallets: [wallet] })
  for (const e of ledger.a.events) Object.assign(e, { chain: chain.key, chainBlock: e.block })
  const event = ledger.a.events.find(e => e.hash === claim.hash)
  const rc = { transactionHash: claim.hash, status: 'success', from: owner, to: npm, blockNumber: 102n,
    transactionIndex: 0, blockHash: w(999), logs: structuredClone(claim.logs).map(l => ({ ...l, removed: false,
      transactionHash: claim.hash, blockNumber: 102n, transactionIndex: 0, blockHash: w(999) })) }
  const held = { npm, tokenId: '9', ...pair, tickSpacing: 100, liquidity: 40n, sqrtP: 2n**96n, tick: 0,
    amount0: 0n, amount1: 0n, pending: 0n, fees0: 0n, fees1: 0n, inRange: true, staked: false, gauge: null }
  const moments = { 99: { block: 99, positions: [], balances: { [token0]: 5n, [token1]: 9n } },
    105: { block: 105, positions: [held], balances: { [token0]: 12n, [token1]: 20n } } }
  const client = {
    getTransactionReceipt: () => rc,
    readContract({ functionName: f }) {
      return { ownerOf: owner, positions: [0n, owner, token0, token1, 100, -100, 100, 40n, 0n, 0n, 0n, 0n],
        getPool: pool, slot0: [held.sqrtP, 0] }[f]
    },
    simulateContract: () => ({ result: [0n, 0n] }),
  }
  const evidence = { through: 105, client, read: fn => fn(1000), owedAt: ledger.owedAt,
    snapshots: new Map([[owner, moments]]), positionDebt: new WeakMap([[held, [0n, 0n]]]),
    logRequest: ({ topics }) => Object.values(receipts).flatMap(r => r.logs.filter(l => l.address === npm &&
      topics.every((t,i) => !t || [t].flat().includes(l.topics[i]))).map(l => ({ ...l, removed: false,
        transactionHash: r.hash, blockHash: r === claim ? w(999) : w(r.block), blockNumber: w(r.block),
        transactionIndex: '0x0', logIndex: w(l.logIndex) }))) }
  return { event, receipts, claim, rc, moments, client, evidence, ledger,
    run: () => linkDirectCollects({ chain, wallets: [wallet], receipts, pairOf: () => pair, evidence, ledger }) }
}

test('direct self collect settles only exact cash, preserving manager evidence and principal', async () => {
  for (const [a,b] of [[8,11],[7,12],[7,11]]) {
    const f = fixture(a,b), before = structuredClone(f.receipts)
    const settle = () => reconcileEvent(f.event, { chain, wallet, flows: [], liquidity: [], owed: [], orders: [],
      fees: f.event.fees.map(fee => ({ ...fee, ...pair })) })
    if (a !== 7 || b !== 11) assert.throws(settle, ReconciliationError)
    await f.run()
    assert.deepEqual(f.receipts, before)
    assert.deepEqual(f.event.fees, [{ npm, tokenId: '9', amount0: 7n, amount1: 11n }])
    settle()
    const audit = () => settlements({ state: {txs: f.receipts}, CHAINS: {base: chain}, WALLETS: [wallet],
      codeCache: {}, pairSaved: {['base:'+npm+':9']: pair}, ledger: f.ledger, openingBlock: 99, head: 105 })
    const { fees } = audit().byWallet.get(wallet.key)
    assert.deepEqual(fees.map(x => [x.amount0,x.amount1]), [[7n,11n]])
    f.event.fees[0].amount0++
    assert.throws(audit, /BOOKS/)
  }
})

for (const [name, change] of Object.entries({
  balance: f => f.moments[105].balances[token0]++,
  snapshot: f => delete f.moments[99],
  extra: f => { f.receipts[w(103)] = tx(103, log(token1, w(1), T.Transfer, owner, other)) },
  wrongPool: f => { f.claim.logs[3].address = other },
  transfer: f => { f.claim.logs[1].data = w(8) },
  recipient: f => { f.claim.logs[2].topics[2] = w(other) },
  swapped: f => { [f.claim.logs[1].address, f.claim.logs[2].address] = [token1,token0] },
  metadata: f => { f.claim.logs[4].data = w(10) },
  principal: f => { f.claim.logs[0].data = w(1,1,1) },
  duplicate: f => { f.claim.logs.push({ ...f.claim.logs[5], logIndex: 6 }) },
  mixed: f => { f.claim.logs.push({ ...log(other,w(1),T.Transfer,other,owner), logIndex: 6 }) },
  selector: f => { f.claim.selector = '0x' },
  debt: f => { f.event.owed.push({npm,tokenId:'9',amount0:-1n,amount1:0n}) },
  wrongClaim: f => { f.event.fees[0].amount0++ },
  otherReceipt: f => { f.rc.transactionHash = w(450) },
  wrongBlock: f => { f.rc.blockHash = w(400); for (const l of f.rc.logs) l.blockHash = w(400) },
  zeroBlockIdentity: f => {
    f.rc.blockHash = w(0)
    for (const l of f.rc.logs) l.blockHash = w(0)
    zeroIndexHash(f, 102)
  },
  zeroMintBlock: f => zeroIndexHash(f, 100),
  otherChain: f => { f.event.chain = 'eth' },
  otherLogBlock: f => { f.rc.logs[1].blockNumber-- },
  otherLogHash: f => { f.rc.logs[1].blockHash = w(998) },
  missingLog: f => { f.rc.logs.pop() },
  nativeFlow: f => { f.claim.eth[owner].delta = '1' },
  heldByOther: f => replace(f, 'ownerOf', other),
  wrongFactoryPool: f => replace(f, 'getPool', other),
  missingState: f => replace(f, 'positions', null),
  residualDebt: f => replace(f, 'positions', [0n,owner,token0,token1,100,-100,100,40n,0n,0n,1n,0n]),
  hiddenPrincipal: f => {
    f.receipts[w(101)] = tx(101,log(npm,w(1,1,0),T.DecreaseLiquidity,9))
    f.ledger.owedAt.get(npm+':9').splice(1,0,{block:101,owed0:1n,owed1:0n})
  },
})) test('refuse ' + name, async () => {
  const f = fixture()
  change(f)
  const fees = structuredClone(f.event.fees)
  await assert.rejects(f.run(), ReconciliationError)
  assert.deepEqual(f.event.fees, fees)
})
function zeroIndexHash(f, block) {
  const read = f.evidence.logRequest
  f.evidence.logRequest = filter => read(filter).map(l =>
    Number(l.blockNumber) === block ? { ...l, blockHash: w(0) } : l)
}
function replace(f, name, value) {
  const read = f.client.readContract
  f.client.readContract = q => q.functionName === name ? value : read(q)
}
test('never tolerate excess cash, a larger gap or two shortfalls', async () => {
  for (const args of [[6,11],[9,11],[8,12]]) await assert.rejects(fixture(...args).run(), ReconciliationError)
})

test('a later rejected receipt cannot promote a staged cash correction', async () => {
  const f = fixture()
  f.receipts[w(103)] = tx(103, log(npm, w(owner,1,1), T.Collect, 10))
  const fees = structuredClone(f.event.fees)
  await assert.rejects(f.run(), ReconciliationError)
  assert.deepEqual(f.event.fees, fees)
})

test('an independent position debt cannot exceed the manager debit and then disappear', async () => {
  const f = fixture(), read = f.client.readContract
  f.client.readContract = q => {
    const result = read(q)
    if (q.functionName === 'positions' && q.blockNumber === 101n) result[10] = 9n
    return result
  }
  await assert.rejects(f.run(), ReconciliationError)
  assert.equal(f.event.fees[0].amount0, 8n)
})
