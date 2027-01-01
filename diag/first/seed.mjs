// Typed boundary after the existing networkless cache opener. Never export a
// config object, raw file, free text, account key, error, token label or URL.
export const need=x=>{if(!x)throw Error('OUTSIDE_SCHEMA')}
const match=re=>x=>{need(typeof x==='string'&&re.test(x));return x}
export const addr=match(/^0x[0-9a-f]{40}$/i),hash=match(/^0x[0-9a-f]{64}$/i)
export const hex=match(/^0x(?:[a-f0-9]{2}){0,65536}$/i)
const digits=match(/^-?[0-9]{1,80}$/), day=match(/^\d{4}-\d\d-\d\d$/)
export const num=x=>{need(Number.isSafeInteger(x));return x}
const bool=x=>{need(typeof x==='boolean');return x}
export const array=f=>x=>{need(Array.isArray(x));return x.map(v=>f(v))}
export const maybe=f=>x=>x==null?x:f(x)
const map=(k,v)=>x=>{
  need(x&&Object.getPrototypeOf(x)===Object.prototype)
  return Object.fromEntries(Object.entries(x).map(([a,b])=>[k(a),v(b)]))
}
export const pick=(x,spec)=>Object.fromEntries(Object.entries(spec).flatMap(([k,f])=>
  Object.hasOwn(x,k)?[[k,f(x[k])]]:[]))
const status=match(/^(success|reverted)$/)
export const log=l=>({address:addr(l.address),topics:array(hash)(l.topics),data:hex(l.data),logIndex:num(l.logIndex)})
const entry=x=>({delta:digits(x.delta),legs:array(t=>({cp:addr(t.cp),value:digits(t.value)}))(x.legs),
  ...pick(x,{traced:bool})})
function tx(x){
  return {hash:hash(x.hash),from:addr(x.from),to:maybe(addr)(x.to),block:num(x.block),ts:num(x.ts),
    index:num(x.index),value:digits(x.value),gasCost:digits(x.gasCost),status:status(x.status),
    selector:match(/^0x(?:[0-9a-f]{2}){0,4}$/i)(x.selector),logs:array(log)(x.logs),
    eth:map(addr,entry)(x.eth),...pick(x,{ethHint:array(addr)})}
}
const chains=['base','eth','op','arc']
const pos=p=>pick(p,{npm:addr,tokenId:digits,pool:addr,token0:addr,token1:addr,tickSpacing:num,tickLower:num,
  tickUpper:num,tick:num,sqrtP:digits,liquidity:digits,amount0:digits,amount1:digits,inRange:bool,staked:bool,
  gauge:maybe(addr),pending:digits,fees0:digits,fees1:digits})
