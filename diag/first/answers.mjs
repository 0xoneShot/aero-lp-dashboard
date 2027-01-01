// Values as observed by the accounting code, not HTTP responses. Keep only
// ledger fields. Drop tx signatures, freeform revert data and unrelated inputs.
import {decodeAbiParameters as decode,encodeAbiParameters as encode,parseAbiParameters as abi,toFunctionSelector} from 'viem'
import {addr,hash,hex,num,array,pick,maybe,need} from './seed.mjs'
const router='0x0fef9e88a7b76bcdbf451780c6774fe32965ee98'
const execute=toFunctionSelector('execute(bytes,bytes[],uint256)')
const outer=abi('bytes,bytes[],uint256')
const claim='address,(uint256,address,uint128,uint128)'
const layouts={
  '0x27':[claim],
  '0x2627':['address,(uint256,uint128,uint256,uint256,uint256),bool',claim],
  '0x2429':['address,address,address,int24,int24,int24,uint8,uint256,uint8,uint256,bool,bool,uint256,uint256,address,uint160,uint256','address,bytes32']
}
function payload(tx){
  const s=hex(tx.input),prefix=s.slice(0,10)
  if(tx.to?.toLowerCase()!==router||prefix!==execute)return prefix
  need(s.length<=4096)
  const [kind,inputs,deadline]=decode(outer,'0x'+s.slice(10))
  const layout=layouts[kind]
  need(layout?.length===inputs.length)
  const checked=inputs.map((data,i)=>{
    const special=kind==='0x2429'&&i===1
    const type=abi(special?'address,bytes':layout[i]),args=decode(type,data)
    if(special)need(args[1]==='0x'+'0'.repeat(64))
    return encode(type,args)
  })
  const canonical=execute+encode(outer,[kind,checked,deadline]).slice(2)
  need(canonical===s)
  return canonical
}
const integer=v=>{need(typeof v==='bigint'||Number.isSafeInteger(v));return v}
const quantity=x=>{need(typeof x==='string'&&/^0x[0-9a-f]{1,64}$/i.test(x));return x}
const index=x=>typeof x==='string'?quantity(x):integer(x)
const bool=x=>{need(typeof x==='boolean');return x}
const base={transactionHash:hash,transactionIndex:index,blockHash:hash,blockNumber:index}
const log=x=>({...pick(x,{...base,logIndex:index,removed:bool}),address:addr(x.address),data:hex(x.data),topics:array(hash)(x.topics)})
function header(x){
  return {number:integer(x.number),hash:hash(x.hash),timestamp:integer(x.timestamp),
    transactions:array(t=>typeof t==='string'?hash(t):pick(t,{hash,from:addr,to:maybe(addr)}))(x.transactions)}
}
function frame(t){
  if(t.error)return {error:true}
  const kind=['STATICCALL','DELEGATECALL'].includes(t.type)?t.type:'CALL'
  return {type:kind,...pick(t,{value:quantity,from:addr,to:maybe(addr),calls:array(frame)})}
}
const atom=v=>Array.isArray(v)?array(atom)(v):typeof v==='boolean'?v:typeof v==='string'?addr(v):integer(v)
export function projectAnswer(m,v){
  switch(m){
    case 'getBlock':return header(v)
    case 'getTransaction':return {...pick(v,{...base,hash,from:addr,to:maybe(addr),value:integer,chainId:maybe(integer)}),input:payload(v)}
    case 'getTransactionReceipt':
      need(['success','reverted'].includes(v.status))
      return {...pick(v,{...base,from:addr,to:maybe(addr),gasUsed:integer,effectiveGasPrice:integer,l1Fee:maybe(integer)}),
        status:v.status,logs:array(log)(v.logs)}
    case 'getBalance':case 'getTransactionCount':return integer(v)
    case 'getStorageAt':case 'getCode':return maybe(hex)(v)
    case 'readContract':return atom(v)
    case 'simulateContract':return {result:array(integer)(v.result)}
    case 'request':return array(x=>({transactionHash:hash(x.transactionHash),logs:array(log)(x.logs)}))(v)
    case 'debug_traceTransaction':return frame(v)
    case 'debug_traceBlockByNumber':return array(x=>({txHash:hash(x.txHash),result:frame(x.result)}))(v)
    case 'eth_getLogs':return array(log)(v)
    default:throw Error('METHOD')
  }
}

// Human-inspectable coordinates inside the envelope. Match the full call
// (including ABI and arguments) by digest in the closed offline consumer.
export function coordinates(method,[chain,args]){
  if(typeof chain==='number'){
    const q=args[0]
    if(method==='eth_getLogs')return [num(chain),pick(q,{address:addr,fromBlock:quantity,toBlock:quantity,
      topics:array(t=>t===null?null:Array.isArray(t)?array(hash)(t):hash(t))})]
    return [num(chain),method==='debug_traceTransaction'?hash(q):quantity(q)]
  }
  need(['base','eth','op','arc'].includes(chain))
  const q=args[0]??{}
  const info=pick(q,{address:addr,account:addr,slot:hash,hash,blockNumber:integer,includeTransactions:bool})
  if(q.blockTag==='safe')info.safe=true
  if(q.functionName){
    const calls=['balanceOf','getPool','positions','ownerOf','collect','slot0','getReserves','latestRoundData',
      'gauge','pool','stakedContains','stakedValues','earned','deferredEmissions','allPoolsLength','allPools','tokenOfOwnerByIndex']
    info.selector=calls.indexOf(q.functionName)
    if(q.args)info.args=array(a=>a&&typeof a==='object'&&!Array.isArray(a)?
      pick(a,{tokenId:integer,recipient:addr,amount0Max:integer,amount1Max:integer}):atom(a))(q.args)
  }
  if(method==='request'){
    need(q.method==='eth_getBlockReceipts');info.block=quantity(q.params[0])
  }
  return [chain,info]
}
