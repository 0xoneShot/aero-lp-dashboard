// Local synthetic records only. Preserve raw units across the child boundary.
export const encode = x => JSON.stringify(x, (_, v) => typeof v === 'bigint' ? { $raw: String(v) } : v)
export const decode = x => JSON.parse(x, (_, v) => v && typeof v.$raw === 'string' ? BigInt(v.$raw) : v)

// One source allowance across pages and header reads. Time is monotonic,
// independent of the synthetic wall clock used to validate fresh heads.
export function sourceBudget(now = () => performance.now()) {
  const start = now()
  let calls = 0
  return () => {
    if (++calls > 256) throw Error('SOURCE_CALLS')
    if (now() - start >= 45000) throw Error('SOURCE_TIME')
    return calls
  }
}
