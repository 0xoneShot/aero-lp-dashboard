// Offline only, before any credential binding. Both cases use disposable scan files and the real truncated probe.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mode = process.argv[2]
if (!mode) {
  for (const name of ['baseline', 'batch-inrange', 'batch-inrange-order','batch-stake-extra']) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-synthetic-'))
    try {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], {
        cwd, env: { TMPDIR: cwd }, timeout: 30000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      })
      if (child.status !== 0 || child.stdout !== 'PASS') throw Error('synthetic probe failed')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }
} else {
  assert.ok(['baseline', 'batch-inrange', 'batch-inrange-order','batch-stake-extra'].includes(mode))
  assert.equal(process.cwd(), process.env.TMPDIR)
  assert.ok(path.basename(process.cwd()).startsWith('isolated-synthetic-'))
  assert.equal(fs.readdirSync('.').length, 0)
  let attempted = false
  const deny = () => { attempted = true; throw Error('offline only') }
  net.Socket.prototype.connect = deny
  globalThis.fetch = deny
  process.env.SEED = '1'
  process.env.SCENARIO = mode==='baseline'?'normal':'direct-collect-route-'+mode
  process.env.AERO_CONFIG = JSON.stringify({
    startDay: '2027-01-02', scanFromBlock: 56014926,
    wallets: ['a','b'].map(key => ({ key, address: '0x' + key.repeat(40), label: key.toUpperCase() })),
    chains: Object.fromEntries(['eth','op','arc'].map(key => [key, { startTs: 1798819200, scanFromBlock: 1000 }])),
  })
  await import('../test/acceptance/chain.mjs')
  delete process.env.SEED
  globalThis.bindHeads=async heads=>assert.deepEqual(heads,{base:56036542,eth:4599,op:22608,arc:87440})
  const {prove,inspectInput,economics}=await import('./proof.mjs')
  const {clean,filter}=await import('./safe.mjs')
  const {TOPIC}=await import('../lib/abi.mjs')
  const stop=Symbol()
  let calls=0
  globalThis.prove=async(x,ev,receipts)=>{
    calls++
    const {client}=ev
    const read=client.readContract, block=client.getBlock
    const r=x.receipt
    const p=Object.values(x.snapshots.get(x.owner)).flatMap(s=>s.positions).find(p=>p.npm===x.npm)
    const tx=await client.getTransaction({hash:r.hash})
    client.getBlock=async q=>({...await block(q),hash:x.blockHash})
    client.getCode=async()=>'0x363d3d373d3d3d363d73'+Object.keys(x.chain.gaugeImpls)[0].slice(2)+'5af43d82803e903d91602b57fd5bf3'
    client.readContract=async q=>{
      if(q.functionName==='pool')return x.pool
      if(q.functionName==='gauge')return x.gauge
      if(q.functionName==='stakedContains')return Number(q.blockNumber)>=r.block
      return read(q)
    }
    const res=await prove(x,ev,receipts)
    assert.equal(res.plan,'MINT_STAKE')
    assert.equal(res.terms,'EXACT')
    assert.equal(res.payment,'PAIRED')
    assert.equal(res.claim,'ZERO_POKE')
    assert.equal(res.stake,'BOUND')
    assert.equal(res.history,'MATCH')
    assert.equal(res.side,mode==='batch-inrange'?'VOTER':'CONFLICT')
    assert.equal(filter(clean(res)),clean(res))
    assert.notEqual(clean(res),'UNAVAILABLE')
    const hex=n=>'0x'+BigInt(n).toString(16).padStart(64,'0')
    const clone=structuredClone(x.logs)
    const user=clone.find(l=>l.topics[0]===TOPIC.Transfer && l.address===p.token0 && l.topics[1]===hex(r.from))
    user.data=hex(BigInt(user.data)+1n)
    const plan=inspectInput(x,p,tx)
    plan.funds[0]++
    assert.equal(economics({...x,logs:clone},p,plan).payment,'MISMATCH')
    clone.splice(-1,0,{...user,topics:[TOPIC.Transfer,hex(r.to),hex(r.from)],data:hex(1)})
    assert.equal(economics({...x,logs:clone},p,plan).payment,'REFUND')
    clone.at(-2).data=hex(2)
    assert.equal(economics({...x,logs:clone},p,plan).payment,'SURPLUS')
    clone.splice(-1,0,{...user,topics:[TOPIC.Transfer,hex(1234),hex(r.from)],data:hex(1)})
    assert.equal(economics({...x,logs:clone},p,plan).payment,'EXTERNAL')
    throw stop
  }
  try { await import('../src/probe.mjs') }
  catch(e){if(e!==stop && !(mode==='batch-stake-extra' && e.constructor.name==='ReconciliationError'))throw e}
  assert.equal(calls,mode.startsWith('batch-inrange')?1:0)
  assert.equal(attempted,false)
  assert.ok(!fs.existsSync('out')||fs.readdirSync('out').length===0)
  process.stdout.write('PASS')
}
