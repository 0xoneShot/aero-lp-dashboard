// --import in the temporary copy. No production transport or real inputs.
import fs from 'node:fs'
import net from 'node:net'
import { config } from '../replay.mjs'

net.Socket.prototype.connect = () => process.exit(90)
globalThis.fetch = () => process.exit(91)
const { PHASE, TMPDIR, AERO_CONFIG } = process.env
if (AERO_CONFIG !== JSON.stringify(config)) process.exit(92)
const script = process.argv[1]?.split('/').at(-1)
if (['update.mjs', 'invariants.test.mjs'].includes(script)) await install()

async function install() {
  if (process.cwd() !== TMPDIR || !/^(safe|fresh)(-test)?$/.test(PHASE)) process.exit(93)
  await import('../chain.mjs')
  const { CHAINS, COMPARE_CHAINS } = await import('../../../lib/config.mjs')
  const { clientOf } = await import('../../../lib/rpc.mjs')
  const charge=fn=>(...args)=>{
    fs.appendFileSync('charged','1')
    return fn(...args)
  }
  globalThis.fetch=charge(globalThis.fetch)
  for(const chain of [...Object.values(CHAINS),...Object.values(COMPARE_CHAINS)]) {
    const client=clientOf(chain)
    for(const method of ['readContract','simulateContract','getBalance','getCode','getTransaction',
      'getStorageAt','request','getTransactionCount','getTransactionReceipt','getBlock','getBlockNumber'])
      client[method]=charge(client[method])
  }
}
