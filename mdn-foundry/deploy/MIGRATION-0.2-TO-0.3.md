# MDNCompany 0.2.0 → 0.3.0 常驻迁移 Runbook

本文档说明如何将本地常驻的 `MDNCompany 0.2.0` 实例（默认位于 `~/.mdn-company`，PostgreSQL schema `eigos`）安全升级到 `MDNCompany 0.3.0`（全新 PostgreSQL schema `eigos_v030`）。

## 迁移策略：Backup + Fresh-Schema Replay + Switch

- **不修改、不删除旧 schema（`eigos`）**：整个升级过程在全新 schema（默认 `eigos_v030`，通过 Foundry v0.10.0（`0e6aca9`）的 `EIGOS_PG_SCHEMA` 环境变量配置，须满足引擎约束 `/^eigos(?:_[a-z0-9]+)*$/`）中完成构建、发布、种子回放、CRM 同步与完整性验收。
- **严格可推导性闸门（Strict Derivability Gate）**：升级前通过运行中的 0.2.0 Gateway 只读导出全部对象与链接，并与 0.3.0 种子（`mdn-foundry/data/initial-ledger-seed.json`）+ CRM 状态文件（`state.ttl`）可推导的对象集合逐一比对。默认情况下，**任何不可推导的业务对象都会触发非零退出并中止迁移**，防止误丢人工录入数据；操作者必须通过精确匹配参数 `--allow-drop-id <Type:id>`（禁止通配符）显式确认方可放行，被确认舍弃的对象原文会完整归档到 `dropped-objects.json` 并继续保留在旧 schema `eigos` 中。
- **原子切换与一键回滚**：仅当新 schema 验收 100% 通过后，才原子切换 `~/.mdn-company/installation/`、`~/.mdn-company/runtime/`、`~/.mdn-company/tokens.json`（保留全部已有 Bearer token 不变，仅补齐 0.3.0 新增角色 token）与 `~/.mdn-company/env`（将 `EIGOS_PG_SCHEMA` 指向 `eigos_v030`），随后重启 launchd 服务并打印一行式回滚命令。

---

## 1. 前置条件

1. 当前 0.2.0 本地常驻服务运行正常（`http://127.0.0.1:4780/health` 返回 `200` 且 `status: "ok"`）。
2. 持久化 PostgreSQL 17 容器（默认 `mdn-company-pg17`）处于运行状态。
3. Foundry v0.10.0（`0e6aca9`）引擎产物目录就绪（默认 `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine`）。
4. 0.3.0 种子与 CRM 数据源可读：
   - 默认种子：`mdn-foundry/data/initial-ledger-seed.json`
   - 默认 CRM 状态：`/Users/proerror/Documents/operation-forge-ontology/data/state.ttl`
5. 如需在本地隔离验证整个迁移链路，请先运行自动化端到端测试（不会触碰 `~/.mdn-company` 或线上 PG）：

```bash
node mdn-foundry/deploy/verify-migration.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine
```

---

## 2. 备份目录结构（`--apply` 自动生成）

执行 `--apply`（未传 `--skip-backup`）时，会在 `~/.mdn-company/backups/<UTC-timestamp>/` 下生成完整备份（目录权限 `0700`，敏感文件权限 `0600`，stdout 绝不打印明文密钥或数据库口令）：

```text
~/.mdn-company/backups/<timestamp>/         # 0700
├── export-0.2.0.json                       # 0600 — 通过 Gateway 导出的 0.2.0 全部对象与链接快照
├── pg-schema-eigos.sql                     # 0600 — pg_dump --schema=eigos --no-owner --no-privileges 逻辑备份
├── dropped-objects.json                    # 0600 — 仅当使用 --allow-drop-id 时生成，完整保存被确认舍弃对象原文
└── snapshot/                               # 0700 — 切换前的配置文件与运行目录完整副本（供一键回滚）
    ├── env                                 # 0600
    ├── tokens.json                         # 0600
    ├── setup-receipt.json                  # 0600
    ├── installation/                       # 0700 — 0.2.0 installation 产物
    └── runtime/                            # 0700 — 0.2.0 resident-host / 策略矩阵 / ctl 脚本
```

---

## 3. 第一步：只读 `--dry-run` 预检（零写入）

`migrate-resident-0.2-to-0.3.mjs` 默认即 `--dry-run` 模式，**不向 `~/.mdn-company`、PostgreSQL 或 launchd 执行任何写入**。

### 3.1 严格模式预检

