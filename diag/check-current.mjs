// Only a fixed stage can leave the process. Counts never go to GitHub.
export const counts = { expected: 0, authenticated: 0, missing: 0, rejected: 0 }
export let stage = 'START'
export const mark = value => { stage = value }
export function result(ok) {
  const allowed = ['START','CONFIG','CACHE','REQUESTS','INVENTORY_MISMATCH','STORE','INVENTORY',
    'VIEW_HTTP','VIEW_MISSING','VIEW_FORMAT','VIEW_AUTH','VIEW_SCOPE','VIEW_BATCH',
    'SOURCE','SOURCE_BUDGET','SOURCE_HTTP','SOURCE_RPC','SOURCE_TIMEOUT','SOURCE_STATE','STAGING']
  return ok ? 'CHECKED' : allowed.includes(stage) ? stage : 'UNKNOWN'
}
export let inventory
export const setInventory = value => { inventory = value }
