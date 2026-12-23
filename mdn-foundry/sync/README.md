# Stage 1 CRM 增量同步器（`operation-forge-ontology` → `MDNCompany 0.3.0`）

本目录实现 [CRM-INTEGRATION-ADR.md](../docs/CRM-INTEGRATION-ADR.md) 与 [CRM-MAPPING-SPEC.md](../docs/CRM-MAPPING-SPEC.md) 定义的 **Stage 1 单向增量同步器**：从本地只读快照 `operation-forge-ontology/data/state.ttl` 解析 CRM 实体，脱敏并通过 Foundry `v0.3.0` 原生 **Datasource Indexing 管道（`submit_index` + `index_status`）**、**纯链接维护 Action（`LinkCrmRelationships`）** 与 **流程对象受控 Action** 幂等增量同步至 `MDNCompany 0.3.0` Gateway。

## 1. 同步范围、Datasource 入库与硬边界

所有跨源实体严格采用统一的连字符前缀 Canonical ID（`org-acc_...` / `org-par_...` / `person-con_...` / `opp-opp_...`）；`Organization` 与 `Person` 走真实 Datasource 入库 + `edit_policy: user_wins` 冲突策略，`Opportunity` 作为显式流程对象例外走状态机 Action，**严格保护人工核实字段与 Foundry 独占对象**：

| CRM 实体 | 同步路径 | 目标对象 / 接口 | 关键约束与人工字段保护 |
| --- | --- | --- | --- |
| `of:Account` + `of:Partner` | `POST /ontology/services/submit_index` (`CrmOrganizationSource`) + 轮询 `index_status` | `Organization` | 按已批准 ID 映射表归并 3 组双身份（安势信息 `org-acc_recvsTjDsJu0fh`、滴滴出行 `org-acc_reczz28aaOaKk7pq`、去哪儿 `org-acc_reczz28dLjVVX9ft`），**严禁按中文名模糊合并**；数据源字段严格排除 `legalName`、`confirmationState`、`recordedAt`、`updatedAt`，配合引擎 `edit_policy = user_wins` 确保人工通过 `UpdateOrganizationProfile` 确认的 `legalName` 与 `confirmationState='confirmed'` 在后续 `submit_index` 重入库后完好无损；结构化字段直映 `industry` / `sourceChannel` / `customerType` / `cooperationMode` / `customerStatus` / `partnerStatus`（零 Kitchen Sink、零中文 `customerStatus`）；`superseded`/`revoked` 自动跳过 |
| `of:Contact` | `POST /ontology/services/submit_index` (`CrmPersonSource`) + `LinkCrmRelationships` | `Person` + M:N `PersonOrganization` | 遵循 §3.3 过滤未关联商务组织且明确标注“非客户/同行/朋友/私域往来”的个人联系人；`submit_index` 写入脱敏标量字段（`channelRef` 仅存 `crm:<sourceId>:channels=<types>`，**严禁落盘手机号、`wxid_*`、`ou_*`、`oc_*`、`@chatroom`、明文邮箱或聊天原文**），应用完成后调用纯链接 Action **`LinkCrmRelationships`** 幂等对账 M:N `PersonOrganization` 链接 |
| `of:Opportunity` | **流程对象例外**：`RecordOpportunity` / `UpdateOpportunityDetails` / `AdvanceOpportunityStage` + `LinkCrmRelationships` | `Opportunity` + `OpportunityStageLog` | 合并未带类型的 `of:opp_<feishuRecordId>` 属性碎片；强制绑定规范责任人 `ownerPerson = person-sonic`；金额统一使用 `amount` + ISO 4217 `currency` 枚举（无 `amountUsd`）；同阶段明细更新走 `UpdateOpportunityDetails`；合法阶段变更走 `AdvanceOpportunityStage` 触发 `OpportunityStageLog` Machinery；**若 CRM 产生违反 `0.3.0` 状态机迁移表的非法跃迁（如回退 ≥ 2 步 `negotiation → lead`，或企图篡改终态 `won`/`lost`），同步器拒绝写入并在报告 `illegalTransitions[]` 中以 `reason: "illegal_transition"` 明确留痕** |
| `of:Delivery` | **仅只读审计输出（绝不写入）** | `deliveryCandidates[]` | 严守 Stage 1 Single Writer：绝不创建或改写 `Project` / `Commitment` / `DeliverableVersion` / `AcceptanceReview`；历史 `SS_Lost` / `PS_Cancelled` 交付标注 `excluded_historical_lost_or_cancelled` |
| `of:Activity` | **刻意排除出数据源入库（仅只读计数摘要）** | `activitySummary` | 统计活动总数、类型分布与起止时间，绝不复制微信/飞书聊天原文 |

