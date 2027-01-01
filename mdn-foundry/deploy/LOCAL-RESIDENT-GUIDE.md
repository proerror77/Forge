# MDNCompany 0.3.0 本机常驻运维、默认拒绝安全门禁与 PA 接入指南

本文档说明 **`MDNCompany 0.3.0`**（运行于只读引用的 MDN Foundry `v0.10.0` 引擎，提交 `0e6aca9`）在本机的持久化常驻部署架构、默认拒绝 Gateway 策略门禁、CRM 数据源摄入权限与 `user_wins` 冲突策略初始化、日常运维命令、Workbench 访问方式，以及最小权限 PA / `crm_sync` / HITL Scenario Reviewer 的本地 MCP / OSDK 接入配置。

> **安全红线**：本文档与 Git 仓库**不含任何真实数据库密码或 Bearer Token**。所有运行时凭据与本地客户端配置均保存在 Git 之外的 `~/.mdn-company/`（目录权限 `700`，敏感文件权限 `600`）。

---

## 1. 运行时拓扑总览

| 组件 | 标识 / 地址 | 持久化与启动策略 | 说明 |
| --- | --- | --- | --- |
| **PostgreSQL 17** | 容器 `mdn-company-pg17`<br>回环 `127.0.0.1:5439 -> 5432` | Docker 命名卷 `mdn_company_pg17_data`<br>`--restart unless-stopped` | 避让 `of-pg`（`5433`）；仅绑定回环 `127.0.0.1`，持久化对象图、`edit_policies`（`Organization`/`Person` 为 `user_wins`）、`resource_grants` 及独立 owner 安全策略表 |
| **Foundry 引擎** | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` | 只读引用 | `v0.10.0`（`0e6aca9`）编译产物，部署过程不修改引擎目录 |
| **Gateway 常驻服务** | `http://127.0.0.1:4780`<br>`com.mandonothing.mdn-company.gateway` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 提供 `/health`、`/workbench/`、`/ontology/*`、`/mcp`、`/a2a` 与 **Default-Deny Gateway 策略门禁 + 通用递归响应脱敏器 + 非 JSON/SSE 403 拦截** |
| **Worker 常驻服务** | `com.mandonothing.mdn-company.worker` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 消费异步与定时任务队列（监听 PG `eigos_tasks`） |
| **Indexer 常驻服务** | `com.mandonothing.mdn-company.indexer` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 消费 `submit_index` 队列（`CrmOrganizationSource` / `CrmPersonSource`）、维护对象索引游标、自动化规则与 4 个 Machinery 流程检查 |

> **零临时 worktree 依赖**：`setup-local-resident.mjs` 会将 `MDNCompany 0.3.0` 安装包（`installation.json`、`ontology.json`、`implementation.mjs`）和运行时组件（`resident-host.mjs`、`mcp-permissions-matrix.json`、`scoped-osdk.mjs`、`mdn-company-ctl.sh`）完整复制到 `~/.mdn-company/` 下。任何临时开发 worktree 被清理后，本机常驻服务依然正常运行。

### 生产安全边界与已知限制（诚实说明）

- **单 Owner 共享账本生产强制边界**：本机常驻部署中，所有 PA 角色与 `crm_sync` 共享同一个账本分区 `owner: "sonic"`。在此模式下，**生产强制边界是默认拒绝 Gateway 策略门禁（`resident-host.mjs` + `mcp-permissions-matrix.json`）与 OAuth 传输 Scope 门禁**；所有未列入显式白名单的 HTTP 端点、引擎服务、MCP 工具、函数（含 `GetExecutiveOverviewIncludingRestricted`）与写动作均返回 `403`，受限角色同时被禁用 `machinery_analysis` / `save_machinery_cases` / `process_status` / `machinery_next_actions` 与 `text/event-stream`。
- **原生 PG 策略适用范围**：`setup-local-resident.mjs` 会同步配置 PostgreSQL `eigos.object_policies`、`eigos.property_security`、`eigos.security_memberships` 与 `eigos.resource_grants`；该层原生策略对**独立 `owner`**（例如 `operator_reviewer` 的 `owner: "sonic-reviewer"`）独立生效，但**不能区分共享同一个 `owner: "sonic"` 的不同 PA `clientId`**。
- **Known Limitation / Engine Feature Request**：
  > Decouple security subject (`principal.subject` / `clientId`) from data owner (`objects.owner`) in Foundry engine so native `resource_grants`, `object_policies`, and `property_security` enforce per-PA natively without Gateway middleware.

