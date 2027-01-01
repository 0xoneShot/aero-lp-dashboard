// Encrypts the scan cache before it goes into the (public repository's) Actions cache, and back.
// The key is derived from AERO_CONFIG, which only this repository's workflows can read.
//   node scripts/cache-crypt.mjs seal          -> cache.enc from data/cache/*.json
//   node scripts/cache-crypt.mjs seal-requests -> requests.enc from data/cache/extras.json and the job's
//                                                 request key (secret.json) alone, saved right after the
//                                                 page's requests are read, so what was asked survives a
//                                                 run that later fails or times out
//   node scripts/cache-crypt.mjs open          -> data/cache/*.json from cache.enc, then from requests.enc
//                                                 extras.json if that copy is the newer (the store counts
//                                                 its writes, lib/requests.mjs) and secret.json if missing
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { storeOk } from '../lib/requests.mjs'
import { requireFirstAttempt, requireLatest } from '../lib/cache-generation.mjs'

const hourly = process.env.AERO_HOURLY_HISTORY === '1'
if (hourly && ['open','seal'].includes(process.argv[2])) requireFirstAttempt()
const generation = '@hourly-v1'
const inventoryHash = '@requests-sha256-v1'
const config = process.env.AERO_CONFIG
if (!config) throw new Error('AERO_CONFIG is not set')
const key = createHash('sha256').update(`aero-lp-dashboard cache v1\n${config}`).digest()
const DIR = 'data/cache', FILE = 'cache.enc', REQUESTS = 'requests.enc'

// The size of what is saved is public too (the Actions cache prints it), and it grows when a tracked wallet's
// transactions are stored: the text is filled with spaces to a whole number of `step` bytes before it is
// encrypted, so the size changes only when a step is crossed, not hour by hour. Spaces after the JSON read as
// nothing when it is opened, by this version or an earlier one.
function seal(files, out, step) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const text = Buffer.from(JSON.stringify(files))
  const padded = Buffer.alloc(Math.ceil(text.length / step) * step, 0x20)
  text.copy(padded)
  const ct = Buffer.concat([c.update(padded), c.final()])
  fs.writeFileSync(out+'.part', Buffer.concat([iv, c.getAuthTag(), ct]), {mode:0o600, flush:true})
  fs.renameSync(out+'.part',out)
}
function open(file, buf = fs.readFileSync(file)) {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
  d.setAuthTag(buf.subarray(12, 28))
  const text = Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
  // An error must not quote what was sealed (JSON.parse's own message does): the job's log is public.
  try { return JSON.parse(text) } catch { throw new Error(`${file} opened, but what is in it does not read as the files sealed into it`) }
}

function witness(files) {
  const proof = files['history-proof.json']
  fs.writeFileSync(DIR+'/.expected-proof',proof ? createHash('sha256').update(proof).digest('hex') : 'absent',{mode:0o600})
}

// A receipt is local to this runner and is never part of the saved JSON.
// Authenticate exactly the two blobs used by open, including the run/attempt.
const receipt = DIR + '/.current-pair'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function pair(scan, requests) {
  return sha(JSON.stringify([process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT,
    sha(scan), sha(requests)]))
}

function quickInputs(files, scan) {
  const matched = process.env.AERO_MATCHED_SCAN
  const requests = fs.readFileSync(REQUESTS)
  const legacy = !Object.hasOwn(files,generation) && !Object.hasOwn(files,'history-proof.json') &&
    !Object.hasOwn(files,inventoryHash)
  // Check both keys even during migration from the publisher without
  // inner history. New hourly seals also bind the exact request ciphertext.
  if (process.env.AERO_MATCHED_REQUESTS !== matched.replace(/^scan-cache-/, 'requests-') ||
      (!legacy && (files[generation] !== matched || files[inventoryHash] !== sha(requests)))) throw Error()
  open(REQUESTS,requests) // verify the encrypted envelope before either route
  return pair(scan,requests)
}

async function quickRoute() {
  // Apply the same read-only predicate as fresh before paying for a fresh
  // pass. Pending or invalid inner history never authorizes ledger output.
  const {startProof} = await import('../lib/hourly-proof.mjs')
  const {ReconciliationError} = await import('../lib/reconcile.mjs')
  const {CHAINS} = await import('../lib/config.mjs')
  try { startProof(CHAINS,true) }
  catch (e) {
    if (!(e instanceof ReconciliationError)) throw e
    fs.appendFileSync(process.env.GITHUB_OUTPUT,'current_only=1\n')
  }
}

