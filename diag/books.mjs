// Second calculation in the private pipeline copy. Use pre-report raw units,
// quotes and event legs, never rounded report values as expected inputs.
import fs from 'node:fs'
import {isDeepStrictEqual as same} from 'node:util'
const need = v => { if (!v) throw Error('BOOKS') }
const six = n => Math.round(n*1e6)/1e6
const round = n => Math.round(n*100)/100
const sum = (xs,f) => xs.reduce((v,x)=>v+f(x),0)
export function checkBooks({owedBooks,ext,startBase,CHAINS,WALLETS,ALL_TOKENS,snaps,prices,ledger,walletData,blocks,days,cutoff,openingBlock,head,OUT}) {
  const load = name=>JSON.parse(fs.readFileSync(OUT+'/'+name+'.json'))
  const daily=load('daily'), summary=load('summary'), flows=load('flows')
  const holdings=load('holdings'), positions=load('positions'), events=load('events'), attribution=load('attribution')
  const token=a=>a==='ETH'?{decimals:18,price:'eth'}:ALL_TOKENS[a]
  const usd=(a,raw,h)=>{
    if (raw===0n) return 0
    const t=token(a), p=prices[h]?.[t?.price]
    need(t && typeof raw==='bigint' && Number.isFinite(p) && p>0)
    return Number(raw)/10**t.decimals*p
  }
  const current=(s,h)=>{
    let value=0
    for(const [a,x] of [...Object.entries(s.balances),...s.escrow??[]]) value+=usd(a,x,h)
    let pending=s.deferred
    for(const x of s.positions) {
      // The simulated collection includes unpaid principal exactly once.
      value+=usd(x.token0,x.amount0+x.fees0,h)+usd(x.token1,x.amount1+x.fees1,h)
      pending+=x.pending
    }
    if (pending) {
      need(Number.isFinite(prices[h].aero) && prices[h].aero>0)
      value+=Number(pending)/1e18*prices[h].aero
    }
    need(Number.isFinite(value))
    return value
  }
  // Rebuild unpaid principal from the last ledger change for the position
  // on its own chain. Never infer a fee from the full claimable amount.
  const debt=(p,i,h,c=p.chain??'base')=>{
    const rows=owedBooks[c].owedAt.get(p.npm+':'+p.tokenId)??[]
    const amount=rows.findLast(r=>r.block<=(p.chainBlock??h))?.['owed'+i]??0n
    need(amount>=0n && amount<=p['fees'+i] && (!p.staked || p['fees'+i]===0n))
    return amount
  }
  const pending=s=>s.positions.reduce((v,p)=>v+p.pending,s.deferred)
  const scopes=WALLETS.map(w=>w.key)
  if(scopes.length>1) scopes.push('total')
  need(scopes.length===summary.length && scopes.every(k=>summary.filter(r=>r.scope===k).length===1))
  need(events.every(r=>!r.flagged) && flows.every(r=>WALLETS.some(w=>w.key===r.scope)))
  for (const {key} of WALLETS) {
    const actual=flows.filter(r=>r.scope===key)
    const expected=walletData[key].flows
    need(actual.length===expected.length)
    // Opening amounts must match raw balances and LP units, per asset
    // and chain. Aggregation keeps fee/principal splitting out of this test.
    const openings=new Map()
    const move=(c,h,t,qty)=>{
      if(!qty) return
      const k=[c,h,t].join(':')
      openings.set(k,(openings.get(k)??0n)+qty)
    }
    const origins=[['base',openingBlock,snaps[key][openingBlock]]]
    for(const [c,x] of Object.entries(ext)) if(startBase[c]<=head)
      origins.push([c,startBase[c],x.snaps[key][x.chain.scanFromBlock]])
    for(const [c,h,s] of origins) {
      for(const [a,v] of [...Object.entries(s.balances),...s.escrow??[]]) move(c,h,a,v)
      for(const p of s.positions) for(const i of [0,1]) move(c,h,p['token'+i],p['amount'+i]+p['fees'+i])
      move(c,h,CHAINS[c].rewardToken,pending(s))
    }
    for(const f of actual.filter(x=>x.kind==='opening')) need(f.hash===null && f.amount>0)
    for(const f of expected.filter(x=>x.kind==='opening')) move(f.chain,f.block,f.asset,-f.amount)
    need([...openings.values()].every(x=>x===0n))
    for (let i=0;i<expected.length;i++){
      const f=expected[i], r=actual[i], t=token(f.asset)
      need(t && r.chain===f.chain && r.block===f.block && r.hash===f.hash && r.kind===f.kind &&
        r.asset===(t.symbol??'ETH') && r.amount===Number(f.amount)/10**t.decimals && r.usd===usd(f.asset,f.amount,f.block))
    }
    // Check multiplicity against the ledger as well as the output table.
    const external=expected.filter(x=>x.kind!=='opening' && x.nft==null)
    for(const e of ledger[key].events) if(e.block>openingBlock && e.block<=head) {
      for(const l of e.legs) if(['transfer','between','bridge'].includes(l.cls)) {
        const i=external.findIndex(x=>x.hash===e.hash && x.chain===e.chain && x.asset===l.asset &&
          x.amount===l.amount && x.cp===l.cp && x.kind===l.cls)
        need(i>=0)
        external.splice(i,1)
      }
    }
    need(!external.length)
    const rows=daily.filter(r=>r.scope===key)
    need(rows.length && rows.at(-1).block===head)
    for(const [i,r] of rows.entries()){
      const j=days.indexOf(r.day), h=r.block
      need(j>=0 && j===days.length-rows.length+i && h===blocks[j+1])
      const start=blocks[j], change=new Map()
      const add=(token,x)=>change.set(token,(change.get(token)??0n)+x)
      let earned=0n
      const accrue=(s,sign,c)=>{
        earned+=pending(s)*sign
        for(const p of s.positions) for(const i of [0,1])
          add(p['token'+i],sign*(p['fees'+i]-debt(p,i,s.block,c)))
      }
      accrue(snaps[key][h],1n)
      accrue(snaps[key][start],-1n)
      for(const [c,b,s] of origins) if(b>start && b<=h) accrue(s,-1n,c)
      for(const e of ledger[key].events) if(e.block>start && e.block<=h)
        for(const item of e.rewards) earned+=item.amount
      for(const f of walletData[key].fees) if(f.block>start && f.block<=h) {
        add(f.token0,f.amount0)
        add(f.token1,f.amount1)
      }
      const reward=earned===0n?0:Number(earned)/1e18*prices[h].aero
      need(six(Number(earned)/1e18)===r.earn_aero && round(reward)===r.earn_aero_usd &&
        round(sum([...change],([t,x])=>usd(t,x,h)))===r.earn_fee_usd)
      const invested=sum(expected.filter(x=>x.block<=h),x=>usd(x.asset,x.amount,x.block))
      need(round(invested)===r.invested_usd && round(current(snaps[key][h],h))===r.value_usd)
    }
    const held=holdings.filter(r=>r.scope===key)
    need(Math.abs(sum(held,r=>r.value_usd)-rows.at(-1).value_usd)<=(held.length+1)*0.005+1e-8)
    const listed=positions.filter(r=>r.scope===key)
    for(const p of snaps[key][head].positions) {
      const [x,y]=[0,1].map(i=>debt(p,i,head))
      const principal=usd(p.token0,p.amount0+x,head)+usd(p.token1,p.amount1+y,head)
      const fees=usd(p.token0,p.fees0-x,head)+usd(p.token1,p.fees1-y,head)
      const idx=listed.findIndex(r=>r.chain===(p.chain??'base') && r.token_id===p.tokenId &&
        r.amount0===six(Number(p.amount0+x)/10**token(p.token0).decimals) &&
        r.amount1===six(Number(p.amount1+y)/10**token(p.token1).decimals) &&
        r.fees_usd===round(fees) && r.value_usd===round(principal) &&
        r.pending_usd===round(p.pending?Number(p.pending)/1e18*prices[head].aero:0))
      need(idx>=0)
      listed.splice(idx,1)
    }
    need(!listed.length)
    const s=summary.find(r=>r.scope===key)
    let eth=0n,dollars=0n
    for(const e of ledger[key].events) if(e.block>openingBlock && e.block<=head && e.gas) {
      if(CHAINS[e.chain].gasToken==='usd') dollars+=e.gas
      else eth+=e.gas
    }
    need(s.gas_eth===six(Number(eth)/1e18) && s.gas_usd===round(Number(eth)/1e18*prices[head].eth+Number(dollars)/1e18))
  }
  for(const s of summary) {
    const rows=daily.filter(r=>r.scope===s.scope), last=rows.at(-1)
    need(last && Date.parse(s.as_of)===cutoff*1000 && s.as_of_block===head && s.flagged===0 && s.to_check_count===0)
    need(s.fees_usd===round(sum(rows,r=>r.earn_fee_usd)) && s.rewards_usd===round(sum(rows,r=>r.earn_aero_usd)) &&
      s.earn_total_usd===round(s.fees_usd+s.rewards_usd))
    for(const r of [...rows,s]) need(round(r.value_usd-r.invested_usd)===r.pnl_usd && Number.isFinite(r.pnl_usd))
    for(const k of ['value_usd','invested_usd','pnl_usd']) need(s[k]===last[k])
    const parts=attribution.filter(r=>r.scope===s.scope)
    need(parts[0]?.usd===s.invested_usd && parts.at(-1)?.usd===s.value_usd)
    if(s.scope==='total') {
      const dates=[...new Set(daily.filter(r=>r.scope!=='total').map(r=>r.day))].sort()
      need(same(rows.map(r=>r.day),dates))
      for(const r of rows) for(const k of ['value_usd','invested_usd','earn_fee_usd','earn_aero_usd']) {
        need(round(sum(daily.filter(x=>x.day===r.day && x.scope!=='total'),x=>x[k]))===r[k])
      }
    }
  }
}
