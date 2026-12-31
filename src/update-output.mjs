// Load before configuration in the update CLI only. Even a caught RPC error
// can reach console methods, warnings or a direct stream write before the
// update knows whether it will fail. Only the entry point's reviewed status
// messages use the original writers. No line of untrusted text is parsed.
import { PUBLIC_LOG } from '../lib/public.mjs'

const stdout = process.stdout.write.bind(process.stdout)
const stderr = process.stderr.write.bind(process.stderr)
export const unexpected = 'Update unavailable: unexpected failure'
export const status = (line) => stdout('[update] ' + line + '\n')
export const report = (line) => stderr(line + '\n')

function discard(_data, encoding, callback) {
  const done = typeof encoding === 'function' ? encoding : callback
  if (typeof done === 'function') process.nextTick(done)
  return true
}

// A module initialization failure (e.g. invalid configuration) must not
// fall through to Node's default exception printer. Never resume on error.
function fatal() {
  if (process.env.AERO_FRESH === '1') status('the fresh pass failed: nothing of it is published')
  else report(unexpected)
  flushAndExit(1)
}

export function flushAndExit(code) {
  stdout('', () => stderr('', () => process.exit(code)))
}

export function finishing() {
  if (PUBLIC_LOG) process.off('uncaughtException', fatal)
}

if (PUBLIC_LOG) {
  process.stdout.write = process.stderr.write = discard
  process.once('uncaughtException', fatal)
}
