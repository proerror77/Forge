# Stage 1 CRM 增量同步器（`operation-forge-ontology` → `MDNCompany 0.2.0`）

本目录实现 [CRM-INTEGRATION-ADR.md](../docs/CRM-INTEGRATION-ADR.md) 与 [CRM-MAPPING-SPEC.md](../docs/CRM-MAPPING-SPEC.md) 定义的 **Stage 1 单向增量同步器**：从本地只读快照 `operation-forge-ontology/data/state.ttl` 解析 CRM 实体，脱敏并幂等同步至 `MDNCompany 0.2.0` Foundry Gateway。

## 1. 同步范围与硬边界

| CRM 实体 | 同步行为 | 目标对象 / Action | 关键约束 |
| --- | --- | --- | --- |
| `of:Account` + `of:Partner` | 增量创建（已存在则跳过） | `Organization` (`RegisterOrganization`) | 按已批准 ID 映射表归并双身份实体（安势信息 `org-acc_recvsTjDsJu0fh`、滴滴出行 `org-acc_reczz28aaOaKk7pq`、去哪儿 `org-acc_reczz28dLjVVX9ft`），**严禁按中文名模糊合并**，不覆写种子中已确认的 `legalName` |
| `of:Contact` | 增量创建（已存在则跳过） | `Person` (`RegisterPerson`) + `PersonOrganization` | 遵循 §2.3 过滤未关联商务组织且明确标注“非客户/同行/朋友/私域往来”的个人联系人；`channelRef` 仅存 `crm:<sourceId>:channels=<types>`，**严禁落盘手机号、`wxid_*`、`ou_*`、`oc_*`、`@chatroom`、明文邮箱或聊天原文** |
| `of:Opportunity` | 增量创建 / 阶段推进 | `Opportunity` (`RecordOpportunity` / `AdvanceOpportunityStage`) | 合并未带类型的 `of:opp_<feishuRecordId>` 属性碎片；已存在且处于非终态（非 `won`/`lost`）的商机仅在 `stage` 变化时携带 `expectedRevision` 调用 `AdvanceOpportunityStage` |
| `of:Delivery` | **仅只读审计输出（绝不写入）** | `deliveryCandidates[]` | 严守 Stage 1 Single Writer：绝不创建或改写 `Project` / `Commitment` / `DeliverableVersion` / `AcceptanceReview`；历史 `SS_Lost` / `PS_Cancelled` 交付标注 `excluded_historical_lost_or_cancelled` |
| `of:Activity` | **仅只读计数摘要（绝不写入原文）** | `activitySummary` | 统计活动总数、类型分布与起止时间，严禁复制微信/飞书聊天原文 |

## 2. 常用命令

脚本为纯 Node.js 22 零外部依赖 ESM，默认模式为 `--dry-run`（绝不写入 Gateway）。

### 2.1 只读解析与同步计划预览（`--dry-run`）

```bash
# 离线解析 state.ttl，输出完整映射统计、脱敏状态、deliveryCandidates 与活动摘要
node mdn-foundry/sync/sync-crm-state.mjs --dry-run

# 连接运行中的 Gateway 对比现有对象（零写入）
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

- **水位文件（`--checkpoint`）**：记录 `stateSha256`、`sourceVersion`（`ttl:<sha256前12位>`）、`syncedAt` 与每实体 `entityDigests`。当 `state.ttl` 内容未变更时，后续 `--apply` 直接返回 `status: "up_to_date"`、`skippedByCheckpoint: true`、`executedWrites: 0`。
- **强制幂等复核（`--force`）**：即使 `stateSha256` 未变，仍连接 Gateway 查询现存对象并完成全量幂等核对（0 重复、0 报错）：

```bash
node mdn-foundry/sync/sync-crm-state.mjs \
  --apply \
  --force \
  --checkpoint ~/.local/state/mdn-foundry/crm-sync-checkpoint.json
```

## 3. 端到端隔离验证

使用临时回环 Docker PostgreSQL 17 + `MDN-Man-Do-Nothing-Foundry/dist/engine` + 真实 `initial-ledger-seed.json` 与真实 `state.ttl` 实跑全链路回归：

```bash
node mdn-foundry/sync/verify-crm-sync.mjs
```

验证覆盖：
1. 真实 `state.ttl` 解析 0 报错、全量输出与入库对象 0 脱敏泄漏；
2. 基于 `initial-ledger-seed.json` 种子运行首次 `--apply`：补齐 CRM `Person`（含双身份归并组织关联）且不重复创建已有 `Organization`/`Opportunity`；
3. 二次 `--apply` 命中 checkpoint 跳过（0 写动作）；
4. `--force --apply` 幂等复核（0 重复、0 报错）；
5. 临时副本增量变更测试：验证 `AdvanceOpportunityStage`、新增组织/联系人及高敏 PII 字段拦截脱敏；
6. Single Writer 守卫：验证 NOVA 已结案 `Project`/`Commitment`/`AcceptanceReview` 与 EIGOS `Project` 原封不动。

## 4. macOS `launchd` 定时同步配置示例

如需每隔 15 分钟自动增量同步（依赖本地已运行的 MDNCompany Gateway），可将以下配置保存至 `~/Library/LaunchAgents/com.mandonothing.mdn-crm-sync.plist`（按实际路径与凭据调整，**切勿将真实 token 提交进 Git**）：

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
