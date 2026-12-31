// One job-wide allowance, no separate target phase. Charge all requests
// in a batch including unsuccessful calls and every retry before forwarding.
export function budget(now=Date.now) {
  const deadline=now()+1030000
  let left=24000, headers=16
  return {
    charge(body,heads) {
      const n=Array.isArray(body)?body.length:1
      if (!heads) headers-=n
      left-=n
      const ms=deadline-now()
      if (left<0 || headers<0 || ms<=0) throw Error()
      return Math.min(ms,30000)
    },
  }
}
