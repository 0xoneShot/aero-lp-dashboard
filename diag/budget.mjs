// Charge each item before forwarding, including retries and batches.
// The header pass is a subset of the total, never a second allocation.
export function budget(now=Date.now) {
  const deadline=now()+1030000
  let left=24000, headers=16, audit=256, headsLeft=128, receiptsLeft=128, until=Infinity
  return {
    restrict() { until=Math.min(until,now()+45000) },
    resume() {
      if (until===Infinity || now()>=until) throw Error()
      until=Infinity // keep audit and total counters across both phases
    },
    charge(body,heads) {
      const n=Array.isArray(body)?body.length:1
      if (!heads) headers-=n
      if (until!==Infinity) {
        audit-=n
        for (const row of [body].flat()) {
          if(row?.method==='eth_getBlockByNumber' && --headsLeft<0) throw Error()
          if(row?.method==='eth_getTransactionReceipt' && --receiptsLeft<0) throw Error()
        }
      }
      left-=n
      const ms=Math.min(deadline,until)-now()
      if (left<0 || headers<0 || audit<0 || ms<=0) throw Error()
      return Math.min(ms,30000)
    },
  }
}
