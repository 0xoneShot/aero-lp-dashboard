# 看板验收地图

在干净检出中用 Node.js 24 和锁定的依赖（`npm ci`）。以下检查只用合成数据，不需要钱包配置、真实缓存、密钥或在线刷新。

| 改动路径 | 本地命令 | 判据 |
| --- | --- | --- |
| 账本、快照、价格、日报 | `npm run verify:accounting` | 逐笔回放到日报、汇总和加密视图。分别核对投入、仓位、利息和盈亏，检查漏记、混合交易、缺价拒绝、重试与恢复。 |
| 资金对账 | `node --test test/reconcile.test.mjs` | 扫描覆盖范围、原币余额与 gas、代付、重复转账、分次收回的本金和手续费。 |
| LP 直付的历史凭据 | `node --test test/collect-history.test.mjs test/synthetic.test.mjs` | 按仓位核对所有权、同块顺序、流动性和待收本金。覆盖自领、代理领取、缺失领取事件、估值冲突、已销毁仓位及预算用尽。 |
| 路由领取 | `node --test test/collect-events.test.mjs` 和 `node --test --test-name-pattern='route' test/acceptance/accounting.test.mjs` | 比对合约、事件顺序、原始批次输入及资金流。拒绝伪造、夹带付款、少报本金和不完整证据，复核旧报表。 |
| 链头、时间映射和切日 | `node --test test/time.test.mjs` | 对照出块时间和逐块查找，覆盖同秒多块、变速、截止回退和缓存大小。 |
| 页面、解密、刷新、地址切换 | `npm run verify:browser` | 本机回环站点，390 像素视口。拒绝未知地址和错配密文，合计切单户，刷新保留选择，404 保留上次读数并警告，旧响应不能覆盖新钱包。晚到转账和历史报价恢复后，页面盈亏均为 +7。模拟 ETH 从 2500 到 3600，过期后恢复快照并显示警告。 |
| 扫描、缓存、刷新回退和提醒 | `npm run test:e2e` | 检查重试、超时、进程退出、恢复和提醒输出。更新与提醒测试使用替身，站点构建使用真实脚本。 |
| 整点对账拒绝 | `npm run test:e2e` 和 `node --test --test-name-pattern='public hourly diagnostics' test/acceptance/accounting.test.mjs` | 仅最终拒绝可附固定类别、函数名及下列路由字段。普通异常和含额外地址的首次尝试只给通用提示。fresh 不显示类别。核对 stdout、stderr 及任务摘要，伪造堆栈、金额及多行文本不得透出。 |
| 定时、发布和公开侧信道 | `node --test test/workflows.test.mjs test/fresh.test.mjs test/cache.test.mjs test/requests.test.mjs` | 检查工作流文本、时间填充、输出脱敏、缓存和视图大小。fresh 失败时 full 回退到整点结果，quick 停止发布。 |
| 单笔分类、跨链配对、页面公式 | `node --test test/synthetic.test.mjs test/crosschain.test.mjs test/page.test.mjs` | 用手工交易和固定随机序列缩小差异。 |

浏览器命令需要本机可解析的 `playwright` 和 Chromium，可用 `CHROMIUM_PATH` 指定浏览器。驱动未安装时命令失败，不会自动下载。加 `AERO_CAPTURE=1` 可在忽略目录生成 `scratch/synthetic-earn.png`。浏览器只放行本机站点，实时读价由测试应答。

## 路由领取的证据边界

先核对唯一归属 `ATTRIBUTION`、调用上下文 `CALL_CONTEXT`，再检查完整回执。以下辅助事件不能解释任何额外资金。池、币种、刻度、实际付款、余额、持有人及本金历史仍须独立匹配。

