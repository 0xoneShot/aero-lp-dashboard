// Local-only JSON-RPC fixture for the production cache-crypt current CLI.
import fs from 'node:fs'
import net from 'node:net'
import { toFunctionSelector, encodeFunctionResult, parseAbi } from 'viem'
import { factoryAbi, gaugeAbi, npmAbi, clPoolAbi, erc20Abi } from '../../lib/abi.mjs'
import { sqrtRatioAtTick } from '../../lib/univ3.mjs'
import { CHAINS } from '../../lib/config.mjs'
net.Socket.prototype.connect=()=>process.exit(93)
const funcs=[...factoryAbi,...gaugeAbi,...npmAbi,...clPoolAbi,...erc20Abi,...parseAbi(['function factory() view returns (address)'])]
const height=Number(process.env.HEIGHT), fault=process.env.FAULT
const hex=n=>'0x'+n.toString(16), addr=n=>'0x'+n.toString(16).padStart(40,'0')
const pool=addr(131), gauge=addr(992)
const now=1800000000+height
Date.now=()=>now*1000
let clock=0
// Skip only the 200ms pacing waits; charge all real transport items.
performance.now=()=>clock
globalThis.fetch=async (url,opts)=>{
  if(url.startsWith('https://0xoneshot.github.io/aero-lp-dashboard/data/')){
    const f='prior/data/'+url.split('/').pop()
    return {url,status:fs.existsSync(f)?200:404,bytes:()=>fs.readFileSync(f)}
  }
  const chain=Object.values(CHAINS).find(c=>c.rpc.archive===url)
  if(!chain)process.exit(94)
  const {id,method,params}=JSON.parse(opts.body)
  clock+=fault==='timeout'?3000:205
  fs.appendFileSync('calls',chain.key+' '+method+'\n')
  const eth=chain.key==='eth', n=Number(params[0])
  const block=Number.isInteger(n)?n:height
  const factory=Object.values(chain.npms)[0].factory
  const bySymbol=s=>Object.keys(chain.tokens).find(k=>chain.tokens[k].symbol===s)
  let result
  if(method==='eth_chainId')result=hex(chain.id)
  else if(method==='eth_getBlockByNumber')result={number:hex(block),timestamp:hex(now+block-height),
    hash:'0x'+(fault==='fork'&&eth?'f':block.toString(16).padStart(64,'0')).padStart(64,'0'),transactions:[]}
  else if(method==='eth_getBalance')result='0x0'
  else if(method==='eth_getCode')result=fault==='unsupported'?'0x1234':
    '0x363d3d373d3d3d363d73'+Object.keys(chain.gaugeImpls)[0].slice(2)+'5af43d82803e903d91602b57fd5bf3'
  else if(method==='eth_call'){
    const {data,to}=params[0], f=funcs.find(x=>toFunctionSelector(x)===data.slice(0,10))
    const x=data.slice(10,74)
    const own=x.endsWith('a'.repeat(40))
    if(f.name==='allPools'){
      fs.appendFileSync('indexes',chain.key+' '+BigInt('0x'+x)+'\n')
      if(fault==='denied')return new Response(null,{status:429})
    }
    const value={
      allPoolsLength:eth?33n:chain.key==='op'?35n:0n,
      allPools:f.name==='allPools'?addr(100+Number(BigInt('0x'+x))):null,
      balanceOf:0n,factory:fault==='wrong'?addr(99):factory,
      gauge:eth && to.toLowerCase()===pool?gauge:addr(0),pool,
      ownerOf:fault==='owner'?addr(88):gauge,
      stakedValues:!own||fault==='omit'||fault==='exit'?[]:[19n],
      stakedContains:fault!=='exit',
      positions:[0n,addr(0),bySymbol('USDC'),bySymbol('WETH'),10,198000,202000,500000000000000n,0n,0n,0n,0n],
      getPool:pool,slot0:[sqrtRatioAtTick(200000),200000,0,0,0,true],
    }
    result=encodeFunctionResult({abi:[f],functionName:f.name,result:value[f.name]})
  } else process.exit(95)
  return Response.json({id,jsonrpc:'2.0',result})
}
