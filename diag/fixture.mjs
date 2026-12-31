// Generate only offline, entirely synthetic input in the same wire format.
import {createCipheriv,createHash} from 'node:crypto'
const mode = process.argv[2]
const cfg = '{"wallets":[]}'
const entry = {at:'2026-12-31T07:49:00.000Z',text:'Error: Transfer reconciliation failed: inconsistent receipt\n    at reject (file:///t/lib/reconcile.mjs:6:1)\n    at reconcileBalances (file:///t/lib/reconcile.mjs:52:1)'}
if (mode === 'injection') entry.text = '::notice::SYNTHETIC_MUST_NOT_APPEAR\n' + entry.text
if (mode === 'stale') entry.at = '2026-12-31T07:40:00.000Z'
const key = createHash('sha256').update('aero-lp-dashboard cache v1\n'+cfg).digest()
const iv = Buffer.alloc(12, 22)
const cipher = createCipheriv('aes-256-gcm',key,iv)
const plain = Buffer.alloc(1024*1024,32)
plain.write(JSON.stringify({'last-error.json':JSON.stringify(entry)+'\n','secret.json':'SYNTHETIC_MUST_NOT_APPEAR'}))
const body = Buffer.concat([cipher.update(plain),cipher.final()])
if (mode === 'tamper') body[0] ^= 1
process.stdout.write(Buffer.concat([Buffer.from(cfg+'\0'),iv,cipher.getAuthTag(),body]))
