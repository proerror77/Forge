# Company 和 PersonalLife 的完整输入核验

核验任务与日常增量采集分开。命令会访问所选上游，默认只比较，不生成凭证。仅加 `--publish` 时读本域采集私钥、签名、独立验签，并原子替换该排程的 JSON。没有改写 CSV、执行管道、发消息或读取微信的分支。日常脚本 `run-life-automation.mjs --job subs-alert --apply` 仍会写业务和发提醒，不能用来执行本项核验。

## 前置检查

1. 在 Foundry 完成 `pipeline-input-verification-v1` 扩展。核对目标部署的网关、采集授权与只读范围。采集必须能看到全部所需对象，读身份、系统账号、站点、表格、来源目录和 CLI 路径由部署方固定。不要转发用户任意输入或使用未知来源的环境变量。两域独立管理 Ed25519 密钥，不复用 Apollo 发布凭据。调度与健康检查只持公钥。
2. 对每个部署执行一次只读的 `prepare-collector-bindings.sql`，使用 psql 的 `-X -qAt -v ON_ERROR_STOP=1` 和 `schema`、`owner`、`ontology`、`actor` 四个变量。核对 `manifest` 与独立安装读回，包括 release、定义摘要、角色、连接、路径和排程。Company 预期 8 个，PersonalLife 预期 1 个。由 7 个升级时，确认原 7 项逐一不变，只新增 `schedule-events-pipeline`，连接为 `schedule-events-csv`，输入为 `schedule_events.csv`。空清单或重复绑定须先查明。升级、排程或定义变更后重新核对。SQL 不修改数据库。
3. 若 Company 缺少 `freshness-pipe-mdn-intent-cluster-refresh`，输出的 `healthCandidate` 仅供审核。两项均为每日排程时沿用活动 GSC 的阈值和冷却时间，本机收件箱且无外发。提交前再次确认无同名或同目标检查，按现有 `register_data_health_check` 权限办理并读回。没有候选时不得盲目创建或覆盖原检查。
4. 将 `collector-receipt.mjs` 同版部署到**两域各自**的 sync 目录，连同该域新入口和已有依赖。每域使用各自的 home，默认分别是 `~/.mdn-company` 和 `~/.mdn-personal`。真实目录 `$home/pipeline-receipts` 下配置 `signer/`、`verified/` 为 0700，`signer/bindings.json` 只含审核后的 manifest 对象，`signer/collector.pem` 是专用 Ed25519 私钥，二者均 0600。公钥为 `collector-public.pem`（SPKI PEM）。首次预览仅需目录和清单。已有账单凭证时还须加载本域公钥核对前次采集锚点。文件与目录归采集用户所有，禁止符号链接、输入硬链接或组及其他用户写入。运行时只映射 `verified/` 与公钥，禁止给调度器映射 signer。
5. 调度器和健康检查设置 `FOUNDRY_PIPELINE_RECEIPT_DIR` 为该域 verified 的绝对路径，`FOUNDRY_PIPELINE_RECEIPT_PUBLIC_KEY` 为该域公钥 PEM **内容**。同一运行时若无法按域隔离信任配置，不要共用密钥或上线。

## 公司辅助采集后的核验

沿用独立的手动安装程序。通用常驻安装脚本不会配置签名清单或安装整套核验工具。先保留原清单、包装脚本和模块，停止并发采集，核对上文权限与八项绑定。将同版 `sync/verify-aux-receipts.mjs`、`verify-company-input.mjs`、`collector-receipt.mjs`、`extract-aux-pipeline-inputs.mjs`、`extract-pipeline-inputs.mjs`、`extract-seo-geo-inputs.mjs` 和各自依赖部署到公司 `runtime/sync/`。将同版 `extract-aux-pipeline-inputs.mjs` 与 `foundry-pipeline-trigger.mjs` 成对原子切换，回退也须成对恢复。使用部署用户所有的普通文件，新装的非可执行 Node 模块设为 0600，保留已安装脚本的可执行权限。单独预览核实两项输入后，再接入 `deploy/run-channel-extract.sh` 的完整辅助提取成功分支。已有本机定制包装脚本只同步这个分支，保留本机频率、独立待办核验及其余启停设置。禁止用仓库脚本覆盖整份宿主配置。回退时先撤下该分支，再恢复受审的旧模块和清单，保留已签回执及审计。若旧版隔离检查不可用，先停止公司日程导出，不能退回到隔离失败继续导入的行为。