## 2. 常用命令

脚本为纯 Node.js 22 零外部依赖 ESM，默认模式为 `--dry-run`（绝不写入 Gateway）。令牌优先读取 `--token`，其次 `MDN_CRM_SYNC_TOKEN`（推荐最小权限 `crm_sync` 令牌），回退 `MDN_OPERATOR_TOKEN`。

### 2.1 只读解析与同步计划预览（`--dry-run`）

```bash
# 离线解析 state.ttl，输出完整映射统计、脱敏状态、deliveryCandidates 与活动摘要
node mdn-foundry/sync/sync-crm-state.mjs --dry-run

# 连接运行中的 Gateway 对比现有对象与关联链接（零写入，预览 submit_index 行数、LinkCrmRelationships 与商机动作）
node mdn-foundry/sync/sync-crm-state.mjs \
  --dry-run \
  --state /Users/proerror/Documents/operation-forge-ontology/data/state.ttl \
  --gateway http://127.0.0.1:4310 \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

### 2.2 执行真实增量同步（`--apply` + `--checkpoint`）

```bash
export MDN_GATEWAY_URL="http://127.0.0.1:4310"
export MDN_CRM_SYNC_TOKEN="<crm-sync-token>" # 或回退 MDN_OPERATOR_TOKEN

node mdn-foundry/sync/sync-crm-state.mjs \
  --apply \
  --state /Users/proerror/Documents/operation-forge-ontology/data/state.ttl \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

- **水位与流偏移持久化（`--checkpoint`）**：采用 `mdn-crm-sync-checkpoint-v3` 格式，持久化 `streamName`（默认 `crm-state`，可通过 `--stream` 指定）、`streamOffsets: { CrmOrganizationSource: N, CrmPersonSource: M }`、`streamObservedAt`、`streamTransactionIds`、`stateSha256` 与 `entityDigests`。
  - 当 `state.ttl` 内容未变更时，后续 `--apply` 直接命中水位返回 `status: "up_to_date"`、`skippedByCheckpoint: true`、`executedWrites: 0`。
  - **缺失水位保护**：Foundry `v0.3.0` 未提供无事务 ID 的流偏移列举服务；若在已占用流上缺失 `--checkpoint` 导致 `offset=1` 返回 `409 Conflict`，同步器**绝不盲猜偏移量**，而是直接中止并输出可执行修复提示（恢复水位文件或指定新 `--stream`）。
- **强制幂等复核（`--force`）**：即使 `stateSha256` 未变，仍连接 Gateway 查询现存对象及链接完成全量幂等核对（0 重复、0 报错）：