```bash
node mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs --dry-run
```

如果线上 0.2.0 实例存在非种子/非 CRM 可推导的对象，脚本会以退出码 `2` 中止并列出每个对象的 `{ type, id, name, status, revocationReason }` 与对应的 `--allow-drop-id` 参数建议。

对于当前线上 `~/.mdn-company`（共 158 个业务对象，157 个完全可推导），存在 1 条已撤销的历史误发布联邦摘要：

- `ProjectSummary:ps-06e07cdeb54830a549dd037c`（`status: "revoked"`，`revocationReason`: `"TOC 仍为 Lead（opp-toc-lead），仅为客户 Ontology Demo，不属于 MDNCompany 公司项目；撤销误发布的联邦摘要"`；0.3.0 要求 `ProjectSummary` 必须绑定有效 `Project` 且使用受控 `summaryKind`）。

### 3.2 显式确认已知已撤销对象后的预检

```bash
node mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs \
  --dry-run \
  --allow-drop-id ProjectSummary:ps-06e07cdeb54830a549dd037c
```

确认输出 `"status": "dry_run_ok"`、`"blockingNonDerivable": []`、`"zeroWritesConfirmed": true` 且退出码为 `0` 后，再进入正式升级。

---

## 4. 第二步：执行 `--apply` 升级

> **注意**：仅在明确获得升级授权并完成上一步 `--dry-run` 确认后，才对生产 `~/.mdn-company` 执行 `--apply`。

```bash
node mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs \
  --apply \
  --target-schema eigos_v030 \
  --allow-drop-id ProjectSummary:ps-06e07cdeb54830a549dd037c
```

### 升级脚本内部执行阶段

1. **只读导出与闸门复核**：导出 0.2.0 全量对象与链接，校验可推导性；若有未确认的不可推导对象立即中止（零变更）。
2. **落盘备份（`0700`/`0600`）**：写入 `export-0.2.0.json`、`pg-schema-eigos.sql`、`dropped-objects.json` 及 `snapshot/`。
3. **暂存构建 0.3.0 安装包**：在 `~/.mdn-company/installation.staging.<timestamp>/` 打包 `MDNCompany 0.3.0`，不覆盖运行中的 0.2.0 安装目录。
4. **初始化全新 schema `eigos_v030`**：
   - 校验目标 schema 不存在已有发布（防止意外覆盖）；
   - 初始化 Foundry v0.10.0 表结构并发布 `MDNCompany 0.3.0`；
   - 配置主体授权（含 `ingest_source` 权限、`operator-reviewer` 审阅主体）与原生 `object_policies` / `property_security` / `security_memberships`；
   - 为 `Organization` 和 `Person` 配置 `edit_policy = user_wins`。
5. **全新回放与 CRM 同步（使用临时回环 Gateway + 进程内 Indexing 队列排空）**：
   - 按 0.3.0 规范回放 `initial-ledger-seed.json`（CRM 源组织走 `submit_index` + `CrmOrganizationSource`，手动组织走 `RegisterOrganization`，NOVA `legalName`/`confirmationState='confirmed'` 通过 `UpdateOrganizationProfile` 确认，其余实体按规范链接回放）；
   - 如 `--crm-state` 文件存在，自动运行 0.3.0 `sync-crm-state.mjs`（`submit_index` + `LinkCrmRelationships` + Opportunity Actions），并排空索引队列；
   - 校验 `Organization` / `Person` / `Opportunity` / `Project` / `Commitment` / `Asset` / `ProjectSummary` / `Decision` 对象数、NOVA `legalName`/`confirmed` 经 `user_wins` 保留不被覆盖，以及 `GetExecutiveOverview`（排除 `executive_only`）和 `GetExecutiveOverviewIncludingRestricted`（包含全部摘要）均正常返回。
6. **原子切换与重启**：
   - 更新 `tokens.json`（完整保留已有 token，补齐缺失的 0.3.0 角色如 `operator-reviewer`、`sales-readonly`、`delivery-readonly`、`executive-readonly`、`crm-sync`）与 `mcp-clients/*.json`；
   - 原子替换 `installation/`、`runtime/` 与 `env`（`EIGOS_PG_SCHEMA=eigos_v030`），写入 `state/setup-receipt.json` 与 `state/migration-receipt.json`；
   - 重载/重启 launchd 的 `gateway`、`worker`、`indexer` 服务（除非指定 `--skip-launchd`），并等待 `GET /health` 返回 0.3.0 `definitionDigest`；
   - 输出 JSON 回执与精确的一行式回滚命令。

