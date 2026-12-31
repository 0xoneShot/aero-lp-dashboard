// No networking, relay or writable host mounts. Only the reader receives this
// private pipe. Authenticate before parsing. Never forward configuration text.
import {createDecipheriv,createHash} from 'node:crypto'
import fs from 'node:fs'
import {CHAINS,TOPIC} from './facts.mjs'
import {matchError} from './probe.mjs'
import {begin,end} from './scope.mjs'
const check=v=>{if(!v) throw Error()}
function select(config,files){
  const error=JSON.parse(files['last-error.json'])
  check(JSON.stringify({at:error.at,text:error.text})+'\n'===files['last-error.json'])
  matchError(error,begin,end)
  const settings=JSON.parse(config.toString('utf8'))
  check(Array.isArray(settings.wallets)&&settings.wallets.length>0&&settings.wallets.length<=256)
  const wallets=settings.wallets.map(({key,address})=>{
    check(typeof key==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(key) && !(key in Object.prototype) &&
          typeof address==='string' && /^0x[0-9a-fA-F]{40}$/.test(address))
    return {key,address:address.toLowerCase()}
  })
  const recipients=new Set(wallets.map(w=>'0x'+w.address.slice(2).padStart(64,'0')))
  check(recipients.size===wallets.length && new Set(wallets.map(w=>w.key)).size===wallets.length)
  const archive={'last-error.json':files['last-error.json']}
  for(const c of Object.values(CHAINS)){
    const scan=c.files.scan.split('/').pop(), time=c.files.timeline.split('/').pop()
    const s=JSON.parse(files[scan]), t=JSON.parse(files[time])
    check(s.version===6 && !s.pending && !s.relog?.length && Number.isSafeInteger(s.scannedTo) &&
          s.scannedTo>0 && s.txs && !Array.isArray(s.txs) && typeof s.txs==='object')
    const kept={}
    for(const w of wallets){
      const rec=s.wallets[w.key]
      check(rec.address===w.address && !rec.behind)
      kept[w.key]={address:rec.address}
    }
    const txs={}
    for(const [h,r] of Object.entries(s.txs)){
      if(r.x)continue
      check(/^0x[a-f0-9]{64}$/.test(h) && h===r.hash && Number.isSafeInteger(r.block) &&
            r.block>0 && r.block<=s.scannedTo && Array.isArray(r.logs))
      // A routed collect cannot be nominated without this exact manager event.
      if(c.npms[r.to] || !r.logs.some(l=>l.topics[0]===TOPIC.Collect && c.npms[l.address] &&
         recipients.has(l.data.slice(0,66).toLowerCase())))continue
      const {hash,block,index,status,from,to}=r
      const logs=r.logs.map(({address,topics,data,logIndex})=>({address,topics,data,logIndex}))
      txs[h]={hash,block,index,status,from,to,logs}
    }
    archive[scan]=JSON.stringify({version:s.version,scannedTo:s.scannedTo,wallets:kept,txs})
    archive[time]=JSON.stringify({checkedTo:t.checkedTo,ts:t.ts})
  }
  if(Object.hasOwn(files,'pairs.json')){
    const pairs=JSON.parse(files['pairs.json'])
    archive['pairs.json']=JSON.stringify(Object.fromEntries(Object.entries(pairs).map(([k,{pool,tickLower,tickUpper}])=>
      [k,{pool,tickLower,tickUpper}])))
  }
  return {wallets,archive}
}
function open(input){
  const i=input.indexOf(0)
  check(i>0 && i<=49152)
  const config=input.subarray(0,i), buf=input.subarray(i+1)
  check(buf.length>28 && buf.length<=256*1024*1024+28 && (buf.length-28)%(1024*1024)===0)
  const key=createHash('sha256').update('aero-lp-dashboard cache v1\n').update(config).digest()
  const d=createDecipheriv('aes-256-gcm',key,buf.subarray(0,12))
  key.fill(0)
  d.setAuthTag(buf.subarray(12,28))
  const data=d.update(buf.subarray(28))
  try {
    check(d.final().length===0)
    return select(config,JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(data)))
  } finally { data.fill(0) }
}
let input, body='{}'
try {
  input=fs.readFileSync(0)
  body=JSON.stringify(open(input))
} catch {} finally {input?.fill(0)}
process.stdout.write(body)
