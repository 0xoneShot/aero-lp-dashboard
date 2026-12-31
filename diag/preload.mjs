// Only loaded inside the networkless container. The coordinator supplies
// a reduced configuration, never the cache key. No proxy in playback.
import fs from 'node:fs'
import net from 'node:net'
import { filter } from './safe.mjs'
import { tape } from '../test/acceptance/full/tape.mjs'
const { TMPDIR, PHASE, PLAY, SYNTHETIC }=process.env
const script=process.argv[1]?.split('/').at(-1)
const ordinary=process.env.AERO_HOURLY_HISTORY==='1'
const fixture=SYNTHETIC==='1'
const stop=reason=>{
  fs.writeFileSync('blocked',filter(reason))
  process.exit(96)
}
const rootOk=ordinary ? PLAY==='1' && /^\/work\/hourly-[1-5]$/.test(TMPDIR) : /^\/work\/(record|play)$/.test(TMPDIR)
if(['update.mjs','invariants.test.mjs'].includes(script) && (process.cwd()!==TMPDIR || !rootOk ||
  !/^(safe|fresh)(-test)?$/.test(PHASE))) process.exit(92)
if(fs.existsSync('blocked')) process.exit(91)
const connect=net.Socket.prototype.connect
const guardedConnect=net.Socket.prototype.connect=function(...args) {
  if (PLAY || (args[0]?.[0]??args[0])?.path!=='/relay/rpc') stop('RELAY_DENIED')
  return connect.apply(this,args)
}
globalThis.fetch=()=>stop('RELAY_DENIED')
if(['update.mjs','invariants.test.mjs'].includes(script)) {
  const prefix=PHASE+'-'+script
  const child=script==='update.mjs' && (!process.env.AERO_FRESH || process.env.AERO_UPDATE_CHILD)
  const {relay,viaRelay}=await import('./worker.mjs')
  if(!PLAY && fixture) {
    await import('../test/acceptance/chain.mjs')
    net.Socket.prototype.connect=guardedConnect
  }
  if(!PLAY && !fixture) globalThis.fetch=viaRelay
  if(PLAY) {
    const base=Number(fs.readFileSync(prefix+'.clock','utf8')), tick=performance.now()
    Date.now=()=>base+Math.floor(performance.now()-tick)
  } else if(child || script!=='update.mjs') fs.writeFileSync(prefix+'.clock',String(Date.now()),{flag:'wx'})
  const {broker,reference}=await import('./joint-source.mjs')
  const {encode}=await import('../test/acceptance/full/wire.mjs')
  if(ordinary && child) {
    globalThis.joint=broker(PHASE,stop)
    const clock=Date.now
    Date.now=()=>Math.max(clock(),Number(process.env.REPLAY_FLOOR))
    process.on('exit',()=>fs.writeFileSync('hourly.time',String(Date.now()),{flag:'wx'}))
    let charged=0
    globalThis.chargeSlice=()=>{
      if(++charged>256)stop('REPLAY_FAILED')
      fs.appendFileSync('hourly.calls','1')
    }
    globalThis.committedSlice=()=>{
      if(PHASE!=='safe')stop('REPLAY_FAILED')
      fs.writeFileSync('paused','1',{flag:'wx'})
    }
  }
  if(child || script!=='update.mjs') await tape(script,true)
  let context
  const chains=[]
  globalThis.startHistory=(groups,ctx)=>{
    context=ctx
    globalThis.insideHistory=true
    globalThis.joint?.begin(groups,ctx)
  }
  globalThis.endHistory=()=>{
    globalThis.joint?.end()
    globalThis.insideHistory=false
  }
  globalThis.extraHeads=key=>{
    const ns=[context.heads[key]]
    if(context.fresh){
      const prior=JSON.parse(fs.readFileSync('safe.cut','utf8'))
      ns.push(prior.heads[key],prior.through[key])
    }
    return ns
  }
  const through={}
  globalThis.keepEvidence=(group,byHeight)=>{
    through[group.chain.key]=group.evidence.through
    if(PLAY && !ordinary) {
      const compact=Object.fromEntries([...byHeight].map(([n,{number,hash,timestamp}])=>[n,{number,hash,timestamp}]))
      chains.push(reference(group,compact))
    }
  }
  let segments=0
  if (child && !ordinary) {
    const {enableSegments}=await import('../lib/history-segments.mjs')
    enableSegments({parent:TMPDIR,checkpoint(){segments++}})
  }
  globalThis.stopProof=stop
  let bound=false,stage='scan'
  const control=async msg=>{
    if(!PLAY && (await relay(msg)).toString()!=='true') stop('RELAY_DENIED')
  }
  // Switch before headOf(), never after it. Only the fresh child may
  // discover latest heads. Validation children cannot reopen this phase.
  if(child && PHASE==='fresh') {
    await control({phase:'fresh'})
    if(fixture && !PLAY) {
      const {CHAINS}=await import('../lib/config.mjs')
      const body={id:1,jsonrpc:'2.0',method:'eth_getBlockByNumber',params:['latest',false]}
      if(JSON.parse(await relay({url:CHAINS.eth.rpc.archive,body})).result!=='fixture') stop('RELAY_DENIED')
    }
  }
  globalThis.bindHeads=async blocks=>{
    if(bound) stop('RELAY_DENIED')
    const {CHAINS}=await import('../lib/config.mjs')
    for(const c of Object.values(CHAINS)) {
      const scanned=JSON.parse(fs.readFileSync(c.files.scan)).scannedTo
      if(!Number.isSafeInteger(blocks[c.key]) || blocks[c.key]<scanned) stop('CHECKPOINT_UNAVAILABLE')
    }
    await control({blocks})
    bound=true
  }
  globalThis.restrictRelay=async phase=>{
    if(!bound || !((phase==='headers' && stage==='scan')||(phase==='reports' && stage==='headers'))) stop('RELAY_DENIED')
    await control({phase})
    stage=phase
  }
  const headers={}, indexed=[], timestamps={}
  globalThis.recordHeader=(chain,height,hash,hasEvent,timestamp)=>{
    if(timestamp!==null) timestamps[chain]=timestamp
    const k=chain+':'+height
    if(headers[k] && headers[k]!==hash) stop('HEADERS FORK')
    headers[k]=hash
    if(hasEvent) indexed.push(k)
  }
  globalThis.proofCut=cut=>{
    if ((fixture && !ordinary && segments<2) || fs.readdirSync(TMPDIR).some(n=>n.startsWith('proof-'))) stop('INSUFFICIENT')
    if(stage!=='reports' || !Number.isSafeInteger(cut.cutoff)) stop('INSUFFICIENT')
    if(timestamps.base!==cut.cutoff || Object.keys(timestamps).length!==4) stop('HEADERS FORK')
    if(PLAY && !ordinary) fs.writeFileSync(PHASE+'.reference',encode({phase:PHASE,context,chains}),{flag:'wx',mode:0o600})
    fs.writeFileSync(PHASE+'.cut',JSON.stringify({...cut,through,headers,indexed:indexed.sort()}),{flag:'wx'})
  }
  globalThis.proofDone=()=>fs.writeFileSync(PHASE+'.done','1',{flag:'wx'})
}
