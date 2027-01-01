// Offline receiver. Metadata is supplied by the authorized receiver from
// authenticated GitHub APIs, never from inside the downloaded archive.
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash,createPrivateKey} from 'node:crypto'
import {open,SIZE} from './envelope.mjs'
import {encode} from '../../test/acceptance/full/wire.mjs'
import {need} from './seed.mjs'
export function receive({expected,artifact,run,archive,privateKey,dir},localReplay=false){
  const [parent,commit,id]=expected
  const repo='0xoneShot/aero-lp-dashboard'
  need(run.repository.full_name===repo&&run.head_sha===commit&&String(run.id)===id&&
    run.run_attempt===1&&run.run_number===1&&run.event==='push'&&run.conclusion==='success')
  need(run.head_branch.startsWith('dev-first-')&&artifact.name==='sealed-first'&&!artifact.expired&&
    artifact.workflow_run.id===run.id&&artifact.workflow_run.head_sha===commit&&
    artifact.workflow_run.head_repository_id===run.repository.id&&artifact.size_in_bytes===archive.length)
  need(archive.length>SIZE&&archive.length<SIZE+32768&&artifact.digest===
    'sha256:'+createHash('sha256').update(archive).digest('hex'))
  const zip=spawnSync('python3',['-I','-c',`
import io,sys,zipfile,stat
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    a,=z.infolist()
    if (a.orig_filename!='proof.bin' or a.file_size!=${SIZE} or a.flag_bits&1 or
        a.compress_type not in [0,8] or stat.S_ISLNK(a.external_attr>>16) or a.is_dir()): raise ValueError()
    with z.open(a) as f:
        b=f.read(${SIZE}+1)
        if len(b)!=${SIZE}: raise ValueError()
        sys.stdout.buffer.write(b)
`],{input:archive,maxBuffer:SIZE+512,timeout:15000})
  need(zip.status===0&&zip.stdout.length===SIZE)
  const witness=open(expected,privateKey,zip.stdout)
  const st=fs.lstatSync(dir)
  need(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077))
  // One admission. An explicit local analysis may only reopen this exact
  // accepted archive and key, never another upload for the same run.
  const file=path.join(dir,'accepted-'+id)
  const receipt=JSON.stringify([parent,commit,expected[4],artifact.digest,artifact.id])
  if(localReplay)need(fs.readFileSync(file,'utf8')===receipt)
  else fs.writeFileSync(file,receipt,{flag:'wx',mode:0o600})
  return witness
}
if(process.argv[1]?.endsWith('/first/receive.mjs')){
  try{
    const [manifest,file,dir,action]=process.argv.slice(2)
    const meta=JSON.parse(fs.readFileSync(manifest))
    const privateKey=createPrivateKey(fs.readFileSync(0))
    const witness=receive({...meta,privateKey,archive:fs.readFileSync(file),dir},action==='offline')
    const r=spawnSync('bash',['diag/first/box.sh','play'],{input:encode(witness),timeout:1020000,maxBuffer:1024})
    need(r.status===0&&['REPRODUCED','UNCONFIRMED'].includes(r.stdout.toString()))
    console.log(r.stdout.toString())
  }catch{process.exitCode=1}
}
