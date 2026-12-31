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
const run=read('src/run.mjs','d9e71d249f81437c213e2e5849598326f2dace727ff46d810fce85319cac44a8')
const prefix=run.split('// One snapshot per wallet and moment for every chain')[0]
assert.ok(prefix.includes('await linkDirectCollects(')&&!prefix.includes('writeJson(OUT'))
fs.writeFileSync(app+'/src/probe.mjs',prefix
 .replace('const baseHead = heads.base','await globalThis.bindHeads(heads)\nconst baseHead = heads.base')
 .replace('const readCollect = collectReadBudget()',`import {capture, finishCoverage} from '../diag/source.mjs'
const readCollect = collectReadBudget()`)
 .replace('await linkDirectCollects({','await capture(linkDirectCollects, {')+
 '\nexport const verdict = await finishCoverage()\n')
const rpc=fs.readFileSync('lib/rpc.mjs','utf8')
assert.equal(rpc.split('createPublicClient({').length,2)
fs.writeFileSync(app+'/lib/rpc.mjs',rpc.replace('createPublicClient({','createPublicClient({ ccipRead:false,'))
// Annotate, never skip, checks in the private image only. Lock line numbers
// to the reviewed source so a changed assertion cannot inherit a stale code.
const src=read('lib/collect-history.mjs','a0fd3f3e2e100cf3b762b49b1ba5f904448b4e4d2cc73290fb97ceda4ce7bf6b')
const detail={
 24:"left<0?'CALLS':'TIME'",60:"!mint?'NO_MINT':'MISMATCH'",77:"'TIME'",81:"'TIME'",
 104:"Array.isArray(logs)?'PAGE_CAP':'MALFORMED'",
 125:"found.length<expected.length?'INDEX_GAP':found.length>expected.length?'INDEX_EXTRA':'INDEX_BODY'",
 163:"row?'MISMATCH':'MISSING_STATE'"
}
const out=src.split('\n').map((s,i)=>{
 const n=i+1
 if(n===15)return "const check = (n,detail,ok) => { if (!ok) { mark('L'+n,detail?.() ?? 'MISMATCH'); reject() } }"
 if(n===27)s=s.replace('setTimeout(fail, ms)',"setTimeout(()=>{mark('L24','TIME');fail()}, ms)")
 if(n===86||n===93)s=s.replace('reject()',"{ mark('L"+n+"', lastRead()); reject() }")
 if(s.includes('check(')){
  assert.ok(lines.includes(String(n)))
  s=s.replace('check(', 'check('+n+','+(detail[n]?'()=>('+detail[n]+')':'null')+',')
 }
 if(n===198||n===217)s=s.replace(/reconcileClaimable\(.*\)/, "guardDebt('L"+n+"',()=> $&)")
 if(n===376)s=s.replace('reject()', "mark('HISTORY',lastRead());reject()")
 if(n===305)s="        noteTarget()\n"+s
 return s
}).join('\n')
fs.writeFileSync(app+'/lib/collect-history.mjs',
 "import {mark,lastRead,noteTarget,guardDebt} from '../diag/source.mjs'\n"+out)
