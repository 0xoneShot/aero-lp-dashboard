// Independent evidence for the large synthetic case. The same inventory,
// receipt and relay gates guard the dormant source worker.
import { isDeepStrictEqual as same } from 'node:util'
import { inventory, verifyReceipt } from '../../../diag/coverage.mjs'
import { gate } from '../../../diag/gate.mjs'
import { a, b } from '../replay.mjs'

const need = (ok, code) => { if (!ok) throw Error(code) }
const height = n => '0x' + n.toString(16)
const tag = n => '0x' + n.toString(16).padStart(64,'0')
const numbers = segmented => Array.from({ length: segmented ? 17 : 9 }, (_, i) => i + 1)
const url = 'https://history.invalid/'
const head = { base: 56036527 }
function filter(npm, f) {
  const chain = { key:'base', npms:{[npm]:{}}, rpc:{logs:[url]} }
  gate(url,{ id:1,jsonrpc:'2.0',method:'eth_getLogs',params:[f] }, {base:chain}, head)
}

// The independent collector uses groups of four or six and 997-block pages.
// It never copies the candidate's filter schedule or its cursor state.
export async function sourceRanges(npm, transfer, kinds, read, segmented=false) {
  const ids = numbers(segmented).map(tag), width = segmented ? 6 : 4
  const pages = []
  for (let i=0; i<ids.length; i+=width) {
    const group = ids.slice(i,i+width)
    let from = 56015027 + i*140
    while (from <= head.base) {
      const active = group.filter((_,j)=>56015027+(i+j)*140<=from)
      const to = Math.min(head.base, from+996, active.length===group.length ? Infinity : from+139)
      const slot = active.length===1 ? active[0] : active
      for (const topics of [[transfer,null,null,slot],[kinds,slot]]) {
        const f={address:npm,topics,fromBlock:height(from),toBlock:height(to)}
        filter(npm,f)
        pages.push({f, result: await read(f)})
      }
      from=to+1
    }
  }
  return pages
}

export function rangeCoverage(s, phase, reads) {
  const chain={npms:{[s.npm]:{}}}
  const tape=[]
  if (!phase) {
    for (const {f,result} of s.pages) {
      need(f.address===s.npm, 'SOURCE_FILTER')
      filter(s.npm,f)
      tape.push({name:'logs',args:[f],result})
    }
  } else {
    for (const row of reads) {
      if (row.phase!==phase || row.key[1]!=='eth_getLogs') continue
      const [f]=row.key[2]
      if (f.address!==s.npm) continue
      filter(s.npm,f)
      const answer=!row.error && row.value.status===200 && JSON.parse(row.value.body)
      if (answer) need(answer.id===1 && answer.jsonrpc==='2.0' && !answer.error,'PHASE_INDEX')
      tape.push({name:'logs',args:[f],result:answer.result,failed:!answer})
    }
  }
  const receipts=Object.fromEntries(s.receipts.map(r=>[r.hash,r]))
  const through=s.cuts[phase??'fresh']
  const { heads, covered }=inventory({chain,receipts,tape,evidence:{through,snapshots:new Map([[a,{}],[b,{}]])}})
  for(const [h,hash] of heads) need(hash===null || hash===s.headers[h]?.hash,'PAGE_FORK')
  const count = s.segmented ? 34 : 18
  need(covered.size===count && s.receipts.length===count && Object.keys(s.raw).length===count,'INVENTORY')
  for (const tx of s.receipts) {
    need(covered.has(tx.hash) && tx.from===a && tx.to===s.npm && tx.block<=through,'INVENTORY')
    // All fixture transactions are wallet-originated. No projection.
    verifyReceipt(chain,tx,s.headers[tx.block],s.raw[tx.hash],[],r=>r)
  }
}

