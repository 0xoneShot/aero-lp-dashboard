// All examples are synthetic. Neither real input nor an RPC client is used.
import {createCipheriv,createHash,randomBytes} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {CHAINS,TOPIC} from './facts.mjs'
import {aero,approval,metadata} from './observe.mjs'
import {begin} from './scope.mjs'
const word=x=>'0x'+BigInt(x).toString(16).padStart(64,'0')
const address=x=>word(x).slice(0,2)+word(x).slice(-40)
const append=(...xs)=>'0x'+xs.map(x=>word(x).slice(2)).join('')
const owner=address(17), pool=address(18), user=address(19), other=address(20)
const point=12345, tx=word(12345), tx2=word(999)
const common={transactionHash:tx,transactionIndex:'0x1',blockNumber:'0x3039',blockHash:word(555)}
const rows=[
  [aero,[approval,word(owner),word(owner),word(1)],'0x'],
  [CHAINS.base.weth,[TOPIC.WethDeposit,word(owner)],word(1)],
  [pool,[TOPIC.PoolBurn,word(aero),word(100),word(200)],append(0,0,0)],
  [pool,[TOPIC.PoolCollect,word(aero),word(100),word(200)],append(user,0,1)],
  [aero,[metadata],word(1)],
  [aero,[TOPIC.Collect,word(1)],append(user,0,1)]
]
export const logs=rows.map(([address,topics,data],logIndex)=>({address,topics,data,logIndex}))
const receipt={...common,from:owner,to:other,status:'0x1',logs:logs.map(l=>({...common,...l,removed:false,logIndex:'0x'+l.logIndex}))}
export function mock(body){
  if(body.method==='eth_getLogs' && Number(body.params[0]?.fromBlock)===point && Number(body.params[0]?.toBlock)===point)
    return [receipt.logs.at(-1)]
  if(body.method==='eth_getTransactionReceipt'){
    if(body.params[0]===tx)return receipt
    if(body.params[0]===tx2)return {...receipt,from:other,transactionHash:tx2,logs:receipt.logs.map(l=>({...l,transactionHash:tx2}))}
  }
  throw Error('SYNTHETIC_GATEWAY_ERROR')
}
export function fixture(mode){
  const wallets=[{key:'a',address:owner},{key:'b',address:user}]
  const config=JSON.stringify({wallets,labels:{demo:'DO_NOT_OUTPUT'}})
  const text=['Error: Transfer reconciliation failed: unverified direct collect',
    '    at check (file:///case/lib/collect.mjs:9:18)',
    '    at linkDirectCollects (file:///case/lib/collect.mjs:156:7)',
    '    at async file:///case/src/run.mjs:499:3'].join('\n')
  const error={at:new Date(begin+1000).toISOString(),text}
  if(mode==='injection')error.text='::warning::DO_NOT_OUTPUT\n'+text
  if(mode==='stale')error.at=new Date(begin-1000).toISOString()
  const archive={'last-error.json':JSON.stringify(error)+'\n','secret.json':'DO_NOT_OUTPUT'}
  for(const c of Object.values(CHAINS)){
    const scan={version:6,scannedTo:point,wallets:Object.fromEntries(wallets.map(w=>[w.key,w])),txs:{}}
    const at={checkedTo:-1,ts:{[point]:CHAINS.base.formulaTs(point)+1}}
    if(c.key==='base'){
      at.checkedTo=point
      at.ts={}
      const r={hash:tx,block:point,index:1,from:owner,to:other,status:'success',logs}
      if(mode==='cold')scan.scannedTo--
      else {
        if(mode==='projected'){
          r.hash=tx2
          r.from=other
          r.logs=logs.filter(l=>l.topics[0]!==TOPIC.PoolBurn)
        }
        if(mode==='invalid')r.logs=logs.slice(1)
        if(mode==='pending')scan.pending={hashes:[]}
        scan.txs[r.hash]=r
      }
    }
    archive[c.files.scan.split('/').pop()]=JSON.stringify(scan)
    archive[c.files.timeline.split('/').pop()]=JSON.stringify(at)
  }
  const key=createHash('sha256').update('aero-lp-dashboard cache v1\n'+config).digest()
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  const plain=Buffer.alloc(1024*1024,32)
  plain.write(JSON.stringify(archive))
  const body=Buffer.concat([cipher.update(plain),cipher.final()])
  if(mode==='tamper')body[0]^=1
  return Buffer.concat([Buffer.from(config+'\0'),iv,cipher.getAuthTag(),body])
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)process.stdout.write(fixture(process.argv[2]))