```bash
node mdn-foundry/sync/sync-crm-state.mjs \
  --apply \
  --force \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

## 3. 端到端隔离验证

使用临时回环 Docker PostgreSQL 17（口令 `synthetic-only`）+ `MDN-Man-Do-Nothing-Foundry/dist/engine`（`v0.3.0`，进程内运行真实 `Indexing.run()` 队列工作循环）+ 真实 `initial-ledger-seed.json`（`0.3.0`）与真实只读 `state.ttl` 实跑全链路回归：

```bash
node mdn-foundry/sync/verify-crm-sync.mjs
```

验证覆盖：
1. 真实 `state.ttl` 解析 0 报错、全量输出与入库对象 0 PII 泄漏、0 Kitchen Sink 污染、0 中文 `customerStatus`、0 `amountUsd`；
2. 预先配置 `edit_policy: user_wins` 与 `ingest_source` 授权，使用 `MDN_CRM_SYNC_TOKEN` 首次 `--apply`：通过 `submit_index` (`CrmPersonSource`, `offset=1`) + `LinkCrmRelationships` 仅补齐 44 位 CRM 商务联系人及其 M:N 组织链接，0 重复组织/商机、0 误更新，并在 checkpoint 中持久化 `streamOffsets`；
3. 二次 `--apply` 命中 checkpoint 跳过（0 写动作）；
4. `--force --apply` 幂等复核（0 重复、0 写入、0 报错）；
5. **增量变更、`user_wins` 人工字段保护与非法跃迁拦截回归**：
   - 重新入库已确认组织（NOVA 新增 `industry` 与 `alias`）→ 验证 `submit_index` (`CrmOrganizationSource`) 生效且引擎 **`user_wins` 完好保留合同核实 `legalName` 与 `confirmationState='confirmed'`**；
   - 重新入库合作方（麦当劳中国 `洽谈中 → 合作中`、`cooperationMode`）→ 验证结构化 `partnerStatus='active'`，零 Kitchen Sink；
   - 重新入库联系人（新增职位、邮箱与第二个 M:N 合作方组织链接）→ 验证 `submit_index` (`CrmPersonSource`) + `LinkCrmRelationships` 生效且脱敏 0 泄漏；
   - 更新同阶段活跃商机（Lucy 更新 `amount`、`winRate`、`nextAction`）→ 验证 **`UpdateOpportunityDetails`** 同阶段更新成功且 `recordedAt` 不变；
   - 合法推进活跃商机阶段（Walter `SS_Lead → SS_Qualified`）→ 验证 **`AdvanceOpportunityStage`** 与 `OpportunityStageLog` Machinery 完整记录；
   - **非法 CRM 阶段跃迁保护（Item 6）**：同时验证活跃商机跨 2+ 步回退（Manner `negotiation → lead`）与终态篡改（NOVA Phase 1 `won → negotiation`）均**不写入 Gateway**，并在报告 `illegalTransitions[]` 中以 `reason: "illegal_transition"` 留痕；
   - 新增含高敏 PII 的合成客户、联系人与商机 → 验证 `submit_index` + `LinkCrmRelationships` + `RecordOpportunity`（绑定 `ownerPerson: person-sonic`）及 0 脱敏泄漏；
   - 缺失 checkpoint 在已占用流上执行 `--apply` → 明确报错拒绝且不盲猜偏移量；
   - 增量后再次 `--force --apply` → 0 写动作完全收敛；
6. Single Writer 守卫：验证 NOVA 已结案 `Project`/`Commitment`/`AcceptanceReview` 与 EIGOS `Project` 原封不动。

## 4. macOS `launchd` 定时同步配置示例

如需每隔 15 分钟自动增量同步（依赖本地已运行的 `MDNCompany 0.3.0` Gateway 与 Indexer），可将以下配置保存至 `~/Library/LaunchAgents/com.mandonothing.mdn-crm-sync.plist`（按实际路径与凭据调整，**切勿将真实 token 提交进 Git**）：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.mandonothing.mdn-crm-sync</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/proerror/Documents/Forge/mdn-foundry/sync/sync-crm-state.mjs</string>
    <string>--apply</string>
    <string>--state</string>
    <string>/Users/proerror/Documents/operation-forge-ontology/data/state.ttl</string>
    <string>--checkpoint</string>
    <string>/Users/proerror/.local/state/mdn-foundry/crm-sync-checkpoint.json</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>MDN_GATEWAY_URL</key>
    <string>http://127.0.0.1:4310</string>
    <key>MDN_CRM_SYNC_TOKEN</key>
    <string>REPLACE_WITH_LOCAL_CRM_SYNC_TOKEN</string>
  </dict>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/Users/proerror/.local/state/mdn-foundry/crm-sync.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/proerror/.local/state/mdn-foundry/crm-sync.err.log</string>
</dict>
</plist>
```

加载与查看状态：

```bash
mkdir -p ~/.local/state/mdn-foundry
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mandonothing.mdn-crm-sync.plist
launchctl kickstart -k gui/$(id -u)/com.mandonothing.mdn-crm-sync
```

## 将 Routine 的商机处理交给 Automate

安装包含 `SubmitCrmSalesSignal` 的公司定义、实现和 PA 权限矩阵后，运行 `node mdn-foundry/capabilities/provision-advanced-capabilities.mjs --sales-signals-only` 发布 `ProcessCrmSalesSignal` 和 `PendingCrmSalesSignal`。已运行的 Indexer 负责评估规则与执行工作流。采集仍使用原有本地定时任务、账户和各渠道增量游标。

在 CRM Routine 的归户和商务判定步骤之后调用：

```sh
node mdn-foundry/sync/submit-sales-signal.mjs < qualified-signal.json
```

