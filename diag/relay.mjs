// This host process has no credential binding or filesystem access to worker state.
// A single local socket, no proxy support, fixed endpoints and no method passthrough.
import http from 'node:http'
import { writeFileSync } from 'node:fs'
import { CHAINS } from '../lib/config.mjs'
import { gate } from './gate.mjs'
const [socket, ready, mode] = process.argv.slice(2)
const full = mode === 'paired' || mode === 'paired-fixture'
const online = mode === 'read' || mode === 'paired'
let fresh = false, safeHeads
import {budget} from './budget.mjs'
const meter=budget(), end=Date.now()+1030000
let heads, phase='scan', active=0
const check = ok => { if (!ok) throw Error() }
const server = http.createServer(async (req,res) => {
  let data = ''
  try {
    check(req.method === 'POST' && req.url === '/' && Date.now() < end)
    for await (const chunk of req) { data += chunk; check(data.length <= 67584) }
    const msg = JSON.parse(data)
    check(phase!=='sealed')
    if (msg.phase) {
      check(heads && active===0 && Object.keys(msg).length===1)
      if (phase==='headers' && msg.phase==='reports' && full) meter.resume()
      else if (phase==='reports' && msg.phase==='fresh' && full && !fresh) {
        fresh=true
        safeHeads=heads
        heads=undefined
      } else check(phase==='scan' && msg.phase==='headers' ||
        !full && phase==='headers' && msg.phase==='sealed' ||
        full && fresh && phase==='reports' && msg.phase==='sealed')
      phase=msg.phase
      if (phase==='headers') meter.restrict()
      res.end('true')
      return
    }
    if (msg.blocks) {
      check(!heads && Object.keys(msg).length === 1 && Object.keys(msg.blocks).length === 4)
      for (const k of Object.keys(CHAINS)) check(Number.isSafeInteger(msg.blocks[k]) && msg.blocks[k] > 0 && msg.blocks[k] <= 0xffffffff)
      if (fresh) {
        check(phase==='fresh' && Object.keys(CHAINS).every(k=>msg.blocks[k]>=safeHeads[k]))
        phase='scan'
      }
      heads = msg.blocks
      res.end('true')
      return
    }
    const {url,body}=gate(msg.url,msg.body,CHAINS,heads,fresh && !heads)
    if (phase==='headers') check([body].flat().every(x=>(x.method==='eth_getBlockByNumber' && x.params[1]===false) || x.method==='eth_getTransactionReceipt'))
    let ms
    try { ms=meter.charge(body,heads) }
    catch { phase='sealed';res.writeHead(413);res.end();return }
    if (!online) { res.end('{"jsonrpc":"2.0","id":1,"result":"fixture"}'); return }
    let chunks
    try {
      active++
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      const r = await fetch(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.any([ac.signal,AbortSignal.timeout(ms)])})
      if (!r.ok) {
        await r.body?.cancel().catch(()=>{})
        if ([401,403,407,451].includes(r.status)) { phase='sealed';res.writeHead(401) }
        else res.writeHead([408,429,504].includes(r.status)?r.status:502)
        res.end()
        return
      }
      let size = 0
      chunks = []
      for await (const chunk of r.body) {
        size += chunk.length
        check(size <= 32 * 1024 * 1024)
        chunks.push(chunk)
      }
    } catch(e) {
      res.writeHead(e?.name==='TimeoutError'?504:502)
      res.end()
      return
    } finally { active-- }
    // A completed response with contradictory identity poisons the whole
    // session. Use the outer terminal denial, never a retryable HTTP error.
    check(phase!=='sealed')
    const answer = JSON.parse(Buffer.concat(chunks).toString())
    check(Array.isArray(body) === Array.isArray(answer))
    const answers=[answer].flat(), ids=new Set([body].flat().map(x=>x.id))
    for (const a of answers) {
      check(a?.jsonrpc==='2.0' && ids.delete(a.id) && (Object.hasOwn(a,'result')!==Object.hasOwn(a,'error')))
      if (Object.hasOwn(a,'error')) {
        check(Number.isInteger(a.error.code))
        if ([401,403,4100].includes(a.error.code)) { phase='sealed';res.writeHead(401);res.end();return }
      }
    }
    check(ids.size===0)
    res.end(JSON.stringify(answer))
  } catch {
    res.writeHead(403); res.end()
    if (online || full) {phase='sealed'; server.close()}
  }
})
server.listen(socket,()=>writeFileSync(ready,'ready'))
