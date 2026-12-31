const failures = ['UNAVAILABLE','CHECKPOINT_UNAVAILABLE','SCAN_UNAVAILABLE','RPC_UNAVAILABLE','DIFFERENT_GATE','NO_MATCH','LIMIT','INSUFFICIENT']
const choices = {
  plan: ['MINT_STAKE','WITH_SWEEP','WITH_FUND','OTHER','UNBOUND'],
  terms: ['LIMITS','EXACT','OTHER','UNKNOWN'],
  payment: ['PAIRED','REFUND','SURPLUS','EXTERNAL','MISMATCH','UNBOUND'],
  check: ['CLOSED','WALLET_ROUTER','UNSETTLED','UNKNOWN'],
  claim: ['ZERO_POKE','NONZERO','OTHER'],
  gas: ['ONLY','OTHER'],
  stake: ['BOUND','CONFLICT','UNVERIFIED'],
  lifecycle: ['HELD','WITHDRAWN','RESIZED','RESTAKED','MOVED','UNKNOWN'],
  history: ['MATCH','GAP','UNKNOWN'],
  side: ['NONE','VOTER','GAUGE','TAPE','VOTER_TAPE','UNBOUND','CONFLICT','UNMAPPED'],
}
export function clean(obj) {
  try {
    if (failures.includes(obj.code) && Object.keys(obj).length===1) return failures[failures.indexOf(obj.code)]
    if (Object.keys(obj).length!==Object.keys(choices).length) throw Error()
    return Object.entries(choices).map(([field,options])=>{
      const i=options.indexOf(obj[field])
      if (i<0) throw Error()
      return field.toUpperCase()+'='+options[i]
    }).join(' ')
  } catch { return 'UNAVAILABLE' }
}
export function filter(s) {
  try {
    if(failures.includes(s)) return clean({code:s})
    if(typeof s!=='string'||s.length>256) throw Error()
    const copy=clean(Object.fromEntries(s.split(' ').map(pair=>{
      const [k,v]=pair.split('=')
      return [k.toLowerCase(),v]
    })))
    return copy===s?copy:'UNAVAILABLE'
  } catch { return 'UNAVAILABLE' }
}
