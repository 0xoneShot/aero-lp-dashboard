import { createHash } from 'node:crypto'
const requireProof = ok => { if (!ok) throw Error('Invalid history segment') }
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
// V8's serialized bytes also encode engine-specific array representations.
// Tag values explicitly. Sort record keys and unordered collections, retain
// array order, holes, BigInt and undefined. Reject unsupported identities.
function canonical(v) {
  if (v === null) return ['null']
  const type = typeof v
  if (type === 'undefined') return [type]
  if (type === 'number') return [type, Object.is(v,-0) ? '-0' : String(v)]
  if (['bigint','boolean','string'].includes(type)) return [type,String(v)]
  requireProof(type === 'object' && !Object.getOwnPropertySymbols(v).length)
  if (Array.isArray(v)) return ['array',Array.from({length:v.length}, (_,i) =>
    Object.hasOwn(v,i) ? canonical(v[i]) : ['hole'])]
  if (v instanceof Map || v instanceof Set)
    return [v instanceof Map ? 'map' : 'set', Array.from(v, x=>JSON.stringify(canonical(x))).sort()]
  if (v instanceof Uint8Array) return ['bytes',Buffer.from(v).toString('base64')]
  requireProof(Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
  return ['record',Object.keys(v).sort().map(k=>[k,canonical(v[k])])]
}
export const digest = value => hash(JSON.stringify(canonical(value)))
