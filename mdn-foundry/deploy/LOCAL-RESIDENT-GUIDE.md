# MDNCompany 0.2.0 本机常驻运维与 PA 接入指南

本文档说明 `MDNCompany 0.2.0`（运行于只读引用的 MDN Foundry `v0.3.0` 引擎）在本机的持久化常驻部署架构、日常运维命令、Workbench 访问方式，以及 Dots / Grok / Hermes / PA-Curator 的本地 MCP 接入配置。

> **安全红线**：本文档与 Git 仓库**不含任何真实数据库密码或 Bearer Token**。所有运行时凭据与本地客户端配置均保存在 Git 之外的 `~/.mdn-company/`（目录权限 `700`，敏感文件权限 `600`）。

---

## 1. 运行时拓扑总览

| 组件 | 标识 / 地址 | 持久化与启动策略 | 说明 |
| --- | --- | --- | --- |
| **PostgreSQL 17** | 容器 `mdn-company-pg17`<br>回环 `127.0.0.1:5439 -> 5432` | Docker 命名卷 `mdn_company_pg17_data`<br>`--restart unless-stopped` | 避让 `of-pg`（`5433`）；仅绑定回环 `127.0.0.1`，不对外网暴露 |
| **Foundry 引擎** | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` | 只读引用 | `v0.3.0` 编译产物，部署过程不修改引擎目录 |
| **Gateway 常驻服务** | `http://127.0.0.1:4780`<br>`com.mandonothing.mdn-company.gateway` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 提供 `/health`、`/workbench/`、`/ontology/*`、`/mcp`、`/a2a` 及 **Layer 3 Action Policy Gate** |
| **Worker 常驻服务** | `com.mandonothing.mdn-company.worker` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 消费异步与定时任务队列（监听 PG `eigos_tasks`） |
| **Indexer 常驻服务** | `com.mandonothing.mdn-company.indexer` | macOS `launchd`<br>`RunAtLoad=true` + `KeepAlive=true` | 维护对象索引游标、自动化规则、效果投递与流程检查 |

> **零临时 worktree 依赖**：`setup-local-resident.mjs` 会将 `MDNCompany 0.2.0` 安装包（`installation.json`、`ontology.json`、`implementation.mjs`）和运行时宿主（`resident-host.mjs`、`mcp-permissions-matrix.json`、`mdn-company-ctl.sh`）完整复制到 `~/.mdn-company/` 下。任何临时开发 worktree 被清理后，本机常驻服务依然正常运行。

---

## 2. 本机目录与权限结构（`~/.mdn-company/`）

```text
~/.mdn-company/                     (chmod 700)
├── env                             (chmod 600) 数据库连接串、端口、清单路径与引擎路径
├── tokens.json                     (chmod 600) 5 个本地身份 Bearer Token（共享 owner="sonic"）
├── installation/                   (chmod 700) 自包含 MDNCompany 0.2.0 发布包
│   ├── installation.json
│   ├── ontology.json
│   └── implementation.mjs
├── runtime/                        (chmod 700) 自包含常驻宿主与策略矩阵
│   ├── resident-host.mjs
│   ├── mcp-permissions-matrix.json
│   └── mdn-company-ctl.sh          (chmod 755)
├── mcp-clients/                    (chmod 700) 各 PA 本地 MCP 接入配置文件
│   ├── dots-readonly.json          (chmod 600)
│   ├── grok-readonly.json          (chmod 600)
│   ├── hermes-readonly.json        (chmod 600)
│   ├── pa-curator.json             (chmod 600)
│   └── operator.json               (chmod 600)
├── state/                          (chmod 700) 安装回执与后续增量同步 checkpoint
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

## 3. 首次安装与幂等重跑

```bash
node mdn-foundry/deploy/setup-local-resident.mjs
```

脚本具备完整幂等性，可安全重跑：
1. 若 `~/.mdn-company/env` 或 `~/.mdn-company/tokens.json` 已存在，**自动复用已有数据库口令与 5 个 Bearer Token**，不会导致已接入 PA 失效；
2. 若 `mdn-company-pg17` 已存在则直接复用/拉起，不会重建或清空 `mdn_company_pg17_data`；
3. 若 PG17 中当前激活的 `MDNCompany 0.2.0` 与定义/运行时摘要一致，则直接复用当前 release；
4. 初始台账种子 `mdn-foundry/data/initial-ledger-seed.json` 通过真实 Gateway HTTP 幂等导入（47 Org / 35 Opp / 2 Project / 2 Commitment / 5 Asset / 2 ProjectSummary / 8 Pending Decisions），重跑不会产生重复记录。

可选参数：
- `--engine <path>`：指定 Foundry `dist/engine` 路径
- `--home <path>`：覆盖默认的 `~/.mdn-company`
- `--seed <path>`：覆盖默认种子 JSON 路径
- `--skip-seed`：跳过种子导入（仅刷新运行时/重启服务）

---

## 4. 日常运维命令（`mdn-company-ctl.sh`）

可直接调用仓库脚本或已复制的 `~/.mdn-company/runtime/mdn-company-ctl.sh`：

```bash
# 查看 PG17 容器、launchd 进程状态及 /health + /workbench/
~/.mdn-company/runtime/mdn-company-ctl.sh status

