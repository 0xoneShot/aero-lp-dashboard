// Isolated decryptor. No network or relay, no filesystem output. Stdout goes
// exclusively to a second isolated container, never to the job console.
import { createDecipheriv, createHash } from 'node:crypto'
import fs from 'node:fs'
import { classify, more } from './classify.mjs'

function check(ok) { if (!ok) throw Error() }
const required = ['prices','snapshots','code','pairs','scan','timeline',
  ...['eth','op','arc'].flatMap(k => ['seed-', 'scan-', 'timeline-'].map(x => x+k))]
function open(input) {
  const i = input.indexOf(0)
  check(i > 0 && i <= 49152)
  const config = input.subarray(0,i), buf = input.subarray(i+1)
  check(buf.length > 28 && buf.length <= 256*1024*1024+28 && (buf.length-28) % (1024*1024) === 0)
  const key = createHash('sha256').update('aero-lp-dashboard cache v1\n').update(config).digest()
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0,12))
  key.fill(0)
  d.setAuthTag(buf.subarray(12,28))
  const data = d.update(buf.subarray(28))
  try {
    check(d.final().length === 0)
    const archive = JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(data))
    const code = classify(archive['last-error.json'])
    if (!more.has(code)) return {code}
    const {startDay,scanFromBlock,chains,wallets} = JSON.parse(config.toString('utf8'))
    check(/^\d{4}-\d\d-\d\d$/.test(startDay) && Number.isSafeInteger(scanFromBlock) && scanFromBlock > 0 &&
      Array.isArray(wallets) && wallets.length > 0 && wallets.length <= 256)
    const settings = {startDay, scanFromBlock, chains:{}, wallets:wallets.map(({key,address})=>{
      check(typeof key === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(key) && !(key in Object.prototype) &&
        typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address))
      return {key,address:address.toLowerCase()}
    })}
    for (const k of ['eth','op','arc']) {
      if (!chains?.[k]) continue
      const {scanFromBlock,startTs} = chains[k]
      check([scanFromBlock,startTs].every(n => n == null || (Number.isSafeInteger(n) && n > 0)))
      settings.chains[k] = {scanFromBlock,startTs}
    }
    const files = {}
    const keys = new Set(wallets.map(w=>w.key))
    check(keys.size === wallets.length)
    for (const name of required) {
      const file = name + '.json'
      if (typeof archive[file] !== 'string') return {code:'CHECKPOINT_UNAVAILABLE'}
      const v = JSON.parse(archive[file])
      if (/^scan/.test(name)) {
        check(v.txs && v.wallets)
        v.wallets = Object.fromEntries(Object.entries(v.wallets).filter(([k])=>keys.has(k)))
        v.txs = Object.fromEntries(Object.entries(v.txs).filter(([,r])=>!r.x))
        delete v.unopened
      }
      if (/^seed-/.test(name) && v.byWallet) {
        v.byWallet = Object.fromEntries(settings.wallets.map(({address})=>[address,v.byWallet[address]]))
      }
      files[file] = JSON.stringify(v)
    }
    return {code,settings,files}
  } finally { data.fill(0) }
}
let bytes
try {
  bytes = fs.readFileSync(0)
  process.stdout.write(JSON.stringify(open(bytes)))
} catch {
  process.stdout.write('{"code":"UNAVAILABLE"}')
} finally { bytes?.fill(0) }
