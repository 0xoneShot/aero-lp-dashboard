import {filter} from './safe.mjs'
import fs from 'node:fs'
process.stdout.write(filter(fs.readFileSync(0,'utf8')))