---

## 2. 本机目录与权限结构（`~/.mdn-company/`）

```text
~/.mdn-company/                     (chmod 700)
├── env                             (chmod 600) 数据库连接串、端口、owner/reviewer、清单、MDN_CRM_SYNC_TOKEN 与引擎路径
├── tokens.json                     (chmod 600) 本地角色 Bearer Token（sonic + sonic-reviewer，含 crm-sync）
├── installation/                   (chmod 700) 自包含 MDNCompany 0.3.0 发布包
│   ├── installation.json
│   ├── ontology.json
│   └── implementation.mjs
├── runtime/                        (chmod 700) 自包含常驻宿主、默认拒绝策略矩阵、Scoped OSDK 与同步脚本
│   ├── resident-host.mjs
│   ├── mcp-permissions-matrix.json
│   ├── scoped-osdk.mjs
│   ├── implementation.mjs          -> ../installation/implementation.mjs
│   ├── sync/sync-crm-state.mjs
│   └── mdn-company-ctl.sh          (chmod 755)
├── mcp-clients/                    (chmod 700) 各 PA / CRM Sync / Reviewer 本地 MCP 接入配置文件
│   ├── operator.json               (chmod 600)
│   ├── operator-reviewer.json      (chmod 600) HITL Scenario Review 独立审阅者
│   ├── crm-sync.json               (chmod 600) CRM 最小权限摄入管道（crm-sync-ingest）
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

脚本具备完整幂等性，可安全重跑：
1. 若 `~/.mdn-company/env` 或 `~/.mdn-company/tokens.json` 已存在，**自动复用已有数据库口令与既有 Bearer Token**，并补充新增角色 Token（例如 `crm-sync`、`operator-reviewer`、`sales-readonly`、`delivery-readonly`、`executive-readonly`）；
2. 若 `mdn-company-pg17` 已存在则直接复用/拉起，不会重建或清空 `mdn_company_pg17_data`；
3. 自动发布/复用 `MDNCompany 0.3.0` active release，并幂等配置：
   - 数据源摄入权限：`ingest_source`（`MDNCompany/datasource/CrmOrganizationSource`、`MDNCompany/datasource/CrmPersonSource`）与对应 `read_source` / `execute_function`；
   - 冲突解决策略：通过 Foundry `setConflictPolicy` 为 `Organization` 与 `Person` 配置 **`user_wins`**，确保人工通过 Action 确认的 `legalName` / `confirmationState='confirmed'` 在后续 `submit_index` 重摄入后不被覆盖；
   - 独立 owner 安全基线：PostgreSQL `eigos.property_security`、`eigos.object_policies`、`eigos.security_memberships` 与 `eigos.resource_grants`（分别授予 `sonic` 与独立审阅者 `sonic-reviewer`）；
4. 初始台账种子 `mdn-foundry/data/initial-ledger-seed.json` 通过真实 Gateway HTTP 幂等导入（CRM 源组织经 `submit_index` 摄入，手工组织经 `RegisterOrganization` 注册，并应用已确认字段与 canonical Links）。

> **从 `0.2.0` 常驻实例升级**：请勿直接覆盖旧 schema，改用 `mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs` 执行备份 + 新 schema 回放 + 切换流程（详见 `MIGRATION-0.2-TO-0.3.md`）。  
> **对已有 `0.3.0`（`eigos_v030`）常驻实例原地升级 Foundry 引擎运行时（如 `0.3.0 / 0.8.1 → 0.10.0`）**：执行 `node mdn-foundry/deploy/setup-local-resident.mjs --skip-seed` 即可安全保留 `EIGOS_PG_SCHEMA`、数据库口令与全部既有 Token，自动执行 `db.initialize()` 补齐新增引擎表、刷新 `installation/` 与 `runtime/` 并发布新 `runtimeId` 对应的 active release（零数据丢失、零 Token 轮换）。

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

# 以 operator 身份调用 GetExecutiveOverviewIncludingRestricted 输出完整经营首页摘要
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
3. 点击「连接」即可查看 `MDNCompany 0.3.0` 全量对象、接口（含 `Accountable` / `Blockable` / `ProvenanceTracked`）、canonical Links、4 个 Machinery 流程状态日志与审计记录。

### 双域工作台会话

使用本机 Agents 网关 `http://127.0.0.1:8787` 时，两个常驻安装程序会验证原有 operator，并在写入域配置前安装会话路由。未接入该网关的安装保持原流程。测试目录不能借用正式目录的登录身份。