新入口不接受参数，仅处理日程和妙记。未安装入口且无清单的环境沿用原流程。已有清单却缺少入口属于失败。完整提取未运行、失败或自动触发未成功时，不启动核验。自动触发要求有效的构建 ID、对应管线、完整模式、明确成功状态和零隔离。日历或妙记读取失败时，不覆盖有缺口的 CSV，也不更新提取节流时间。妙记 CSV 包含日程派生行，日历失败时也保留原妙记文件。已获明确授权的空妙记隔离和独立任务提示不视为日程或妙记读取失败。核验失败计入原有步骤汇总，提取成功时间仍按原规则记录，后续步骤照常运行。入口逐项输出 `current`、`published` 或固定错误分类。两项各自判断，一项失败不影响另一项。禁止另外并发运行相同来源的发布命令。

仅当现有回执在六小时内、未超前、独立验签通过、当前发布及安装绑定一致、输入完整且 CSV 字节和逻辑行数相同时跳过重复核验。两项同时命中共查一次网关严格健康。不会按文件时间更新回执。正常绑定下，凭证缺失、过期、签名无效或 CSV 变化时，调用既有 `verify-company-input.mjs` 的完整核验和发布流程，每源每轮至多一次。发布变更须先更新受审清单，核验失败保留原回执和真实告警。调度器仍需自行核实最后一次构建与实际回执。

## 独立核验

从各自部署的 sync 目录运行 `node verify-company-input.mjs <来源>` 或 `node verify-billing-input.mjs`。两侧均在采集前后核对本机网关健康和 release，端口分别为 4780、4781。入口只允许选择一个来源。按同一排程串行执行，避免重叠；在正常导出后、下次调度前运行。日志保留采集时刻、行数、SHA-256 和退出码，账单另有覆盖时间、页数、条数和标识集合摘要。失败时保留旧凭证，不更新时间。请勿将私钥、原始记录、邮件、标识或认证信息写入日志。

| 来源 | 核验范围与拒绝条件 |
| --- | --- |
| organizations / persons | 分页读取本域 Organization / Person，复用正式 CRM 来源判定、排序和列映射。只证明本体导出完整，不能证明外部 CRM 本身已更新。 |
| assets | 逐个读取销售目录十份文件并按原规则重建，缺一即失败。mtime 仅供原 CSV 业务列使用。 |
| tasks | 连接固定为 `feishu-bound-task-signals-csv`。读取全部飞书绑定，开放任务逐个通过 lark-cli 回读。禁用、白名单、重复、超出原 100 条上限及详情失败均不签。 |
| schedules | 使用部署用户的 PersonalLife 只读 Event 权限及该域 0600 单链接 `tokens.json`，保持两域网关和身份隔离。日常完整提取与核验都须读完个人隔离表，拒绝缺页、重复、身份不明或权限异常。用飞书 user 身份核对过去 7 天至未来 14 天整窗和三个独立 7 天窗。仅成功首页面的精确 `{"ok":true,"identity":"user","data":{}}` 可表示空窗，所有窗口均无显式列表、身份集合不一致、历史冲突或个人记录残留时拒签。 |
| minutes | 完整妙记列表、详情与日程派生证据，验证关联和历史来源。完整核验所有分页共用同一采集起点作为 UTC `--end`，不设 `--start`。账号须具备完整历史可见性。仅在 `has_more=false` 时允许末页保留非空 `page_token`，不接受矛盾的后续游标。lark-cli 1.0.96 列表缺少权威时间，须串行读取 get 核实 token、已核实的状态 0 或 1 和 13 位创建时间，并交叉核对 detail 的标题和内容。即使列表已有标题和时间，也须确认状态、非空摘要和待办列表。未匹配组织、组织歧义、商机歧义分别计数，不输出明细。任何歧义均返回 `MINUTES_IDENTITY_AMBIGUOUS`，整批拒签。 |
| crawl | GET 站点地图和登记页，禁止跟随跳转。仅核实直连 HTML 200 和符合下文条件的 301。实际 404 标为 `CRAWL_HTTP_404`，即使旧快照相同也不签。语义完全相同才沿用原事件时间，采集时间另记。 |
| funnel | 读取全部页面、商机、证据、假设及目标关系和飞书询盘，在任何去重之前拒绝缺页、降级、缺少 inquiryId、重复业务身份及归属冲突。既有适配器可能刷新访问令牌或使用私有临时目录。 |
| billing | 用现有 GWS bridge 分页读取扣费查询及所有命中的邮件头，核验任务不带一天时间窗，日常提醒仍限近一天。可能刷新 OAuth 缓存。历史输入为单次事件批次，仅核验标准空表。非空批次须核实来源，不重放、不反推 capturedAt。 |

