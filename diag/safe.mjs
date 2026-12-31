// Static source positions only, never caller-supplied strings.
const lines = '23 34 35 38 40 53 59 68 70 74 76 79 81 93 106 110 112 124 126 131 136 152 154 161 165 166 171 174 175 176 177 181 182 183 185 186 187 190 194 209 214 217 219 229 232 235 238 241 243 245 266 273 280 281 285 292 295 301 302 303 305 315 318 324 327 330 333 337'.split(' ')
const fields = [
 ['MINT_STAKE','ROUTED','DIRECT'],
 lines.map(n=>'L'+n),
 ['CHECK','INDEX','REPLAY','PRIOR','SETTLE','CLOSING','PRE_BURN','DAILY'],
 ['MISMATCH','READ_FAILED','TIME','CALLS','LARGE_WINDOW','SMALL_WINDOW',...['INDEX_ONLY','SCAN_ONLY'].flatMap(v=>['NFT','CLAIM','REMOVE','ADD'].map(k=>v+'_'+k)), 'TIME_SPAN','CALLS_SPAN','TIME_SPLIT','CALLS_SPLIT','IDENTITY','BODY','DUPLICATE','MISSING','ORDER','DEBT','RANGE','LIQUIDITY','PAIR','HOLDER','SHAPE','STAKE','SCOPE','LIMITS','BURN','OTHER_TX','CLOCK','FEES','PRINCIPAL'],
]
export function safe(arr) {
 if (!Array.isArray(arr)||arr.length!==fields.length) return 'INSUFFICIENT'
 const known=fields.map((list,i)=>list[list.indexOf(arr[i])])
 return known.every(Boolean) ? known.join(' ') : 'INSUFFICIENT'
}
const failures=['UNAVAILABLE','CHECKPOINT_UNAVAILABLE','SCAN_UNAVAILABLE','RPC_UNAVAILABLE','DIFFERENT_GATE','NO_MATCH','INSUFFICIENT']
export function filter(s) {
 const i=failures.indexOf(s)
 if(i>=0)return failures[i]
 if (typeof s!=='string'||s.length>80) return 'INSUFFICIENT'
 const answer=safe(s.split(' '))
 return answer===s?answer:'INSUFFICIENT'
}
