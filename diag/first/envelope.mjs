import {createCipheriv,createDecipheriv,createPublicKey,diffieHellman,generateKeyPairSync,hkdfSync,randomBytes} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {need} from './seed.mjs'
import {encode,decode} from '../../test/acceptance/full/wire.mjs'
export const SIZE=32*1024*1024
const purpose='aero/first-hourly/evidence/v1'
export const pub=key=>key.export({format:'jwk'}).x
function publicOnly(x){
  need(typeof x==='string'&&/^[\w-]{43}$/.test(x))
  const k=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'X25519',x}})
  need(pub(k)===x)
  return k
}
function keyInfo(context,eph,priv,other){
  const [parent,commit,run,cache,receiver]=context
  need(context.length===5&&[parent,commit].every(x=>/^[a-f0-9]{40}$/.test(x))&&/^\d{1,20}$/.test(run))
  need(cache==='scan-cache-52999682802-1')
  const aad=Buffer.from(encode([purpose,'0xoneShot/aero-lp-dashboard',parent,commit,run,1,cache,receiver,eph]))
  const secret=diffieHellman({publicKey:publicOnly(other),privateKey:priv})
  const key=Buffer.from(hkdfSync('sha256',secret,Buffer.from(purpose),aad,32))
  secret.fill(0)
  return {aad,key}
}
export const compress=value=>gzipSync(encode(value),{level:1})
export function seal(context,data){
  const {privateKey,publicKey}=generateKeyPairSync('x25519')
  const eph=pub(publicKey),iv=randomBytes(12)
  const {aad,key}=keyInfo(context,eph,privateKey,context[4])
  const body=Buffer.alloc(SIZE-60)
  need(data.length<=body.length-4)
  body.writeUInt32BE(data.length);data.copy(body,4)
  const c=createCipheriv('aes-256-gcm',key,iv)
  key.fill(0);c.setAAD(aad)
  try{return Buffer.concat([Buffer.from(eph,'base64url'),iv,c.update(body),c.final(),c.getAuthTag()])}
  finally{body.fill(0)}
}
// Only after trusted artifact identity and archive digest verification.
export function open(context,priv,bytes){
  need(bytes.length===SIZE&&pub(createPublicKey(priv))===context[4])
  const eph=bytes.subarray(0,32).toString('base64url')
  const {aad,key}=keyInfo(context,eph,priv,eph)
  const d=createDecipheriv('aes-256-gcm',key,bytes.subarray(32,44))
  key.fill(0);d.setAAD(aad);d.setAuthTag(bytes.subarray(-16))
  const body=d.update(bytes.subarray(44,-16))
  try{
    need(!d.final().length)
    const n=body.readUInt32BE()
    need(n>0&&n<=body.length-4&&body.subarray(n+4).every(x=>x===0))
    return decode(gunzipSync(body.subarray(4,n+4),{maxOutputLength:256*1024**2}))
  }finally{body.fill(0)}
}
