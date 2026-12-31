// Run with no private input. Neither the decryptor nor the reader imports npm code.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {toEventSelector} from 'viem'
import {TOPIC} from '../lib/abi.mjs'
import {CHAINS,BASE_WALLETS} from '../lib/config.mjs'
assert.equal(BASE_WALLETS.length,0)
assert.equal(process.env.AERO_CONFIG,undefined)
assert.deepEqual(Object.keys(CHAINS),['base','eth','op','arc'])
const dir='scratch/once/'
fs.mkdirSync(dir,{recursive:true})
const chains={}
const flags=o=>Object.fromEntries(Object.keys(o).map(a=>[a,true]))
for(const c of Object.values(CHAINS)){
  const {id,key,weth,files,bridgeLogs=[],rpc}=c
  const logs=rpc.logs.slice(0,2)
  assert.equal(new Set(logs).size,2)
  assert.ok(logs.every(url=>/^https:\/\/(?:[a-z]+\.)?gateway\.tenderly\.co(?:\/public\/[a-z]+)?$/.test(url)))
  chains[key]={id,key,weth,files,logs,bridgeLogs:bridgeLogs.map(({address})=>({address}))}
  for (const k of ['npms','tokens','strategy','bridges','ethflow'])chains[key][k]=flags(c[k])
}
const probe=fs.readFileSync('diag/probe.mjs','utf8')
const tags=Object.fromEntries([...probe.matchAll(/=event\('([^']+)'\)/g)].map(([,name])=>[name,toEventSelector(name)]))
assert.equal(Object.keys(tags).length,5)
fs.writeFileSync(dir+'facts.mjs',
  'export const CHAINS='+JSON.stringify(chains)+'\nCHAINS.base.formulaTs='+CHAINS.base.formulaTs.toString()+
  '\nexport const TOPIC='+JSON.stringify(TOPIC)+'\nconst tags='+JSON.stringify(tags)+
  '\nexport const event=name=>{if(!Object.hasOwn(tags,name))throw Error();return tags[name]}\n')
// Keep the deployed event predicate, stopping at its first decision.
const src=fs.readFileSync('lib/collect-events.mjs','utf8')
function between(a,b) {
  const i=src.indexOf(a), j=src.indexOf(b,i)
  assert.ok(i>=0 && j>i && src.lastIndexOf(a)===i)
  return src.slice(i,j)
}
const declarations=between('const aero =','const execute =')
  .replace(/toEventSelector\('([^']+)'\)/g,(_,s)=>JSON.stringify(toEventSelector(s)))+
  between('const settlement =','const word =')+between('const uint =','function canonical(')
const expr='else if (!settlement.has(kind)) extra.add(unsupported(chain, l))'
const original=between('export async function routeEventProof','  if (extra.size) return')
assert.equal(original.split(expr).length,2)
const observe=original.replace('export async function routeEventProof','export function observe')
  .replace('const extra = new Set()', 'const rows = [], extra = new Set()')
  .replace(expr,'else if (!settlement.has(kind)) { const code = unsupported(chain,l); extra.add(code); rows.push({l,code}) }')
fs.writeFileSync(dir+'observe.mjs',"import {TOPIC} from './facts.mjs'\n"+declarations+observe+
  '  return {extra,rows}\n}\nexport {aero,slipstream,router,metadata,batch,approval,approvalAll}\n')
for(const file of ['allow','probe','open','worker','guard','relay','scope','fixture']){
  fs.copyFileSync('diag/'+file+'.mjs',dir+file+'.mjs')
}