日常账单读取会遍历所有页。只有原来第一页的前 8 封可进入原写回逻辑。主题必须唯一命中完整产品名，订阅须处于 active、未静音、有有效修订。其他候选只记 `billingNeedsReview` 摘要，不创建新证据或执行扣费失败动作。`--personal-home` 同时决定状态和 CSV 目录。

账单覆盖凭证从与本域、当前安装和空表摘要完全匹配的上一份签名回执读取 collectedAt。每次完整回扫，再从上次确证时间向前重叠一天查询，将 Gmail 内部接收时间、条目身份和邮件头逐条对账。两次查询任一失败、覆盖不一致或任意时间命中未核销候选都不能推进。历史候选和区间候选分开计数。上次空表签名不能核销后来才出现的历史邮件。不能以最近一天为空、调度成功或人工输入日期替代既有覆盖证据。失败时保留定长诊断代码，`BILLING_HISTORY_UNVERIFIED` 需核实历史来源，`BILLING_COVERAGE_GAP` 需重新采集核对，`BILLING_ANCHOR_INVALID` 需复查原有回执与安装。调用方须留存控制台覆盖摘要，现有 Foundry 签名格式不增加字段。

数据改变时由正常管道构建，不能用新凭证覆盖失败。真实验收需观察下一次原生调度及健康回读，核对 `lastSuccessAt` 保留原构建时间，并验证 `inputVerifiedAt`、`upstreamCollectedAt`、`receiptDigest` 和实际排程一致。无有效凭证、隔离行未处理、索引未完成、发布版本不符或采集早于构建时均保留原告警。回退时停用独立核验命令、撤回本域凭证环境配置并保留历史，禁止调低阈值或重写构建时间。

## 公司站点 301 巡检

含 301 的正式输入要求已安装并绑定 `pipe-mdn-site-crawl@1.2.0`。原地址保留历史 ID 和实际 301 状态，不测 HTML 标签，不改变 GSC 的索引结论。`redirectTargetPath` 仅供私有 CSV 和原生核验使用。目标必须已登记、同源、同语言且有既往合格的直接 200 观测。目标和另一语言登记页都必须在本次直连返回 HTML 200，canonical、HTML 语言、自链与双向 hreflang 均须通过。遇到 `TARGET_PRIOR_OBSERVATION_REQUIRED` 时，先独立核实新登记或历史 404 目标页的直接 200 与标签，再通过原生登记和预览确认该观测。禁止手填状态、复制原页结果或用跟随跳转所得的 200 代替。

日常导出遇到 301 时，在正式输入的同一文件系统内以 0700 目录和 0600 文件暂存候选 CSV。按安装清单固定发布版本，使用暂存数据保留事件时间，重新读取登记对象并完整重抓。核对目标管道、定义摘要、连接、行数和完整字节后签名并独立验签。仅在正式 CSV 和回执前像未变时才发布。先原子替换回执，再原子切换 CSV。两个路径无法同时原子更新，若进程在两次改名间中断，先核对进程、发布锁和文件摘要，停止消费不匹配的输入，重新核验后再恢复。不要覆盖其他任务的结果或跳过签名。

关闭即时触发也必须通过上述检查。`--dry-run` 不发布 301 候选。`--force-trigger` 不豁免核验。301 与真实 404 混批时整批拒签，保留原文件及凭证，查看 `siteCrawl.missingPaths` 后核实缺页。仅含 200 和 404 的日常巡检沿用原有规则。重抓或签名失败时修复原因后重新采集，其他有效来源可以独立继续。

即时构建重新核对已选管道和捕获快照。只将版本、归属、连接、完整性、行数和摘要均与当前签名一致的快照 ID 交给执行器。签名和 CSV 已发布但捕获失败时保留这对已核实文件，跳过本轮巡检时序写入。先核对网关、发布版本、绑定及构建记录。确认未执行后，按原日常参数加 `--force-trigger` 重新完整采集、签名、捕获和构建，即使 CSV 未变也可重试。仅重试巡检时跳过其他来源，防止重复触发。

## 离线验证

在仓库根目录运行以下命令。仅使用合成响应、临时目录和临时签名，第二条需要本机已装依赖的 Foundry 检出目录。

```sh
node --test mdn-foundry/deploy/run-channel-extract.test.mjs mdn-foundry/sync/{collector-receipt,extract-aux-workitem-read,foundry-pipeline-trigger,verify-aux-receipts}.test.mjs personal-foundry/sync/{run-life-automation,verify-billing-input}.test.mjs
FOUNDRY_VERIFIER_TEST_MODULE="$F/packages/runtime/pipeline-input-verification.ts" "$F/node_modules/.bin/tsx" --test mdn-foundry/sync/collector-receipt.test.mjs
```
