// A new Aero V3 NFT can emit a zero Collect while entering the gauge.
// This is a complete, separate protocol path, never a list of ignorable topics.
import { decodeAbiParameters, encodeAbiParameters, parseAbiParameters, toEventSelector, toFunctionSelector } from 'viem'
import { TOPIC, erc20Abi, clPoolAbi, gaugeAbi } from './abi.mjs'

const router = '0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const manager = '0x4857db576ee0e45f10525ec59527bfd10beec60b'
const voter = '0x382409fad8503fbcdbb27a4211551fa03e884078'
const implementation = '0x89e91a960154b1ed6c093039a8f0725ab67d14e0'
const clone = '0x363d3d373d3d3d363d73' + implementation.slice(2) + '5af43d82803e903d91602b57fd5bf3'
const execute = toFunctionSelector('execute(bytes,bytes[],uint256)')
const mint = toEventSelector('Mint(address,address,int24,int24,uint128,uint256,uint256)')
const approval = toEventSelector('Approval(address,address,uint256)')
const metadata = toEventSelector('MetadataUpdate(uint256)')
const cap = toEventSelector('GaugeCapSettled(address,uint128,uint128,uint128,uint256)')
const settled = toEventSelector('GaugeSettled(uint256,uint256)')
const batch = toEventSelector('BatchExecuted(address)')
const outer = parseAbiParameters('bytes,bytes[],uint256')
const terms = parseAbiParameters('address,address,address,int24,int24,int24,uint8,uint256,uint8,uint256,bool,bool,uint256,uint256,address,uint160,uint256')
const stake = parseAbiParameters('address,bytes')
const check = ok => { if (!ok) throw Error() }
const word = n => '0x' + BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0')
const data = (...ns) => '0x' + ns.map(n => word(n).slice(2)).join('')
const field = (l, i) => BigInt('0x' + l.data.slice(2 + i * 64, 66 + i * 64))
const exact = (l, emitter, body, ...topics) => l?.address === emitter && l.data === body &&
  topics.length === l.topics.length && topics.every((v, i) => l.topics[i] === v)
const decode = (abi, raw) => {
  const args = decodeAbiParameters(abi, raw)
  check(encodeAbiParameters(abi, args) === raw)
  return args
}

async function plan({ chain, receipt: r, evidence, blockHash, pair }) {
  const tx = await evidence.read(() => evidence.client.getTransaction({ hash: r.hash }))
  check(tx.hash === r.hash && tx.blockHash.toLowerCase() === blockHash && tx.blockNumber === BigInt(r.block) &&
    tx.transactionIndex === r.index && tx.from.toLowerCase() === r.from && tx.to.toLowerCase() === router &&
    tx.chainId === chain.id && tx.value === 0n && tx.input.slice(0, 10) === execute && tx.input.length <= 4096)
  const [commands, inputs, deadline] = decode(outer, '0x' + tx.input.slice(10))
  check(commands === '0x2429' && inputs.length === 2 && deadline >= r.ts)
  const [factory, a, b, spacing, lo, hi, mode0, fund0, mode1, fund1, user0, user1, min0, min1, target, initial, until] = decode(terms, inputs[0])
  const [gauge, payload] = decode(stake, inputs[1])
  check(payload === word(0) && factory.toLowerCase() === chain.npms[manager].factory &&
    a.toLowerCase() === pair.token0 && b.toLowerCase() === pair.token1 && BigInt(a) < BigInt(b) &&
    spacing > 0 && lo === pair.tickLower && hi === pair.tickUpper && lo < hi && !(lo % spacing) && !(hi % spacing) &&
    target.toLowerCase() === router && initial === 0n && until >= r.ts && !mode0 && !mode1 &&
    (user0 || !fund0) && (user1 || !fund1))
  return { gauge: gauge.toLowerCase(), spacing, funds: [fund0, fund1], minimum: [min0, min1], pay: [user0, user1] }
}

