// Event signatures from the pinned lib/abi.mjs
const Transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const WethDeposit = '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c'
const WethWithdrawal = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65'
const EmissionsClaimed = '0x7b6bd720815adbeaaaed4fc759e1a535705901f33709fbb33e62ee9a89427bb1'
const DeferredEmissionsClaimed = '0x0a700b7f5806808107ad9e9025d9175fd87bdab11131faed18352fe7693ba01d'
const GaugeDeposit = '0xc9817c7b5bf7b2417ea338292b8681857834d37427fbb1899f98e6897f3fe426'
const GaugeWithdraw = '0xac2f121be0a440c47693663f2118f4d3b12cf85696cbe2c7a1b4a35e68a827d2'
const CowTrade = '0xa07a543ab8a018198e99ca0184c93fe9050a79400a0a723441f84de1d972cc17'
const IncreaseLiquidity = '0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f'
const IncreaseLiquidityV3 = '0x0f8712c47eb813e705bf827a60bdd551e6f2e055b4a1c2004304d52208a5a513'
const DecreaseLiquidity = '0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4'
const Collect = '0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01'
const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const ok = b => { if (!b) throw new Error() }
const str = (s, re) => typeof s === 'string' && re.test(s)
const addr = s => str(s, /^0x[0-9a-fA-F]{40}$/)
const word = s => str(s, /^0x[0-9a-fA-F]{64}$/)
const padded = s => str(s, /^0{24}[0-9a-fA-F]{40}$/)
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const fields = (x, ...keys) => {
  ok(x && Object.getPrototypeOf(x) === Object.prototype &&
     Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k)))
}
function block(n, cap) {
  ok(str(n, /^0x(?:0|[1-9a-f][0-9a-f]{0,7})$/i) && Number(n) <= cap)
  return Number(n)
}
function logFilter(f, c, cap) {
  const { address: a, topics: t, fromBlock, toBlock } = f
  fields(f, 'topics', 'fromBlock', 'toBlock', ...(a === undefined ? [] : ['address']))
  const span = block(toBlock, cap) - block(fromBlock, cap) + 1
  ok(span > 0 && Array.isArray(t))
  if (a && addr(a) && Object.hasOwn(c.npms, a.toLowerCase())) {
    const slot = t.at(-1)
    const ids = Array.isArray(slot) ? slot : [slot]
    ok(ids.length >= (Array.isArray(slot) ? 2 : 1) && ids.length <= 8 &&
      ids.every(word) && new Set(ids.map(x => x.toLowerCase())).size === ids.length)
    ok(span <= 50000 && ((t.length === 4 && t[0] === Transfer && t[1] === null && t[2] === null) ||
      (t.length === 2 && eq(t[0], [IncreaseLiquidity, IncreaseLiquidityV3, DecreaseLiquidity, Collect]))))
    return
  }
  if (span === 1 && addr(a) && eq(t,['0x70935338e69775456a85ddef226c395fb668b63fa0115f5f20610b388e6ca9c0'])) return
  const targets = t.at(-1)
  ok(span <= 1000 && Array.isArray(targets) && targets.length > 0 && targets.length <= 256 &&
     targets.every(x => word(x) && padded(x.slice(2))))
  // d5184e2: the exact wallet / router / pool single-block coin index.
  if (span===1 && addr(a) && Object.hasOwn(c.tokens,a) && t[0]===Transfer && targets.length===3 &&
      targets[1]==='0x'+'0'.repeat(24)+'0fef9e88a7b76bcdbf451780c6774fe32965ee98' &&
      new Set(targets).size===3 && (t.length===2 || (t.length===3 && t[1]===null))) return
  if (a === undefined) {
    ok((t.length === 2 && eq(t[0], [Transfer, WethDeposit, WethWithdrawal, EmissionsClaimed, DeferredEmissionsClaimed])) ||
       (t.length === 3 && t[1] === null && eq(t[0], [Transfer, GaugeDeposit, GaugeWithdraw])))
  } else if (addr(a) && a === c.weth) {
    ok((t.length === 2 && eq(t[0], [Transfer, WethWithdrawal])) ||
       (t.length === 3 && t[0] === Transfer && t[1] === null))
  } else {
    ok(addr(a) && a === c.cowSettlement && t.length === 2 && t[0] === CowTrade &&
       targets.every(x => Object.hasOwn(c.ethflow, '0x' + x.slice(-40).toLowerCase())))
  }
}
function call(x, c, chains) {
  ok(addr(x.to) && str(x.data, /^0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{64}){0,4}$/))
  const to = x.to.toLowerCase(), d = x.data.toLowerCase(), sel = d.slice(0,10)
  const args = d.slice(10).match(/.{64}/g) || []
  const npm = Object.hasOwn(c.npms, to)
  const factory = Object.values(c.npms).some(n => n.factory === to)
  if (sel === '0xfc6f7865') {
    fields(x, 'to', 'data', 'from')
    const max = '0'.repeat(32) + 'f'.repeat(32)
    ok(npm && addr(x.from) && args.length === 4 && args[1] === x.from.toLowerCase().slice(2).padStart(64, '0') &&
       args[2] === max && args[3] === max)
    return
  }
  fields(x, 'to', 'data')
  const n = args.length
  switch (sel) {
    case '0x70a08231': return ok((npm || Object.hasOwn(c.tokens, to)) && n === 1 && padded(args[0]))
    case '0x99fbab88': case '0x6352211e': return ok(npm && n === 1)
    case '0x28af8d0b': return ok(factory && n === 3 && padded(args[0]) && padded(args[1]) && /^(0{58}|f{58})/.test(args[2]))
    case '0x3850c7bd': return ok(n === 0)
    case '0x0902f1ac': return ok(c.key === 'base' && n === 0 && to === '0xf634058dc94e6bf8e828e27621320c423bc8b18e')
    case '0xfeaf968c': return ok(c.key === 'base' && n === 0 &&
      Object.values(chains).some(v => Object.values(v.tokens).some(t => t.price === 'feed:' + to)))
    case '0xd942be03': return ok(n === 4 && padded(args[0]) && BigInt('0x'+args[1]) === 64n && BigInt('0x'+args[2]) === 1n)
    case '0xba135be9': case '0x4b937763': return ok(n === 1 && padded(args[0]))
    case '0xc69deec5': return ok(n === 2 && padded(args[0]))
    case '0x2f745c59': return ok(npm && n === 2 && padded(args[0]))
    case '0xefde4e64': return ok(factory && n === 0)
    case '0x41d1de97': return ok(factory && n === 1)
    case '0x16f0115b': case '0x0d52333c': case '0xdbcc7567': case '0xa6f19c84': return ok(n === 0)
    default: throw new Error()
  }
}
// Called only with parsed JSON, a trusted immutable chain configuration and block ceilings.
export function gate(url, body, chains, heads = {}, freshHeads = false) {
  try {
    ok(typeof url === 'string' && url.startsWith('https://') && url.length <= 128)
    const canonical = new URL(url).href
    ok(canonical === url || canonical === url + '/')
    const match = s => s && new URL(s).href === canonical
    const role = c => {
      const r = c.rpc
      return { archive: !!(match(r.archive) || r.fallbacks?.some(f => match(f.url))),
        logs: !!r.logs?.some(match), trace: !!match(r.trace) }
    }
    const cs = Object.values(chains).filter(c => ['base','eth','op','arc'].includes(c.key) && Object.values(role(c)).some(Boolean))
    ok(cs.length === 1)
    const c = cs[0], { archive, logs, trace } = role(c), cap = heads[c.key]
    ok(cap === undefined || (Number.isSafeInteger(cap) && cap > 0 && cap <= 0xffffffff))
    const batch = Array.isArray(body), reqs = batch ? body : [body]
    ok(reqs.length >= 1 && reqs.length <= 20 && JSON.stringify(body).length <= 65536)
    const ids = new Set()
    const out = []
    for (const req of reqs) {
      fields(req, 'id', 'params', 'method', 'jsonrpc')
      const { id, params, method, jsonrpc } = req
      ok(jsonrpc === '2.0' && Number.isSafeInteger(id) && id >= 0 && id <= 10000000 && !ids.has(id) && Array.isArray(params))
      ids.add(id)
      const p = [...params], n = p.length
      const at = i => {
        if (p[i] === 'latest') p[i] = '0x' + cap.toString(16)
        block(p[i], cap)
      }
      if (method === 'eth_getBlockByNumber') {
        ok(archive && n === 2 && typeof p[1] === 'boolean' && (cap !== undefined || !p[1]))
        if (cap !== undefined || (p[0] !== 'safe' &&
            !(freshHeads && c.freshSecs && p[0]==='latest'))) block(p[0], cap ?? 0xffffffff)
      } else {
        ok(cap !== undefined)
        if (method === 'eth_getLogs') {
          ok(logs && n === 1)
          logFilter(p[0], c, cap)
        } else if (method === 'debug_traceTransaction' || method === 'debug_traceBlockByNumber') {
          ok(trace && n === 2 && eq(p[1], {tracer:'callTracer'}))
          if (method === 'debug_traceTransaction') ok(word(p[0]))
          else block(p[0], cap)
        } else {
          ok(archive)
          switch (method) {
            case 'eth_getTransactionByHash': case 'eth_getTransactionReceipt': ok(n === 1 && word(p[0])); break
            case 'eth_getBlockReceipts': ok(n === 1); block(p[0],cap); break
            case 'eth_getCode': case 'eth_getBalance': case 'eth_getTransactionCount': ok(n === 2 && addr(p[0])); at(1); break
            case 'eth_getStorageAt': ok(n === 3 && addr(p[0]) && p[1] === slot); at(2); break
            case 'eth_call': ok(n === 2); call(p[0],c,chains); at(1); break
            default: throw new Error()
          }
        }
      }
      out.push({jsonrpc, id, method, params:p})
    }
    return {key:c.key, url:canonical, body:batch ? out : out[0]}
  } catch { throw new Error() }
}
