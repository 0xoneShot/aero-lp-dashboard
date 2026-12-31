// Re-encode only the fixed fields. Anything outside the canonical format
// (including extra lines, debug output or error strings) is discarded.
import fs from 'node:fs'
import {clean,fail} from './allow.mjs'
let result=JSON.stringify(fail)
try {
  const input=fs.readFileSync(0,'utf8')
  if(input.length<192){
    const candidate=JSON.stringify(clean(JSON.parse(input)))
    if(candidate===input) result=candidate
  }
} catch {}
process.stdout.write(result)
