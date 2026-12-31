import fs from 'node:fs'
import { output, clean } from './classify.mjs'
try { process.stdout.write(output(fs.readFileSync(0,'utf8'))) }
catch { process.stdout.write(clean({code:'UNAVAILABLE'})) }
