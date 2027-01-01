// Actions' prefix restore may silently return an older successful scan
// after a later, incomplete generation is evicted. Require a separate
// witness. Never elect the newest *remaining cache* as the latest run.
export function predecessor(runs, current) {
  return writer(runs,current,new Set())
}
function writer(runs,current,nonwriters) {
  const here = runs.find(r=>String(r.id) === current && r.head_branch === 'main')
  if (!here || here.run_attempt !== 1 || !Number.isSafeInteger(here.run_number)) return
  const full = runs.filter(r=>r.head_branch === 'main' && r.display_title === 'Refresh and publish' &&
    r.id !== here.id && r.status === 'completed' && !nonwriters.has(r))
  const last = full.sort((a,b)=>b.run_number-a.run_number)[0]
  if (!last || last.run_number >= here.run_number || !['success','failure'].includes(last.conclusion) ||
      !Number.isSafeInteger(last.id) || last.run_attempt !== 1) return
  // No gaps in the bounded window, including skipped quick runs.
  for (let n=here.run_number-1;n>=last.run_number;n--) {
    const row = runs.find(r=>r.run_number === n && r.head_branch === 'main')
    if (!row || (n !== last.run_number && row.display_title !== 'Quick refresh' && !nonwriters.has(row))) return
  }
  return 'scan-cache-' + last.id + '-1'
}

// A queued run replaced before admission has no job. The old guard can
// also have failed at open in later runs. Neither can be a checkpoint
// writer. Check *all* attempts, never infer this from a cache miss alone.
function noWriter(run, {total_count, jobs}) {
  if (!Array.isArray(jobs) || jobs.length !== total_count) return false
  if (run.conclusion === 'cancelled') return total_count === 0
  if (run.conclusion !== 'failure' || total_count !== 1) return false
  const [job] = jobs
  if (job.name !== 'refresh' || job.run_id !== run.id || job.run_attempt !== 1 ||
      job.head_sha !== run.head_sha || job.status !== 'completed' || job.conclusion !== 'failure') return false
  // Only recognize the existing workflow layout. Require the failed open
  // and both seals, both saves and the actual update explicitly skipped.
  const step = (n,name,result='skipped') => {
    const rows = job.steps.filter(s=>s.number===n)
    return rows.length === 1 && rows[0].name === name && rows[0].status === 'completed' && rows[0].conclusion === result
  }
  return step(9,'Run node scripts/cache-crypt.mjs open','failure') &&
    step(12,'Run node scripts/cache-crypt.mjs seal-requests') && step(13,'Run actions/cache/save@v4') &&
    step(14,'Run npm run update > "$RUNNER_TEMP/update.log" 2>&1') &&
    step(19,'Run node scripts/cache-crypt.mjs seal') && step(20,'Run actions/cache/save@v4')
}

async function crossesOnlyNonwriters(runs, here, generation, metadata) {
  // Only an authenticated generation can bridge a gap. Never elect a
  // different input, including during first-time legacy cache migration.
  if (!generation || !Number.isSafeInteger(here.workflow_id) || runs.length > 100 ||
      new Set(runs.map(r=>r.id)).size !== runs.length ||
      new Set(runs.map(r=>r.run_number)).size !== runs.length) return false
  const prior = runs.find(r=>'scan-cache-'+r.id+'-1' === generation)
  if (!prior || prior.workflow_id !== here.workflow_id || prior.run_number >= here.run_number) return false
  const gap = runs.filter(r=>r.run_number > prior.run_number && r.run_number < here.run_number &&
    r.display_title === 'Refresh and publish')
  if (!gap.length || gap.length > 8) return false
  // Preserve the original contiguous sequence and first-attempt checks.
  if (writer(runs,String(here.id),new Set(gap)) !== generation) return false
  for (const run of gap) {
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || run.workflow_id !== here.workflow_id ||
        run.head_branch !== 'main' || !/^[0-9a-f]{40}$/.test(run.head_sha) || run.run_attempt !== 1 ||
        run.status !== 'completed' || !['cancelled','failure'].includes(run.conclusion) ||
        !noWriter(run,await metadata('runs/'+run.id+'/jobs?filter=all&per_page=100'))) return false
  }
  return true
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
    const signal = AbortSignal.timeout(10000)
    async function metadata(path) {
      const response = await fetch('https://api.github.com/repos/'+repo+'/actions/'+path,{
        headers:{authorization:'Bearer '+token},redirect:'error',signal,
      })
      if (!response.ok) throw Error()
      return response.json()
    }
    const runs = (await metadata('workflows/refresh.yml/runs?branch=main&per_page=100')).workflow_runs
    const here = runs.filter(r=>String(r.id)===id)
    if (here.length !== 1 || here[0].status !== 'in_progress' ||
        (process.env.GITHUB_RUN_NUMBER !== undefined && String(here[0].run_number) !== process.env.GITHUB_RUN_NUMBER) ||
        (process.env.FULL !== undefined && here[0].display_title !==
          (process.env.FULL === 'true' ? 'Refresh and publish' : 'Quick refresh'))) throw Error()
    if (predecessor(runs,id) === matched || await crossesOnlyNonwriters(runs,here[0],generation,metadata)) return
  } catch {}
  throw Error('Cannot verify the previous hourly checkpoint')
}
