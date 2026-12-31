const check = ok => { if (!ok) throw Error() }
// Counts individual JSON-RPC operations, including failed attempts and retries.
export function budget(now = Date.now) {
  const end = now()+1030000
  let left=24000, target, until=end, headers=16
  return {
    bind(t,heads) {
      check(!target && heads && ['base','op'].includes(t.key) && /^[0-9a-f]{64}$/.test(t.hash?.slice(2)) &&
        t.hash.startsWith('0x') && Number.isSafeInteger(t.block) && t.block>1 && t.block<=t.through &&
        Number.isSafeInteger(t.through) && t.through<=heads[t.key] && Object.keys(t).length===4)
      target=t
      until=Math.min(end,now()+90000)
      left=64
    },
    charge(key,body,heads) {
      const reads = Array.isArray(body) ? body : [body]
      if (!heads) headers-=reads.length
      left-=reads.length
      if (target) for (const {method,params:p} of reads) {
        check(key===target.key)
        if (method==='eth_getTransactionByHash') check(p[0]===target.hash)
        else if (method==='eth_getLogs') check(Number(p[0].fromBlock)>=target.block && Number(p[0].toBlock)<=target.through)
        else if (method==='eth_getBlockByNumber') check(!p[1] && Number(p[0])===target.block)
        else check(['eth_call','eth_getCode'].includes(method) &&
          [target.block-1,target.block,target.through].includes(Number(p[1])) && !p[0].from)
      }
      const ms=until-now()
      check(headers>=0 && left>=0 && ms>0)
      return Math.min(30000,ms)
    },
  }
}
