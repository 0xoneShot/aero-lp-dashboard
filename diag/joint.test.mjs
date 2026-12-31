import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {TOPIC} from '../lib/abi.mjs'
import {pin} from './joint.mjs'
import {reference,windows} from './joint-source.mjs'

test('offline input inventory rejects removal, insertion and a different phase or record',t=>{
  const dir=fs.mkdtempSync(os.tmpdir()+'/joint-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  for(let i=0;i<5;i++) for(const suffix of ['clock','jsonl']) fs.writeFileSync(dir+'/'+i+'.'+suffix,String(i))
  for(const stage of ['safe','fresh']) for(const suffix of ['cut','reference'])
    fs.writeFileSync(dir+'/'+stage+'.'+suffix,stage)
  const check=pin(dir,true)
  check(dir)
  const bad=()=>assert.throws(()=>check(dir),/REPLAY_FAILED/)
  fs.writeFileSync(dir+'/safe.reference','fresh')
  bad()
  fs.writeFileSync(dir+'/safe.reference','safe')
  fs.copyFileSync(dir+'/0.jsonl',dir+'/extra.jsonl')
  bad()
  fs.unlinkSync(dir+'/extra.jsonl')
  fs.appendFileSync(dir+'/0.jsonl','0')
  bad()
  fs.unlinkSync(dir+'/0.jsonl')
  bad()
})

test('ordinary replay splits and joins proved manager ranges only within each anchored ID',()=>{
  const address='0x'+'a'.repeat(40), blockHash='0x'+'b'.repeat(64)
  const word=n=>'0x'+n.toString(16).padStart(64,'0')
  const ids=[word(1),word(2)]
  const chain={key:'a',id:1,npms:{[address]:{}}}
  const evidence={through:15,snapshots:new Map([[address,{}]])}
  const changes=[TOPIC.IncreaseLiquidity,TOPIC.IncreaseLiquidityV3,TOPIC.DecreaseLiquidity,TOPIC.Collect]
  const logs=ids.flatMap((id,i)=>[
    {address,logIndex:2*i,data:'0x',topics:[TOPIC.Transfer,word(0),null,id]},
    {address,logIndex:2*i+1,data:'0x'+'0'.repeat(24)+address.slice(2),topics:[TOPIC.Collect,id]},
  ])
  const receipts={tx:{hash:'tx',index:0,block:4,logs,status:'success'}}
  const tape=[]
  const filter=(topics,fromBlock,toBlock)=>({address,topics,fromBlock,toBlock})
  for(const topics of [[TOPIC.Transfer,null,null,ids],[changes,ids]]) for(const n of [4,10]) {
    const items=logs.filter(l=>l.topics.length===topics.length)
    tape.push({name:'logs',args:[filter(topics,n,n+5),false],result:n>4?[]:items.map(l=>({
      ...l,transactionIndex:0,removed:false,blockNumber:4,blockHash,transactionHash:'tx',
    }))})
  }
  const input={chain,evidence,receipts,tape}
  const ref=reference(input,{4:{hash:blockHash},15:{hash:word(15)}})
  const read=windows(input,ref)
  assert.deepEqual(read(filter([changes,ids[1]],4,15),false).map(l=>l.logIndex),[3])
  assert.deepEqual(read(filter([TOPIC.Transfer,null,null,ids],5,14),false),[])
  for(const f of [filter([changes,ids],3,4),filter([changes,ids],4,16),filter([changes,word(3)],4,5),
    filter([changes,[ids[0],ids[0]]],4,15),filter([changes,ids],5,4),{...filter([changes,ids],4,5),address:'other'}])
    assert.throws(()=>read(f,false))
  for(const change of [r=>r.pages.pop(),r=>r.pages.push(r.pages[1]),r=>r.id++,r=>r.through--,
    r=>r.headers[4].hash=word(4),r=>r.pages[0].result.pop(),r=>r.pages[2].result[0].data='0x',
    r=>r.receipts='other',r=>r.pages[1].args[0].topics[3]=ids[0]]){
    const corrupt=structuredClone(ref)
    change(corrupt)
    assert.throws(()=>windows(input,corrupt))
  }
})
