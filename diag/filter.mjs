import fs from 'node:fs'
import { allowed } from './classify.mjs'
const label = fs.readFileSync(0,'utf8')
process.stdout.write(allowed.has(label) ? label : 'UNAVAILABLE')
