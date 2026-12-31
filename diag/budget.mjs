// Charge each item before forwarding, including retries and batches.
// The header pass is a subset of the total, never a second allocation.
export function budget(now=Date.now) {
  const deadline=now()+1030000
  let left=24000, headers=16, audit=256, until=Infinity
  return {
    restrict() { until=Math.min(until,now()+45000) },
    charge(body,heads) {
      const n=Array.isArray(body)?body.length:1
      if (!heads) headers-=n
      if (until!==Infinity) audit-=n
      left-=n
      const ms=Math.min(deadline,until)-now()
      if (left<0 || headers<0 || audit<0 || ms<=0) throw Error()
      return Math.min(ms,30000)
    },
  }
}
