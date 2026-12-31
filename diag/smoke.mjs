import fs from 'node:fs'
import http from 'node:http'
import assert from 'node:assert/strict'
import os from 'node:os'
assert.deepEqual(Object.keys(os.networkInterfaces()).filter(k=>k!=='lo'),[])
assert.equal(process.env.AERO_CONFIG,undefined)
assert.throws(()=>fs.writeFileSync('/app/diag/unsafe','x'))
assert.throws(()=>fs.writeFileSync('/relay/write','x'))
assert.match(fs.readFileSync('/proc/self/mountinfo','utf8'),/ \/work rw,[^\n]+ - tmpfs /)
const rpc = (method,params) => new Promise((resolve,reject)=>{
  const req = http.request({socketPath:'/relay/rpc',method:'POST'},res=>{
    res.resume()
    res.once('end',()=>resolve(res.statusCode))
  })
  req.on('error',reject)
  req.end(JSON.stringify({url:'https://mainnet.base.org',body:{jsonrpc:'2.0',id:1,method,params}}))
})
assert.equal(await rpc('eth_getBlockByNumber',['0x1',false]),200)
assert.equal(await rpc('eth_sendRawTransaction',['0x00']),403)
assert.equal(await rpc('eth_getBlockByNumber',['latest',false]),403)
const command = msg => new Promise((resolve,reject)=>{
  const req=http.request({socketPath:'/relay/rpc',method:'POST'},res=>{
    res.resume()
    res.once('end',()=>resolve(res.statusCode))
  })
  req.on('error',reject)
  req.end(JSON.stringify(msg))
})
assert.equal(await command({blocks:{base:100,op:100,eth:100,arc:100}}),200)
assert.equal(await command({url:'https://ntfy.sh/',body:{jsonrpc:'2.0',id:1,method:'eth_getBlockByNumber',params:['0x1',false]}}),403)
assert.equal(await command({phase:'headers'}),200)
assert.equal(await rpc('eth_getBlockByNumber',['0x1',false]),200)
assert.equal(await rpc('eth_getBlockByNumber',['0x1',true]),403)
assert.equal(await command({phase:'sealed'}),200)
assert.equal(await rpc('eth_getBlockByNumber',['0x1',false]),403)
assert.equal(await command({phase:'headers'}),403)
