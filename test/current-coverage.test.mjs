import test from 'node:test'
import assert from 'node:assert/strict'
import {currentChain} from '../lib/current.mjs'

const [manager,factory,pool,gauge,impl,token,other,a,b] = '123456789'.split('').map(x=>'0x'+x.repeat(40))
const wallets = [{key:'a',address:a},{key:'b',address:b}]
const chain = {key:'eth',id:1,label:'Ethereum',safeTag:'safe',npms:{[manager]:{factory,label:'V3'}},
  tokens:{[token]:{symbol:'USDC',decimals:6}},gaugeImpls:{[impl]:true}}
const hint = {chain:'eth',pool_address:pool}
const hints = new Map([['a',[hint]],['b',[hint]]])
function simulate({size=100n,known=false,missing=false,drop=false,prior=[],pools=hints,height=7n,fail='',discovery}={}){
  const calls=[]
  const fixed=(q,op)=>{assert.equal(q.blockNumber,height);calls.push(op);if(op===fail)throw Error('fixture')}
  const client={
    getChainId:()=>1,
    getBlock:()=>({number:height,timestamp:100n,hash:'0x'+String(height).repeat(64)}),
    getBalance(q){fixed(q,'balance');return 0n},
    getCode(q){fixed(q,'code');return '0x363d3d373d3d3d363d73'+impl.slice(2)+'5af43d82803e903d91602b57fd5bf3'},
    readContract(q){
      const {functionName:op,args:[x]}=q
      fixed(q,op)
      if(op==='balanceOf')return q.address===manager&&x===b?1n:0n
      if(op==='stakedValues')return x===a&&!missing?[19n]:[]
      if(op==='stakedContains')return !drop
      if(op==='ownerOf')return x===19n?gauge:b
      const responses={tokenOfOwnerByIndex:8n,allPoolsLength:size,factory,allPools:pool,gauge,pool,
        positions:[0,b,token,other,10,-10,10,5000000n],getPool:pool,slot0:[2n**96n,0]}
      assert.ok(Object.hasOwn(responses,op))
      return responses[op]
    }
  }
  const config=known?{...chain,tokens:{...chain.tokens,[other]:{symbol:'AAA',decimals:6}}}:chain
  return {calls,read:()=>currentChain(config,client,wallets,pools,()=>100000,prior,discovery)}
}

test('unknown active LP stays visible with verified identity, never valued or queried for metadata',async()=>{
  const first=simulate()
  const {portfolios}=await first.read()
  for(const [i,p] of portfolios.entries()){
    assert.ok(p.partial)
    assert.deepEqual(p.positions,[])
    assert.deepEqual(p.coverage.limited,[{manager:'V3',checked:1,total:'100'}])
    assert.equal(p.coverage.unsupported.length,1)
    const [lp]=p.coverage.unsupported
    assert.equal(lp.staked,i===0)
    assert.equal(lp.id,i===0?'19':'8')
    assert.deepEqual(lp.tokens,['USDC',null])
    assert.ok(!('amounts' in lp||'spot' in lp))
  }
  assert.equal(first.calls.filter(f=>f==='code').length,1)
  assert.ok(!first.calls.includes('slot0'))
  await assert.rejects(simulate({prior:portfolios,height:8n,missing:true}).read())
  await assert.rejects(simulate({prior:portfolios,height:8n,pools:new Map()}).read())
  for(const fail of ['ownerOf','code','stakedValues','getPool','positions','stakedContains']){
    await assert.rejects(simulate({prior:portfolios,height:8n,fail}).read())
  }
  const restored=await simulate({prior:portfolios,height:8n,known:true,size:1n}).read()
  assert.deepEqual(restored.portfolios.map(p=>[p.partial,p.positions[0].id]),[[false,'19'],[false,'8']])
  const unstaked=await simulate({prior:portfolios,height:8n,missing:true,drop:true}).read()
  assert.equal(unstaked.portfolios[0].coverage.unsupported.length,0)
})

test('a new unhinted pool remains explicitly unverified, even with a fully enumerated direct position',async()=>{
  const limited=simulate({size:33n,pools:new Map(),known:true})
  const {portfolios}=await limited.read()
  assert.equal(portfolios[0].positions.length,0)
  assert.equal(portfolios[1].positions[0].id,'8')
  assert.ok(portfolios.every(p=>p.partial&&p.coverage.limited[0].checked===0))
  assert.ok(!limited.calls.includes('allPools'))
  const next=await simulate({prior:portfolios,known:true,height:8n}).read()
  assert.equal(next.portfolios[0].positions[0].id,'19')
  assert.equal(next.portfolios[0].partial,true)
  assert.equal(next.portfolios[0].coverage.limited[0].checked,1)
})

test('pool cursor rejects wrong wallet, height, chain, hash, missing record or conflicting pool',async()=>{
  const first=await simulate({discovery:{revision:0},pools:new Map()}).read()
  const resume=(proof,height=7n)=>simulate({prior:proof.portfolios,height,
    pools:new Map(),discovery:{proof,revision:3}}).read()
  assert.deepEqual(await resume(first),first)
  for(const change of [
    p=>p.chain='base',p=>p.number=6,p=>p.hash='0x'+'3'.repeat(64),
    p=>delete p.portfolios[0].coverage.limited[0].cursor,
    p=>p.portfolios[0].coverage.limited=p.portfolios[1].coverage.limited,
    p=>p.portfolios[0].coverage.limited[0].cursor.pinned=[],
  ]){
    const wrong=structuredClone(first)
    change(wrong)
    await assert.rejects(resume(wrong))
  }
  // The fixture returns the same pool address at two consecutive indices.
  await assert.rejects(resume(first,8n))
})

test('33 rotations are not a single complete block; growth, shrink and unknown code stay partial',async()=>{
  let before
  const visited=[]
  const run=async (step,size,unknown=false)=>{
    const number=100+step, at=100000+step*1000
    const block={number:BigInt(number),timestamp:BigInt(at/1000),hash:'0x'+number.toString(16).padStart(64,'0')}
    const client={
      getChainId:()=>chain.id,getBlock:()=>block,getBalance:()=>0n,getCode:()=>'0x1234',
      readContract({functionName:name,args:[i],blockNumber}){
        assert.equal(blockNumber,block.number)
        if(name==='balanceOf')return 0n
        if(name==='allPoolsLength')return BigInt(size)
        if(name==='allPools'){
          visited.push(Number(i))
          return '0x'+(i+1n).toString(16).padStart(40,'0')
        }
        if(name==='factory')return factory
        if(name==='gauge')return unknown?gauge:'0x'+'0'.repeat(40)
        assert.fail(name)
      },
    }
    before=await currentChain(chain,client,[wallets[0]],new Map(),()=>at,before?.portfolios,{proof:before,revision:3})
    const [p]=before.portfolios
    assert.ok(p.partial)
    const [f]=p.coverage.limited
    assert.equal(f.checked,unknown?0:1)
    assert.equal(f.cursor.skipped,unknown)
    return f.cursor.index
  }
  for(let i=0;i<33;i++)assert.equal(await run(i,33,i===5),32-i)
  assert.equal(new Set(visited).size,33)
  assert.equal(await run(33,35),34)
  assert.equal(await run(34,33),32)
})