### 常用可选参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--dry-run` | 开启（默认） | 只读预检与差异报告，零写入 |
| `--apply` | 关闭 | 执行备份、新 schema 回放、验收与原子切换 |
| `--home <dir>` | `~/.mdn-company` | 常驻目录 |
| `--engine <dir>` | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` | Foundry v0.10.0 引擎目录 |
| `--seed <path>` | `mdn-foundry/data/initial-ledger-seed.json` | 0.3.0 初始种子路径 |
| `--crm-state <path>` | `/Users/proerror/Documents/operation-forge-ontology/data/state.ttl` | CRM `state.ttl` 路径 |
| `--target-schema <name>` | `eigos_v030` | 目标 PostgreSQL schema（须匹配 `/^eigos(?:_[a-z0-9]+)*$/`） |
| `--allow-drop-id <Type:id>` | 无 | 可重复参数；精确确认舍弃某条不可推导对象（禁止 `*`） |
| `--pg-container <name>` | `env` 中 `MDN_PG_CONTAINER` 或 `mdn-company-pg17` | 用于 `pg_dump` 的 PG17 Docker 容器名 |
| `--skip-launchd` | 关闭 | 跳过 launchd 重启（适用于隔离测试或手工托管） |
| `--skip-backup` | 关闭 | 仅在特殊场景跳过落盘备份（生产不建议开启） |
| `--skip-crm-sync` | 关闭 | 仅回放种子，跳过 CRM `state.ttl` 同步 |

---

## 5. 第三步：升级后验收

升级完成后执行以下只读检查：

```bash
# 1. 检查 PG17、launchd 服务与 /health + /workbench/
~/.mdn-company/runtime/mdn-company-ctl.sh status

# 2. 检查当前激活本体版本为 MDNCompany 0.3.0
curl -fsS -H "Authorization: Bearer $(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.env.HOME+"/.mdn-company/tokens.json","utf8")).tokens.operator.token)')" \
  http://127.0.0.1:4780/ontology | node -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8"));console.log({id:d.id??d.document?.id,version:d.version??d.document?.version});'

# 3. 检查经营首页读数
~/.mdn-company/runtime/mdn-company-ctl.sh overview

# 4. 确认旧 schema eigos 与新 schema eigos_v030 同时存在（确保随时可回滚）
docker exec mdn-company-pg17 psql -U mdn_company -d mdn_company -c \
  "SELECT schema_name FROM information_schema.schemata WHERE schema_name IN ('eigos', 'eigos_v030') ORDER BY 1;"
```

---

## 6. 第四步：一键回滚流程

由于旧 schema `eigos` 在整个升级过程中完全未被修改，且切换前的所有配置文件、安装包和运行时脚本已完整保存在 `~/.mdn-company/backups/<timestamp>/snapshot/` 中，发生任何异常均可秒级回滚至 `MDNCompany 0.2.0`：

### 6.1 一行式回滚命令（直接复制 `--apply` 输出的 `rollbackCommand`）

```bash
cp -a "$HOME/.mdn-company/backups/<timestamp>/snapshot/env" "$HOME/.mdn-company/env" \
  && cp -a "$HOME/.mdn-company/backups/<timestamp>/snapshot/tokens.json" "$HOME/.mdn-company/tokens.json" \
  && rm -rf "$HOME/.mdn-company/installation" "$HOME/.mdn-company/runtime" \
  && cp -a "$HOME/.mdn-company/backups/<timestamp>/snapshot/installation" "$HOME/.mdn-company/installation" \
  && cp -a "$HOME/.mdn-company/backups/<timestamp>/snapshot/runtime" "$HOME/.mdn-company/runtime" \
  && cp -a "$HOME/.mdn-company/backups/<timestamp>/snapshot/setup-receipt.json" "$HOME/.mdn-company/state/setup-receipt.json" \
  && "$HOME/.mdn-company/runtime/mdn-company-ctl.sh" restart
```

### 6.2 回滚后验证

```bash
~/.mdn-company/runtime/mdn-company-ctl.sh status
grep '^EIGOS_PG_SCHEMA=' ~/.mdn-company/env
```

确认 `EIGOS_PG_SCHEMA=eigos` 且 `/health` 恢复为 0.2.0 的 `definitionDigest`。确认稳定后，如需清理失败的 `eigos_v030` schema，可在人工核验后执行 `DROP SCHEMA eigos_v030 CASCADE;`（切勿删除 `eigos`）。
