import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {diagnose, CODES} from './event-diagnosis.mjs'

const leg = (n, cp = 'pool', asset = 'coin', extra = {}) => ({ asset, cp, amount:n, cls:'internal', ...extra })
const pair = (n, m = 0n) => ({token0:'coin', token1:'quote', amount0:n, amount1:m, pool:'pool'})
const base = {wallet:{address:'wallet'},chain:{tokens:{coin:{},quote:{}}, strategy:{venue:true},npms:{},rewardToken:'coin'}, flows:[], liquidity:[], fees:[], owed:[], orders:[]}
const run = (legs, opts, n, m = 0n) => diagnose({legs}, {...base,...opts}, new Map([['coin',n],['quote',m]]))
const expected = (code, exact = true, opposed = false) => ({code, exact, opposed})

test('LP and fee offsets use raw per-token amounts and cannot bridge assets', () => {
  const owed = [pair(-100n)], fees = [pair(7n)]
  assert.deepEqual(run([leg(100n)], {owed,fees}, -7n), expected('LP_FEES',true,true))
  assert.deepEqual(run([leg(7n)], {owed,fees}, -100n), expected('LP_PRINCIPAL',true,true))
  assert.deepEqual(run([leg(108n)], {owed,fees}, 1n), expected('LP_NET_DIFFERENCE',false,true))
  assert.deepEqual(run([leg(107n),leg(15n,'other')], {owed,fees},15n),expected('OTHER_THAN_POOL',true,true))
  assert.deepEqual(run([leg(107n),leg(-15n,'other')], {owed,fees},-15n),expected('OTHER_THAN_POOL',true,true))
  assert.deepEqual(run([leg(100n),leg(4n,'pool','quote')], {fees:[pair(100n,2n)]},0n,2n),expected('LP_NET_DIFFERENCE',false,true))
  assert.deepEqual(run([leg(5n)], {liquidity:[{...pair(4n),type:'decrease'}], owed:[pair(4n)]},5n),expected('POOL_LEGS',true,true))
})

test('excluded groups must exactly match every residual token, no coincidental partial matches', () => {
  for (const [flags, code] of [[{crossChain:true},'BRIDGE_OFFSET'],[{bridgeFee:true},'BRIDGE_OFFSET'],[{cls:'between'},'CAPITAL_OFFSET'],[{cls:'reward'},'REWARD_OFFSET'],[{unpricedSwap:true},'SWAP_OFFSET']]) {
    assert.deepEqual(run([leg(-5n),leg(5n,'payer','coin',flags)], {},-5n),expected(code))
    assert.deepEqual(run([leg(-5n),leg(5n,'payer','coin',flags),leg(1n,'payer','quote',flags)], {},-5n),expected('INTERNAL_LEGS'))
  }
  assert.deepEqual(run([leg(-5n),leg(5n,'payer','coin',{cls:'transfer'}),leg(5n,'payer','coin',{crossChain:true})], {},-5n),expected('MULTIPLE_OFFSETS',false))
})

test('escrow, strategy and synthetic routed legs', () => {
  const orders = [{asset:'coin',amount:-5n}]
  assert.deepEqual(run([], {orders},-5n),expected('ORDER_ESCROW'))
  assert.deepEqual(run([leg(-5n,'payer','coin',{fromOrder:true,cls:'transfer'})], {},5n),expected('ORDER_ROUTING'))
  assert.deepEqual(run([leg(4n,'venue')], {orders},-1n),expected('ORDER_NET_DIFFERENCE',false,true))
  assert.deepEqual(run([leg(-5n,'venue')], {},-5n),expected('STRATEGY_LEGS'))
  assert.deepEqual(run([leg(5n,'venue')], {},5n),expected('STRATEGY_LEGS'))
})

test('reject inconsistent, two-sided, balanced, malformed and unsafe inputs without echo', () => {
  const unsafe = '::warning::INJECT-SECRET\n'
  const unknown = expected('UNRESOLVED',false)
  for (const result of [run([], {},0n),run([leg(1n)],{},5n),run([leg(1n),leg(-1n,'x','quote')],{},1n,-1n),
    run([leg(5n,'x','coin',{cls:unsafe})],{},5n),run([leg(unsafe)],{},5n),diagnose(null, null, null),
    diagnose({get legs(){throw new Error(unsafe)}},base,new Map())]) assert.deepEqual(result,unknown)
  const code = run([leg(2n,unsafe)],{},2n)
  assert.deepEqual(code,expected('INTERNAL_LEGS'))
  assert.ok(CODES.includes(code.code))
  assert.ok(!JSON.stringify(code).includes(unsafe))
})

test('instrument real reconciliation in memory and stop exactly at one-sided gate', async () => {
  const src = readFileSync(new URL('../lib/reconcile.mjs',import.meta.url),'utf8')
  const edge = "if (sides(residual) === 1) reject('unexplained one-sided internal movement')"
  assert.equal(src.split(edge).length,2)
  const instrumented = "import { diagnose } from '" + new URL('./event-diagnosis.mjs',import.meta.url) + "'\n" + src.replace(edge,"if (sides(residual) === 1) return diagnose(event, arguments[1], residual)")
  const {reconcileEvent} = await import('data:text/javascript;base64,' + Buffer.from(instrumented).toString('base64'))
  const invoke = n => reconcileEvent({legs:[leg(n)],rewards:[]},{...base,owed:[pair(-100n)],fees:[pair(7n)]})
  assert.equal(invoke(107n),undefined)
  assert.deepEqual(invoke(108n),expected('LP_NET_DIFFERENCE',false,true))
  assert.deepEqual(invoke(100n),expected('LP_FEES',true,true))
  assert.throws(()=>reconcileEvent({legs:[leg(2n,'payer','coin',{cls:'transfer'})],rewards:[]},base),/payment missing from capital/)
})