- [Aero V3 仓位管理器](https://sourcify.dev/server/v2/contract/8453/0x4857db576ee0e45f10525ec59527bfd10beec60b?fields=abi,sources,compilation) 和 [Slipstream v1](https://github.com/aerodrome-finance/slipstream/blob/f8717faaae6e6717db3c8e3850149c01a79c0603/contracts/periphery/NonfungiblePositionManager.sol#L334-L335) 在 `DecreaseLiquidity` 和 `Collect` 前紧邻发出 `MetadataUpdate(uint256)`。按池事件、同一管理器的非索引仓位编号、对应操作逐个匹配。核对过的 Sourcify 记录为 V3 的 Base、Ethereum、OP、Arc（56641988、56642207、56642445、59087461）及 Base v1（27709825）。此项不增加读取。
- [Metarouter](https://sourcify.dev/server/v2/contract/8453/0x0fef9e88a7b76bcdbf451780c6774fe32965ee98?fields=abi,sources,compilation) 在最外层 `execute` 结束时发出 `BatchExecuted(address indexed)`。只接受 Base、OP 已核对的路由及[外链库](https://sourcify.dev/server/v2/contract/8453/0x96fa373a6d7930d67accf441529ccf3477405493?fields=abi,sources,compilation)（路由 56605563、56605697，库 56554693、56554921）。每笔候选批次最多增加一次交易读取，共用原有 256 次、45 秒预算。核对回执区块、调用者、规范 ABI、工厂、仓位、期限、限额与收款方。普通领取仅限持有人直接领取（命令 `0x27`），可先撤资一次（`0x26`）。全部撤资须在领取时已无流动性。从前一区块的欠款逐币累加撤资、扣除领取。若仍有可证欠款，实领必须达到指令上限，后续同块清偿也不能免检。嵌套、可选指令、代持、扫款、换币和舍入差异均不推断。
- 仅最终整点失败可显示固定类别及函数名。`EVENT_METADATA`、`EVENT_BATCH` 分别指仓位标记和批次边界不符合规则，`BATCH_INPUT` 指交易证据不全或冲突，`BATCH_PLAN` 指指令或参数未获证明。`EVENT_APPROVAL`、`EVENT_POSITION`、`EVENT_TOKEN` 仅表示额外日志中出现配置合约对应的仓位授权、增加流动性或代币事件格式（授权或包装操作），不证明与该仓位有关，也不予放行。未知来源、未识别或混合的额外类别保留 `EVENT_SET`。后续结算和独立历史校验仍可拒绝。白名单见 `lib/reconcile.mjs`，新增公开类别须另行审查。

### 新仓质押并退回未用代币

Base 和 OP 的 Aero V3 仅对 `0x24 0x29` 建仓、质押且实际找零的批次单独核验。对照 Metarouter 的 `_endExecution`、`ClPositionLib.mintClPosition`、`StakingLib.stakeGauge` 和 `CLGauge._deposit`。逐项核对付款、授权、池铸造、NFT、零额领取、托管、Voter 结算、Deposit、找零和批次结束。拒绝任何额外事件、转账、跨仓位或未解释差额。账簿已有原始收付款和实际增加的流动性，零额领取不计手续费，找零不计入金。

逐币检查区块前后的钱包、路由和池余额，以及该区块三方的双向转账索引。其他交易改变池余额时也须逐笔解释。只有从零地址新铸、经路由交付 Gauge 的同一笔交易可在领取块发生这两次 NFT 转移。独立仓位历史必须覆盖至共同截止，交易块的 Gauge、受益人与质押增量及截止估值都要核对。新路径在原完整回执与历史验证之外用 1 次币对查找、1 次输入、6 次区块与质押读取、12 次余额、4 次转账索引，共用原 256 次、45 秒预算。调用 `node --test test/acceptance/mint-stake.test.mjs` 和 `node --test --test-name-pattern=route-batch-refund test/acceptance/browser.test.mjs` 验证。

### 回执中的额外事件

在完整回执首次被拒时生成诊断。仅 `EVENT_SET`、`EVENT_APPROVAL`、`EVENT_POSITION`、`EVENT_TOKEN` 可在同一行附加以下字段。保持原拒绝码与顺序，不新增查询或持久化字段。

| 字段 | 固定取值和解释 |
|---|---|
| `role` | `MANAGER`、`POOL`、`ROUTER`、`OTHER`、`MIXED`。池须与本链已有仓位快照的管理器、编号、池及上下刻度匹配。 |
| `family` | 识别到的形状为 `MANAGER_APPROVAL`、`TOKEN_APPROVAL`、`METADATA`、`DESCRIPTOR`、`OBSERVATION`、`LIQUIDITY`、`WRAP`、`POOL_SWAP`、`POOL_FEES`。多个已知类合为 `MIXED`，无已知类为 `NONE`。 |
| `multiple`、`unknown`、`funds` | 三个布尔值分别表示多类并存、存在未识别项、命中上述后四类资金或仓位事件。所有未知项合并为一类。重复不增加类别。 |
| `constraint` | `SINGLE_KNOWN`、`MIXED_KNOWN`、`MIXED_UNKNOWN`、`UNKNOWN_ONLY`。仅未知且含熟悉签名但来源或编码不符时为 `ROLE_OR_ABI`。管理器部署不支持为 `MANAGER_DEPLOYMENT`，诊断本身失败为 `UNAVAILABLE`。 |

范围限于引发拒绝的额外事件。常规付款和领取仍按原规则核验。`funds=false` 不能排除未知资金影响，授权类事件也不能据此放行。诊断不包含事件列表、数量或原始标识。

### 混合资金事件

只有 `family=MIXED`、`funds=true` 且 `unknown=true` 同时成立，才在原拒绝行附加两个固定字段。原来的多个已知类共用一个标签，既可能是授权伴随包装或兑换，也可能是加仓伴随池或质押事件。仅凭这组字段不能还原交易。

- `primary` 按固定优先级取第一个命中的格式，依次为 `LIQUIDITY`、`POOL_SWAP`、`POOL_FEES`、`WRAP`。不按日志先后排序，不能排除其他资金事件。`CollectFees` 属于协议费用，不能计作仓位收益。
- `context` 仅检查原未识别项与 Aero V3 仓位的关联。`POOL_MINT` 要求同一池的 Mint 与管理器的 IncreaseLiquidity 匹配，两者之间有该 NFT 的铸造或元数据标记。逐项对照管理器、刻度、流动性和两币原数。`GAUGE_DEPOSIT` 要求领取后清除授权、转交同一 NFT、记录质押，受益人、合约和流动性须匹配已有的领取后持仓快照。`CL_PAIR` 表示两段同时匹配且新 NFT 的接收者与质押调用者一致。质押时可另见该合约的 GaugeSettled 记账事件。
- 仅部分匹配或另有未解释项时保留 `CL_PARTIAL`。有熟悉签名但无法核对来源、顺序、编码或仓位时保留 `ROLE_OR_ABI`，未识别时为 `UNKNOWN`。所有分支保留 `unknown=true` 和原拒绝结果。非规范的流动性、价格和刻度编码归入未知。

合成回放对照了 [Base 池结算库](https://sourcify.dev/server/v2/contract/8453/0x1ad7a8703ebff81c0d753190938f228672ec7e42?fields=abi,sources,compilation)、[质押路由库](https://sourcify.dev/server/v2/contract/8453/0xe463e88df582c0b7a6d530f85c2c6954fb4f3c00?fields=abi,sources,compilation) 和 [CLGauge](https://sourcify.dev/server/v2/contract/8453/0x89e91a960154b1ed6c093039a8f0725ab67d14e0?fields=abi,sources,compilation)。建仓后质押时，Gauge 先调用领取，再接收 NFT。即使无可领金额，池与管理器仍可各发一次 Collect。已有仓位加仓也会出现 Mint，单靠它不能判断新建了仓位。

这些提示仅来自拒绝时已有的回执与快照。核算仍须独立验证路由指令、工厂与合约、交易时点的所有权和受益人、全部付款与余额、逐币本金和费用。尤其要排除同笔外部收付，不能把质押结算当成用户到账。运行 `node --test --test-name-pattern='separate identical mixed' test/acceptance/accounting.test.mjs` 核对实际更新入口、公开输出和回退。

## 核验依据

`test/acceptance/replay.mjs` 为每次回放创建临时目录和独立子进程。`chain.mjs` 提供四条链的合成扫描起点、区块、合约读数和时钟。实际执行 fresh 更新、记账、扫描不变量和成功后的曲线检查。成功与失败都比较缓存字节和公开输出。比较增减一笔合法转账前后三个加密视图的文件名、大小和解密范围。此检查只覆盖同一填充区间，不度量真实网络或运行时间泄露。

- 期初 800，加外部转入 200，移入 LP 500，未领手续费 7。净投入 1000、现值 1007、LP 和总盈亏均为 7。故意漏掉转入记录，余额不变，运行程序必须拒绝把收益报成 207。先成功再失败，逐字节比较旧报表和安全缓存，浏览器打开保留的加密视图仍显示 7。
- **资金对账**。对照日末余额与交易明细，漏转出、OP 少 1 个最小单位、跨日抵消、扫描不完整、LP 或兑换夹带付款都须命中相应拒绝原因。另测转出 125、钱包互转、零活动、领取与待领奖励、币价上涨、同一交易对手分笔成交。整点失败检查回退扫描和快照，公开日志隐藏具体原因。
- **LP 直付**。A 单独领 7 手续费，或同笔、分笔撤出 100 本金再连同 7 手续费直付 B。A 支付 0.01 gas，A 和合计盈亏均为 6.99，B 盈亏为 0。钱包扫描漏掉 NFT 转移或外部代理的撤资，fresh 和整点都应拒绝，不能少算 400 仓位或把 107 全算成手续费。Chromium 复核保留的加密页面，逐户核对现值、投入、收益和合计。另测丢失池或管理器记录、错配仓位编号、额外付款、链上持有人或流动性与历史矛盾。
- **领取与估值**。管理器回执只剩池向 B 支付 107 时拒绝，普通第三方向 B 转入同额仍计为投入。撤出 100 只领 7 后，合约欠款 100 应拆成待收本金 93 和手续费 7。模拟少付一个最小单位、同块欠款变动、截止块两次读取的刻度不一致均须拒绝。两种更新都要保留旧报表，Chromium 复核加密页面。
- **查询边界**。每次运行按链、管理器、仓位编号复用历史。从铸造到共同截止，分别按 NFT 转移和仓位变动查询，每段最多 50,000 块。仅请求抛错时切换已有日志节点，按剩余区间缩至 10,000 或 1,000 块。中间窗口最多尝试两次，至多 1,000 块的窗口最多三次，重试等待与每次读取均受原共享预算约束。成功前不推进起点，不因已返回的索引缺失、重复或矛盾改查另一份答案。领取前一块、领取块和截止块分别查 `ownerOf` 与 `positions`，相同区块复用。已证实最终销毁时改查销毁前一块。转出后核对持有人合约，质押还需存入事件、`stakedContains` 和受益人快照一致。
- **估值复核成本**。对仍持有的直付仓位在截止块复查工厂地址映射、池价格和静态领取或质押奖励。短历史一次未质押领取通常共用 12 次逻辑读取，各链共享 256 次和 45 秒核验预算，底层重试另计。历史日报按当时的持仓与本金核对，沿用旧快照时不逐日重查链上价格和欠款。无完整铸造记录、超预算、未经证明的同块转移或无法拆清的组合操作均拒绝出账。核验依赖节点完整返回匹配日志，余额和区块末状态本身无法排除区间内相互抵消的遗漏。
- **混合兑换**。从合成日志和回执扫描 1 WETH 换 2500 USDC。夹带第三方收付 200 和未配置代币进出时，四种组合在 fresh 和整点更新都须拒绝。正常分笔成交保留 7 减 0.01 gas。无报价豁免仅限同一对手、单一有价资产和反向净变动。
- **中断恢复**。本地 fresh 复核扫描余额时分别发送 SIGTERM 和 SIGINT。候选盈亏为 17，原有 7 份报表在验证中和中断后都应逐字节不变，缓存恢复。重试成功后才显示 17。
- **证据边界**。余额只能验证区间净变化。两笔同币种、同钱包、同链且在同一区间内完全抵消的缺失，单凭余额无法发现。交易意图还依赖链上标记、既有配对规则和人工更正。多方交易无法拆清时停止出账，不能靠净值变动猜测资金进出。
- 过旧的链头、无可用 AERO 报价、复核时 ETH 余额改变 1 wei 均须拒绝本次 fresh。余额冲突模拟重组影响，未模拟整条分叉。发布回退只做静态检查。
- **共同截止**。先取最慢链头时间，再取不晚于它的最后一个 Base 区块作为页面时刻。北京 12:00:01 到账的 91 USDC 同时增加投入和现值，晚 10 秒到账则两者都不增加，盈亏都为 7。另测 Base 最慢时的晚转出、链头落在两个 Base 块之间、同秒多块和北京时间零点跨日。桥发出 100 时现值中保留 100 在途，收到 99 时只扣 1。
- **缺价与恢复**。期初多持有 1 cbBTC，单价 60000，正常时现值 61007、投入 61000。期初或当期必要报价失效时必须拒绝本次估值，不能写出日报或汇总。历史空报价恢复后重读。另测 1 WBTC 移入 LP、0.001 WBTC 手续费、零持仓、未支持代币、非正或非有限数、缓存异常和并发重读。只影响对照池的缺价使该池总价值不可用，钱包账目仍可生成。

两条验收命令均独立于生产工作流。真实历史余额和归档节点仍需在获准环境另行核验。

### 在整点拒绝时补充一次内存证据

仅当原有 `EVENT_SET` 拒绝已经确定、完整回执已经核对，且现有分类为 `LIQUIDITY / CL_PARTIAL` 时，才考虑附加下列固定枚举。仍由现有更新入口缓冲公开日志。普通账务判断、失败回退和发布门槛沿用原逻辑。

| 字段 | 核对内容 |
|---|---|
| `add` | 池 Mint、管理器 IncreaseLiquidity、NFT 铸造或已有仓位元数据是否对应。 |
| `stake` | 授权、托管次序、领取受益人及质押后快照。 |
| `plan` | 同链同区块同笔已有输入是否符合经过核对的 Base/OP Metarouter 指令形状。无可绑定输入时为 `NO_INPUT`。 |
| `flow` | 首个候选回执的逐币付款、池返款、独立付款和其他已知资金事件。 |
| `extra` | 已绑定的 Gauge 或投票记账、来源未绑定的观察事件、冲突及未知项。 |

可输出的取值由 `lib/collect-diagnostic.mjs` 中的固定表定义。完整观测无法分类、格式错误或超限只增加 `collect=INSUFFICIENT`。局部缺口可用 `NO_INPUT`、`SNAPSHOT_GAP` 等枚举说明。即使所有可读字段吻合，账务仍拒绝该路径。公开记录仅能看到固定标签和原有固定错误位置。

**取证预算** 新增 RPC 为零。扫描只使用已收到的交易结果，最多在内存保留一项解码后的候选；第二项可能输入使记录失效。公开分类前核对原扫描的链、区块哈希、交易及顺序、发送方和路由。回执最多 128 项，单项数据最多 4 Ki 个十六进制字符，候选输入最多 4096 字符，并限定持仓快照数量。程序结束或消费时丢弃证据，扫描文件仍只保存原字段。取证没有供应商传输、额外刷新、通知、工件或配置写入。既有正常整点更新可按原流程运行。

**一次性开关** 工作流只在现有整点更新步骤传入 `AERO_COLLECT_DIAGNOSTIC`，默认空值。发布精确候选后，如需只观察一次，由获授权操作员在已有 `github-pages` 环境将该变量设为一个仍未启动的合资格运行的十进制 run ID。设置前核实该运行来自 main 上的自然整点 tick 或 GitHub schedule，确切提交已获批准，且没有同名仓库或组织变量。只接受对应 ID 的首次尝试、main 的 refresh job 及最终仅配置钱包的进程。快速刷新、发布推送、人工调度、不同 ID 和同一 ID 的重试都无法使用该值。该工作流只有一个整点更新步骤，现有 refresh 并发组保持原状。变量即使留着也无法匹配其他运行。一旦可用的目标 runner 已开始，环境变量的生效时点便不可确认，停止本次操作。不得为了得到窗口增加等待、改权限、排队工作流或重试。 [GitHub 配置变量说明](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#vars-context)

`scheduled` 可作为单独批准的常设值，覆盖未来合资格的自然整点首次尝试。它依然使用零新增 RPC。一次性和常设范围需要分别审查，下一次自然整点可能成功或停在另一个门槛。两种情况下都无需重放历史缓存。

合成验收运行 `node --test test/acceptance/collect-diagnostic.test.mjs test/collect-diagnostic.test.mjs`。经真实更新入口比较启用和停用时的诊断输出、拒绝、缓存回退和旧报表，网络连接在测试环境中禁用。
