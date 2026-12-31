// --import in the temporary copy. No production transport or real inputs.
import fs from 'node:fs'
import net from 'node:net'
import { config } from '../replay.mjs'

net.Socket.prototype.connect = () => process.exit(90)
globalThis.fetch = () => process.exit(91)
const { PHASE, PLAY, TMPDIR, AERO_CONFIG } = process.env
if (AERO_CONFIG !== JSON.stringify(config)) process.exit(92)
const script = process.argv[1]?.split('/').at(-1)
if (['update.mjs', 'invariants.test.mjs'].includes(script)) await install()

async function install() {
  if (process.cwd() !== TMPDIR || !/^(safe|fresh)(-test)?$/.test(PHASE)) process.exit(93)
  if (!PLAY) await import('../chain.mjs')
  else {
    const start = Date.now(), now = Date.now
    Date.now = () => 1798862438000 + now() - start
  }
  const { tape } = await import('./tape.mjs')
  await tape(script)
}
