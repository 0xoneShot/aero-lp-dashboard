import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gate} from './gate.mjs'
const url = 'https://archive.invalid', logs = 'https://logs.invalid/lp', trace = 'https://trace.invalid'
const a = n => '0x' + n.repeat(40), h = n => '0x' + n.repeat(64)
const ca = a('1'), token = a('2'), factory = a('3'), owner = a('4'), feed = a('5'), dummy = a('7')
const account = owner.slice(2).padStart(64,'0'), max = '0'.repeat(32)+'f'.repeat(32)
const u = n => n.toString(16).padStart(64,'0')
const cc = {base:{key:'base',tokens:{[token]:{price:'feed:'+feed}},npms:{[ca]:{factory}},rpc:{archive:url,logs:[logs],trace}}}
const heads = {base:50000}
const req = (method,params,id=0) => ({id,jsonrpc:'2.0',method,params})
const send = (r,v=url) => gate(v,r,cc,heads)
const deny = (r,v=url) => assert.throws(()=>send(r,v), e=>e.message==='')
const read = req('eth_getBlockByNumber',['0x1',false])
const accountCall = req('eth_getBalance',[owner,'latest'])
const call = (to,d,from) => req('eth_call',[{to,data:'0x'+d,...(from?{from}:{})},'latest'])
const history = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
test('exact HTTPS route, role, unknown heads, and upper bound',()=>{
  assert.equal(gate(url,read,cc).url,url+'/')
  assert.throws(()=>gate(url,accountCall,cc))
  assert.throws(()=>gate(url,req(read.method,['0x1',true]),cc))
  for(const v of [url+'/../',url+'?x',url+'#',url+'/x',url+'.other.invalid',logs,trace,'http://archive.invalid','https://a@archive.invalid']) deny(read,v)
  for(const b of ['0xc351','latest','safe','0x00','-1','0x1\n',123]) deny(req(read.method,[b,false]))
  assert.equal(send(accountCall).body.params[1],'0xc350')
  assert.equal(accountCall.params[1],'latest')
})
test('bounded batch all-or-nothing and no additional fields',()=>{
  const batch = Array.from({length:20},(_,id)=>({...read,id}))
  assert.deepEqual(send(batch).body,batch)
  for(const x of [[],[...batch,{...read,id:21}],[read,read],[read,req('eth_sendRawTransaction',['0x1234'],1)],
    {...read,key:'unknown'}, {...read,id:'secret'}, {...read,jsonrpc:'1.0'}, null, read.method, JSON.stringify(read)]) deny(x)
})
test('historical call ABI and simulation only',()=>{
  const collect = 'fc6f7865'+u(1)+account+max+max
  for(const r of [call(ca,collect,owner),call(token,'70a08231'+account),call(ca,'99fbab88'+u(1)),
    call(factory,'28af8d0b'+account+account+u(1)),call(ca,'6352211e'+u(1)),call(dummy,'3850c7bd'),
    call(feed,'feaf968c'),call(dummy,'d942be03'+account+u(64)+u(1)+u(3)),
    call(dummy,'ba135be9'+account),call(dummy,'c69deec5'+account+u(1))]) assert.equal(send(r).body.params[1],'0xc350')
  for(const r of [call(ca,collect),call(dummy,collect,owner),call(ca,collect,token),call(ca,collect+'00',owner),
    call(ca,'a9059cbb'+account+u(1)),call(dummy,'feaf968c'),call(token,'70a08231'+u(1)+u(2)),
    req('eth_call',[{to:ca,data:'0x'+collect,from:owner,value:'0x0'},'0x1']),req('eth_call',[{to:dummy,data:'0x3850c7bd'},'0x1',{}])]) deny(r)
})
test('logs and trace only allowed at correct endpoints',()=>{
  const tr = req('debug_traceTransaction',[h('1'),{tracer:'callTracer'}])
  send(tr,trace)
  deny(tr)
  deny(req(tr.method,[h('1'),{tracer:'anythingElse'}]),trace)
  deny(req(tr.method,[h('1'),{tracer:'callTracer',other:true}]),trace)
  const filter = {address:ca,topics:[history,null,null,h('1')],fromBlock:'0x1',toBlock:'0xc350'}
  const logsReq = f => req('eth_getLogs',[f])
  send(logsReq(filter),logs)
  deny(logsReq(filter))
  for(const f of [{...filter,fromBlock:'0x0'},{...filter,topics:[]},{...filter,extra:true},{...filter,address:dummy}]) deny(logsReq(f),logs)
})
test('known storage slot and scalar shape only',()=>{
  send(req('eth_getStorageAt',[owner,'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc','0x2']))
  deny(req('eth_getStorageAt',[owner,h('1'),'0x2']))
  for(const m of ['eth_getTransactionByHash','eth_getTransactionReceipt']) {
    send(req(m,[h('a')]))
    deny(req(m,[a('1')]))
  }
  for(const m of ['eth_getBalance','eth_getTransactionCount','eth_getCode']) {
    send(req(m,[owner,'0x1']))
    deny(req(m,[h('a'),'0x1']))
  }
})
import {filter} from './safe.mjs'
test('single-block indexed send and receive filters, narrow and exact',()=>{
 const targets=['1'.repeat(40),'0fef9e88a7b76bcdbf451780c6774fe32965ee98','2'.repeat(40)].map(s=>'0x'+s.padStart(64,'0'))
 const filter={address:token,fromBlock:'0x1',toBlock:'0x1',topics:[history,targets]}
 const ask=f=>req('eth_getLogs',[{...filter,...f}])
 send(ask({}),logs);send(ask({topics:[history,null,targets]}),logs)
 for(const f of [{address:dummy},{topics:[history,[...targets].reverse().slice(1)]},{toBlock:'0x2'},{topics:[history,[...targets,targets[0]]]}])deny(ask(f),logs)
})
test('strict first failed predicate only',()=>{
 const s='L143 INDEX_GAP'
 assert.equal(filter(s),s)
 for(const x of [null,[],{},'','unknown',s+'\n',s+'\n::error:: CANARY',s+' extra',s.replace('L143','L119'),s.replace('INDEX','secret'),s.replace('INDEX_GAP',owner)])assert.equal(filter(x),'INSUFFICIENT')
})
test('manager OR is restricted to one bounded unique ID slot on the two position indexes',()=>{
  const kinds=['IncreaseLiquidity','IncreaseLiquidityV3','DecreaseLiquidity','Collect']
  return import('../lib/abi.mjs').then(({TOPIC})=>{
    for(const prefix of [[history,null,null],[kinds.map(k=>TOPIC[k])]]){
      const query=slot=>req('eth_getLogs',[{address:ca,topics:[...prefix,slot],fromBlock:'0x1',toBlock:'0xc350'}])
      send(query([h('1'),h('2')]),logs)
      const ids=Array.from({length:8},(_,i)=>h(String(i)))
      send(query(ids),logs)
      for(const slot of [[],[h('1')],[...ids,h('8')],[h('1'),h('1')],[h('a'),h('A')],
        [h('1'),null],[h('1'),[h('2')]],['0x12',h('2')]]) deny(query(slot),logs)
    }
  })
})
test('latest is limited to fresh tip discovery for a chain with a fresh lag',()=>{
  const tip=req('eth_getBlockByNumber',['latest',false])
  const fresh=structuredClone(cc)
  fresh.base.freshSecs=36
  assert.throws(()=>gate(url,tip,fresh))
  assert.throws(()=>gate(url,tip,cc,{},true))
  assert.throws(()=>gate(url,tip,fresh,heads,true))
  assert.deepEqual(gate(url,tip,fresh,{},true).body,tip)
})
