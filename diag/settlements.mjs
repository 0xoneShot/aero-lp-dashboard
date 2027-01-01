// Independent of the report builder's arrays. Read the pinned receipt
// projection, validated manager pairs and gauge identities. Use the ledger
// only for its checked time mapping, and compare its entries to this replay.
import fs from 'node:fs'
import {isDeepStrictEqual as same} from 'node:util'
import {TOPIC as T} from '../lib/abi.mjs'
const need=v=>{if(!v)throw Error('BOOKS')}
const addr=s=>'0x'+s.slice(-40).toLowerCase()
const word=(l,n)=>BigInt('0x'+l.data.slice(2+64*n,66+64*n))
const changes=[T.IncreaseLiquidity,T.IncreaseLiquidityV3,T.DecreaseLiquidity,T.Collect]
const zero='0x'+'0'.repeat(40)
export function matchRows(actual,expected,fields) {
  const rows=[...actual]
  for(const x of expected) {
    const i=rows.findIndex(y=>fields.every(k=>same(x[k],y[k])))
    need(i>=0)
    rows.splice(i,1)
  }
  need(rows.length===0)
}

export function settlements({state,ext,CHAINS,WALLETS,codeCache,pairSaved,ledger,head,openingBlock}) {
  const accounts=new Map(WALLETS.map(w=>[w.address,w.key]))
  const debt=new Map(), byWallet=new Map(), recorded=new Map()
  const id=(c,h,k)=>c+':'+h+':'+k
  for(const {key} of WALLETS) {
    byWallet.set(key,{fees:[],rewards:[],lp:[],gas:[],principal:[]})
    for(const e of ledger[key].events) {
      const k=id(e.chain,e.hash,key)
      need(!recorded.has(k))
      recorded.set(k,e)
    }
  }
  for(const [chain,c] of Object.entries(CHAINS)) {
    const gauge=a=>codeCache['gauge:'+(chain==='base'?'':chain+':')+a]===true
    const owners=new Map()
    if(chain!=='base'){
      const seed=JSON.parse(fs.readFileSync('data/cache/seed-'+chain+'.json'))
      for(const w of WALLETS) for(const p of seed.byWallet[w.address]) owners.set(p.npm+':'+p.tokenId,w.address)
    }
    const scan=chain==='base'?state:ext[chain].state
    for(const tx of Object.values(scan.txs).filter(t=>!t.x).sort((x,y)=>x.block-y.block||x.index-y.index)) {
      const hash=tx.hash, legs=new Map(), paid=new Map(), claimed=new Map()
      const account=address=>{
        const k=accounts.get(address)
        if(!k) return
        if(!legs.has(k)) legs.set(k,{fees:[],lp:[],owed:[],rewards:[],gas:0n})
        return legs.get(k)
      }
      if(accounts.has(tx.from)) account(tx.from).gas=BigInt(tx.gasCost)
      const positions=new Map()
      for(const l of tx.logs) {
        const [topic,x,y,z]=l.topics
        if(l.address===c.rewardToken && topic===T.Transfer && l.topics.length===3)
          paid.set(addr(y),(paid.get(addr(y))??0n)+word(l,0))
        if(gauge(l.address) && [T.EmissionsClaimed,T.DeferredEmissionsClaimed].includes(topic)){
          const recipient=addr(topic===T.EmissionsClaimed?z:y), amount=word(l,0)
          claimed.set(recipient,(claimed.get(recipient)??0n)+amount)
          account(addr(x))?.rewards.push({gauge:l.address,account:addr(x),recipient,amount,
            tokenId:topic===T.EmissionsClaimed?String(BigInt(y)):null})
        }
        const move=topic===T.Transfer && l.topics.length===4
        if(!Object.hasOwn(c.npms,l.address)||(!move&&!changes.includes(topic))) continue
        const tokenId=String(BigInt(move?z:x)), k=l.address+':'+tokenId
        if(!positions.has(k)) positions.set(k,{npm:l.address,tokenId,before:owners.get(k),lp:[],cash:[0n,0n]})
        const p=positions.get(k)
        if(move) {
          p.before??=addr(x)
          const to=addr(y)
          const deposits=tx.logs.filter(r=>r.address===to && r.topics[0]===T.GaugeDeposit && r.topics[3]===z && gauge(to))
          need(deposits.length<=1)
          owners.set(k,deposits.length?addr(deposits[0].topics[2]):to)
        } else if(topic===T.Collect) {
          for(const i of [0,1]) p.cash[i]+=word(l,i+1)
        } else p.lp.push({npm:l.address,tokenId,type:topic===T.DecreaseLiquidity?'decrease':'increase',
          liquidity:word(l,0),amount0:word(l,1),amount1:word(l,2)})
      }
      for(const [recipient,amount] of claimed) need((paid.get(recipient)??0n)+1n>=amount)
      for(const [k,p] of positions) {
        const key=chain+':'+k
        const timeline=debt.get(key)??[], previous=timeline.at(-1)?.raw??[0n,0n]
        const fee={},delta={},raw=[]
        for(const i of [0,1]) {
          const a='amount'+i
          const removed=p.lp.reduce((n,v)=>v.type==='decrease'?n+v[a]:n,0n)
          const net=previous[i]+removed-p.cash[i]
          raw[i]=net>0n?net:0n
          fee[a]=raw[i]-net
          delta[a]=raw[i]-previous[i]
        }
        timeline.push({at:tx.block,raw})
        debt.set(key,timeline)
        const owner=account(p.before===zero?owners.get(k):p.before)
        if(!owner) continue
        const ref={npm:p.npm,tokenId:p.tokenId}
        // Independent cash check: derive the two received amounts from ERC20
        // transfers, not from the ledger correction or the manager debit.
        if(chain==='base' && p.npm==='0xe1f8cd9ac4e4a65f54f38a5cdafca44f6dd68b53' && tx.to===p.npm &&
          !p.lp.length && previous.every(x=>x===0n) && tx.logs.length===6 && tx.logs[3].topics[0]===T.PoolCollect) {
          const pair=pairSaved[key], pool=tx.logs[3]
          if(pool.data!==tx.logs[5].data) {
            need(pair && pool.address===pair.pool && addr(pool.topics[1])===p.npm && addr(pool.data.slice(0,66))===p.before &&
              tx.from===p.before && tx.logs[5].topics[0]===T.Collect && tx.logs[5].address===p.npm)
            let gap=0n
            for(const i of [0,1]) {
              const transfer=tx.logs[i+1], amount=word(transfer,0)
              need(transfer.topics[0]===T.Transfer && transfer.address===pair['token'+i] &&
                addr(transfer.topics[1])===pair.pool && addr(transfer.topics[2])===p.before &&
                amount>0n && amount===word(pool,i+1) && amount<=p.cash[i])
              fee['amount'+i]=amount
              gap+=p.cash[i]-amount
            }
            need(gap===1n)
          }
        }
        if(fee.amount0||fee.amount1) owner.fees.push({...ref,...fee})
        if(delta.amount0||delta.amount1) owner.owed.push({...ref,...delta})
        owner.lp.push(...p.lp)
      }
      for(const {key} of WALLETS) {
        const x=legs.get(key)??{fees:[],lp:[],owed:[],rewards:[],gas:0n}
        const ref=id(chain,hash,key), e=recorded.get(ref)
        if(!e) {need(!x.gas && !x.fees.length && !x.owed.length && !x.lp.length && !x.rewards.length);continue}
        recorded.delete(ref)
        need(e.chainBlock===tx.block && e.ts===tx.ts && e.gas===x.gas && e.status===tx.status)
        const units=['npm','tokenId','amount0','amount1']
        matchRows(e.lp,x.lp,[...units,'type','liquidity'])
        for(const kind of ['fees','owed']) matchRows(e[kind],x[kind],units)
        matchRows(e.rewards,x.rewards,['account','gauge','recipient','amount','tokenId'])
        if(e.block<=openingBlock || e.block>head) continue
        const book=byWallet.get(key), record={chain,hash,block:e.block,ts:e.ts}
        if(x.gas) book.gas.push({...record,wei:x.gas,token:c.gasToken??'eth'})
        for(const r of x.rewards) book.rewards.push({...record,...r})
        for(const kind of ['fees','lp','owed']) for(const row of x[kind]) {
          const pair=pairSaved[chain+':'+row.npm+':'+row.tokenId]
          need(pair && pair.token0!==pair.token1 && c.tokens[pair.token0] && c.tokens[pair.token1])
          const item={...record,...row,...pair}
          if(kind!=='owed') book[kind].push(item)
          else if(!x.lp.length && (row.amount0<0n || row.amount1<0n)) book.principal.push(item)
        }
      }
    }
  }
  need(!recorded.size)
  return {byWallet,debt}
}
