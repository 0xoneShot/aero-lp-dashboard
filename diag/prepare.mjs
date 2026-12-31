import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {safe} from './safe.mjs'
const read=(file,sum)=>{
 const src=fs.readFileSync(file,'utf8')
 assert.equal(createHash('sha256').update(src).digest('hex'),sum)
 return src
}
const app=process.argv[2]
fs.mkdirSync(app+'/src')
fs.cpSync('lib',app+'/lib',{recursive:true})
const run=read('src/run.mjs','d9e71d249f81437c213e2e5849598326f2dace727ff46d810fce85319cac44a8')
const prefix=run.split('// One snapshot per wallet and moment for every chain')[0]
assert.ok(prefix.includes('await linkDirectCollects(')&&!prefix.includes('writeJson(OUT'))
fs.writeFileSync(app+'/src/probe.mjs',prefix.replace('const baseHead = heads.base','await globalThis.bindHeads(heads)\nconst baseHead = heads.base'))
const rpc=fs.readFileSync('lib/rpc.mjs','utf8')
assert.equal(rpc.split('createPublicClient({').length,2)
fs.writeFileSync(app+'/lib/rpc.mjs',rpc.replace('createPublicClient({','createPublicClient({ ccipRead:false,'))
const src=read('lib/collect-history.mjs','0d8d42e366b5bb6eab59e75215593342aabacb97dbd268e8b5a29bdb343cbdc4')
const head=`
let path, when, reason, line, first, limit, range, retry
function mark(n,why='MISMATCH') {line=n;reason=why}
function remember() {
 if(limit)mark(23,limit+(range?'_SPAN':retry?'_SPLIT':''))
 first ??= [path,'L'+line,when,reason]
}
export const evidenceAtFailure=()=>first
function gap(found,expected) {
 let i=0
 while(i<expected.length && isDeepStrictEqual(found[i],expected[i])) i++
 const a=found[i],b=expected[i]
 if (i>0 && (isDeepStrictEqual(found[i-1],a)||isDeepStrictEqual(expected[i-1],b))) return 'DUPLICATE'
 const family=l=>l.topics[0]===TOPIC.Transfer?'NFT':l.topics[0]===TOPIC.Collect?'CLAIM':l.topics[0]===TOPIC.DecreaseLiquidity?'REMOVE':'ADD'
 if(!a)return 'SCAN_ONLY_'+family(b)
 if(!b)return 'INDEX_ONLY_'+family(a)
 if(!order(a,b))return a.hash===b.hash?'BODY':'IDENTITY'
 return order(a,b)<0?'INDEX_ONLY_'+family(a):'SCAN_ONLY_'+family(b)
}
`
const setup={
 23:"if(left<=0||ms<=0) limit=left<=0?'CALLS':'TIME'",
 48:"when='CHECK'",
 62:"range=2*Math.ceil((through-mint.block+1)/50000)>256",
 65:"when='INDEX';retry ||= fallback",
 68:"mark(68,fallback?'SMALL_WINDOW':'LARGE_WINDOW')",
 93:"when='INDEX'",
 100:"when='REPLAY'",
 170:"when='CLOSING'",
 227:"when='DAILY'",
 240:"when='CLOSING'",
 256:"path=route?.mintStake?'MINT_STAKE':route?'ROUTED':'DIRECT';when='CHECK';line=reason=limit=undefined;range=retry=false",
 264:"when='SETTLE'",
 294:"when=at===block?'SETTLE':at<block?'PRIOR':last.holder===zero?'PRE_BURN':'CLOSING'",
 314:"when='SETTLE'",
 322:"when='DAILY'",
 327:"when='SETTLE'",
}
const why={
 59:"!mint?'MISSING':mint.block<=chain.scanFromBlock||through<mint.block?'SCOPE':'ORDER'",
 93:'gap(found,expected)',
 112:"i!==logs.length-1?'BURN':liquidity?'LIQUIDITY':'PRINCIPAL'",
 131:"!row?'MISSING':row.block!==l.block?'ORDER':'PRINCIPAL'",
 161:"x.token0!==pair.token0||x.token1!==pair.token1||x.pool!==pair.pool?'PAIR':x.liquidity!==state.liquidity?'LIQUIDITY':'RANGE'",
 214:"gauge?'MISSING':'SHAPE'",
 245:"!held.length?'MISSING':held.length>1?'DUPLICATE':'STAKE'",
 273:"first.some(l=>l.hash!==hash)?'OTHER_TX':first.length!==4?'SHAPE':payment?.liquidity!==event.lp[0].liquidity?'LIQUIDITY':'ORDER'",
 285:"rows===event.fees?'FEES':'PRINCIPAL'",
 295:"state?'HOLDER':'MISSING'",
 305:"p[2].toLowerCase()!==pair.token0||p[3].toLowerCase()!==pair.token1?'PAIR':Number(p[4])!==proof.spacing||Number(p[5])!==pair.tickLower||Number(p[6])!==pair.tickUpper||proof.spacing<=0?'RANGE':p[7]!==state.liquidity?'LIQUIDITY':'DEBT'",
 318:"Number(p[4])===mint.spacing?'DEBT':'RANGE'",
 324:"day.positions.some(x=>x.npm===npm&&x.tokenId===tokenId)?'STAKE':'MISSING'",
}
const out=src.split('\n').map((s,i)=>{
 const n=i+1, pre=setup[n]?[setup[n]]:[]
 if(n===14)return 'const check=(n,detail,ok)=>{ if(!ok){ mark(n,detail?.()); remember(); reject() } }'
 if(n===26)s=s.replace('setTimeout(fail, ms)',"setTimeout(()=>{limit='TIME';fail()}, ms)")
 if(n===70)s=s.replace('reject()',"{if(limit)mark(23);remember();reject()}")
 if(n===344)s=s.replace('reject()','remember(); reject()')
 if(s.includes('check(')){
  assert.notEqual(safe(['DIRECT','L'+n,'CHECK','MISMATCH']),'INSUFFICIENT')
  s=s.replace('check(', 'check('+n+','+(why[n]?'()=>('+why[n]+')':'null')+',')
 }
 if([174,176,181,182,190,209,219,301,303,333].includes(n))pre.push("mark("+n+",'READ_FAILED')")
 if([166,185,238].includes(n))pre.push("mark("+n+",'DEBT')")
 if([68,166,174,176,181,182,185,193,209,221,238,301,303,336].includes(n))s+="\nline=reason=undefined"
 return [...pre,s].join('\n')
}).join('\n')
fs.writeFileSync(app+'/lib/collect-history.mjs',head+out)
