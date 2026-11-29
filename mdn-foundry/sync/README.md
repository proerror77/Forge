# Stage 1 CRM 增量同步器（`operation-forge-ontology` → `MDNCompany 0.3.0`）

本目录实现 [CRM-INTEGRATION-ADR.md](../docs/CRM-INTEGRATION-ADR.md) 与 [CRM-MAPPING-SPEC.md](../docs/CRM-MAPPING-SPEC.md) 定义的 **Stage 1 单向增量同步器**：从本地只读快照 `operation-forge-ontology/data/state.ttl` 解析 CRM 实体，脱敏并幂等增量同步至 `MDNCompany 0.3.0` Foundry Gateway。

## 1. 同步范围、`0.3.0` 管道分离与硬边界

所有跨源实体严格采用统一的连字符前缀 Canonical ID（`org-acc_...` / `org-par_...` / `person-con_...` / `opp-opp_...`），使用 `MDNCompany 0.3.0` 专用管道同步 Action，**严格保护人工核实字段与 Foundry 独占对象**：

| CRM 实体 | 同步行为 | 目标对象 / Action | 关键约束与人工字段保护 |
| --- | --- | --- | --- |
| `of:Account` + `of:Partner` | 增量创建与字段级增量更新 | `Organization` (`SyncOrganizationFromSource`) | 按已批准 ID 映射表归并 3 组双身份（安势信息 `org-acc_recvsTjDsJu0fh`、滴滴出行 `org-acc_reczz28aaOaKk7pq`、去哪儿 `org-acc_reczz28dLjVVX9ft`），**严禁按中文名模糊合并**；结构化字段直映 `industry` / `sourceChannel` / `customerType` / `cooperationMode` / `customerStatus` / `partnerStatus`（`discussing \| onboarding \| active \| paused \| terminated`），**零 Kitchen Sink 拼接进 `notes`，严禁将中文合作状态写入 `customerStatus`**；**绝不覆写人工确认 `legalName`、`confirmationState='confirmed'` 或不可变 `recordedAt`**，已归并/作废对象（`superseded`/`revoked`）自动跳过 |
| `of:Contact` | 增量创建与属性/组织链接增量更新 | `Person` (`SyncPersonFromSource`) + M:N `PersonOrganization` | 遵循 §3.3 过滤未关联商务组织且明确标注“非客户/同行/朋友/私域往来”的个人联系人；支持 M:N `organizations` 增量补齐；`channelRef` 仅存 `crm:<sourceId>:channels=<types>`，**严禁落盘手机号、`wxid_*`、`ou_*`、`oc_*`、`@chatroom`、明文邮箱或聊天原文**；不降级已确认 `confirmationState` |
| `of:Opportunity` | 增量创建 / 同阶段增量更新 / 阶段推进 | `Opportunity` (`SyncOpportunityFromSource` / `AdvanceOpportunityStage`) + `OpportunityStageLog` | 合并未带类型的 `of:opp_<feishuRecordId>` 属性碎片；金额统一使用 `amount` + ISO 4217 `currency` 枚举（彻底消除 `amountUsd` 误命名）；**同阶段明细变化（`nextAction`、`nextActionDue`、`amount`、`currency`、`pricingStatus`、`winRate` 等）通过 `SyncOpportunityFromSource` 增量同步**；非终态阶段变化通过 `AdvanceOpportunityStage` 走 `OpportunityStageLog` 状态机；终态 `won` / `lost` 严格锁定绝不篡改 |
| `of:Delivery` | **仅只读审计输出（绝不写入）** | `deliveryCandidates[]` | 严守 Stage 1 Single Writer：绝不创建或改写 `Project` / `Commitment` / `DeliverableVersion` / `AcceptanceReview`；历史 `SS_Lost` / `PS_Cancelled` 交付标注 `excluded_historical_lost_or_cancelled` |
| `of:Activity` | **仅只读计数摘要（绝不写入原文）** | `activitySummary` | 统计活动总数、类型分布与起止时间，严禁复制微信/飞书聊天原文 |

## 2. 常用命令

脚本为纯 Node.js 22 零外部依赖 ESM，默认模式为 `--dry-run`（绝不写入 Gateway）。

### 2.1 只读解析与同步计划预览（`--dry-run`）