一次提交对应一个来源消息和一个项目。Routine 使用如下输入契约：

- `sourceSystem` 使用 `wechat`、`feishu_im`、`feishu_mail` 或 `gmail`。`sourceId` 为账号范围内可回查的稳定消息引用，多账号场景加入账号标识。
- `organization` 与 `ownerPerson` 使用已核实的 Foundry 对象引用。`name` 填脱敏项目标题，`projectKey` 在同一公司、同一项目跨渠道复用。`occurredAt` 使用消息的原始时间。
- 既有商机回复必须传已匹配的 `opportunity` 引用。需要更新下一步时传 `nextAction` 与查询时的 `expectedRevision`。若人工已修订或商机已关闭，保留沟通证据，`salesFollowUpApplied=false`。
- 新销售机会由原 Routine 确认我方是卖方且客户提出明确需求后提交。先核对同一客户和项目的已有商机；候选归属有歧义或公司尚未建档时走现有待确认流程。供应商公告、私人消息、普通群聊和交付故障继续走各自原有路径。
- 切换时，在原 Routine 的商机写入分支用此调用代替原商机写入。原有采集及无关任务按原频率运行。收到 `submitted` 后，用返回的 `evidenceId` 回读 Evidence 的 `leadProcessing=applied` 及 `opportunity` 链接确认业务效果。超时使用原消息、项目键和相同输入核对/重试。

合成输入示例：

```json
{
  "sourceSystem": "gmail",
  "sourceId": "sales-account:example-message",
  "occurredAt": "2026-11-29T08:00:00Z",
  "name": "试点项目询价",
  "projectKey": "pilot-Q4",
  "organization": {"type": "Organization", "id": "org-example"},
  "ownerPerson": {"type": "Person", "id": "person-example"}
}
```

### 商机归户查询与回执核验（`sales-lookup.mjs`）

`mdn-foundry/sync/sales-lookup.mjs` 使用最小权限只读角色 `pa_sales_readonly` 辅助 Routine 完成归户定位、已有商机核对与 Automate 回执轮询。支持环境变量覆盖：

- `MDN_GATEWAY_URL`（默认 `http://127.0.0.1:4780`，强制校验本机 `http://127.0.0.1` 回环地址）；
- `MDN_SALES_READONLY_TOKEN`（未设置时优先从 `${MDN_COMPANY_HOME:-~/.mdn-company}/tokens.json` 读取 `tokens['sales-readonly'].token`，并支持从 `~/.mdn-company/runtime/sync/` 运行时回退读取相对路径 `../../tokens.json`）；
- `MDN_RECEIPT_ATTEMPTS`（默认 `15`）与 `MDN_RECEIPT_POLL_MS`（默认 `4000`）控制回执轮询次数与间隔。

支持四种查询模式：

```sh
# 1. 按名称/别名/来源标识/备注不区分大小写检索组织，并一并拉取关联商机（含 salesFollowUpOwned）
#    当外部飞书记录 ID 与账本本地 Canonical ID（org-acc_local-*）不一致时，优先使用此命令或名称回退定位
node mdn-foundry/sync/sales-lookup.mjs find 美设

# 2. 按组织 ID 精确查询；若精确 ID 未命中（如 org-acc_rec... 对应本地 org-acc_local-*），
#    自动扫描全部 Organization 并按 id / sourceId / name / legalName / aliases[] / notes 不区分大小写回退匹配
node mdn-foundry/sync/sales-lookup.mjs organization org-acc_recvk7RE13eb36
node mdn-foundry/sync/sales-lookup.mjs organization 美设国际物流

# 3. 按规范 Organization.id 查询该组织关联商机（返回含 salesFollowUpOwned 标记）
node mdn-foundry/sync/sales-lookup.mjs opportunities org-acc_local-310847655db74e5526c8

# 4. 轮询商务信号 Evidence 回执（仅接受 ev-sales-<64位hex>）
#    已应用退出码 0：{ state: "applied", evidenceId, opportunityId, stage, nextActionUpdated }
#    超时未应用退出码 2：{ state: "pending", evidenceId }
node mdn-foundry/sync/sales-lookup.mjs receipt ev-sales-<64-hex>
```

### 常驻运行时自动安装