1. 在 `~/.mdn-company` 和 `~/.mdn-personal` 分别完成基础安装。各域的 `env` 单独配置 `FOUNDRY_AIFDE_URL`、`FOUNDRY_AIFDE_TOKEN`、`FOUNDRY_AIFDE_DEFAULT_AGENT_ID` 和 `FOUNDRY_AIFDE_DEFAULT_MCP_SERVER_ID`。重装会保留该域的审阅配置和公司域的演进配置。
2. 管理员先在 Agents 对应团队确认工作台主体及权限。站点的 `~/.local/share/mdn-agents-local/secrets/workbench-<域名>.json` 只允许本人读写，权限设为 `0600`。每份绑定包含 `domain`、`subject`、`owner`、`clientId`、`agent`、`mcp` 和 `key`。域名分别为 `MDNCompany` 和 `PersonalLife`，主体分别为 `workbench-mdncompany-operator` 和 `workbench-personallife-operator`。从该域已核验的 operator 取 owner 和 clientId，使用该域的 Agent 和 MCP 标识。每域单独生成 32 字节随机密钥，保存为 64 位小写十六进制。安装器不授予团队权限，也不改写这些绑定。
3. 运行各自的 `setup-local-resident.mjs` 和 `setup-personal-resident.mjs`。安装器在临时副本上检查网关补丁。若提示路由更新，先等待在途请求完成，再按站点流程重载 `com.mandonothing.mdn-agents-local.gateway` 和两个工作台网关。使用 Apollo 更新引擎时，在线迁移也会为旧库建立登录会话表。
4. 两域分别重新登录并读取 `/workbench/aifde/sessions`，核对返回的创建人、MCP 和本体。用各自的空白会话交叉读取，应被拒绝。切勿据此认领没有创建人记录的会话。原会话超时或无权继续时，明确新建会话后再发送草稿。

---

## 6. 本地 PA / CRM Sync / Reviewer MCP 接入与默认拒绝硬边界

所有本地客户端连接同一个 MCP Streamable HTTP 端点：`http://127.0.0.1:4780/mcp`。**任何未在 `mcp-permissions-matrix.json` 注册的 `clientId`，以及任何未显式列入对应角色白名单的服务、MCP 工具、函数或写动作，均会被网关 Fail-Closed 直接拒绝（403）**。

