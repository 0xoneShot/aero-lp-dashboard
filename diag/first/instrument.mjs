// Only applied inside the scratch image. No deployed module changes.
import fs from 'node:fs'
const app=process.argv[2]
function edit(name,part,to){
  const file=app+'/'+name
  const src=fs.readFileSync(file,'utf8')
  if(src.split(part).length!==2)throw Error('ANCHOR')
  fs.writeFileSync(file,src.replace(part,to))
}
edit('diag/preload.mjs','await tape(script,true)',"await (await import('./first/record.mjs')).install()")
edit('diag/preload.mjs','    await control({blocks})',`    await control({blocks})
    await globalThis.firstHeads(blocks)
    if(fixture && !PLAY) {
      if(process.env.FAULT==='crash')process.kill(process.pid,'SIGKILL')
      if(process.env.FAULT==='timeout')await new Promise(()=>setInterval(()=>{},1000))
      if(process.env.FAULT==='source'){globalThis.firstTimeout(); throw Error('fixture only')}
    }`)
edit('diag/worker.mjs',"if (res.statusCode === 403)", "if([408,504].includes(res.statusCode))globalThis.firstTimeout?.()\n      if (res.statusCode === 403)")
edit('src/run.mjs','const scanned = [state,','await globalThis.firstCut(cutoff,head,ext)\nconst scanned = [state,')
edit('src/update.mjs','    // Keep the redacted detail','    globalThis.firstFault(e)\n    // Keep the redacted detail')
edit('src/run.mjs','  check(CHAINS.base, state, snaps[w.key], balanceBlocks)',`  if(process.env.FAULT==='balance')snaps[w.key][head].balances[CHAINS.base.usdc]+=1n
  check(CHAINS.base, state, snaps[w.key], balanceBlocks)`)
