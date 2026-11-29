# MDNCompany 0.3.0 本机常驻运维、动态安全与 PA 接入指南

本文档说明 **`MDNCompany 0.3.0`**（运行于只读引用的 MDN Foundry `v0.3.0` 引擎）在本机的持久化常驻部署架构、原生行/字段级安全初始化、日常运维命令、Workbench 访问方式，以及最小权限 PA 与 HITL Scenario Reviewer 的本地 MCP / OSDK 接入配置。

> **安全红线**：本文档与 Git 仓库**不含任何真实数据库密码或 Bearer Token**。所有运行时凭据与本地客户端配置均保存在 Git 之外的 `~/.mdn-company/`（目录权限 `700`，敏感文件权限 `600`）。

---

## 1. 运行时拓扑总览

| 组件 | 标识 / 地址 | 持久化与启动策略 | 说明 |
| --- | --- | --- | --- |
| **PostgreSQL 17** | 容器 `mdn-company-pg17`<br>回环 `127.0.0.1:5439 -> 5432` | Docker 命名卷 `mdn_company_pg17_data`<br>`--restart unless-stopped` | 避让 `of-pg`（`5433`）；仅绑定回环 `127.0.0.1`，持久化 `eigos.object_policies`、`eigos.property_security`、`eigos.security_memberships` 与 `eigos.resource_grants` |
| **Foundry 引擎** | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` | 只读引用 | `v0.3.0` 编译产物，部署过程不修改引擎目录 |
| **Gateway 常驻服务** | `http://127.0.0.1:4780`<br>`com.mandonothing.mdn-company.gateway` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 提供 `/health`、`/workbench/`、`/ontology/*`、`/mcp`、`/a2a` 与 **Fail-Closed Layer 3 策略/行/字段安全门禁** |
| **Worker 常驻服务** | `com.mandonothing.mdn-company.worker` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 消费异步与定时任务队列（监听 PG `eigos_tasks`） |
| **Indexer 常驻服务** | `com.mandonothing.mdn-company.indexer` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 维护对象索引游标、自动化规则、效果投递与 4 个 Machinery 流程检查 |

> **零临时 worktree 依赖**：`setup-local-resident.mjs` 会将 `MDNCompany 0.3.0` 安装包（`installation.json`、`ontology.json`、`implementation.mjs`）和运行时组件（`resident-host.mjs`、`mcp-permissions-matrix.json`、`scoped-osdk.mjs`、`mdn-company-ctl.sh`）完整复制到 `~/.mdn-company/` 下。任何临时开发 worktree 被清理后，本机常驻服务依然正常运行。

---

## 2. 本机目录与权限结构（`~/.mdn-company/`）

```text
~/.mdn-company/                     (chmod 700)
├── env                             (chmod 600) 数据库连接串、端口、owner/reviewer、清单与引擎路径
├── tokens.json                     (chmod 600) 9 个本地角色 Bearer Token（sonic + sonic-reviewer）
├── installation/                   (chmod 700) 自包含 MDNCompany 0.3.0 发布包
│   ├── installation.json
│   ├── ontology.json
│   └── implementation.mjs
├── runtime/                        (chmod 700) 自包含常驻宿主、策略矩阵与 Scoped OSDK
│   ├── resident-host.mjs
│   ├── mcp-permissions-matrix.json
│   ├── scoped-osdk.mjs
│   └── mdn-company-ctl.sh          (chmod 755)
├── mcp-clients/                    (chmod 700) 各 PA / Reviewer 本地 MCP 接入配置文件
│   ├── operator.json               (chmod 600)
│   ├── operator-reviewer.json      (chmod 600) HITL Scenario Review 独立审阅者
│   ├── sales-readonly.json         (chmod 600) 销售/商机最小子集只读 PA
│   ├── delivery-readonly.json      (chmod 600) 交付执行最小子集只读 PA
│   ├── executive-readonly.json     (chmod 600) 经营看板脱敏只读 PA
│   ├── pa-curator.json             (chmod 600) 受控整理 + Scenario 提案 PA
│   ├── dots-readonly.json          (chmod 600) 兼容别名（pa_readonly）
│   ├── grok-readonly.json          (chmod 600) 兼容别名（pa_readonly）
│   └── hermes-readonly.json        (chmod 600) 兼容别名（pa_readonly）
├── state/                          (chmod 700) 安装回执与增量同步 checkpoint
│   └── setup-receipt.json          (chmod 600)
└── logs/                           (chmod 700) launchd 标准输出与错误日志
    ├── gateway.out.log / gateway.err.log
    ├── worker.out.log  / worker.err.log
    └── indexer.out.log / indexer.err.log
```

