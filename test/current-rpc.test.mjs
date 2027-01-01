import test from 'node:test'
import assert from 'node:assert/strict'
import { bounded } from '../scripts/current-job.mjs'

const primary = 'https://first.invalid', backup = 'https://second.invalid'
const chain = { id: 1, rpc: { archive: primary, fallbacks: [{ url: backup }] } }
const block = { number: '0xa', hash: '0x' + 'c'.repeat(64), timestamp: '0x100' }
const head = { method: 'eth_getBlockByNumber', params: ['0xa', false] }
const call = { method: 'eth_call', params: [{ to: '0x'+'1'.repeat(40), data:'0xab' }, '0xa'] }
function fake(t) {
  let clock = 0, controller
  const calls = [], slow = new Set()
  const state = { calls, slow, chainId: '0x1', block, advance: ms => { clock += ms } }
  t.mock.method(performance, 'now', () => clock)
  t.mock.method(AbortSignal, 'timeout', ms => {
    controller = new AbortController()
    state.ms = ms
    return controller.signal
  })
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const {id,method,params} = JSON.parse(body)
    calls.push([url,method,params])
    clock += 201
    if (slow.has(calls.length)) {
      controller.abort(new DOMException('private marker', 'TimeoutError'))
      throw controller.signal.reason
    }
    const result = method === 'eth_chainId' ? state.chainId : method === head.method ? state.block : '0x01'
    return state.reply ?? Response.json({jsonrpc:'2.0',id,result})
  })
  return state
}

test('one recovery only, even with an unavailable backup or no state alternative', async t => {
  const f = fake(t)
  f.slow.add(1); f.slow.add(2)
  await assert.rejects(bounded()(chain).request(head))
  assert.deepEqual(f.calls.map(x=>x[0]),[primary,backup])
  f.slow.add(3)
  await bounded()({ ...chain, rpc:{ archive:primary } }).request(head)
  assert.deepEqual(f.calls.slice(2).map(x=>x[0]),[primary,primary,primary])
})

test('wrong chain, height, hash or timestamp rejects before retrying a wallet read', async t => {
  const f = fake(t)
  for (const edit of [ {chainId:'0x2'}, {chainId:true}, ...[{number:'0xb'}, {hash:'0x'+'d'.repeat(64)}, {timestamp:'0x101'}]
    .map(change=>({block:{...block,...change}})) ]) {
    f.calls.length=0
    f.chainId='0x1'; f.block=block
    const client=bounded()(chain)
    await client.request(head)
    Object.assign(f,edit)
    f.slow.add(2)
    await assert.rejects(client.request(call))
    assert.equal(f.calls.filter(x=>x[1]===call.method).length,1)
  }
})

test('no retry after HTTP refusal, RPC error, wrong ID or Retry-After', async t => {
  const f=fake(t)
  for (const reply of [ ...[402,403,429,503].map(status=>new Response(null,{status})),
    Response.json({id:1,jsonrpc:'2.0',result:block},{headers:{'Retry-After':'90'}}),
    Response.json({id:1,jsonrpc:'2.0',error:{code:429}}), Response.json({id:2,jsonrpc:'2.0',result:block}) ]) {
    f.calls.length=0
    f.reply=reply
    await assert.rejects(bounded()(chain).request(head))
    assert.equal(f.calls.length,1)
  }
})

test('deadline and 400 sends include recovery, revalidation and all clients', async t => {
  const f=fake(t)
  const make=bounded(), client=make(chain)
  await client.request(head)
  f.slow.add(2)
  await client.request(call)
  await client.request(call)
  assert.deepEqual(f.calls.map(x=>x[1]),[head.method,call.method,'eth_chainId',head.method,call.method])
  const next=make(chain)
  for(let i=5;i<400;i++)await next.request(head)
  await assert.rejects(client.request(head))
  assert.equal(f.calls.length,400)
  const late=bounded()(chain)
  f.advance(94900)
  await assert.rejects(late.request(head))
  assert.equal(f.ms,100)
  await assert.rejects(late.request(head))
  assert.equal(f.calls.length,401)
})

test('native fetch: late body, completed refusal, bad JSON and second timeout', async t => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const native = globalThis.fetch, timer = AbortSignal.timeout
  const calls = []
  let mode
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const {id, method} = JSON.parse(body)
    const answer = JSON.stringify({jsonrpc:'2.0',id,result:method==='eth_chainId'?'0x1':block})
    const refusal = JSON.stringify({jsonrpc:'2.0',id,error:{code:429}})
    if (req.url === '/backup' && mode !== 'twice') return res.end(answer)
    if (mode === 'pause') res.setHeader('Retry-After','30')
    res.writeHead(mode === 'limited' ? 429 : 200)
    res.flushHeaders()
    if (mode === 'rpc') return res.end(refusal)
    if (mode === 'broken') return res.end('{xyz}')
    if (mode === 'cut') return res.end('{"jsonrpc":')
    if (mode === 'disconnect') return setTimeout(()=>res.destroy(),20)
    // Stalled chunked response, including a complete RPC error without EOF.
    if (mode === 'refused') res.write(refusal)
    if (mode === 'partial') res.write('{"jsonrpc":')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{ server.closeAllConnections(); server.close() })
  t.mock.method(AbortSignal,'timeout',ms=>timer(mode==='late'?ms:250))
  t.mock.method(globalThis,'fetch',async (url, opts)=>{
    calls.push(url)
    const r=await native('http://127.0.0.1:'+server.address().port+(url===primary?'/primary':'/backup'),opts)
    assert.equal(opts.signal.aborted,false)
    return r
  })
  for (mode of ['late','partial','twice','rpc','refused','limited','pause','broken','cut','disconnect']) {
    calls.length=0
    const read=bounded()(chain).request(head)
    if (mode==='late' || mode==='partial') assert.deepEqual(await read,block)
    else await assert.rejects(read)
    assert.deepEqual(calls,['late','partial','twice'].includes(mode)?[primary,backup,backup].slice(0,mode==='twice'?2:3):[primary],mode)
  }
})

test('unrelated body abort is terminal', async t => {
  let n=0
  t.mock.method(globalThis,'fetch',async ()=>{
    n++
    return new Response(new ReadableStream({start(c){c.error(new DOMException('other','AbortError'))}}))
  })
  await assert.rejects(bounded()(chain).request(head))
  assert.equal(n,1)
})
