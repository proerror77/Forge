# MDNCompany 0.3.0 分支整合与发布门禁核查清单

> 适用版本：`MDNCompany 0.3.0`（运行于 MDN Foundry `v0.3.0`，基准分支 `codex/mdn-foundry-company-ontology @ a14e6fd`）  
> 适用范围：将 `MDNCompany 0.3.0` 深化整改的四条并行工作线无冲突合入集成验证分支 `swarm/v2-integration`，完成全部 6 项端到端门禁验收，并为后续人工批准合入及常驻迁移提供发布清单。  
> **安全红线：本清单全部步骤严禁自动执行 `git push`，严禁修改主工作区 `/Users/proerror/Documents/Forge`、`/Users/proerror/.codex/worktrees/mdn-foundry-company/Forge`、`/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry`、`/Users/proerror/Documents/operation-forge-ontology`，严禁在未经人工批准前对现网 `~/.mdn-company` 执行 `--apply`。**

---

## 1. `MDNCompany 0.3.0` 并行 Swarm 工作线与文件所有权

所有作者分支均从 `codex/mdn-foundry-company-ontology`（`a14e6fd`）分叉，文件所有权严格互不重叠：

| Swarm 分支 | 负责人 | 专属文件所有权 | 关键整改范围 |
| --- | --- | --- | --- |
| `swarm/v2-ontology` | `@ontology-v2` | `mdn-foundry/ontology.mjs`、`implementation.mjs`、`package-installation.mjs`、`verify-installation.mjs`、`CONTEXT.md`、`README.md` | 真实 Datasource 摄入（仅保留 `CrmOrganizationSource`/`CrmPersonSource`，删除双写同步动作，新增 `LinkCrmRelationships` 与前缀守卫）、删除全部冗余文本所有权字段改为 canonical Links + 结构化 `Evidence`、`Accountable` 接口与单一目标 `Dependency`、共享 Machinery 跃迁表收紧、拆分 `GetExecutiveOverview` 与 `GetExecutiveOverviewIncludingRestricted` |
| `swarm/v2-security` | `@security-v2` | `mdn-foundry/pa/mcp-permissions-matrix.json`、`PA-ACCESS-GUIDE.md`、`verify-pa-mcp.mjs`、`BRANCH-RELEASE-CHECKLIST.md`、`scoped-osdk.mjs`、`mdn-foundry/deploy/resident-host.mjs`、`setup-local-resident.mjs`、`LOCAL-RESIDENT-GUIDE.md`、`mdn-company-ctl.sh` | 非 operator 全维度默认拒绝白名单、单一通用递归响应脱敏器 + 非 JSON/SSE 403 拦截、封堵 `machinery_analysis` / `save_machinery_cases` / `process_status` / `machinery_next_actions`、`GetExecutiveOverviewIncludingRestricted` 角色门禁、新增 `crm_sync` 最小权限角色与 `ingest_source`/`user_wins` 初始化、动态全量 MCP/Service 覆盖率扫描 |
| `swarm/v2-sync` | `@sync-v2` | `mdn-foundry/docs/CRM-INTEGRATION-ADR.md`、`CRM-MAPPING-SPEC.md`、`INITIAL-LEDGER-AUDIT.md`、`EXECUTIVE-VIEW-READBACK.md`、`data/initial-ledger-seed.json`、`replay-initial-ledger.mjs`、`sync/sync-crm-state.mjs`、`sync/verify-crm-sync.mjs`、`sync/README.md` | `submit_index` + `index_status` + `LinkCrmRelationships` 真实数据源同步、`user_wins` 重摄入保护验证、非法商机跃迁 `illegal_transition` 拦截、canonical Link 种子与全量回放 |
| `swarm/v2-migration` | `@migration` | `mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs`、`verify-migration.mjs`、`MIGRATION-0.2-TO-0.3.md` | `0.2.0 -> 0.3.0` 备份 + 新 Schema 回放 + 切换迁移工具（默认 `--dry-run`、严格可派生校验门禁、保留旧 schema 一键回滚） |

---

## 2. 集成合入步骤（在独立干净集成 Worktree 执行）

```sh
# 1. 核查四条分支的文件边界（确保互不重叠且仅触及 mdn-foundry/）
for b in swarm/v2-ontology swarm/v2-security swarm/v2-sync swarm/v2-migration; do
  echo "=== $b ==="
  git log --oneline codex/mdn-foundry-company-ontology.."$b"
  git diff --name-only codex/mdn-foundry-company-ontology.."$b"
done

# 2. 在独立集成 worktree 上依次合入
git checkout -b swarm/v2-integration codex/mdn-foundry-company-ontology
git merge --no-edit swarm/v2-ontology
git merge --no-edit swarm/v2-security
git merge --no-edit swarm/v2-sync
git merge --no-edit swarm/v2-migration
git status -sb
```

---

## 3. 完整端到端发布门禁（Release Gates）

所有门禁必须针对真实 `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` + 临时回环 Docker PostgreSQL 17（`POSTGRES_PASSWORD=synthetic-only`，结束后销毁容器与临时目录）逐条实测通过并留存输出证据：

- [ ] **Gate 1 — Git 卫生、静态审计与主工作区保护**：
  - `git -C /Users/proerror/Documents/Forge status --porcelain` 与开工前完全一致，主工作区未发生任何写入或切分支；
  - `git diff --name-only codex/mdn-foundry-company-ontology..swarm/v2-integration` 仅包含 `mdn-foundry/**` 变更，零明文密钥、零真实 PII 泄露；
  - 代码文件（`mdn-foundry/*.mjs`, `pa/*.mjs`, `pa/*.json`, `deploy/*.mjs`, `sync/*.mjs`）静态扫描确认零历史废弃符号残留；
  - 未执行任何未经授权的 `git push`。

