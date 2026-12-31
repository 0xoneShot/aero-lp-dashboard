import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {lines} from './safe.mjs'
const read=(file,sum)=>{
 const src=fs.readFileSync(file,'utf8')
 assert.equal(createHash('sha256').update(src).digest('hex'),sum)
 return src
}
const app=process.argv[2]
fs.mkdirSync(app+'/src')
fs.cpSync('lib',app+'/lib',{recursive:true})
// Reuse the scanner's exact third-party log projection in this image only.
const scan=read('lib/scan.mjs','aae9ced4e9c2b380f37bff9917438772d2ae27c73be31fb5e7528bee8a403587')
fs.writeFileSync(app+'/lib/scan.mjs',scan+'\nexport { trim }\n')
const run=read('src/run.mjs','4e3e5db15cfc483d437c48790124499d67172dccbf6f15bf67cc188eeb21eb97')
const prefix=run.split('// One snapshot per wallet and moment for every chain')[0]
assert.ok(prefix.includes('await settle(')&&!prefix.includes('writeJson(OUT'))
fs.writeFileSync(app+'/src/probe.mjs',prefix
 .replace('const baseHead = heads.base','await globalThis.bindHeads(heads)\nconst baseHead = heads.base')
 .replace('const readCollect = collectReadBudget()',`import {capture, finishCoverage} from '../diag/source.mjs'
import {linkDirectCollects} from '../lib/collect.mjs'
const readCollect = collectReadBudget()`)
 .replace('await settle(collections, { heads, cutoff, fresh: FRESH })',
   'await settle(collections, { heads, cutoff, fresh: FRESH }, (input, origin)=>capture(linkDirectCollects,input,origin))')+
 '\nexport const verdict = await finishCoverage()\n')
const rpc=fs.readFileSync('lib/rpc.mjs','utf8')
assert.equal(rpc.split('createPublicClient({').length,2)
fs.writeFileSync(app+'/lib/rpc.mjs',rpc.replace('createPublicClient({','createPublicClient({ ccipRead:false,'))
// Annotate, never skip, checks in the private image only. Lock line numbers
// to the reviewed source so a changed assertion cannot inherit a stale code.
const src=read('lib/collect-history.mjs','60517d111c8bc023c0f744b8d276932fbe987b808e137a965940be0b745db9ce')
const detail={
 25:"left<0?'CALLS':'TIME'",68:"!mint?'NO_MINT':'MISMATCH'",86:"'TIME'",90:"'TIME'",
 113:"Array.isArray(logs)?'PAGE_CAP':'MALFORMED'",
 143:"logs.length<expected.get(id).length?'INDEX_GAP':logs.length>expected.get(id).length?'INDEX_EXTRA':'INDEX_BODY'",
 182:"row?'MISMATCH':'MISSING_STATE'"
}
const out=src.split('\n').map((s,i)=>{
 const n=i+1
 if(n===16)return "const check = (n,detail,ok) => { if (!ok) { mark('L'+n,detail?.() ?? 'MISMATCH'); reject() } }"
 if(n===28)s=s.replace('setTimeout(fail, ms)',"setTimeout(()=>{mark('L25','TIME');fail()}, ms)")
 if(n===95||n===102)s=s.replace('reject()',"{ mark('L"+n+"', lastRead()); reject() }")
 if(s.includes('check(')){
  assert.ok(lines.includes(String(n)))
  s=s.replace('check(', 'check('+n+','+(detail[n]?'()=>('+detail[n]+')':'null')+',')
 }
 if(n===217||n===235)s=s.replace(/reconcileClaimable\(.*\)/, "guardDebt('L"+n+"',()=> $&)")
 if(n===429)s=s.replace('reject()', "mark('HISTORY',lastRead());reject()")
 if(s.trim()==='accept(logs, topics, from, to)') s+='; globalThis.joint?.accept(filter,logs)'
 if(n===358)s="        noteTarget()\n"+s
 return s
}).join('\n')
fs.writeFileSync(app+'/lib/collect-history.mjs',
 "import {mark,lastRead,noteTarget,guardDebt} from '../diag/source.mjs'\n"+out)

// The complete pipeline is assembled only inside the private image. Keep
// the exact update parent, fresh child, invariant checks and report writers.
const before=fs.readFileSync(app+'/src/probe.mjs','utf8').split('export const verdict')[0]
assert.equal(run.split('// One snapshot per wallet and moment for every chain').length,2)
const checked=before.replace('import {capture, finishCoverage}', 'import {capture, failure, finishCoverage}')
  .replace(/await settle\(collections,[^\n]+/, `globalThis.startHistory(collections,{heads,cutoff,fresh:FRESH})
if(globalThis.joint){
  await settle(collections, { heads, cutoff, fresh:FRESH }, input=>
    capture(linkDirectCollects,input,collections.find(g=>g.chain===input.chain).evidence))
} else {
  try { $& } catch { globalThis.stopProof(failure()) }
}
globalThis.endHistory()`)
assert.ok(checked.includes('globalThis.stopProof(failure())'))
fs.writeFileSync(app+'/src/run.mjs', checked+
  `const sourceVerdict = await finishCoverage(true)
if (sourceVerdict !== 'COVERED') globalThis.stopProof(sourceVerdict)
globalThis.proofCut({heads, head, cutoff})
`+run.slice(prefix.length)+`
import { checkBooks } from '../diag/books.mjs'
try { checkBooks({ state, pairSaved, codeCache, WETH, owedBooks, ext, startBase, CHAINS, WALLETS, ALL_TOKENS, snaps, prices, ledger, walletData, blocks, days, cutoff, openingBlock, head, OUT }) } catch { globalThis.stopProof("BOOKS_FAILED") }
globalThis.proofDone()
`)
// Observe the actual committed budget boundary; never turn another
// failure into a retry, or change the collector's count or deadline.
const hourly=fs.readFileSync('lib/hourly-history.mjs','utf8')
assert.equal(hourly.split('job.checkpoint()').length,2)
assert.equal(hourly.split('async function dispatch(fn) {').length,2)
fs.writeFileSync(app+'/lib/hourly-history.mjs',hourly
  .replace('job.checkpoint()', 'job.checkpoint(); globalThis.committedSlice()')
  .replace('async function dispatch(fn) {','$& globalThis.chargeSlice()'))
fs.copyFileSync('src/update.mjs',app+'/src/update.mjs')
fs.copyFileSync('src/update-output.mjs',app+'/src/update-output.mjs')
