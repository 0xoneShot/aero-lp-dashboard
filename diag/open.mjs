// No network or file writes. Return a fixed label to a separate allowlist filter.
import { createDecipheriv, createHash } from 'node:crypto'
import fs from 'node:fs'
import { classify, allowed } from './classify.mjs'

function check(ok) { if (!ok) throw Error() }
function open(input) {
  const i = input.indexOf(0)
  check(i > 0 && i <= 49152)
  const config = input.subarray(0,i), buf = input.subarray(i+1)
  check(buf.length > 28 && buf.length <= 256*1024*1024+28 && (buf.length-28) % (1024*1024) === 0)
  const key = createHash('sha256').update('aero-lp-dashboard cache v1\n').update(config).digest()
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0,12))
  key.fill(0)
  d.setAuthTag(buf.subarray(12,28))
  const data = d.update(buf.subarray(28))
  try {
    check(d.final().length === 0)
    return classify(onlyError(data))
  } finally { data.fill(0) }
}
import { onlyError } from './record.mjs'
let input, result = 'UNAVAILABLE'
try {
  input = fs.readFileSync(0)
  const label = open(input)
  if (allowed.has(label)) result = label
} catch {} finally { input?.fill(0) }
process.stdout.write(result)