执行 `node mdn-foundry/deploy/setup-local-resident.mjs`（或 `--skip-seed` 刷新运行时）时，会自动将以下同步与采集脚本安装到 `~/.mdn-company/runtime/sync/` 并生成常驻运行包装脚本，全部通过临时 worktree 路径校验（回执 `paths` 返回 `runtimeSyncPath`、`runtimeSubmitSalesSignalPath`、`runtimeSalesLookupPath`、`runtimeCommIntakePath`、`runtimeCommIntakeRunnerPath` 以及 `plists.commIntake`）：

- `~/.mdn-company/runtime/sync/sync-crm-state.mjs`
- `~/.mdn-company/runtime/sync/submit-sales-signal.mjs`（`0700`）
- `~/.mdn-company/runtime/sync/sales-lookup.mjs`（`0700`）
- `~/.mdn-company/runtime/sync/collect-comm-intake.mjs`（`0700`）
- `~/.mdn-company/runtime/run-comm-intake.sh`（`0700`）

## Phase 2：4 渠道确定性沟通线索采集与 Ontology 原生 Automate 分诊（`collect-comm-intake.mjs`）

`mdn-foundry/sync/collect-comm-intake.mjs` 实现了无 Prompt、零外部依赖的 **4 渠道沟通采集 → 4 层确定性过滤与实时图谱匹配 → 严格脱敏入库 → MDNCompany Automate 自动分诊** 闭环，直接调用 `IngestCommunicationIntake` Action 将脱敏沟通线索单写入 `MDNCompany 0.3.0`，交由引擎 Automate 工作流（`TriageCommunicationIntakeWorkflow` → 噪音自动归档 `archived_noise` / 合格商机信号二跳串联 `ProcessCrmSalesSignal` / 歧义或交付故障自动升级待决 `Decision`）处理。

### 采集渠道与隔离策略

- **`wechat`**：调用 `wx sessions --json -n 200` 与 `wx history "<user>" --json -n 100`，自动跳过系统号/公众号/折叠号/品牌号；单会话读取失败记录到 `channelWarnings` 而不中断整路，仅列表级失败标记渠道错误。
- **`feishu_im`**：调用 `lark-cli im +messages-search --start <iso> --end <iso> --as user --format json --page-size 50 --no-reactions`（自动按 `page_token` 翻页并禁用 CLI 更新提示），排除 Hermes DM 与机器人发送者，按 `chat_id` 聚合会话并从非本人发言者解析对方姓名。
- **`feishu_mail`**：调用 `lark-cli mail +triage --as user --format json --max 100 --folder INBOX|SENT` 与分批 `lark-cli mail +messages --as user --html=false`，自动剥离引用正文并标记批量/自动回复邮件。
- **`gmail`**：通过 `python3 ~/.hermes/skills/productivity/google-workspace/scripts/gws_bridge.py` 执行 `messages list` + `get`（`after:<epoch> before:<epoch> -in:spam -in:trash -in:drafts`），解码 `text/plain` / `text/html` 正文、剥离引用与 `auto-submitted`/批量订阅头。
- **渠道错误隔离与原子水位**：4 个渠道在独立 `try/catch` 中运行；任一渠道采集或写入失败不会阻断其余健康渠道，且失败渠道的 checkpoint 水位绝不推进（报告在 `channelErrors` 留痕）。

### 4 层过滤、图谱匹配与 PII 零泄漏保证

