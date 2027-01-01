import test from 'node:test'
import assert from 'node:assert/strict'
import {toEventSelector as topic,toFunctionSelector} from 'viem'
import {TOPIC as T} from '../lib/abi.mjs'
import {CHAINS} from '../lib/config.mjs'
import {buildLedger} from '../lib/ledger.mjs'
import {linkDirectCollects} from '../lib/collect.mjs'
import {ReconciliationError} from '../lib/reconcile.mjs'

const manager='0x4857db576ee0e45f10525ec59527bfd10beec60b', router='0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const voter='0x382409fad8503fbcdbb27a4211551fa03e884078'
const code='0x363d3d373d3d3d363d7389e91a960154b1ed6c093039a8f0725ab67d14e05af43d82803e903d91602b57fd5bf3'
const [owner,gauge,pool]=['1','2','3'].map(x=>'0x'+x.repeat(40))
const w=(...ns)=>'0x'+ns.map(n=>BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,'0')).join('')
const meta=topic('MetadataUpdate(uint256)'),approval=topic('Approval(address,address,uint256)')
function fixture(network='base',number=7,amount=11n){
  const chain={...CHAINS[network],scanFromBlock:99}
  const [token0,token1]=Object.keys(chain.tokens).sort().slice(0,2)
  const pair={pool,token0,token1,tickLower:-100,tickUpper:100}
  const id=w(number), hash=w(102), blockHash=w(999)
  const logs=[]
  const add=(address,data,kind,...args)=>logs.push({address,data,topics:[kind,...args.map(n=>w(n))],logIndex:logs.length})
  add(pool,w(0,0,0),T.PoolBurn,gauge,-100,100)
  add(pool,w(owner,0,0),T.PoolCollect,gauge,-100,100)
  add(manager,id,meta)
  add(manager,w(owner,0,0),T.Collect,number)
  add(voter,w(1,2,3,4),topic('GaugeCapSettled(address,uint128,uint128,uint128,uint256)'),gauge)
  add(gauge,w(5,1),topic('GaugeSettled(uint256,uint256)'))
  add(manager,'0x',approval,gauge,0,number)
  add(manager,'0x',T.Transfer,gauge,router,number)
  add(gauge,w(40),T.GaugeWithdraw,router,owner,number)
  add(pool,w(40,amount,70),T.PoolBurn,manager,-100,100)
  add(manager,id,meta)
  add(manager,w(40,amount,70),T.DecreaseLiquidity,number)
  if(amount)add(token0,w(amount),T.Transfer,pool,owner)
  add(token1,w(70),T.Transfer,pool,owner)
  add(pool,w(owner,amount,70),T.PoolCollect,manager,-100,100)
  add(manager,id,meta)
  add(manager,w(owner,amount,70),T.Collect,number)
  add(manager,'0x',approval,router,0,number)
  add(manager,'0x',T.Transfer,router,0,number)
  add(router,'0x',topic('BatchExecuted(address)'),owner)
  const tx={logs,hash,block:102,index:0,from:owner,to:router,value:'0',gasCost:'1',eth:{[owner]:{legs:[],delta:'-1'}},
    selector:toFunctionSelector('execute(bytes,bytes[],uint256)'),status:'success'}
  const mint={block:100,index:0,hash:w(100),to:manager,status:'success',logs:[
    {address:manager,data:'0x',topics:[T.Transfer,w(0),w(owner),id],logIndex:0},
    {address:manager,data:w(40,amount,70,-100,100),topics:[T.IncreaseLiquidityV3,id],logIndex:1},
    {address:manager,data:'0x',topics:[T.Transfer,w(owner),w(gauge),id],logIndex:2}]}
  mint.logs.push({address:gauge,topics:[T.GaugeDeposit,w(owner),w(owner),id],data:w(40),logIndex:3})
  const wallets=[{key:'a',address:owner}]
  const receipts={[mint.hash]:mint,[hash]:tx}
  const ledger=buildLedger({txs:receipts,wallets:{a:{openingBlock:99,openingEth:'1'}}},()=> 'contract',
    {wallets,chain,gaugeOk:a=>a===gauge})
  for(const e of ledger.a.events)Object.assign(e,{chain:chain.key,chainBlock:e.block})
  const event=ledger.a.events.find(e=>e.hash===hash)
  assert.deepEqual(event.legs.map(l=>l.amount),[amount,70n].filter(Boolean))
  assert.deepEqual(event.fees,[])
  assert.deepEqual(event.owed,[])
  const calls=[]
  const client={
    getTransactionReceipt:()=>({status:'success',from:owner,to:router,transactionHash:hash,blockHash,transactionIndex:0,
      blockNumber:102n,logs:logs.map(l=>({...l,transactionHash:hash,blockHash,blockNumber:102n,transactionIndex:0,removed:false}))}),
    getCode:()=>code,
    readContract:({functionName:f,blockNumber:n})=>{
      calls.push([f,n])
      return {pool,gauge,stakedContains:n===101n,ownerOf:gauge,positions:[0,0,token0,token1,100,-100,100,40n,0,0,0n,0n],getPool:pool}[f]
    }}
  const evidence={client,read:fn=>fn(1000),through:104,snapshots:new Map([[owner,{104:{block:104,positions:[]}}]]),
    owedAt:ledger.owedAt,
    logRequest:({topics})=>Object.values(receipts).flatMap(r=>r.logs.filter(l=>l.address===manager&&topics.every((t,i)=>!t||[t].flat().includes(l.topics[i])))
      .map(l=>({...l,removed:false,transactionHash:r.hash,blockHash:r===tx?blockHash:w(100),transactionIndex:'0x0',blockNumber:w(r.block),logIndex:w(l.logIndex)})))}
  return {mint,tx,pair,logs,event,calls,client,evidence,run:()=>linkDirectCollects({chain,receipts,evidence,pairOf:()=>pair,
    wallets,ledger})}
}

