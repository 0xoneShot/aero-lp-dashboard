// The outer cache protects transport. The inner envelope also binds the
// proof to the exact *trusted* scan, independently of any pending pages.
import fs from 'node:fs'
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { serialize, deserialize } from 'node:v8'
import { ReconciliationError } from './reconcile.mjs'

const purpose = 'aero/hourly-manager-index/v1'
export const file = 'data/cache/history-proof.json'
export const limit = 2 * 1024 * 1024
export const invalid = () => new ReconciliationError('Transfer reconciliation failed: unverified position history', 'HISTORY')
export const check = ok => { if (!ok) throw invalid() }
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const hour = 3600000
// A short recovery retains its original four-attempt limit. Only sustained,
// authenticated progress in the two independent indexes can qualify for a
// longer bootstrap. Neither retries nor locally replayed pages earn credit.
const maxSlices = 80
function bounds(state) {
  const large = state.pending && state.pages > 256
  return {
    hours: state.pending ? (large ? 96 : 4) : 24,
    attempts: large ? Math.min(maxSlices,state.lastProgress + 4) : 4,
  }
}

// Never take a new configuration, scan generation, or reader implementation
// as authority for another job's progress. No untrusted deserialization.
function key() {
  check(process.env.AERO_CONFIG)
  const root = createHash('sha256').update('aero-lp-dashboard cache v1\n' + process.env.AERO_CONFIG).digest()
  try { return hkdfSync('sha256', root, '', purpose, 32) }
  finally { root.fill(0) }
}
function binding(chains) {
  const h = createHash('sha256').update(purpose)
  for (const name of ['hourly-proof','hourly-history','history-key','collect-events','mint-stake','collect-history','collect','abi','scan','config']) {
    h.update(hash(fs.readFileSync(new URL('./' + name + '.mjs', import.meta.url))))
  }
  for (const chain of Object.values(chains)) h.update(chain.key).update(hash(fs.readFileSync(chain.files.scan)))
  return h.digest()
}

function decode(aad, fresh) {
  if (fs.existsSync(file)) check(fs.statSync(file).size <= limit * 2)
  const expected = 'data/cache/.expected-proof'
  if (fs.existsSync(expected)) {
    const actual = fs.existsSync(file) ? hash(fs.readFileSync(file)) : 'absent'
    check(fs.readFileSync(expected,'utf8') === actual)
  }
  if (!fs.existsSync(file)) return
  const data = Buffer.from(JSON.parse(fs.readFileSync(file, 'utf8')), 'base64')
  check(data.length === limit + 28)
  const d = createDecipheriv('aes-256-gcm',key(),data.subarray(0,12))
  d.setAAD(aad)
  d.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([d.update(data.subarray(12,-16)), d.final()])
  const state = deserialize(plain.subarray(4,4 + plain.readUInt32BE()))
  check(state.v === 1 && state.chains instanceof Map && typeof state.pending === 'boolean')
  const age = Date.now() - state.started
  const {hours,attempts} = bounds(state)
  if (age >= hours * hour || state.slices >= attempts) {
    // An authenticated, terminal marker prevents automatic restarts.
    if (!fresh && state.chains.size) save({v:1,chains:new Map(),started:state.started,pending:true,slices:4},aad)
    throw invalid()
  }
  check(age >= 0)
  check(Number.isInteger(state.slices) && state.slices >= 0 && state.slices < attempts)
  return state
}
function save(state, aad) {
  const body = serialize(state)
  check(body.length <= limit - 4)
  const plain = Buffer.alloc(limit)
  plain.writeUInt32BE(body.length)
  body.copy(plain,4)
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm',key(),iv)
  c.setAAD(aad)
  const bytes = Buffer.concat([iv,c.update(plain),c.final(),c.getAuthTag()])
  const tmp = file + '.' + randomBytes(12).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(bytes.toString('base64')), {mode:0o600, flag:'wx', flush:true})
  fs.renameSync(tmp,file)
  if (state.pending) {
    // A subsequent npm test may still fail after the pipeline finishes.
    // Retain the reserved generation bound to the original scans for seal.
    fs.linkSync(file,tmp)
    fs.renameSync(tmp,'data/cache/.pending')
  }
}

// A fresh child can read a completed index only. No saves, even on failure.
// Reserve before dispatch. A killed child can lose new work, never promote
// it. A spent allowance remains terminal until explicit recovery.
let active
export function startProof(chains, fresh) {
  try {
    const base = binding(chains)
    const prior = decode(base,fresh)
    if (fresh) check(prior && !prior.pending)
    const state = prior ?? { v:1, chains:new Map() }
    if (!state.pending) Object.assign(state,{started:Date.now(),slices:0,pages:0,lastProgress:0})
    active = {
      state, fresh, continuing:Boolean(state.pending), advanced:0,
      reserve() {
        if (fresh) return
        state.pending = true
        state.slices++
        save(state,base)
      },
      checkpoint() {
        check(!fresh && state.pending && this.advanced >= 0 && this.advanced <= 256)
        state.pages += this.advanced
        if (this.advanced >= 64) state.lastProgress = state.slices
        save(state,base)
      },
      finish() {
        check(this.validated && !fresh)
        save({...state,pending:false,started:Date.now(),slices:0},binding(chains))
      },
    }
    return active
  } catch { throw invalid() }
}
export function session() { check(active); return active }

// Trusted files are replaced by rename in the pipeline. Retain descriptors
// so failed, interrupted or incomplete passes restore even newly created
// files. A hard kill cannot publish the working tree either: seal takes its
// trusted files from the original encrypted input on every workflow failure.
export async function hourlyRun(chains, fresh, run) {
  const job = startProof(chains,fresh)
  if (fresh) return run()
  const dirs = ['data/cache','out']
  const files = () => dirs.flatMap(d=>fs.existsSync(d) ?
    fs.readdirSync(d).filter(n=>n.endsWith('.json')).map(n=>d+'/'+n) : []).filter(f=>f !== file)
  const before = new Map()
  let done = false
  function rollback() {
    if (done) return
    done = true
    for (const name of files()) if (!before.has(name)) fs.unlinkSync(name)
    for (const [name,fd] of before) {
      if (fs.existsSync(name) && fs.statSync(name).ino === fs.fstatSync(fd).ino) continue
      fs.writeFileSync(name+'.back',fs.readFileSync(fd),{mode:0o600})
      fs.renameSync(name+'.back',name)
    }
  }
  const stop = signal => {
    try { rollback() } finally { process.exit(signal === 'SIGTERM' ? 143 : 130) }
  }
  try {
    for (const name of files()) before.set(name,fs.openSync(name,'r'))
    for (const sig of ['SIGINT','SIGTERM']) process.on(sig,stop)
    try {
      const result = await run()
      job.finish()
      done = true
      return result
    } finally { rollback() }
  } finally {
    for (const sig of ['SIGINT','SIGTERM']) process.off(sig,stop)
    for (const fd of before.values()) fs.closeSync(fd)
  }
}