1. **Layer 1 确定性预过滤**：优先应用人工裁决表（`--overrides`，默认 `~/.hermes/state/crm-triage-overrides.json`）、已归档历史联系人快照（`--known-contacts`，默认 `~/.hermes/state/crm-known-contacts.json`）及硬规则（内部同事 `Qi`/`Qy`/`Sheng`、已排除法务/生活服务联系人、Cursor/支付宝/阿里云等 `no-reply`/验证码/账单/订阅邮件）。默认跳过已知噪音并计入 `skippedPreFilter`，传入 `--include-noise` 时全部摄入供 Automate 审计归档；新判定的非商务信号（如外部供应商限流/维护公告）默认直接摄入由 Automate 归档为 `archived_noise`。
2. **Layer 2 实时 Foundry 图谱匹配**：使用最小权限 `crm-sync` 令牌查询本机回环 Gateway 的 `Organization`、`Person`、`Opportunity` 及 `Organization.people` / `Opportunity.organization` 链接，统一支持 `org-acc_<record_id>` 与 `org-acc_local-*`（如 `美设国际物流`），自动过滤终态 `won`/`lost` 商机并在多候选平局时标记为 `ambiguous` 交由人工会诊。
3. **Layer 3 结构化分类**：内置零外网依赖的确定性规则分类器（`--classifier rules` 或默认回退），精准区分供应商公告（`service`）、已签约客户生产故障（`delivery_issue`）、卖方询价/报价/SOW/试点/方案推进（`existing_client`/`lead`, `sellerSide=true, actionableSales=true`）与未知歧义线索；在非 `--fixture` 模式且配置 `TYPESAFE_API_KEY`/`JEV_API_KEY` 时支持 `--classifier auto|jev` 调用 Jev 结构化接口并带严格数值校验与自动降级。
4. **Layer 4 严格脱敏与契约不变量**：对 `name`、`peerLabel`、`topicSummary`、`proposedNextAction`、`triageReason` 剥离手机号、邮箱、`wxid_*`、`oc_*`、`ou_*`、`@chatroom`、含敏感参数的 URL 与引用原文，生成符合 Ontology `key` 规范的 `projectKey` 与 `peerFingerprint`（`peer-<16hex>`），强制校验 `targetOpportunityRevision` 仅当 `matchedOpportunity` 与 `proposedNextAction` 同时存在时传入，并在**每条 Action 输入与最终报告/checkpoint 落盘前**执行 `assertNoSensitiveLeakage`。

### 常用 CLI 参数

```bash
# 只读预览（默认 --dry-run，零写入）
node mdn-foundry/sync/collect-comm-intake.mjs --dry-run --window-hours 48 --classifier rules

# 使用离线 4 渠道 fixture 演练（零外部 CLI 与网络调用）
node mdn-foundry/sync/collect-comm-intake.mjs --dry-run --fixture /path/to/fixture.json --classifier rules

# 执行真实写入并更新按渠道隔离的原子水位
node mdn-foundry/sync/collect-comm-intake.mjs \
  --apply \
  --gateway http://127.0.0.1:4780 \
  --checkpoint ~/.mdn-company/state/comm-intake-checkpoint.json

# 端到端离线 + 实时 Foundry Automate 回归验证
node mdn-foundry/sync/verify-comm-intake.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine
```

支持完整参数：`--dry-run`（默认）、`--apply`、`--gateway <url>`（强制 `http://127.0.0.1` 回环，默认读取 `MDN_GATEWAY_URL`）、`--token <token>`（默认 `MDN_CRM_SYNC_TOKEN` → `~/.mdn-company/tokens.json`）、`--checkpoint <path>`、`--window-hours <N>`（默认 `48`）、`--channels <csv>`（默认 `wechat,feishu_im,feishu_mail,gmail`）、`--classifier <auto|jev|rules>`、`--fixture <path.json>`、`--overrides <path>`、`--known-contacts <path>`、`--include-noise`。

### macOS 原生 LaunchAgent 定时调度

执行 `setup-local-resident.mjs`（不带 `--skip-launchd` / `--no-launchd`）会自动安装并加载：

- **LaunchAgent**：`~/Library/LaunchAgents/com.mandonothing.mdn-company.comm-intake.plist`（`KeepAlive: false`，`RunAtLoad: false`）
- **调度周期（`StartCalendarInterval`）**：
  - 工作日（周一至周五 `Weekday 1..5`）：`09:00`、`12:00`、`15:00`、`18:00`
  - 周末（周六、周日 `Weekday 0, 6`）：`00:00`、`08:00`、`16:00`
- **执行入口与日志**：`~/.mdn-company/runtime/run-comm-intake.sh`（自动扩展 `nvm`/`homebrew`/`hermes` 的 `PATH`）→ 日志写入 `~/.mdn-company/logs/comm-intake.log`，水位写入 `~/.mdn-company/state/comm-intake-checkpoint.json`。
- **控制脚本快捷运维**：
  ```bash
  ~/.mdn-company/runtime/mdn-company-ctl.sh comm-intake status   # 查看 LaunchAgent 状态、水位摘要与最新日志
  ~/.mdn-company/runtime/mdn-company-ctl.sh comm-intake dry-run  # 手动只读预演
  ~/.mdn-company/runtime/mdn-company-ctl.sh comm-intake run      # 立即手动触发一次 --apply 采集
  ```