// Require the whole sequence, including allowances, all token legs and the
// exact NFT. The zero burn / collect synchronizes metadata. It pays no fee.
function sequence({ logs, receipt: r, event, pair, lp }, { gauge, funds, minimum, pay }) {
  const owner = word(r.from), via = word(router), npm = word(manager), g = word(gauge), id = word(lp.tokenId)
  const coins = [pair.token0, pair.token1], used = [lp.amount0, lp.amount1]
  const { pool, tickLower, tickUpper } = pair
  const ticks = [word(tickLower), word(tickUpper)]
  const delta = lp.liquidity
  check(delta > 0n && delta < (1n << 127n) && BigInt(id) > 0n && (used[0] || used[1]))
  check(funds.some((v, k) => v > used[k]) && used.every((v, k) => v >= minimum[k] && v <= funds[k]))
  const change = funds.map((v, k) => v - used[k])
  const expected = []
  let j = 0
  const take = (...args) => check(exact(logs[j++], ...args))
  const permit = (coin, amount) => [coin, word(amount), approval, via, npm]
  for (const [k, coin] of coins.entries()) if (pay[k]) {
    take(coin, word(funds[k]), TOPIC.Transfer, owner, via)
    if (funds[k]) expected.push([coin, -funds[k]])
  }
  for (const [k, coin] of coins.entries()) take(...permit(coin, funds[k]))
  for (const [k, coin] of coins.entries()) if (used[k]) {
    // Some tokens emit the reduced allowance on transferFrom.
    const left = permit(coin, change[k])
    const before = exact(logs[j], ...left)
    if (before) j++
    take(coin, word(used[k]), TOPIC.Transfer, via, word(pool))
    if (!before && exact(logs[j], ...left)) j++
  }
  take(pool, data(manager, delta, ...used), mint, npm, ...ticks)
  take(manager, '0x', TOPIC.Transfer, word(0), via, id)
  take(manager, data(delta, ...used, tickLower, tickUpper), TOPIC.IncreaseLiquidityV3, id)
  for (const coin of coins) take(...permit(coin, 0))
  take(manager, '0x', approval, via, g, id)
  take(pool, data(0, 0, 0), TOPIC.PoolBurn, npm, ...ticks)
  take(pool, data(owner, 0, 0), TOPIC.PoolCollect, npm, ...ticks)
  take(manager, id, metadata)
  take(manager, data(owner, 0, 0), TOPIC.Collect, id)
  take(manager, '0x', approval, via, word(0), id)
  take(manager, '0x', TOPIC.Transfer, via, g, id)
  const vote = logs[j]
  check(/^0x(?:0{32}[0-9a-f]{32}){3}[0-9a-f]{64}$/.test(vote.data))
  take(voter, vote.data, cap, g)
  const accrual = logs[j]
  if (accrual.topics[0] === settled) {
    check(/^0x[0-9a-f]{128}$/.test(accrual.data) && field(accrual, 1) > 0n &&
      field(accrual, 1) <= field(accrual, 0) && field(accrual, 1) >= field(vote, 0))
    take(gauge, accrual.data, settled)
  } else check(!field(vote, 0))
  take(gauge, word(delta), TOPIC.GaugeDeposit, via, owner, id)
  for (const [k, coin] of coins.entries()) if (change[k]) {
    take(coin, word(change[k]), TOPIC.Transfer, via, owner)
    expected.push([coin, change[k]])
  }
  take(router, '0x', batch, owner)
  check(j === logs.length && event.legs.length === expected.length && event.legs.every((leg, i) =>
    leg.asset === expected[i][0] && leg.amount === expected[i][1] && leg.cp === router &&
    leg.cls === 'internal' && !leg.overridden && !leg.fromOrder && !leg.viaClaim))
}

// Other trades can change this pool's balance in the same block. Verify
// their independent token index too. The router must enter and leave the
// target with no inventory. A donation is not change from the payer.
async function balances({ logs, receipt: r, blockHash, pair, evidence }, coin, used) {
  const { client, read, logRequest } = evidence
  const actors = [r.from, router, pair.pool], topics = actors.map(word)
  const block = '0x' + r.block.toString(16)
  const balance = (a, n) => read(() => client.readContract({ address: coin, abi: erc20Abi,
    functionName: 'balanceOf', args: [a], blockNumber: BigInt(n) }))
  const current = await Promise.all(actors.map(a => balance(a, r.block - 1)))
  const closing = await Promise.all(actors.map(a => balance(a, r.block)))
  check(!current[1] && !closing[1] && current[0] - closing[0] === used)
  const all = new Map()
  for (const [i, filter] of [[1, [TOPIC.Transfer, topics]], [2, [TOPIC.Transfer, null, topics]]]) {
    const rows = await read(ms => logRequest({ address: coin, fromBlock: block, toBlock: block, topics: filter }, ms, false))
    check(Array.isArray(rows) && rows.length < 1000)
    for (const l of rows) {
      const n = Number(l.logIndex), index = Number(l.transactionIndex)
      check(l.removed === false && l.address.toLowerCase() === coin && l.blockHash === blockHash && Number(l.blockNumber) === r.block &&
        [l.logIndex, l.transactionIndex].every(t => /^0x[0-9a-f]+$/.test(t)) && [n, index].every(Number.isSafeInteger) &&
        /^0x[0-9a-f]{64}$/.test(l.transactionHash) && /^0x[0-9a-f]{64}$/.test(l.data) && l.topics.length === 3 &&
        l.topics[0] === TOPIC.Transfer && topics.includes(l.topics[i]) && l.topics.slice(1).every(t => /^0x0{24}[0-9a-f]{40}$/.test(t)))
      const prior = all.get(n)
      if (prior) check(i === 2 && prior.mask === 1 && prior.l.transactionHash === l.transactionHash &&
        prior.index === index && prior.l.data === l.data && prior.l.topics.every((t, k) => t === l.topics[k]))
      all.set(n, { l, index, mask: (prior?.mask ?? 0) | i })
    }
  }
  const target = logs.filter(l => l.address === coin && l.topics[0] === TOPIC.Transfer)
  let seen = 0
  for (const [n, { l, index, mask }] of [...all].sort(([a], [b]) => a - b)) {
    const from = topics.indexOf(l.topics[1]), to = topics.indexOf(l.topics[2]), amount = BigInt(l.data)
    check(mask === ((from < 0 ? 0 : 1) | (to < 0 ? 0 : 2)))
    if (index === r.index) {
      const t = target[seen++]
      check(l.transactionHash === r.hash && t?.logIndex === n && exact(t, coin, l.data, ...l.topics))
    } else {
      check(l.transactionHash !== r.hash && from !== 0 && to !== 0 && (index < r.index ? n < logs[0].logIndex : n > logs.at(-1).logIndex))
    }
    if (from >= 0) { current[from] -= amount; check(current[from] >= 0n) }
    if (to >= 0) current[to] += amount
    if (n < logs[0].logIndex || n > logs.at(-1).logIndex) check(current[1] === 0n)
  }
  check(seen === target.length && current.every((v, i) => v === closing[i]))
}

