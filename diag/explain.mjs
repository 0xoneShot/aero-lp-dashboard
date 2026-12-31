import { diagnose } from './event-diagnosis.mjs'
export function explain(event,context,residual) {
  const r = diagnose(event,context,residual)
  if (r.exact && ['INTERNAL_LEGS','STRATEGY_LEGS','OTHER_THAN_POOL'].includes(r.code)) {
    const causes = new Set(event.legs.filter(g => g.cls === 'internal' && !g.fromOrder &&
      !g.bridgeFee && !g.crossChain && !g.unpricedSwap && residual.get(g.asset))
      .map(g => g.overridden ? 'OVERRIDE_CLASS' : g.cause))
    if (causes.size === 1 && !causes.has(undefined)) r.code = [...causes][0]
  }
  return r
}
