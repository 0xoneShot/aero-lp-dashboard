// This host process has no credential binding or filesystem access to worker state.
// A single local socket, no proxy support, fixed endpoints and no method passthrough.
import http from 'node:http'
import { writeFileSync } from 'node:fs'
import { CHAINS } from '../lib/config.mjs'
import { gate } from './gate.mjs'
const [socket, ready, mode] = process.argv.slice(2)
const online = mode === 'read'
import {budget} from './budget.mjs'
const meter=budget(), end=Date.now()+1030000
let heads
const check = ok => { if (!ok) throw Error() }
const server = http.createServer(async (req,res) => {
  let data = ''
  try {
    check(req.method === 'POST' && req.url === '/' && Date.now() < end)
    for await (const chunk of req) { data += chunk; check(data.length <= 67584) }
    const msg = JSON.parse(data)
    if (msg.blocks) {
      check(!heads && Object.keys(msg).length === 1 && Object.keys(msg.blocks).length === 4)
      for (const k of Object.keys(CHAINS)) check(Number.isSafeInteger(msg.blocks[k]) && msg.blocks[k] > 0 && msg.blocks[k] <= 0xffffffff)
      heads = msg.blocks
      res.end('true')
      return
    }
    if (msg.target) {
      check(Object.keys(msg).length===1)
      meter.bind(msg.target,heads)
      res.end('true')
      return
    }
    const {key,url,body}=gate(msg.url,msg.body,CHAINS,heads)
    const ms=meter.charge(key,body,heads)
    if (!online) { res.end('{"jsonrpc":"2.0","id":1,"result":"fixture"}'); return }
    try {
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      const r = await fetch(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.any([ac.signal,AbortSignal.timeout(ms)])})
      check(r.ok)
      let size = 0
      const chunks = []
      for await (const chunk of r.body) {
        size += chunk.length
        check(size <= 32 * 1024 * 1024)
        chunks.push(chunk)
      }
      const answer = JSON.parse(Buffer.concat(chunks).toString())
      check(Array.isArray(body) === Array.isArray(answer))
      res.end(JSON.stringify(answer))
    } catch { res.writeHead(502); res.end() }
  } catch {
    res.writeHead(403); res.end()
    if (online) server.close()
  }
})
server.listen(socket,()=>writeFileSync(ready,'ready'))