`launchd` 配置文件路径（均为 `chmod 600`，且不内嵌任何明文密钥）：
- `~/Library/LaunchAgents/com.mandonothing.mdn-company.gateway.plist`
- `~/Library/LaunchAgents/com.mandonothing.mdn-company.worker.plist`
- `~/Library/LaunchAgents/com.mandonothing.mdn-company.indexer.plist`

---

## 3. 首次安装、升级与幂等重跑

```bash
node mdn-foundry/deploy/setup-local-resident.mjs
```

脚本具备完整幂等性，可安全重跑升级至 `MDNCompany 0.3.0`：
1. 若 `~/.mdn-company/env` 或 `~/.mdn-company/tokens.json` 已存在，**自动复用已有数据库口令与既有 Bearer Token**，并补充新增角色 Token（`operator-reviewer`、`sales-readonly`、`delivery-readonly`、`executive-readonly`）；
2. 若 `mdn-company-pg17` 已存在则直接复用/拉起，不会重建或清空 `mdn_company_pg17_data`；
3. 自动发布/复用 `MDNCompany 0.3.0` active release，并幂等配置：
   - PostgreSQL `eigos.property_security`（`CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`、`Person.channelRef`）；
   - PostgreSQL `eigos.object_policies`（`ProjectSummary.disclosureLevel` 与 `Project.dataScope`）；
   - PostgreSQL `eigos.security_memberships` 与 `eigos.resource_grants`（为 `sonic` 与独立审阅者 `sonic-reviewer` 分别授权）；
4. 初始台账种子 `mdn-foundry/data/initial-ledger-seed.json` 通过真实 Gateway HTTP 幂等导入，重跑不产生重复记录。

可选参数：
- `--engine <path>`：指定 Foundry `dist/engine` 路径
- `--home <path>`：覆盖默认的 `~/.mdn-company`
- `--seed <path>`：覆盖默认种子 JSON 路径
- `--skip-seed`：跳过种子导入（仅刷新运行时/重启服务）
- `--skip-launchd`：跳过 macOS `launchd` 注册（适用于仅初始化数据库/运行时）

---

## 4. 日常运维命令（`mdn-company-ctl.sh`）

```bash
# 查看 PG17 容器、launchd 进程状态及 /health + /workbench/
~/.mdn-company/runtime/mdn-company-ctl.sh status

# 仅检查 /health 与 /workbench/ 是否返回 200
~/.mdn-company/runtime/mdn-company-ctl.sh health

# 以 operator 身份调用 GetExecutiveOverview 输出最新经营首页摘要（含 executive_only）
~/.mdn-company/runtime/mdn-company-ctl.sh overview

# 以独立审阅者 operator-reviewer 身份查看待审批的 HITL Scenario 提案队列
~/.mdn-company/runtime/mdn-company-ctl.sh reviews

# 查看常驻服务日志（支持 gateway | worker | indexer | crm-sync | all）
~/.mdn-company/runtime/mdn-company-ctl.sh logs gateway 60
~/.mdn-company/runtime/mdn-company-ctl.sh logs all 30

# 启动 / 重启 / 停止常驻服务
~/.mdn-company/runtime/mdn-company-ctl.sh start
~/.mdn-company/runtime/mdn-company-ctl.sh restart
~/.mdn-company/runtime/mdn-company-ctl.sh stop            # 仅停 launchd 服务，保留 PG17
~/.mdn-company/runtime/mdn-company-ctl.sh stop --with-pg  # 同时停止 mdn-company-pg17
```

---

## 5. 访问 Foundry Workbench（可视化控制台）

1. 在本机浏览器打开：`http://127.0.0.1:4780/workbench/`
2. 在「本地开发连接 / 本地访问密钥」输入框中填入 `operator` 对应的 Bearer Token（从本机 `~/.mdn-company/tokens.json` 的 `tokens.operator.token` 读取，切勿粘贴到聊天或提交到 Git）。
3. 点击「连接」即可查看 `MDNCompany 0.3.0` 全部 20 类对象、5 个 Interface、49 条 Link、4 个 Machinery 流程状态日志（`CommitmentStateLog` / `DecisionStatusLog` / `OpportunityStageLog` / `CommercialMilestoneStatusLog`）与审计记录。