| 身份别名 | `clientId` | `owner` | Profile | 配置文件路径 | 核心白名单权限与硬性 `403` 边界 |
| --- | --- | --- | --- | --- | --- |
| `crm-sync` | `crm-sync-ingest` | `sonic` | `crm_sync` | `~/.mdn-company/mcp-clients/crm-sync.json` | 仅限 CRM 对账查询、`submit_index` / `index_status`、`LinkCrmRelationships` 与商机 Action；`RecordAcceptance` / `ResolveDecision` / `RegisterProject` / `UpdateOrganizationProfile` / `MergeOrganizations` / `CommercialMilestone` / `GetExecutiveOverviewIncludingRestricted` 一律 `403` |
| `sales-readonly` | `pa-sales-readonly` | `sonic` | `pa_sales_readonly` | `~/.mdn-company/mcp-clients/sales-readonly.json` | 仅 CRM/商机最小子集；隐藏 `executive_only` 与 `client_confidential`/`project_restricted`；脱敏 `Person.channelRef`；禁止 `Commitment`/`CommercialMilestone`、`GetExecutiveOverview*`、`machinery_analysis` 等与一切写操作（`403`） |
| `delivery-readonly` | `pa-delivery-readonly` | `sonic` | `pa_delivery_readonly` | `~/.mdn-company/mcp-clients/delivery-readonly.json` | 仅交付/承诺/工作项/阻塞/决定最小子集；隐藏 `executive_only`；脱敏 `Person.channelRef`；禁止 `Opportunity`/`CommercialMilestone`、`GetExecutiveOverview*`、`machinery_analysis` 等与一切写操作（`403`） |
| `executive-readonly` | `pa-executive-readonly` | `sonic` | `pa_executive_readonly` | `~/.mdn-company/mcp-clients/executive-readonly.json` | 跨线标准 `GetExecutiveOverview` 与看板只读函数；隐藏 `executive_only`；脱敏商业款项字段与 `Person.channelRef`；`GetExecutiveOverviewIncludingRestricted`、`machinery_analysis` 等 4 项服务与写操作一律 `403` |
| `dots-readonly` / `grok-readonly` / `hermes-readonly` | `pa-*-readonly` | `sonic` | `pa_readonly` | `~/.mdn-company/mcp-clients/*-readonly.json` | 兼容通用只读入口；隐藏 `executive_only` 与 `client_confidential`；脱敏商业款项字段与 `Person.channelRef`；`GetExecutiveOverviewIncludingRestricted`、`machinery_analysis` 等、写操作与 Code Mode 一律 `403` |
| `pa-curator` | `pa-curator-internal` | `sonic` | `pa_curator` | `~/.mdn-company/mcp-clients/pa-curator.json` | 白名单内部整理 Action + Scenario 提案与 `SubmitScenarioReviewForMerge`；隐藏 `executive_only` 并脱敏款项与 `channelRef`；`GetExecutiveOverviewIncludingRestricted`、`machinery_analysis` 等、`RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` / `MergeScenarioProposal` / 自批 / `merge_branch` 一律 `403` |
| `operator-reviewer` | `sonic-operator-reviewer` | `sonic-reviewer` | `operator_reviewer` | `~/.mdn-company/mcp-clients/operator-reviewer.json` | 独立 HITL 审阅主体；允许 `GetExecutiveOverviewIncludingRestricted`、待审 Scenario Diff 核查与 `ApproveAndMergeScenarioReview` / `RejectScenarioReview`；禁止直写业务对象 |
| `operator` | `sonic-operator` | `sonic` | `operator` | `~/.mdn-company/mcp-clients/operator.json` | 完整经营读写、`GetExecutiveOverviewIncludingRestricted`、全部敏感字段明文可见、独占治理权限与全量审计回读 |

---

## 7. 排障要点

- **端口冲突检查**：Gateway 固定 `127.0.0.1:4780`，PG17 固定 `127.0.0.1:5439`；排查占用可执行 `lsof -i :4780 -i :5439`。
- **launchd 进程异常**：使用 `launchctl print gui/$(id -u)/com.mandonothing.mdn-company.gateway` 与 `~/.mdn-company/runtime/mdn-company-ctl.sh logs gateway 80` 查看退出码与错误堆栈。
- **未注册 `clientId` 或未放行服务 403**：新增客户端或需开放新引擎服务前，必须先在 `~/.mdn-company/runtime/mcp-permissions-matrix.json`（及仓库 `mdn-foundry/pa/mcp-permissions-matrix.json`）显式登记并重启 Gateway，默认拒绝门禁绝不放行未登记项。
- **Host / Origin 403**：Foundry Gateway 强制校验 `Host` 与 `PUBLIC_URL`（`127.0.0.1:4780`）一致，请统一使用 `http://127.0.0.1:4780`。
