// Actions' prefix restore may silently return an older successful scan
// after a later, incomplete generation is evicted. Require a separate
// witness. Never elect the newest *remaining cache* as the latest run.
export function predecessor(runs, current) {
  const here = runs.find(r=>String(r.id) === current && r.head_branch === 'main')
  if (!here || here.run_attempt !== 1 || !Number.isSafeInteger(here.run_number)) return
  const full = runs.filter(r=>r.head_branch === 'main' && r.display_title === 'Refresh and publish' &&
    r.id !== here.id && r.status === 'completed')
  const last = full.sort((a,b)=>b.run_number-a.run_number)[0]
  if (!last || last.run_number >= here.run_number || !['success','failure'].includes(last.conclusion) ||
      !Number.isSafeInteger(last.id) || last.run_attempt !== 1) return
  // No gaps in the bounded window, including skipped quick runs.
  for (let n=here.run_number-1;n>=last.run_number;n--) {
    const row = runs.find(r=>r.run_number === n && r.head_branch === 'main')
    if (!row || (n !== last.run_number && row.display_title !== 'Quick refresh')) return
  }
  return 'scan-cache-' + last.id + '-1'
}

// A delayed API can still show attempt one when this runner is already
// retrying. Reject locally before opening the encrypted generation.
export function requireFirstAttempt() {
  const {GITHUB_RUN_ID:id,GITHUB_RUN_ATTEMPT:attempt} = process.env
  if (attempt !== '1' || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
    throw Error('Invalid hourly generation')
}

export async function requireLatest(generation) {
  requireFirstAttempt()
  const {GITHUB_REPOSITORY:repo,GITHUB_RUN_ID:id,GH_TOKEN:token,AERO_MATCHED_SCAN:matched} = process.env
  try {
    if (!token || !matched || !/^[\w.-]+\/[\w.-]+$/.test(repo) || (generation !== undefined && generation !== matched)) throw Error()
    const response = await fetch('https://api.github.com/repos/'+repo+'/actions/workflows/refresh.yml/runs?branch=main&per_page=100',{
      headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(10000),
    })
    if (!response.ok) throw Error()
    const runs = (await response.json()).workflow_runs
    const here = runs.filter(r=>String(r.id)===id)
    if (here.length !== 1 || here[0].status !== 'in_progress' ||
        (process.env.GITHUB_RUN_NUMBER !== undefined && String(here[0].run_number) !== process.env.GITHUB_RUN_NUMBER) ||
        (process.env.FULL !== undefined && here[0].display_title !==
          (process.env.FULL === 'true' ? 'Refresh and publish' : 'Quick refresh'))) throw Error()
    if (predecessor(runs,id) === matched) return
  } catch {}
  throw Error('Cannot verify the previous hourly checkpoint')
}