export async function proveMintStake(x) {
  const { chain, receipt: r, logs, npm, owner, event, blockHash, evidence, pair } = x
  try {
    check([8453, 10].includes(chain.id) && npm === manager && chain.strategy[router] && r.from === owner &&
      r.to === router && r.selector === execute && r.status === 'success' && r.value === '0' &&
      logs.length <= 48 && logs.every((l, i) => Number.isSafeInteger(l.logIndex) && l.logIndex === logs[0].logIndex + i) &&
      logs.at(-2)?.topics[0] === TOPIC.Transfer && logs.at(-2).topics[1] === word(router) && logs.at(-2).topics[2] === word(owner))
    const lp = event.lp[0]
    check(event.lp.length === 1 && lp.type === 'increase' && lp.npm === manager && !event.fees.length &&
      !event.owed.length && !event.nftMoves.length && !event.rewards.length && !event.bridge && event.own &&
      event.hash === r.hash && event.chainBlock === r.block && event.gas === BigInt(r.gasCost) &&
      r.eth?.[owner] && Object.entries(r.eth).every(([a, v]) => !v.legs.length && BigInt(v.delta) === (a === owner ? -event.gas : 0n)))
    check(chain.tokens[pair.token0] && chain.tokens[pair.token1] && BigInt(pair.pool))
    const spec = await plan(x)
    const { gauge } = spec
    check(chain.gaugeImpls[implementation] && new Set([owner, router, manager, gauge, pair.pool, pair.token0, pair.token1]).size === 7)
    const ctx = { ...x, lp }
    sequence(ctx, spec)
    const n = BigInt(r.block)
    const call = (address, abi, functionName, args = [], blockNumber = n) =>
      evidence.read(() => evidence.client.readContract({ address, abi, functionName, args, blockNumber }))
    const id = BigInt(lp.tokenId)
    const [code, poolGauge, gaugePool, before, after, header] = await Promise.all([
      evidence.read(() => evidence.client.getCode({ address: gauge, blockNumber: n })),
      call(pair.pool, clPoolAbi, 'gauge'), call(gauge, gaugeAbi, 'pool'),
      call(gauge, gaugeAbi, 'stakedContains', [owner, id], n - 1n), call(gauge, gaugeAbi, 'stakedContains', [owner, id]),
      evidence.read(() => evidence.client.getBlock({ blockNumber: n })),
    ])
    check(code === clone && poolGauge.toLowerCase() === gauge && gaugePool.toLowerCase() === pair.pool &&
      before === false && after === true && header.number === n && header.hash === blockHash && header.timestamp === BigInt(r.ts))
    await balances(ctx, pair.token0, lp.amount0)
    await balances(ctx, pair.token1, lp.amount1)
    return { gauge, router, spacing: spec.spacing }
  } catch { return null }
}

