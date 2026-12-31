// No free-form error, position, block, count, chain or identifier.
export const lines = '24 35 36 39 41 54 60 77 81 86 93 104 106 109 111 125 138 142 144 156 158 163 168 184 186 193 197 198 203 207 209 215 217 218 219 226 246 249 251 261 264 267 273 275 277 298 305 312 313 317 324 327 334 337 347 350 356 359 362 369'.split(' ')
const location = ['HISTORY','ROUTE','HEADERS','SCAN', ...lines.map(n => 'L'+n)]
const cause = ['TIME','CALLS','MISMATCH','INDEX_GAP','INDEX_EXTRA','INDEX_BODY','LIMIT','FILTER','GATEWAY','TIMEOUT',
  'RPC_ERROR','MALFORMED','READ_FAILED','PAGE_CAP','HEADER_CAP','PAGE_GAP','RECEIPT','FORK','NO_MINT','MISSING_STATE']
const fixed = ['SOURCE_REPLAY_OK','UNAVAILABLE','CHECKPOINT_UNAVAILABLE','SCAN_UNAVAILABLE','RPC_UNAVAILABLE',
  'RELAY_DENIED','NO_TARGET','REPLAY_FAILED','JOB_CAP','ACCESS_DENIED','INSUFFICIENT']
export function filter(s) {
  if (fixed.includes(s)) return s
  if (typeof s !== 'string'||s.length>50) return 'INSUFFICIENT'
  const [a,b] = s.split(' ')
  if (location.includes(a) && cause.includes(b) && s===a+' '+b) return a+' '+b
  return 'INSUFFICIENT'
}
