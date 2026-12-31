// Runs without the secret, network or a writable filesystem. The relay accepts
// only a public manager range or the hash of a selected public receipt.
import fs from 'node:fs'
import http from 'node:http'
import {clean,fail} from './allow.mjs'
import {inspect} from './probe.mjs'
import {begin,end,publicGate} from './scope.mjs'
function relay(chain,index,method,[arg]){
  const message=method==='eth_getLogs'?[chain,index,'L',Number(arg.fromBlock),Number(arg.toBlock)]:
    method==='eth_getTransactionReceipt'?[chain,index,'R',arg]:null
  if(!message)throw Error()
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:'/relay/rpc',path:'/',method:'POST',agent:false,
          signal:AbortSignal.timeout(15000)},res=>{
      if(res.statusCode!==200){res.destroy();reject(Error());return}
      const chunks=[]
      res.on('data',c=>chunks.push(c))
      res.on('error',reject)
      res.on('end',()=>{
        try{resolve(JSON.parse(Buffer.concat(chunks).toString()))}catch{reject(Error())}
      })
    })
    req.on('error',reject)
    req.end(JSON.stringify(message))
  })
}
let result=fail
try {
  const {archive,wallets}=JSON.parse(fs.readFileSync(0,'utf8'))
  result=clean(await inspect({archive,wallets,begin,end,publicGate,relay}))
} catch {}
fs.writeSync(1,JSON.stringify(result))