if (process.argv[2] === 'current') {
  try {
    if (process.env.FULL !== 'false') throw Error()
    const scan = fs.readFileSync(FILE), access = fs.readFileSync(REQUESTS)
    if (process.env.GITHUB_ACTIONS === 'true') {
      requireFirstAttempt()
      if (fs.readFileSync(receipt,'utf8') !== pair(scan,access)) throw Error()
    }
    const cache = open(FILE,scan), requests = open(REQUESTS,access)
    for (const f of ['extras.json', 'secret.json']) {
      if (!cache[f] || cache[f] !== requests[f] || cache[f] !== fs.readFileSync(path.join(DIR, f), 'utf8')) throw Error()
    }
    const store = JSON.parse(cache['extras.json']), keys = JSON.parse(cache['secret.json'])
    if (!storeOk(store) || !Number.isSafeInteger(store.gen) || store.gen < 1 || keys.v !== 1 || !keys.jwk) throw Error()
    const { prepare } = await import('./current-job.mjs')
    await prepare(store, keys.pub)
  } catch { process.exitCode = 1 }
} else if (process.argv[2] === 'seal') {
  const files = Object.fromEntries(fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]))
  if (hourly) {
    if (process.env.UPDATE_OK !== 'true') {
      const prior = open(FILE)
      // Alerts still run on the old summary. Keep their delivery state,
      // requests and the private error, never the candidate scan/summary.
      for (const name of ['alerts','realized-alerts','extras','extras.bad','secret','last-error']) {
        const f = name + '.json'
        if (Object.hasOwn(files,f)) prior[f] = files[f]
      }
      if (fs.existsSync(DIR+'/.pending')) prior['history-proof.json'] = fs.readFileSync(DIR+'/.pending','utf8')
      for (const f of Object.keys(files)) delete files[f]
      Object.assign(files,prior)
    } else if (!files['history-proof.json']) throw Error('Hourly proof missing')
    files[generation] = 'scan-cache-' + process.env.GITHUB_RUN_ID + '-1'
    files[inventoryHash] = fs.existsSync(REQUESTS) ? sha(fs.readFileSync(REQUESTS)) : ''
  }
  seal(files, FILE, 1024 * 1024)
  if (hourly) witness(files)
  console.log(hourly ? 'sealed cache' : `sealed ${Object.keys(files).length} cache files`)
} else if (process.argv[2] === 'seal-requests') {
  const files = Object.fromEntries(['extras.json', 'secret.json'].filter((f) => fs.existsSync(path.join(DIR, f))).map((f) => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]))
  if (!files['extras.json']) { console.log('no requests to seal'); process.exit(0) }
  seal(files, REQUESTS, 16 * 1024)
  console.log('sealed the requests')
} else if (process.argv[2] === 'open') {
  fs.mkdirSync(DIR, { recursive: true })
  if (hourly && !fs.existsSync(FILE)) throw Error('Hourly checkpoint unavailable')
  let quick
  if (fs.existsSync(FILE)) {
    const scan = fs.readFileSync(FILE)
    const files = open(FILE,scan)
    if (hourly) {
      if (files['history-proof.json'] && !files[generation]) throw Error('Unbound checkpoint')
      await requireLatest(files[generation])
      if (process.env.FULL === 'false' && process.env.GITHUB_ACTIONS === 'true') {
        try { quick = quickInputs(files,scan) } catch { throw Error('Quick input unavailable') }
      }
      witness(files)
    }
    delete files[generation]
    delete files[inventoryHash]
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(DIR, path.basename(f)), text)
    console.log(hourly ? 'opened cache' : `opened ${Object.keys(files).length} cache files`)
  } else console.log('no cache to open')
  // Saved after the requests were read, so usually the newer copy; but a run whose requests step failed
  // saves only the cache, so whichever copy has seen more writes is kept. One this code cannot read never
  // replaces one it can, whatever its count.
  if (fs.existsSync(REQUESTS)) {
    try {
      const r = open(REQUESTS)
      const genOf = (text) => { try { const s = JSON.parse(text); return storeOk(s) ? s.gen ?? 0 : -1 } catch { return -1 } }
      const mine = path.join(DIR, 'extras.json')
      const here = fs.existsSync(mine) ? genOf(fs.readFileSync(mine, 'utf8')) : -1
      if (r['extras.json'] && genOf(r['extras.json']) >= here) { fs.writeFileSync(mine, r['extras.json']); console.log('opened the requests') }
      else console.log('the cache\'s copy of the requests is the newer')
      if (r['secret.json'] && !fs.existsSync(path.join(DIR, 'secret.json'))) fs.writeFileSync(path.join(DIR, 'secret.json'), r['secret.json'])
    } catch { console.log('requests could not be opened; the cache\'s copy is kept') }
  }
  if (quick) {
    try {
      await quickRoute()
      fs.writeFileSync(receipt, quick, {flag:'wx', mode:0o600})
    } catch { throw Error('Quick input unavailable') }
  }
} else {
  throw new Error('usage: cache-crypt.mjs seal|seal-requests|open')
}
