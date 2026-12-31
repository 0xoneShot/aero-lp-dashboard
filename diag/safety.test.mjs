import assert from 'node:assert/strict'
import test from 'node:test'
import {spawnSync} from 'node:child_process'
import {guard} from '../scratch/once/guard.mjs'
import {CHAINS,TOPIC} from '../scratch/once/facts.mjs'
import {fixture,mock} from '../scratch/once/fixture.mjs'
import {fail} from './allow.mjs'
const tx=n=>'0x'+n.toString(16).padStart(64,'0')
const query=(i=0)=>['base',i,'L',12345,12345]
const receipt=(i=0,n=12345)=>['base',i,'R',tx(n)]
test('only the exact two pinned hosts, methods and protocol filters',()=>{
  const allow=guard(0)
  for(const i of [0,1]){
    const {url,body,accept}=allow(query(i),1)
    assert.equal(url,CHAINS.base.logs[i])
    assert.deepEqual(body,{jsonrpc:'2.0',id:1,method:'eth_getLogs',params:[{fromBlock:'0x3039',toBlock:'0x3039',
      address:Object.keys(CHAINS.base.npms),topics:[TOPIC.Collect]}]})
    accept(mock(body))
  }
  for(const i of [0,1]){
    const {body,accept}=allow(receipt(i),2)
    assert.deepEqual(body,{jsonrpc:'2.0',id:1,method:'eth_getTransactionReceipt',params:[tx(12345)]})
    assert.equal(accept(mock(body)).transactionHash,tx(12345))
  }
  assert.throws(()=>allow(receipt(),3))
})
test('no arbitrary fields, verbs, retries, addresses, redirects or unbounded ranges',()=>{
  for(const bad of [null,{},['base',0,'eth_call',{}],['base',0,'R','0x00'],['base',2,'R',tx(1)],
    ['base',0,'L',1,1001],['base',0,'L',0,1],['base',0,'L',2,1],['base',0,'L',1,Infinity],
    ['base',0,'L',1,'2'],['__proto__',0,'R',tx(1)],['https://demo.invalid',0,'R',tx(1)],
    [...query(),{}],[...receipt(),{headers:{x:'bad'}}]]){
    const allow=guard(0)
    assert.throws(()=>allow(bad,0))
    assert.throws(()=>allow(query(),0))
  }
  const allow=guard(0)
  allow(query(),1)
  assert.throws(()=>allow(query(),2))
  assert.throws(()=>guard(1)(query(),170001))
})
test('a projection permits exactly one matching receipt pair, never a range',()=>{
  for(const bad of [query(),receipt(1,6),receipt()]){
    const allow=guard(0)
    allow(receipt(0),1)
    allow(receipt(1),2)
    assert.throws(()=>allow(bad,3))
  }
})
test('only paired index results can lead to a receipt',()=>{
  for(const bad of [[],[{transactionHash:tx(2)}]]){
    const allow=guard(0)
    const a=allow(query(),1), b=allow(query(1),1)
    a.accept(mock(a.body))
    if(bad.length)assert.throws(()=>b.accept(bad))
    else b.accept(bad)
    assert.throws(()=>allow(receipt(),2))
  }
})
test('256 total requests and 8 distinct receipts maximum',()=>{
  const g=guard(0)
  for(let n=1;n<=128;n++)for(const i of [0,1])g(['base',i,'L',n,n],1)
  assert.throws(()=>g(query(),2))
  const allow=guard(0)
  for(const i of [0,1]){
    const {body,accept}=allow(query(i),1)
    accept(Array.from({length:9},(_,j)=>({...mock(body)[0],transactionHash:tx(j+1)})))
  }
  for(let n=1;n<=8;n++)for(const i of [0,1])allow(receipt(i,n),2)
  assert.throws(()=>allow(receipt(0,9),2))
})
function execute(path,input){
  const r=spawnSync(process.execPath,[path],{env:{},input,encoding:'utf8',timeout:5000})
  assert.equal(r.status,0)
  assert.equal(r.stderr,'')
  assert.equal(r.stdout.includes('DO_NOT_OUTPUT'),false)
  return r.stdout
}
test('authentication, fixed error location, date and configured wallet projection',()=>{
  for(const mode of ['stale','injection','tamper']){
    assert.equal(execute('scratch/once/open.mjs',fixture(mode)),'{}')
  }
  const result=JSON.parse(execute('scratch/once/open.mjs',fixture('warm')))
  assert.deepEqual(Object.keys(result),['wallets','archive'])
  assert.equal(Object.hasOwn(result.archive,'secret.json'),false)
})
test('unapproved outputs are coalesced, with no echo',()=>{
  const ok={constraint:'MIXED_GATES',role:'OTHER',family:'APPROVAL',multiple:true,unknown:false,funds:true}
  for(const data of ['','::warning::DO_NOT_OUTPUT',JSON.stringify(ok)+'\n',JSON.stringify({...ok,id:'DO_NOT_OUTPUT'}),
    JSON.stringify({...ok,role:'ANY'}),JSON.stringify({...ok,unknown:'false'}),JSON.stringify({...ok,role:'OTHER\n'})]){
    assert.equal(execute('diag/filter.mjs',data),JSON.stringify(fail))
  }
  assert.equal(execute('diag/filter.mjs',JSON.stringify(ok)),JSON.stringify(ok))
})