---

## 6. 本地 PA / Reviewer MCP 接入与权限硬边界

所有本地客户端连接同一个 MCP Streamable HTTP 端点：`http://127.0.0.1:4780/mcp`。**任何未在 `mcp-permissions-matrix.json` 注册的 `clientId` 均会被网关 Fail-Closed 直接拒绝（403）**。

| 身份别名 | `clientId` | `owner` | Profile | MCP 配置文件路径 | 核心权限与硬性 `403` 边界 |
| --- | --- | --- | --- | --- | --- |
| `sales-readonly` | `pa-sales-readonly` | `sonic` | `pa_sales_readonly` | `~/.mdn-company/mcp-clients/sales-readonly.json` | 仅 CRM/商机最小子集；隐藏 `executive_only` 与 `client_confidential`/`project_restricted`；脱敏 `Person.channelRef`；访问 `Commitment`/`CommercialMilestone` 与写操作 `403` |
| `delivery-readonly` | `pa-delivery-readonly` | `sonic` | `pa_delivery_readonly` | `~/.mdn-company/mcp-clients/delivery-readonly.json` | 仅交付/承诺/工作项/阻塞/决定最小子集；隐藏 `executive_only`；脱敏 `Person.channelRef`；访问 `Opportunity`/`CommercialMilestone` 与写操作 `403` |
| `executive-readonly` | `pa-executive-readonly` | `sonic` | `pa_executive_readonly` | `~/.mdn-company/mcp-clients/executive-readonly.json` | 跨线经营概览与 6 个看板只读函数；隐藏 `executive_only`（拒绝 `includeExecutiveOnly=true`）；脱敏商业款项字段与 `Person.channelRef`；写操作 `403` |
| `dots-readonly` / `grok-readonly` / `hermes-readonly` | `pa-*-readonly` | `sonic` | `pa_readonly` | `~/.mdn-company/mcp-clients/*-readonly.json` | 兼容通用只读入口；隐藏 `executive_only` 与 `client_confidential`；脱敏商业款项字段与 `Person.channelRef`；写操作与 Code Mode `403` |
| `pa-curator` | `pa-curator-internal` | `sonic` | `pa_curator` | `~/.mdn-company/mcp-clients/pa-curator.json` | 白名单 7 个内部整理 Action + Scenario 提案与 `SubmitScenarioReviewForMerge`；隐藏 `executive_only` 并脱敏款项与 `channelRef`；`RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` / `MergeScenarioProposal` / 自批 / `merge_branch` 一律 `403` |
| `operator-reviewer` | `sonic-operator-reviewer` | `sonic-reviewer` | `operator_reviewer` | `~/.mdn-company/mcp-clients/operator-reviewer.json` | 独立 HITL 审阅主体；查看待审 Scenario Diff 并执行 `ApproveAndMergeScenarioReview` / `RejectScenarioReview`；禁止直接写普通业务对象 |
| `operator` | `sonic-operator` | `sonic` | `operator` | `~/.mdn-company/mcp-clients/operator.json` | 完整经营读写、全部敏感字段与 `executive_only` 可见、独占治理权限与全量审计回读 |

---

## 7. 排障要点

- **端口冲突检查**：Gateway 固定 `127.0.0.1:4780`，PG17 固定 `127.0.0.1:5439`；排查占用可执行 `lsof -i :4780 -i :5439`。
- **launchd 进程异常**：使用 `launchctl print gui/$(id -u)/com.mandonothing.mdn-company.gateway` 与 `~/.mdn-company/runtime/mdn-company-ctl.sh logs gateway 80` 查看退出码与错误堆栈。
- **未注册 clientId 403**：新增外部 PA 客户端前必须先在 `~/.mdn-company/runtime/mcp-permissions-matrix.json`（及仓库 `mdn-foundry/pa/mcp-permissions-matrix.json`）显式注册其 `clientId` 与最小子集角色并重启 Gateway，Fail-Closed 门禁不会放行未知客户端。
- **Host / Origin 403**：Foundry Gateway 强制校验 `Host` 与 `PUBLIC_URL`（`127.0.0.1:4780`）一致，请统一使用 `http://127.0.0.1:4780`。
