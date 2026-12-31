import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-synthetic-'))
const wd = process.cwd()
for (const name of ['diag','lib','data/cache']) fs.mkdirSync(path.join(sandbox,name),{recursive:true})
fs.copyFileSync(fileURLToPath(new URL('./heads.mjs',import.meta.url)), path.join(sandbox,'diag','heads.mjs'))
fs.writeFileSync(path.join(sandbox,'lib','config.mjs'),"export const PRICE = { test: true }, ALL_TOKENS = { x: { price:'feed:A' }, y: { price:'usd' }, z: { price:'feed:A' } }")
const { heads } = await import(pathToFileURL(path.join(sandbox,'diag','heads.mjs')))
const block = 1_000_000, start = Date.parse('2026-12-31T07:47:06Z')/1000
const t = start-1200
const put = (file,v) => fs.writeFileSync(file,JSON.stringify(v))
process.chdir(sandbox)
test.after(()=>{ process.chdir(wd); fs.rmSync(sandbox,{recursive:true,force:true}) })

function scenario({lead = false, badHeight=false, delta=0, badTime=false, longBase=false, negative=false, noPrice=false}={}) {
  const chains = {}, calls = {}, scans = {}
  const prices = { sources: JSON.stringify([{test:true},['feed:A']]), prices: { [block]: {block, eth:1, aero:1, usd:1} } }
  if (noPrice) prices.sources = 'wrong'
  put('data/cache/prices.json',prices)
  const rates = {base:longBase ? 0.5 : 5, eth:1/12, op:0.5, arc:2}
  for (const [key,rate] of Object.entries(rates)) {
    const scan = 'data/cache/scan'+(key==='base'?'':'-'+key)+'.json'
    const cursor = block + Math.round((lead ? 600 : -3600) * rate)
    const formulaTs = key==='base' && longBase ? b=>t + 2*(b-block) : undefined
    chains[key] = { key, files:{scan}, scanFromBlock:200, formulaTs }
    scans[key] = cursor
    calls[key] = 0
    put(scan,{version:6,scannedTo:cursor})
  }
  const clientOf = c=>({getBlock:async params=>{
    assert.deepEqual(Object.keys(params),['blockNumber'])
    assert.equal(typeof params.blockNumber,'bigint')
    assert.ok(++calls[c.key]<=44)
    const b=Number(params.blockNumber)
    let v = t+delta+Math.floor((b-block)/rates[c.key])
    if (c.key==='eth') v -= 4
    if (badTime && c.key==='eth' && b>scans.eth) v=t-7200
    return {number: params.blockNumber + (badHeight?1n:0n),timestamp:BigInt(negative?-1:v)}
  }})
  return {chains,clientOf,calls,scans}
}

for (const lead of [true,false]) for (const longBase of [true,false]) for (const usePrice of [true,false]) {
  test('fixed historical bounds '+[lead,longBase,usePrice],async()=>{
    const {chains,clientOf,calls,scans}=scenario({lead,longBase,noPrice:!usePrice})
    const {blocks,through}=await heads(chains,clientOf,usePrice)
    assert.deepEqual(through,{base:block+(!usePrice && !longBase ? 4:0),eth:block,op:block,arc:block+1})
    assert.deepEqual(blocks,lead?scans:{...through,eth:block+1})
    assert.ok(Object.values(calls).every(x=>x>0 && x<=44))
  })
}
for(const anomaly of [{badTime:true},{badHeight:true},{negative:true},{delta:1600},{delta:-86400},{noPrice:true}]) {
  test('reject '+JSON.stringify(anomaly),async()=>{
    const {chains,clientOf}=scenario(anomaly)
    await assert.rejects(heads(chains,clientOf),/CUTOFF_UNVERIFIED/)
  })
}
test('no historical RPC when restored scan is pending', async()=>{
  const {chains,clientOf,calls}=scenario()
  put(chains.eth.files.scan,{version:6,scannedTo:block,pending:{}})
  await assert.rejects(heads(chains,clientOf),/CUTOFF_UNVERIFIED/)
  assert.equal(Object.values(calls).reduce((a,b)=>a+b),0)
})
