# Company 和 PersonalLife 的完整输入核验

核验任务与日常增量采集分开。命令会访问所选上游，默认只比较，不生成凭证。仅加 `--publish` 时读本域采集私钥、签名、独立验签，并原子替换该排程的 JSON。没有改写 CSV、执行管道、发消息或读取微信的分支。日常脚本 `run-life-automation.mjs --job subs-alert --apply` 仍会写业务和发提醒，不能用来执行本项核验。

## 前置检查

1. 在 Foundry 完成 `pipeline-input-verification-v1` 扩展。核对目标部署的网关、采集授权与只读范围。采集必须能看到全部所需对象，读身份、系统账号、站点、表格、来源目录和 CLI 路径由部署方固定。不要转发用户任意输入或使用未知来源的环境变量。两域独立管理 Ed25519 密钥，不复用 Apollo 发布凭据。调度与健康检查只持公钥。
2. 对每个部署执行一次只读的 `prepare-collector-bindings.sql`，使用 psql 的 `-X -qAt -v ON_ERROR_STOP=1` 和 `schema`、`owner`、`ontology`、`actor` 四个变量。核对 `manifest` 与独立安装读回，包括 release、定义摘要、角色、连接、路径和排程。Company 预期 7 个，PersonalLife 预期 1 个。空清单或重复绑定须先查明。升级、排程或定义变更后重新核对。SQL 不修改数据库。
3. 若 Company 缺少 `freshness-pipe-mdn-intent-cluster-refresh`，输出的 `healthCandidate` 仅供审核。两项均为每日排程时沿用活动 GSC 的阈值和冷却时间，本机收件箱且无外发。提交前再次确认无同名或同目标检查，按现有 `register_data_health_check` 权限办理并读回。没有候选时不得盲目创建或覆盖原检查。
4. 将 `collector-receipt.mjs` 同版部署到**两域各自**的 sync 目录，连同该域新入口和已有依赖。每域使用各自的 home，默认分别是 `~/.mdn-company` 和 `~/.mdn-personal`。真实目录 `$home/pipeline-receipts` 下配置 `signer/`、`verified/` 为 0700，`signer/bindings.json` 只含审核后的 manifest 对象，`signer/collector.pem` 是专用 Ed25519 私钥，二者均 0600。公钥为 `collector-public.pem`（SPKI PEM）。首次预览仅需目录和清单。已有账单凭证时还须加载本域公钥核对前次采集锚点。文件与目录归采集用户所有，禁止符号链接、输入硬链接或组及其他用户写入。运行时只映射 `verified/` 与公钥，禁止给调度器映射 signer。
5. 调度器和健康检查设置 `FOUNDRY_PIPELINE_RECEIPT_DIR` 为该域 verified 的绝对路径，`FOUNDRY_PIPELINE_RECEIPT_PUBLIC_KEY` 为该域公钥 PEM **内容**。同一运行时若无法按域隔离信任配置，不要共用密钥或上线。

## 独立核验

从各自部署的 sync 目录运行 `node verify-company-input.mjs <来源>` 或 `node verify-billing-input.mjs`。两侧均在采集前后核对本机网关健康和 release，端口分别为 4780、4781。入口只允许选择一个来源。按同一排程串行执行，避免重叠；在正常导出后、下次调度前运行。日志保留采集时刻、行数、SHA-256 和退出码，账单另有覆盖时间、页数、条数和标识集合摘要。失败时保留旧凭证，不更新时间。请勿将私钥、原始记录、邮件、标识或认证信息写入日志。