- [ ] **Gate 2 — Foundry `v0.3.0` 安装打包与静态定义校验**：
  - `MANIFEST="$(node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$TMP_PKG")"` 成功产出 `ontology.json`、`implementation.mjs`、`installation.json`；
  - `EIGOS_SOLUTION_MANIFEST="$MANIFEST" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check` 退出码 `0`。

- [ ] **Gate 3 — `MDNCompany 0.3.0` 核心本体、数据源摄入与 Machinery 闭环验收**：
  - `node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"` 全部用例通过：
    - `submit_index` + 进程内 Indexer 消费 + `user_wins` 重摄入保留 `legalName`/`confirmationState='confirmed'`；
    - `CanRegisterOrganization` / `CanRegisterPerson` 拒绝 CRM 保留前缀，`LinkCrmRelationships` 幂等对账；
    - 单一目标 `Dependency`、严格 `Opportunity`（拒绝回退 ≥2 步与终态变更）与 `CommercialMilestone`（拒绝 `disputed -> paid`）跃迁校验；
    - `Accountable` 接口查询覆盖 7 类责任对象，零已删除冗余文本字段；
    - `GetExecutiveOverview`（标准视图）与 `GetExecutiveOverviewIncludingRestricted`（受限视图）拆分行为正确。

- [ ] **Gate 4 — 默认拒绝安全门禁、覆盖率回归、Scoped OSDK 与 HITL Scenario Review 验收**：
  - `node mdn-foundry/pa/verify-pa-mcp.mjs "$FOUNDRY_ENGINE_DIR" "$PWD/mdn-foundry"` 全部用例通过：
    - **单 Owner 生产强制边界（默认拒绝 Gateway + OAuth Scopes）**：
      - 未注册 `clientId` 在 HTTP `/ontology/*` 与 MCP `/mcp` 全部 Fail-Closed `403`；
      - 对所有受限角色（`pa_sales_readonly`、`pa_delivery_readonly`、`pa_executive_readonly`、`pa_readonly`、`pa_curator`、`crm_sync`）执行全量 MCP 工具白名单外调用扫描（全部 `403`）及动态解析 `packages/runtime/services.js` 全量服务白名单外调用扫描（全部 `403`）；
      - 显式回归：`pa_executive_readonly` 调用 `machinery_analysis`（HTTP & MCP，目标 `CommercialMilestoneStatusLog`）返回 `403`；受限角色携带 `Accept: text/event-stream` 返回 `403`；`GetExecutiveOverviewIncludingRestricted` 对所有 PA 与 `crm_sync` 返回 `403`、对 `operator` 与 `operator_reviewer` 返回 `200`；
      - `crm_sync` 最小权限验证（允许 `submit_index` / `index_status` / `LinkCrmRelationships` / `RecordOpportunity`；拒绝 `RecordAcceptance` / `UpdateOrganizationProfile` / `MergeOrganizations` / `GetExecutiveOverviewIncludingRestricted`）；
      - 通用递归响应脱敏器在 HTTP JSON 与 MCP `structuredContent`/`content[].text` 全路径过滤 `executive_only` 摘要、隔离 `client_confidential` 项目并脱敏 `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}` 与 `Person.channelRef`，阻断侧信道过滤与 `aggregate_set` 绕过；
    - **独立 Owner 原生 PG 策略验证**：无外层中间件时，原生 Foundry PostgreSQL `object_policies` / `property_security` / `security_memberships` / `resource_grants` 对独立 `owner` 生效（且文档诚实声明该层无法区分共享同一 `owner` 的 PA）；
    - **Scoped OSDK 与 HITL Scenario Review 闭环**：摘要锁定、Search Around、裁剪 TS Bindings 与 `pa_curator -> sonic-operator-reviewer` 审批合入全绿。

- [ ] **Gate 5 — 台账全量回放与 CRM 数据源增量同步回归**：
  - `node mdn-foundry/replay-initial-ledger.mjs "$FOUNDRY_ENGINE_DIR"` 全绿并核对 `EXECUTIVE-VIEW-READBACK.md`；
  - `node mdn-foundry/sync/verify-crm-sync.mjs` 全绿（`submit_index` + `user_wins` 保留人工确认字段 + `LinkCrmRelationships` + `illegal_transition` 报告项 + 零 PII 泄露）。

- [ ] **Gate 6 — `0.2.0 -> 0.3.0` 迁移验证与只读 Dry-Run**：
  - `node mdn-foundry/deploy/verify-migration.mjs "$FOUNDRY_ENGINE_DIR"` 全绿；
  - 对现网 `~/.mdn-company` 执行只读 `--dry-run` 核验报告（零写入）。

---

## 4. 已知限制（Known Limitations）

- **Engine Feature Request（单 Owner 主体耦合）**：
  > Decouple security subject (`principal.subject` / `clientId`) from data owner (`objects.owner`) in Foundry engine so native `resource_grants`, `object_policies`, and `property_security` enforce per-PA natively without Gateway middleware.
- 在该引擎特性落地前，单 Owner 共享账本部署的生产强制边界明确为 **Default-Deny Gateway Policy + OAuth Scope Gates**；原生 PG `object_policies` / `property_security` 仅对独立 `owner`（如 `sonic-reviewer`）生效。

---

## 5. 人工批准发布与本机常驻升级（非自动）

- 仅在操作者明确批准后执行本地合入主干、按 `MIGRATION-0.2-TO-0.3.md` 执行现网迁移或运行 `setup-local-resident.mjs`，以及执行 `git push`。
