// Observations at the one-sided rejection only. No amounts, direction, identifiers or logs leave this function.
// exact: one group equals the whole residual, or an excluded group exactly offsets it, per asset.
// opposed: some residual asset has both signs of included terms. Neither proves intent or missing money.
export const CODES = Object.freeze([
  'INTERNAL_LEGS', 'STRATEGY_LEGS', 'POOL_LEGS', 'OTHER_THAN_POOL', 'LP_PRINCIPAL',
  'LP_FEES', 'ORDER_ESCROW', 'ORDER_ROUTING', 'LP_NET_DIFFERENCE', 'ORDER_NET_DIFFERENCE',
  'MIXED_NET_DIFFERENCE', 'BRIDGE_OFFSET', 'SWAP_OFFSET', 'CAPITAL_OFFSET',
  'REWARD_OFFSET', 'MULTIPLE_OFFSETS', 'UNRESOLVED',
])

export function diagnose(event, context, residual) {
  const unknown = { code: 'UNRESOLVED', exact: false, opposed: false }
  try {
    const { chain, liquidity, fees, owed, orders } = context
    const net = new Map(), groups = new Map(), excluded = new Map()
    const pools = new Set([...liquidity, ...fees, ...owed].map(x => x.pool).filter(Boolean))
    let opposed = false
    const add = (map, asset, n) => map.set(asset, (map.get(asset) ?? 0n) + n)
    const same = (map, sign = 1n) => [...new Set([...map.keys(), ...residual.keys()])].every(
      asset => (map.get(asset) ?? 0n) === sign * (residual.get(asset) ?? 0n))
    const part = (code, asset, n, into = groups) => {
      if (typeof n !== 'bigint' || typeof asset !== 'string') throw Error()
      if (!n) return
      if (!into.has(code)) into.set(code, new Map())
      add(into.get(code), asset, n)
      if (into === groups) {
        add(net, asset, n)
        if ((residual.get(asset) ?? 0n) * n < 0n) opposed = true
      }
    }
    for (const g of event.legs) {
      const { asset, amount, cls, cp } = g
      if (g.viaCollect) return unknown
      if (g.fromOrder) part('ORDER_ROUTING', asset, -amount)
      else if (g.crossChain || g.bridgeFee || cls === 'bridge') part('BRIDGE_OFFSET', asset, amount, excluded)
      else if (g.unpricedSwap) part('SWAP_OFFSET', asset, amount, excluded)
      else if (cls === 'transfer' || cls === 'between') part('CAPITAL_OFFSET', asset, amount, excluded)
      else if (cls === 'reward') part('REWARD_OFFSET', asset, amount, excluded)
      else if (cls === 'internal') {
        const code = pools.has(cp) ? 'POOL_LEGS' : chain.strategy?.[cp] || chain.npms?.[cp] ? 'STRATEGY_LEGS'
          : pools.size ? 'OTHER_THAN_POOL' : 'INTERNAL_LEGS'
        part(code, asset, amount)
      } else return unknown
    }
    const pair = (code, x, sign) => {
      if (chain.tokens[x.token0]) part(code, x.token0, sign * x.amount0)
      if (chain.tokens[x.token1]) part(code, x.token1, sign * x.amount1)
    }
    for (const x of liquidity) {
      if (!['increase', 'decrease'].includes(x.type)) return unknown
      pair('LP_PRINCIPAL', x, x.type === 'increase' ? 1n : -1n)
    }
    for (const x of owed) pair('LP_PRINCIPAL', x, 1n)
    for (const x of fees) pair('LP_FEES', x, -1n)
    for (const x of orders) part('ORDER_ESCROW', x.asset, x.amount)
    const live = [...net.keys()].filter(a => net.get(a) !== 0n)
    if (!same(net) || new Set(live.map(a => net.get(a) > 0n)).size !== 1) return unknown
    const result = (code, exact = false) => ({ code, exact, opposed })
    const offsets = [...excluded].filter(([, map]) => same(map, -1n))
    if (offsets.length > 1) return result('MULTIPLE_OFFSETS')
    if (offsets.length === 1) return result(offsets[0][0], true)
    const matches = [...groups].filter(([, map]) => same(map))
    if (matches.length > 1) return result('MULTIPLE_OFFSETS')
    if (matches.length === 1) return result(matches[0][0], true)
    const touches = code => live.some(a => groups.get(code)?.get(a))
    const lp = touches('LP_PRINCIPAL') || touches('LP_FEES')
    const order = touches('ORDER_ESCROW') || touches('ORDER_ROUTING')
    return result(lp && !order ? 'LP_NET_DIFFERENCE' : order && !lp ? 'ORDER_NET_DIFFERENCE' : 'MIXED_NET_DIFFERENCE')
  } catch {
    return unknown
  }
}