test('19 complete exits, one or two coins, no added fees or duplicate principal',async()=>{
  for(let n=1;n<=19;n++){
    const f=fixture(n%2?'base':'eth',n,n%3?11n:0n), before=structuredClone(f.event)
    await f.run()
    assert.deepEqual(f.event,before)
    assert.deepEqual(f.calls.filter(([k])=>k==='ownerOf'||k==='positions'),[['ownerOf',101n],['positions',101n]])
  }
})
for(const [name,change] of Object.entries({
  nft:f=>f.logs[3].topics[1]=w(8),recipient:f=>f.logs[1].data=w(router,0,0),
  order:f=>[f.logs[3],f.logs[1]]=[f.logs[1],f.logs[3]],
  ambiguity:f=>f.logs[1].data=f.logs[3].data=w(owner,0,1),
  mismatch:f=>f.logs[12].data=w(12),duplicate:f=>f.logs.push({...f.logs[12],logIndex:20}),
  pool:f=>f.logs[1].address=gauge,wrongGauge:f=>f.client.getCode=()=> '0x',
  principal:f=>f.event.lp[0].amount0++,fee:f=>f.event.fees.push({amount0:1n}),
  extra:f=>f.logs.push({...f.logs[1],logIndex:20}),index:f=>f.evidence.logRequest=()=>[],
  owner:f=>{const read=f.client.readContract;f.client.readContract=q=>q.functionName==='ownerOf'?owner:read(q)},
  unstaked:f=>{const read=f.client.readContract;f.client.readContract=q=>q.functionName==='stakedContains'?false:read(q)},
  debt:f=>{const read=f.client.readContract;f.client.readContract=q=>{const v=read(q);if(q.functionName==='positions')v[10]=1n;return v}},
  missing:f=>f.client.getTransactionReceipt=()=>null
}))test('exit rejects '+name,async()=>{const f=fixture();change(f);await assert.rejects(f.run(),ReconciliationError)})