```bash
# 离线解析 state.ttl，输出完整映射统计、脱敏状态、deliveryCandidates 与活动摘要
node mdn-foundry/sync/sync-crm-state.mjs --dry-run

# 连接运行中的 Gateway 对比现有对象与关联链接（零写入，展示 createsByType / updatesByType / stageAdvances）
node mdn-foundry/sync/sync-crm-state.mjs \
  --dry-run \
  --state /Users/proerror/Documents/operation-forge-ontology/data/state.ttl \
  --gateway http://127.0.0.1:4310 \
  --token "$MDN_OPERATOR_TOKEN" \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

### 2.2 执行真实增量同步（`--apply` + `--checkpoint`）

```bash
export MDN_GATEWAY_URL="http://127.0.0.1:4310"
export MDN_OPERATOR_TOKEN="<operator-token>"

node mdn-foundry/sync/sync-crm-state.mjs \
  --apply \
  --state /Users/proerror/Documents/operation-forge-ontology/data/state.ttl \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

- **水位文件（`--checkpoint`）**：采用 `mdn-crm-sync-checkpoint-v2` 格式，记录 `ontologyVersion: "0.3.0"`、`stateSha256`、`sourceVersion`（`ttl:<sha256前12位>`）、`syncedAt` 与每实体 `entityDigests`。当 `state.ttl` 内容未变更时，后续 `--apply` 直接返回 `status: "up_to_date"`、`skippedByCheckpoint: true`、`executedWrites: 0`。
- **强制幂等复核（`--force`）**：即使 `stateSha256` 未变，仍连接 Gateway 查询现存对象及 M:N 组织/商机链接完成全量幂等核对（0 重复、0 报错）：

```bash
node mdn-foundry/sync/sync-crm-state.mjs \
  --apply \
  --force \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

## 3. 端到端隔离验证

使用临时回环 Docker PostgreSQL 17（口令 `synthetic-only`）+ `MDN-Man-Do-Nothing-Foundry/dist/engine`（`v0.3.0`）+ 真实 `initial-ledger-seed.json`（`0.3.0`）与真实只读 `state.ttl` 实跑全链路回归：

```bash
node mdn-foundry/sync/verify-crm-sync.mjs
```

验证覆盖：
1. 真实 `state.ttl` 解析 0 报错、全量输出与入库对象 0 PII 泄漏、0 Kitchen Sink 污染、0 中文 `customerStatus`、0 `amountUsd`；
2. 基于 `initial-ledger-seed.json`（`0.3.0`，含 `person-sonic` 与结构化字段）首次 `--apply`：仅补齐 44 位 CRM 商务联系人（`SyncPersonFromSource` + M:N `PersonOrganization`），0 重复组织/商机、0 误更新；
3. 二次 `--apply` 命中 checkpoint 跳过（0 写动作）；
4. `--force --apply` 幂等复核（0 重复、0 写入、0 报错）；
5. **增量变更与人工字段保护回归**：
   - 更新已有已确认组织（NOVA 新增 `industry` 与 `alias`）→ 验证 `SyncOrganizationFromSource` 增量生效且**合同核实 `legalName`、`confirmationState='confirmed'` 与不可变 `recordedAt` 完好无损**；
   - 更新已有合作方（麦当劳中国 `洽谈中 → 合作中`、`cooperationMode`）→ 验证映射为结构化 `partnerStatus='active'`，零 Kitchen Sink；
   - 更新已有联系人（新增职位、邮箱与第二个 M:N 合作方组织链接）→ 验证 `SyncPersonFromSource` 增量同步、脱敏 `channelRef` 与 M:N 双组织链接生效；
   - 更新已有同阶段活跃商机（Lucy 更新 `amount`、`winRate`、`nextAction`）→ 验证 `SyncOpportunityFromSource` 同阶段增量更新成功且 `recordedAt` 不变；
   - 推进活跃商机阶段（Walter `SS_Lead → SS_Qualified`）→ 验证 `AdvanceOpportunityStage` 与 `OpportunityStageLog` Machinery 完整记录；
   - 尝试篡改终态商机（NOVA Phase 1 `won → negotiation`）→ 验证终态锁定保护；
   - 新增含高敏 PII 的合成客户与联系人 → 验证结构化字段落库与 0 脱敏泄漏；
   - 增量后再次 `--force --apply` → 0 写动作完全收敛；
6. Single Writer 守卫：验证 NOVA 已结案 `Project`/`Commitment`/`AcceptanceReview` 与 EIGOS `Project` 原封不动。

## 4. macOS `launchd` 定时同步配置示例

如需每隔 15 分钟自动增量同步（依赖本地已运行的 `MDNCompany 0.3.0` Gateway），可将以下配置保存至 `~/Library/LaunchAgents/com.mandonothing.mdn-crm-sync.plist`（按实际路径与凭据调整，**切勿将真实 token 提交进 Git**）：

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
    <key>MDN_OPERATOR_TOKEN</key>
    <string>REPLACE_WITH_LOCAL_OPERATOR_TOKEN</string>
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