function snap({posKey,snap:x}){
  const valid=/^(?:snap-v2|eth|op|arc|native-raw|deferred|0x[0-9a-f]{40}|\d{1,78})$/
  need(typeof posKey==='string'&&posKey.length<100000&&posKey.split(/[,:+]/).every(s=>s===''||valid.test(s)))
  return {posKey,snap:{block:num(x.block),balances:map(k=>k==='ETH'?k:addr(k),digits)(x.balances),
    positions:array(pos)(x.positions),deferred:digits(x.deferred),...pick(x,{nativeRaw:digits})}}
}
function prices(x){
  const [sources,feeds]=JSON.parse(x.sources)
  const feed=match(/^feed:0x[0-9a-f]{40}$/)
  const safe=map(match(/^(ethPool|aeroVamm|aeroClUsdc|aeroClWeth|aeroMarketFromBlock)$/),
    v=>typeof v==='number'?num(v):addr(v))(sources)
  return {sources:JSON.stringify([safe,array(feed)(feeds)]),prices:map(digits,v=>map(
    k=>['block','aero','usd','eth'].includes(k)?k:feed(k),n=>{need(n===null||Number.isFinite(n));return n})(v))(x.prices)}
}
export function project(req,overrides){
  need(req.code==='READY')
  const {wallets,chains:starts,startDay,scanFromBlock}=req.settings
  const ids=new Map(wallets.map(({key},i)=>[key,i]))
  need(ids.size===wallets.length&&ids.size>0&&ids.size<=256)
  const owners=wallets.map(w=>addr(w.address))
  const files={}, load=name=>JSON.parse(req.files[name+'.json'])
  for(const k of chains){
    const tail=k==='base'?'':'-'+k, name='scan'+tail, x=load(name)
    need(x.version===6&&!x.pending&&!x.relog?.length)
    const rows=wallets.map(({key,address})=>{
      const w=x.wallets[key]
      need(!w.behind&&w.address===address)
      return {address:addr(w.address),nonce:num(w.nonce),eth:digits(w.eth),
        openingBlock:num(w.openingBlock),openingEth:digits(w.openingEth)}
    })
    files[name]={version:6,scannedTo:num(x.scannedTo),wallets:rows,txs:map(hash,tx)(x.txs)}
    if(k!=='base'){
      const seed=load('seed'+tail)
      files['seed'+tail]={block:num(seed.block),byWallet:Object.fromEntries(owners.map(a=>
        [a,array(p=>pick(p,{npm:addr,tokenId:digits,wallet:addr,gauge:maybe(addr)}))(seed.byWallet[a])]))}
    }
    const time='timeline'+tail
    if(req.files[time+'.json'])files[time]=pick(load(time),{checkedTo:num,exactTo:num,
      dayEnds:map(day,num),ts:map(digits,num),before:map(digits,num)})
  }
  if(req.files['prices.json'])files.prices=prices(load('prices'))
  if(req.files['pairs.json'])files.pairs=map(match(/^(base|eth|op|arc):0x[0-9a-f]{40}:\d+$/),p=>
    pick(p,{token0:addr,token1:addr,pool:addr,tickLower:num,tickUpper:num}))(load('pairs'))
  if(req.files['code.json'])files.code=map(match(/^(_v|(?:gauge:)?(?:(?:base|eth|op|arc):)?0x[0-9a-f]{40}(?:@\d+)?)$/),
    v=>typeof v==='boolean'?v:typeof v==='number'?num(v):match(/^(eoa|contract)$/)(v))(load('code'))
  files.snapshots={}
  for(const [k,v] of Object.entries(req.files['snapshots.json']?load('snapshots'):{})){
    const parts=k.split(':'),key=parts.at(-2)
    if(!ids.has(key))continue
    need(parts.length===2||parts.length===3&&chains.includes(parts[0]))
    digits(parts.at(-1))
    parts[parts.length-2]='w'+ids.get(key)
    files.snapshots[parts.join(':')]=snap(v)
  }
  // Only the mapping of PUBLIC override entries to synthetic wallet slots.
  const roles=Object.values(overrides).map(o=>Object.keys(o).map(k=>ids.get(k)??-1))
  return {day:day(startDay),origin:num(scanFromBlock),owners,roles,files,
    starts:chains.slice(1).map(k=>pick(starts?.[k]??{},{scanFromBlock:maybe(num),startTs:maybe(num)}))}
}
export function restore(seed,overrides){
  const wallets=seed.owners.map((address,i)=>({key:'w'+i,label:'Wallet '+(i+1),address}))
  const settings={wallets,startDay:seed.day,scanFromBlock:seed.origin,
    chains:Object.fromEntries(seed.starts.map((v,i)=>[chains[i+1],v]))}
  const rules=Object.fromEntries(Object.entries(overrides).map(([id,o],i)=>[id,Object.fromEntries(
    Object.values(o).flatMap((v,j)=>seed.roles[i][j]===-1?[]:[[wallets[seed.roles[i][j]].key,v]]))]))
  const files={}
  for(const [k,v] of Object.entries(seed.files)){
    need(/^(?:snapshots|pairs|prices|code|(?:timeline|scan)(?:-eth|-op|-arc)?|seed-(?:eth|op|arc))$/.test(k))
    const x=k.startsWith('scan')?{...v,wallets:Object.fromEntries(wallets.map((w,i)=>[w.key,v.wallets[i]]))}:v
    files[k+'.json']=JSON.stringify(x)
  }
  return {settings,files,rules}
}
