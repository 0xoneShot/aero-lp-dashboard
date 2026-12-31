// No binding, no arguments from the cache and no logging. The relay socket
// lives in a private directory. The offline test mode never opens a URL.
import http from 'node:http'
import https from 'node:https'
import {writeFileSync} from 'node:fs'
import {performance} from 'node:perf_hooks'
import {guard} from './guard.mjs'
const [socket,ready,mode]=process.argv.slice(2)
const check=v=>{if(!v) throw Error()}
check(!process.env.AERO_CONFIG && ['fixture','read'].includes(mode))
const prepare=guard(performance.now())
function read(url,body){
  return new Promise((resolve,reject)=>{
    const req=https.request(url,{method:'POST',agent:false,signal:AbortSignal.timeout(12000),
      headers:{'content-type':'application/json','accept':'application/json'}},res=>{
      if(res.statusCode!==200){res.destroy();reject(Error());return}
      let n=0
      const chunks=[]
      res.on('data',c=>{
        n+=c.length
        if(n>8*1024*1024){res.destroy();reject(Error())}else chunks.push(c)
      })
      res.on('error',reject)
      res.on('end',()=>{
        try{
          const obj=JSON.parse(Buffer.concat(chunks).toString())
          check(obj.jsonrpc==='2.0' && obj.id===1 && obj.result!=null && !Object.hasOwn(obj,'error'))
          resolve(obj.result)
        }catch{reject(Error())}
      })
    })
    req.on('error',reject)
    req.end(JSON.stringify(body))
  })
}
const server=http.createServer(async(req,res)=>{
  try{
    check(req.url==='/' && req.method==='POST')
    let raw=''
    for await(const chunk of req){
      raw+=chunk
      check(raw.length<=160)
    }
    const {url,body,accept}=prepare(JSON.parse(raw),performance.now())
    const response=mode==='read'?await read(url,body):(await import('./fixture.mjs')).mock(body)
    res.end(JSON.stringify(accept(response)))
  }catch{
    res.writeHead(403);res.end()
    server.close()
  }
})
server.listen(socket,()=>writeFileSync(ready,'ok',{flag:'wx'}))