# 仅检查 /health 与 /workbench/ 是否返回 200
~/.mdn-company/runtime/mdn-company-ctl.sh health

# 调用 GetExecutiveOverview 打印最新经营首页摘要
~/.mdn-company/runtime/mdn-company-ctl.sh overview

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
3. 点击「连接」即可查看 `MDNCompany 0.2.0` 全部对象类型、关联图谱、流程状态日志（`CommitmentStateLog` / `DecisionStatusLog`）与审计记录。

---

## 6. Dots / Grok / Hermes 本地 MCP 接入与权限硬边界

所有本地客户端均连接同一个 MCP Streamable HTTP 端点：`http://127.0.0.1:4780/mcp`，共享 `owner: "sonic"` 同一份经营事实底座，并通过服务端三层权限边界（OAuth Scopes + PostgreSQL `resource_grants` + Gateway Layer 3 Action Policy Gate）强制隔离写权限：

| 身份别名 | `clientId` | MCP 配置文件路径 | 允许能力 | 服务端硬性 403 边界 |
| --- | --- | --- | --- | --- |
| `dots-readonly` | `pa-dots-readonly` | `~/.mdn-company/mcp-clients/dots-readonly.json` | 全量经营只读查询与 6 个经营只读函数（`GetExecutiveOverview` 等） | 全部写 Action、Scenario、`/tasks`、`/a2a` 返回 `403` |
| `grok-readonly` | `pa-grok-readonly` | `~/.mdn-company/mcp-clients/grok-readonly.json` | 同上，读回与 Dots 100% 一致 | 同上，写动作一律 `403` |
| `hermes-readonly` | `pa-hermes-readonly` | `~/.mdn-company/mcp-clients/hermes-readonly.json` | 同上，读回与 Dots/Grok 100% 一致 | 同上，写动作一律 `403` |
| `pa-curator` | `pa-curator-internal` | `~/.mdn-company/mcp-clients/pa-curator.json` | 只读查询 + 白名单 7 个内部整理 Action（`RecordWorkItem` / `UpdateWorkItemStatus` / `RecordDependency` / `ResolveDependency` / `RecordDecision` / `PublishProjectSummary` / `SubmitDeliverable`） | `RecordAcceptance`、`ResolveDecision`、`RecordCommercialMilestone`、`AdvanceCommercialMilestone`、CRM/商业变更、`undo_action`、`/tasks`、`/a2a` 一律 `403` |
| `operator` | `sonic-operator` | `~/.mdn-company/mcp-clients/operator.json` | 完整经营读写、`RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` 独占权限与全量审计回读 | 仅限 Sonic 本人或受授权本地运维脚本使用 |

### 接入方法

将对应角色文件（例如 `~/.mdn-company/mcp-clients/dots-readonly.json`）中的 `mcpServers["mdn-company"]` 段合并到 Dots / Grok / Hermes 各自的 MCP 配置中即可，结构如下（不含真实密钥）：

```json
{
  "mcpServers": {
    "mdn-company": {
      "transport": "streamable-http",
      "url": "http://127.0.0.1:4780/mcp",
      "headers": {
        "Authorization": "Bearer <读取自 ~/.mdn-company/mcp-clients/<role>.json>"
      }
    }
  }
}
```

---

## 7. 排障要点

- **端口冲突检查**：Gateway 固定 `127.0.0.1:4780`，PG17 固定 `127.0.0.1:5439`；排查占用可执行 `lsof -i :4780 -i :5439`。
- **launchd 进程异常**：使用 `launchctl print gui/$(id -u)/com.mandonothing.mdn-company.gateway` 与 `~/.mdn-company/runtime/mdn-company-ctl.sh logs gateway 80` 查看退出码与错误堆栈。
- **Host / Origin 403**：Foundry Gateway 强制校验 `Host` 与 `PUBLIC_URL`（`127.0.0.1:4780`）一致，请勿用 `localhost:4780` 混用，统一使用 `http://127.0.0.1:4780`。
