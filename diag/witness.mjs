// No token, no API. The offline coordinator, not the candidate file,
// selects the predecessor. This does not attest to GitHub persistence.
import net from 'node:net'
const {TMPDIR,GITHUB_RUN_ID,PLAY}=process.env
const id=Number(GITHUB_RUN_ID)
if(PLAY!=='1' || process.cwd()!==TMPDIR || !Number.isSafeInteger(id) || id<901 || id>905 ||
   TMPDIR!=='/work/hourly-'+(id-900) || process.argv[1]!=='/app/scripts/cache-crypt.mjs')process.exit(92)
net.Socket.prototype.connect=()=>process.exit(91)
let seen=false
globalThis.fetch=async(url,opts)=>{
  if(seen || process.argv[2]!=='open' || url!=='https://api.github.com/repos/example/isolated/actions/workflows/refresh.yml/runs?branch=main&per_page=100' ||
    opts.redirect!=='error' || opts.headers.authorization!=='Bearer offline')process.exit(91)
  seen=true
  return Response.json({workflow_runs:[id,id-1].map((n,i)=>({
    id:n,run_number:n,run_attempt:1,head_branch:'main',display_title:'Refresh and publish',
    status:i?'completed':'in_progress',conclusion:i?'failure':null,
  }))})
}
process.on('exit',()=>{if(process.argv[2]==='open' && !seen)process.exitCode=91})