| 来源 | 核验范围与拒绝条件 |
| --- | --- |
| organizations / persons | 分页读取本域 Organization / Person，复用正式 CRM 来源判定、排序和列映射。只证明本体导出完整，不能证明外部 CRM 本身已更新。 |
| assets | 逐个读取销售目录十份文件并按原规则重建，缺一即失败。mtime 仅供原 CSV 业务列使用。 |
| tasks | 连接固定为 `feishu-bound-task-signals-csv`。读取全部飞书绑定，开放任务逐个通过 lark-cli 回读。禁用、白名单、重复、超出原 100 条上限及详情失败均不签。 |
| minutes | 完整妙记列表、详情与日程派生证据，验证关联和历史来源。所有分页共用同一采集起点作为 UTC `--end`，不设 `--start`。账号须具备完整历史可见性。lark-cli 1.0.96 列表缺少权威时间，须串行读取 get 核实 token、已核实的状态 0 或 1 和 13 位创建时间，并交叉核对 detail 的标题和内容。即使列表已有标题和时间，也须确认状态、非空摘要和待办列表。未匹配组织、组织歧义、商机歧义分别计数，不输出明细。任何歧义均返回 `MINUTES_IDENTITY_AMBIGUOUS`，整批拒签。 |
| crawl | GET 站点地图和页面，仅复算登记页。HTTP 异常或内容不完整拒绝。真实 404 单独标为 `CRAWL_HTTP_404`，即使旧快照同样报错也不签。语义完全相同才沿用原事件时间，采集时间另记。 |
| funnel | 读取全部页面、商机、证据、假设及目标关系和飞书询盘，在任何去重之前拒绝缺页、降级、缺少 inquiryId、重复业务身份及归属冲突。既有适配器可能刷新访问令牌或使用私有临时目录。 |
| billing | 用现有 GWS bridge 分页读取扣费查询及所有命中的邮件头，核验任务不带一天时间窗，日常提醒仍限近一天。可能刷新 OAuth 缓存。历史输入为单次事件批次，仅核验标准空表。非空批次须核实来源，不重放、不反推 capturedAt。 |

日常账单读取会遍历所有页。只有原来第一页的前 8 封可进入原写回逻辑。主题必须唯一命中完整产品名，订阅须处于 active、未静音、有有效修订。其他候选只记 `billingNeedsReview` 摘要，不创建新证据或执行扣费失败动作。`--personal-home` 同时决定状态和 CSV 目录。

账单覆盖凭证从与本域、当前安装和空表摘要完全匹配的上一份签名回执读取 collectedAt。每次完整回扫，再从上次确证时间向前重叠一天查询，将 Gmail 内部接收时间、条目身份和邮件头逐条对账。两次查询任一失败、覆盖不一致或任意时间命中未核销候选都不能推进。历史候选和区间候选分开计数。上次空表签名不能核销后来才出现的历史邮件。不能以最近一天为空、调度成功或人工输入日期替代既有覆盖证据。失败时保留定长诊断代码，`BILLING_HISTORY_UNVERIFIED` 需核实历史来源，`BILLING_COVERAGE_GAP` 需重新采集核对，`BILLING_ANCHOR_INVALID` 需复查原有回执与安装。调用方须留存控制台覆盖摘要，现有 Foundry 签名格式不增加字段。

数据改变时由正常管道构建，不能用新凭证覆盖失败。真实验收需观察下一次原生调度及健康回读，核对 `lastSuccessAt` 保留原构建时间，并验证 `inputVerifiedAt`、`upstreamCollectedAt`、`receiptDigest` 和实际排程一致。无有效凭证、隔离行未处理、索引未完成、发布版本不符或采集早于构建时均保留原告警。回退时停用独立核验命令、撤回本域凭证环境配置并保留历史，禁止调低阈值或重写构建时间。

## 离线验证

在仓库根目录运行以下命令。仅使用合成响应、临时目录和临时签名，第二条需要本机已装依赖的 Foundry 检出目录。

```sh
node --test mdn-foundry/sync/{collector-receipt,extract-aux-workitem-read}.test.mjs personal-foundry/sync/{run-life-automation,verify-billing-input}.test.mjs
FOUNDRY_VERIFIER_TEST_MODULE="$F/packages/runtime/pipeline-input-verification.ts" "$F/node_modules/.bin/tsx" --test mdn-foundry/sync/collector-receipt.test.mjs
```
