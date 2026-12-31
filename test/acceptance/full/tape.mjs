import fs from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ContractFunctionZeroDataError } from 'viem'
import { absent } from '../../../lib/errors.mjs'
import { encode, decode } from './wire.mjs'
export async function tape(script,paired=false) {
  const {PHASE, PLAY}=process.env
  const { CHAINS, COMPARE_CHAINS } = await import('../../../lib/config.mjs')
  const { clientOf } = await import('../../../lib/rpc.mjs')
  const path = PHASE + '-' + script
  const log = path + '.jsonl'
  const queue = new Map()
  if (PLAY && fs.existsSync(log)) {
    for (const row of fs.readFileSync(log, 'utf8').trim().split('\n').map(decode)) {
      if (paired && globalThis.joint && row.history) { globalThis.joint.register(row); continue }
      const k = encode(row.key)
      if (!queue.has(k)) queue.set(k, [])
      queue.get(k).push(row)
    }
  }
  const stop = why => {
    fs.writeFileSync('blocked', why)
    process.exit(94)
  }
  async function call(key, read) {
    if (PLAY) {
      const stage = paired && globalThis.joint?.active
      const row = stage ? globalThis.joint.read(key) : queue.get(encode(key))?.shift()
      if (!row) stop('UNRECORDED')
      if (!stage) fs.appendFileSync(path + '.used', '1')
      if (row.error === 'ABSENT') throw new ContractFunctionZeroDataError({ functionName: key[2][0].functionName })
      if (row.error) throw Error('fixture source unavailable')
      return row.value
    }
    // Update and its scan checker run sequentially. Count before dispatch.
    if (fs.existsSync('charged') && fs.statSync('charged').size >= 24000) stop('CALL_LIMIT')
    fs.appendFileSync('charged', '1')
    const row = { key, phase: PHASE }
    if (paired && globalThis.insideHistory) row.history = true
    const start = performance.now()
    try {
      const result=await read()
      row.value=key[1]==='simulateContract'?{result:result.result}:result
      return result
    } catch (err) {
      row.error = absent(err) ? 'ABSENT' : 'UNAVAILABLE'
      throw err
    } finally {
      row.elapsedMs = Math.ceil(performance.now() - start)
      fs.appendFileSync(log, encode(row) + '\n', { mode: 0o600 })
    }
  }
  const internal=new AsyncLocalStorage()
  const offline = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const q = JSON.parse(init.body)
    if (paired && internal.getStore()) {
      if (PLAY) stop('UNRECORDED')
      return offline(url,init)
    }
    if (init.method!=='POST' || !q.method || (!paired && q.method!=='eth_getLogs')) stop('METHOD')
    const { status, body } = await call([url, q.method, q.params], async () => {
      const r = await offline(url, init)
      return { status: r.status, body: await r.text() }
    })
    return new Response(body, { status })
  }
  for (const c of [...Object.values(CHAINS), ...Object.values(COMPARE_CHAINS)]) {
    const client = clientOf(c)
    // Out-of-scope comparison networks, discovery multicalls and token
    // metadata are optional. Fail locally; never forward them to a gateway.
    if(paired) {
      const unavailable=async()=>{ throw Error('optional source offline') }
      if(!Object.hasOwn(CHAINS,c.key)) client.getBlockNumber=unavailable
      client.multicall=unavailable
      const read=client.readContract
      client.readContract=q=>['tickSpacings','symbol','decimals'].includes(q.functionName)?unavailable():read(q)
    }
    for (const method of ['readContract', 'simulateContract', 'getBalance', 'getCode', 'getTransaction',
      'getStorageAt', 'request', 'getTransactionCount', 'getTransactionReceipt', 'getBlock', 'getBlockNumber']) {
      const original = client[method]
      client[method] = (...args) => call([c.key, method, args], () => internal.run(true,()=>original(...args)))
    }
  }
}
