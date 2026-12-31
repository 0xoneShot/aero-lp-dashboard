// No free-form error, position, block, count, chain or identifier.
export const lines = '25 36 37 40 42 60 68 86 90 95 102 113 115 118 122 143 157 161 163 175 177 182 187 203 205 212 216 217 222 225 227 233 235 236 237 244 264 267 269 279 282 285 291 293 295 351 358 365 366 370 377 380 387 390 400 403 409 412 415 422'.split(' ')
const location = ['HISTORY','ROUTE','HEADERS','SCAN', ...lines.map(n => 'L'+n)]
const cause = ['TIME','CALLS','MISMATCH','INDEX_GAP','INDEX_EXTRA','INDEX_BODY','LIMIT','FILTER','GATEWAY','TIMEOUT',
  'RPC_ERROR','MALFORMED','READ_FAILED','PAGE_CAP','HEADER_CAP','PAGE_GAP','RECEIPT','FORK','NO_MINT','MISSING_STATE']
const fixed = ['SYNTHETIC_FULL_OK','ISOLATED_FULL_OK','HOURLY_FAILED','FRESH_FAILED','TEST_FAILED','BUILD_FAILED','BROWSER_FAILED','BOOKS_FAILED','SOURCE_REPLAY_OK','UNAVAILABLE','CHECKPOINT_UNAVAILABLE','SCAN_UNAVAILABLE','RPC_UNAVAILABLE',
  'RELAY_DENIED','NO_TARGET','REPLAY_FAILED','JOB_CAP','ACCESS_DENIED','INSUFFICIENT']
export function filter(s) {
  if (fixed.includes(s)) return s
  if (typeof s !== 'string'||s.length>50) return 'INSUFFICIENT'
  const [a,b] = s.split(' ')
  if (location.includes(a) && cause.includes(b) && s===a+' '+b) return a+' '+b
  return 'INSUFFICIENT'
}
