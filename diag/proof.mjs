// Read-only inspection of one already rejected, fully linked receipt.
// This file has no way to return a decision to the financial pipeline.
import {decodeAbiParameters,encodeAbiParameters,parseAbiParameters,parseAbi,toEventSelector,toFunctionSelector} from 'viem'
import {TOPIC,erc20Abi,npmAbi,clPoolAbi,gaugeAbi,factoryAbi} from '../lib/abi.mjs'
import {custody,side} from '../lib/collect-diagnostic.mjs'
const router='0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const tape=toEventSelector('ObservationRecorded(address,uint8,uint8,uint32)')
const gaugeFactoryAbi=parseAbi(['function gaugeFactory() view returns (address)','function clGaugeTape() view returns (address)'])
const execute=toFunctionSelector('execute(bytes,bytes[],uint256)')
const lower=a=>a.toLowerCase()
const check=ok=>{if(!ok)throw Error()}
const word=n=>'0x'+BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,'0')
const val=(l,i)=>BigInt('0x'+l.data.slice(2+64*i,66+64*i))
const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i])
const decode=(t,data)=>{
  const abi=parseAbiParameters(t)
  const args=decodeAbiParameters(abi,data)
  check(encodeAbiParameters(abi,args)===data)
  return args
}
const tried=async fn=>{try{return await fn()}catch{return undefined}}
const terms='address,address,address,int24,int24,int24,uint8,uint256,uint8,uint256,bool,bool,uint256,uint256,address,uint160,uint256'
export function inspectInput(x,p,tx) {
  const {chain,npm,gauge,receipt:r,blockHash,inc}=x
  check(tx.hash===r.hash && tx.blockNumber===BigInt(r.block) && lower(tx.blockHash)===blockHash &&
    tx.transactionIndex===r.index && lower(tx.from)===r.from && lower(tx.to)===r.to && tx.value===0n &&
    (tx.chainId==null || tx.chainId===chain.id) && tx.input.slice(0,10)===r.selector && tx.input.length<=32778)
  if(r.to!==router || r.selector!==execute) return {plan:'OTHER'}
  const [cmd,args,deadline]=decode('bytes,bytes[],uint256','0x'+tx.input.slice(10))
  check(deadline>=r.ts && args.length<=16 && args.length*2+2===cmd.length)
  if(cmd!=='0x2429') return {plan:/^0x2429(04){1,2}$/.test(cmd)?'WITH_SWEEP':/^0x(0f){1,2}2429$/.test(cmd)?'WITH_FUND':'OTHER'}
  const [target,nft]=decode('address,bytes',args[1])
  const t=decode(terms,args[0])
  const ok=lower(target)===gauge && nft===word(0) && lower(t[0])===chain.npms[npm].factory &&
    lower(t[1])===p.token0 && lower(t[2])===p.token1 && same(t.slice(3,6),[p.tickSpacing,p.tickLower,p.tickUpper]) &&
    lower(t[14])===router && t[15]===0n && t[16]>=r.ts
  const funds=[t[7],t[9]]
  const limits=[0,1].every(k=>t[6+2*k]===0 && (t[10+k]||funds[k]===0n) &&
    funds[k]>=val(inc,k+1) && t[12+k]<=val(inc,k+1))
  return {plan:'MINT_STAKE', terms: !ok||!limits?'OTHER': t[12]||t[13]?'LIMITS':'EXACT', funds}
}
export function economics(x,p,plan) {
  const {npm,logs,inc,pool,claim,receipt:r,c,i,d,payout}=x
  const coins=[p.token0,p.token1], used=[val(inc,1),val(inc,2)]
  const rows=coins.map(()=>[0n,0n,0n,0n])
  let status, phase=-1
  const taken=new Set()
  for(const [j,l] of logs.entries()){
    if(l.topics[0]!==TOPIC.Transfer || l.address===npm && l.topics.length===4)continue
    const k=coins.indexOf(l.address)
    const leg=[[r.from,router],[router,pool],[pool,r.from],[router,r.from]]
      .findIndex(([a,b])=>same(l.topics,[TOPIC.Transfer,word(a),word(b)]))
    if(k<0||leg<0) { status='EXTERNAL'; continue }
    if(phase>leg || taken.has(leg+':'+k) || !/^0x[a-f0-9]{64}$/.test(l.data) ||
       (leg<2?j>=i-2:leg===2?j<=i||j>=c-2:j<=d||j>=logs.length-1)) status??='MISMATCH'
    phase=leg
    taken.add(leg+':'+k)
    rows[k][leg]+=BigInt(l.data)
  }
  const burn=logs.filter(l=>l.topics[0]===TOPIC.PoolBurn)
  const poke=burn.length===1 && burn[0].address===pool && burn[0].data==='0x'+'0'.repeat(192) &&
    same(burn[0].topics,[TOPIC.PoolBurn,word(npm),...payout.topics.slice(2)]) &&
    logs.indexOf(burn[0])>i && logs.indexOf(burn[0])<c-2
  const zero=val(claim,1)===0n && val(claim,2)===0n
  const gas=r.eth?.[r.from] && Object.entries(r.eth).every(([a,v])=>v.legs.length===0 &&
    BigInt(v.delta)===(a===r.from?-BigInt(r.gasCost):0n))
  if(!rows.every(([a,b,e],k)=>b===used[k] && e===val(claim,k+1) && a>=b)) status??='MISMATCH'
  if(rows.some(([a,b,,f])=>a<b+f)) status??='SURPLUS'
  if(!rows.every(([a,b,,f])=>a===b+f)) status??='MISMATCH'
  if(!plan.funds || !rows.every(([a],k)=>a===plan.funds[k])) status??='UNBOUND'
  return {rows,payment:status??(rows.some(r=>r[3]>0n)?'REFUND':'PAIRED'),
    claim:!zero?'NONZERO':poke?'ZERO_POKE':'OTHER',gas:gas?'ONLY':'OTHER'}
}
// Position-specific index only. Compare both directions, never add a missing event.
async function history(x,ev,receipts){
  const {npm,id,receipt:r,blockHash}=x
  const changes=[TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect]
  const key=(h,b,i,j,l)=>[h,b,i,j,...l.topics,l.data].join(':').toLowerCase()
  const want=[], found=[]
  for(const tx of Object.values(receipts)) if(tx.block>=r.block && tx.block<=ev.through)
    for(const l of tx.logs) if(l.address===npm && (l.topics[0]===TOPIC.Transfer ? l.topics[3]===id :
      changes.includes(l.topics[0])&&l.topics[1]===id)) want.push(key(tx.hash,tx.block,tx.index,l.logIndex,l))
  check(ev.through-r.block<500000)
  for(const topics of [[TOPIC.Transfer,null,null,id],[changes,id]]) for(let b=r.block;b<=ev.through;b+=50000) {
    const end=Math.min(b+49999,ev.through)
    const f={address:npm,topics,fromBlock:'0x'+b.toString(16),toBlock:'0x'+end.toString(16)}
    const logs=await ev.logRequest(f,5000,false).catch(()=>ev.logRequest(f,5000,true))
    check(Array.isArray(logs) && logs.length<1000)
    for(const l of logs){
      check(!l.removed && lower(l.address)===npm && Number(l.blockNumber)>=b && Number(l.blockNumber)<=end)
      if(l.transactionHash===r.hash) check(lower(l.blockHash)===blockHash)
      found.push(key(l.transactionHash,Number(l.blockNumber),Number(l.transactionIndex),Number(l.logIndex),l))
    }
  }
  return want.length>=4 && same(want.sort(),found.sort())?'MATCH':'GAP'
}
export async function prove(x,ev,receipts) {
  const {receipt:r,chain,npm,id,gauge,owner,pool,inc,logs,blockHash}=x
  check(logs.length<=128 && logs.every(l=>l.data.length<=4098) && x.newNft && x.added &&
    ['SNAPSHOT_GAP','OBSERVED'].includes(custody(x)) && r.to===router && r.selector===execute &&
    r.block<=ev.through && [10,8453].includes(chain.id) && chain.strategy[router])
  const pos=Object.values(ev.snapshots.get(owner)).filter(s=>s.block>=r.block)
    .flatMap(s=>s.positions).find(p=>p.npm===npm && p.tokenId===BigInt(id).toString() && p.pool===pool)
  check(pos && pos.token0!==pos.token1 && [pos.token0,pos.token1].every(a=>chain.tokens[a]))
  const client=ev.client, n=BigInt(r.block), last=BigInt(ev.through), token=BigInt(id)
  const read=(address,abi,functionName,args=[],blockNumber=n)=>client.readContract({address,abi,functionName,args,blockNumber})
  const at=(b)=>Promise.all([read(npm,npmAbi,'ownerOf',[token],b),read(npm,npmAbi,'positions',[token],b),
    read(gauge,gaugeAbi,'stakedContains',[owner,token],b)])
  const tx=await tried(()=>client.getTransaction({hash:r.hash}))
  const plan=(await tried(()=>inspectInput(x,pos,tx)))??{plan:'UNBOUND'}
  const {rows,payment,gas,claim}=economics(x,pos,plan)
  const row={plan:plan.plan,terms:plan.terms??'UNKNOWN',payment,gas,claim,check:'UNKNOWN',
    stake:'UNVERIFIED',lifecycle:'UNKNOWN',history:'UNKNOWN',side:'UNBOUND'}
  const facts=await tried(()=>Promise.all([at(n),read(gauge,gaugeAbi,'stakedContains',[owner,token],n-1n),
    read(pool,clPoolAbi,'gauge'),read(gauge,gaugeAbi,'pool'),client.getCode({address:gauge,blockNumber:n}),
    read(chain.npms[npm].factory,factoryAbi,'getPool',[pos.token0,pos.token1,pos.tickSpacing]),
    client.getBlock({blockNumber:n})]))
  if(facts) {
    const [[holder,p,staked],before,g,gp,code,poolAt,block]=facts
    const bound=!before && staked && lower(holder)===gauge && lower(g)===gauge && lower(gp)===pool &&
      lower(poolAt)===pool && lower(block.hash)===blockHash && Number(block.timestamp)===r.ts &&
      /^0x363d3d373d3d3d363d73[0-9a-f]{40}5af43d82803e903d91602b57fd5bf3$/.test(code??'') &&
      Boolean(chain.gaugeImpls['0x'+code.slice(22,62)]) && lower(p[2])===pos.token0 && lower(p[3])===pos.token1 &&
      p[4]===pos.tickSpacing && p[5]===pos.tickLower && p[6]===pos.tickUpper && p[7]===val(inc,0) &&
      word(p[5])===x.payout.topics[2] && word(p[6])===x.payout.topics[3] && !p[10] && !p[11]
    row.stake=bound?'BOUND':'CONFLICT'
    const closing=await tried(()=>at(last))
    if(closing){
      const [who,now,held]=closing
      const moved=Object.values(receipts).some(t=>t.hash!==r.hash && t.block>=r.block &&
        t.logs.some(l=>l.address===npm && l.topics[0]===TOPIC.Transfer && l.topics[3]===id))
      row.lifecycle=lower(who)===owner && !held?'WITHDRAWN':lower(who)!==gauge || !held?'MOVED':
        now[7]!==p[7]?'RESIZED':moved?'RESTAKED':'HELD'
    }
    // Separate an unobserved end-of-day deposit from a malformed auxiliary event.
    const extra=side({...x,staked:true},pos)
    if(extra.endsWith('TAPE_UNBOUND')){
      const target=await tried(async()=>lower(await read(await read(gauge,gaugeFactoryAbi,'gaugeFactory'),gaugeFactoryAbi,'clGaugeTape')))
      if(target && logs.filter(l=>l.topics[0]===tape).every(l=>l.address===target))
        row.side=extra.startsWith('VOTER')?'VOTER_TAPE':'TAPE'
    }else row.side=extra
  }
  const balances=await tried(()=>Promise.all([pos.token0,pos.token1].map(async(coin,k)=>{
    const [fund,used,paid,change]=rows[k]
    return Promise.all([owner,router,pool].map(async(a,j)=>{
      const [b,e]=await Promise.all([n-1n,n].map(h=>read(coin,erc20Abi,'balanceOf',[a],h)))
      return j===1?b===0n&&e===0n:e-b===[paid+change-fund,0n,used-paid][j]
    }))
  })))
  if(balances) row.check=balances.every(z=>z.every(Boolean))?'CLOSED':
    balances.every(([a,b])=>a&&b)?'WALLET_ROUTER':'UNSETTLED'
  row.history=(await tried(()=>history(x,ev,receipts)))??'UNKNOWN'
  return row
}
