// Private staging only. The key and trusted tip never enter the directory,
// the scan cache or an environment variable. Losing the controller discards
// the job. An older directory alone can never authorize continuation.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { serialize, deserialize } from 'node:v8'

const purpose = 'aero/history-proof/v1'
const limit = 4 * 1024 * 1024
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

export function journal(parent, binding) {
  const root = randomBytes(32)
  const key = Buffer.from(hkdfSync('sha256', root, randomBytes(32), purpose, 32))
  root.fill(0)
  const dir = fs.mkdtempSync(path.join(parent, 'proof-'))
  const file = i => path.join(dir, String(i))
  const tips = [digest([purpose, binding])]
  const aad = i => serialize([purpose, binding, i, tips[i]])
  let closed = false

  function append(rows) {
    const i = tips.length - 1
    requireProof(!closed && i < 4 && rows.length > 0 && rows.length <= 256)
    const plain = serialize(rows)
    requireProof(plain.length <= limit)
    const iv = randomBytes(12)
    const enc = createCipheriv('aes-256-gcm', key, iv)
    enc.setAAD(aad(i))
    const data = Buffer.concat([iv, enc.update(plain), enc.final(), enc.getAuthTag()])
    const tmp = file(i) + '.part'
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true })
    requireProof(!fs.existsSync(file(i)))
    fs.renameSync(tmp, file(i))
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    tips.push(hash(data))
  }

  function *rows() {
    const count = tips.length - 1
    requireProof(!closed && fs.readdirSync(dir).length === count)
    for (let i = 0; i < count; i++) {
      const fd = fs.openSync(file(i), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      let data
      try {
        const st = fs.fstatSync(fd)
        requireProof(st.isFile() && st.nlink === 1 && st.size > 28 && st.size <= limit + 28)
        data = Buffer.alloc(st.size)
        requireProof(fs.readSync(fd, data) === data.length)
      } finally { fs.closeSync(fd) }
      requireProof(hash(data) === tips[i + 1])
      const dec = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      dec.setAAD(aad(i))
      dec.setAuthTag(data.subarray(-16))
      // Authenticate before deserializing any input, including BigInts.
      const chunk = deserialize(Buffer.concat([dec.update(data.subarray(12, -16)), dec.final()]))
      requireProof(Array.isArray(chunk) && chunk.length > 0 && chunk.length <= 256)
      yield* chunk
    }
  }
  return { append, rows, close() {
    closed = true
    key.fill(0)
    fs.rmSync(dir, { recursive: true, force: true })
  } }
}
