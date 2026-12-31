// Generate only offline, entirely synthetic input in the same wire format.
import {createCipheriv,createHash} from 'node:crypto'
const mode = process.argv[2]
const cfg = JSON.stringify({startDay:"2026-12-01",scanFromBlock:1000,wallets:[{key:"x",address:"0x"+"a".repeat(40)}]})
const entry={text:"::error::SYNTHETIC_MUST_NOT_APPEAR"}
const key = createHash('sha256').update('aero-lp-dashboard cache v1\n'+cfg).digest()
const iv = Buffer.alloc(12, 22)
const cipher = createCipheriv('aes-256-gcm',key,iv)
const plain = Buffer.alloc(1024*1024,32)
plain.write(JSON.stringify({'last-error.json':JSON.stringify(entry)+'\n','secret.json':'SYNTHETIC_MUST_NOT_APPEAR'}))
const body = Buffer.concat([cipher.update(plain),cipher.final()])
if (mode === 'tamper') body[0] ^= 1
process.stdout.write(Buffer.concat([Buffer.from(cfg+'\0'),iv,cipher.getAuthTag(),body]))