// This exit has two distinct pool owners. The first pair settles the
// gauge with zero value. The second returns exactly the removed principal.
export function exitShape(chain, r, logs, npm, pair) {
  const {pool, token0, token1, tickLower, tickUpper} = pair
  const gauge = logs[8].address, owner = word(r.from), via = word(router), g = word(gauge)
  const ticks = [word(tickLower), word(tickUpper)], id = logs[3].topics[1]
  check([8453, 1].includes(chain.id) && npm === manager && chain.strategy[router] && chain.gaugeImpls[implementation] &&
    chain.tokens[token0] && chain.tokens[token1] && r.to === router && r.selector === execute &&
    r.status === 'success' && r.value === '0' && BigInt(id) && id === word(id) &&
    new Set([r.from, router, manager, gauge, pool, token0, token1, voter]).size === 8 &&
    logs.every((l,i) => Number.isSafeInteger(l.logIndex) && l.logIndex >= 0 && l.logIndex === logs[0].logIndex+i))
  let i = 0
  const take = (...args) => check(exact(logs[i++], ...args))
  take(pool, data(0,0,0), TOPIC.PoolBurn, g, ...ticks)
  take(pool, data(owner,0,0), TOPIC.PoolCollect, g, ...ticks)
  take(manager, id, metadata)
  take(manager, data(owner,0,0), TOPIC.Collect, id)
  const vote = logs[i], accrual = logs[i+1]
  check(/^0x(?:0{32}[0-9a-f]{32}){3}[0-9a-f]{64}$/.test(vote.data) &&
    /^0x[0-9a-f]{128}$/.test(accrual.data) && field(accrual,1) > 0n &&
    field(accrual,1) <= field(accrual,0) && field(accrual,1) >= field(vote,0))
  take(voter, vote.data, cap, g)
  take(gauge, accrual.data, settled)
  take(manager, '0x', approval, g, word(0), id)
  take(manager, '0x', TOPIC.Transfer, g, via, id)
  const [liquidity, amount0, amount1] = [0,1,2].map(k => field(logs[11], k))
  check(liquidity && (amount0 || amount1) && [liquidity,amount0,amount1].every(n => n < 2n**128n))
  take(gauge, word(liquidity), TOPIC.GaugeWithdraw, via, owner, id)
  take(pool, data(liquidity,amount0,amount1), TOPIC.PoolBurn, word(manager), ...ticks)
  take(manager, id, metadata)
  take(manager, data(liquidity,amount0,amount1), TOPIC.DecreaseLiquidity, id)
  const legs = [[token0,amount0],[token1,amount1]].filter(([,amount]) => amount)
  for (const [coin,amount] of legs) take(coin, word(amount), TOPIC.Transfer, word(pool), owner)
  take(pool, data(owner,amount0,amount1), TOPIC.PoolCollect, word(manager), ...ticks)
  take(manager, id, metadata)
  take(manager, data(owner,amount0,amount1), TOPIC.Collect, id)
  take(manager, '0x', approval, via, word(0), id)
  take(manager, '0x', TOPIC.Transfer, via, word(0), id)
  take(router, '0x', batch, owner)
  check(i === logs.length)
  return {gauge,router,liquidity,amount0,amount1,legs,tokenId:BigInt(id).toString()}
}

export async function proveExit(chain, r, logs, npm, pair, event, evidence) {
  const exit = exitShape(chain,r,logs,npm,pair)
  const {gauge,tokenId,liquidity,amount0,amount1,legs} = exit
  const [lp] = event.lp
  check(event.lp.length === 1 && lp.npm === npm && lp.type === 'decrease' && lp.tokenId === tokenId &&
    lp.liquidity === liquidity && lp.amount0 === amount0 && lp.amount1 === amount1 &&
    event.own && event.chainBlock === r.block && !event.redirect && !event.fees.length && !event.owed.length &&
    !event.nftMoves.length && !event.rewards.length && !event.bridge && event.gas === BigInt(r.gasCost) &&
    r.eth?.[r.from] && Object.entries(r.eth).every(([a,v]) => !v.legs.length && BigInt(v.delta) === (a===r.from ? -event.gas : 0n)) &&
    event.legs.length === legs.length && event.legs.every((l,i) => l.asset === legs[i][0] && l.amount === legs[i][1] &&
      l.cp === pair.pool && l.cls === 'internal' && !l.overridden && !l.fromOrder && !l.viaClaim))
  const n = BigInt(r.block), args = [r.from,BigInt(tokenId)]
  const call = (address,abi,functionName,args=[],blockNumber=n) =>
    evidence.read(() => evidence.client.readContract({address,abi,functionName,args,blockNumber}))
  check(await evidence.read(() => evidence.client.getCode({address:gauge,blockNumber:n})) === clone &&
    (await call(pair.pool,clPoolAbi,'gauge')).toLowerCase() === gauge &&
    (await call(gauge,gaugeAbi,'pool')).toLowerCase() === pair.pool &&
    await call(gauge,gaugeAbi,'stakedContains',args,n-1n) === true &&
    await call(gauge,gaugeAbi,'stakedContains',args) === false)
  return exit
}
