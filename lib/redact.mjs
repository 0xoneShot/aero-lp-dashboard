// Keeps tracked wallet addresses, and what they did when, out of what anyone can see of the job: its logs
// are public, and so is how long each of its steps took.
import { WALLETS, PAUSED_WALLETS } from './config.mjs'

const patterns = [...WALLETS, ...PAUSED_WALLETS].map((w) => [new RegExp(w.address.slice(2), 'gi'), `<${w.key}>`])

export const redact = (text) => patterns.reduce((s, [re, rep]) => s.replace(re, rep), String(text))

// A convenience for private local output only. Remote text can imitate
// stack frames, so there is no special treatment for lines starting with "at".
export const localSummary = (text) => String(text).replace(/0x[0-9a-fA-F]+/g, '0x…').replace(/\d{4,}/g, '…')

export function redactConsole() {
  for (const m of ['log', 'error', 'warn', 'info']) {
    const orig = console[m].bind(console)
    console[m] = (...args) => orig(...args.map((a) => (typeof a === 'string' ? redact(a) : a instanceof Error ? redact(a.stack ?? a.message) : a)))
  }
}