// Fixed independent expectations per ID and per account. Net investment
// changes for each wallet; the nine payouts cancel at combined scope.
export function auditRanges(s, phase, data, reads) {
  rangeCoverage(s,phase,reads)
  const nums = numbers(s.segmented), count = nums.length, initial = s.segmented ? 9000 : 5000, fee = count * 7
  const n=s.cuts[phase]
  const answer=(method,match,value)=>{
    const rows=reads.filter(({key:[c,m,args],phase:p})=>c==='base'&&m===method&&match(args[0])&&
      (p===phase || Number(args[0].blockNumber)===56014926))
    need(rows.length && rows.every(r=>!r.error&&same(r.value,value)),'STATE')
  }
  for(const [h,usdA,usdB] of [[56014926,initial,0],[n,500,fee]]) for(const who of [a,b]){
    const at=q=>Number(q.blockNumber)===h
    answer('getBalance',q=>at(q)&&q.address===who,who===a?0n:10n**18n)
    for(const coin of [s.USDC,s.WETH]) answer('readContract',q=>at(q)&&q.address===coin&&q.functionName==='balanceOf'&&q.args[0]===who,
      coin===s.WETH?0n:BigInt(who===a?usdA:usdB)*1000000n)
  }
  const get=(name,scope)=>data[name].filter(r=>r.scope===scope)
  const claims=new Set()
  for (const j of nums) {
    const minted=56015027+(j-1)*140, paid=56036501+j
    const mint=s.raw[tag(minted)], payout=s.raw[tag(paid)]
    const transfers=(r,x,y,amount)=>{
      const legs=r.logs.filter(l=>l.topics[0]===s.transfer && l.topics.length===3)
      need(legs.length===1 && legs[0].address===s.USDC && legs[0].topics[1]===tag(BigInt(x)) &&
        legs[0].topics[2]===tag(BigInt(y)) && BigInt(legs[0].data)===amount,'USDC_LEGS')
    }
    transfers(mint,a,s.pool,500000000n)
    transfers(payout,s.pool,b,7000000n)
    const changes=r=>r.logs.filter(l=>l.address===s.npm)
    const [move,inc]=changes(mint), [claim]=changes(payout)
    need(changes(mint).length===2 && changes(payout).length===1 &&
      same(move.topics,[s.transfer,tag(0),tag(BigInt(a)),tag(j)]) &&
      same(inc.topics,[s.kinds[1],tag(j)]) && same(claim.topics,[s.kinds[3],tag(j)]) &&
      claim.data===tag(BigInt(b))+tag(0).slice(2)+tag(7000000).slice(2) &&
      inc.data===[127843719288717n,0n,500000000n,-204000n,-202000n].reduce((v,x)=>v+tag(BigInt.asUintN(256,x)).slice(2),'0x'),'PRINCIPAL')
    claims.add(tag(paid))
    for(const h of [paid-1,paid,n]){
      const match=q=>Number(q.blockNumber)===h && q.address===s.npm && q.args[0]===BigInt(j)
      answer('readContract',q=>q.functionName==='ownerOf' && match(q),a)
      answer('readContract',q=>q.functionName==='positions' && match(q),
        [0n,'0x'+'0'.repeat(40),s.WETH,s.USDC,100,-204000,-202000,127843719288717n,0n,0n,0n,0n])
    }
    answer('simulateContract',q=>q.address===s.npm && q.functionName==='collect' &&
      Number(q.blockNumber)===n && q.args[0].tokenId===BigInt(j),{result:[0n,0n]})
    const pp=get('positions','a').filter(p=>p.token_id===String(j))
    need(pp.length===1 && pp[0].value_usd===500 && pp[0].fees_usd===0 && pp[0].pending_usd===0 &&
      pp[0].status==='未质押','POSITION')
  }
  need(data.positions.length===count && data.events.length===count*4,'POSITION')
  for (const [scope,invested,value,gain] of [['a',initial-fee,initial,fee],['b',2500+fee,2500+fee,0],['total',initial+2500,initial+2500+fee,fee]]) {
    for (const name of ['summary','daily']) {
      const rows=get(name,scope), [r]=rows
      need(data[name].length===3 && rows.length===1 && r.invested_usd===invested && r.value_usd===value &&
        r.pnl_usd===gain && r.value_usd-r.invested_usd===r.pnl_usd,'SCOPE_TOTALS')
      need(name==='daily'?r.earn_fee_usd===gain:r.fees_usd===gain && Date.parse(r.as_of)===Number(s.headers[n].timestamp)*1000,'REPORT_CUTOFF')
    }
    if (scope==='total') continue
    const flows=get('flows',scope).filter(r=>r.kind!=='opening')
    need(flows.length===count && same(new Set(flows.map(r=>r.hash)),claims) &&
      flows.every(r=>r.kind==='between' && r.usd===(scope==='a'?-7:7)),'NET_FLOWS')
    need(get('holdings',scope).reduce((x,r)=>x+r.value_usd,0)===value,'HOLDINGS')
    need(same(get('attribution',scope).map(r=>r.usd),[invested,0,0,gain,0,0,0,value]),'ATTRIBUTION')
  }
  const fees=get('events','a').filter(r=>r.kind==='收取手续费')
  need(fees.length===count && fees.every(r=>r.usd===7) && same(new Set(fees.map(r=>r.tx)),claims),'EVENTS')
}
