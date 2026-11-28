# Forge 分支状态梳理、四线无冲突合入与发布核查清单

> 生成基准时间：2026-11-28（Asia/Shanghai）  
> 适用范围：将本次 `MDNCompany` 四条并行工作线的本地分支安全、无冲突合入 `codex/mdn-foundry-company-ontology`，并为后续向 `main` 合入与发布提供门禁清单。  
> **安全约束：本清单所有步骤均不包含自动 `git push`，且严禁修改主工作区 `/Users/proerror/Documents/Forge`。**

---

## 1. 当前 Forge 仓库分支与 Worktree 全景

所有业务分支均从同一个 `main` 基准点 `d833a66`（`Add China and Singapore legal template packages`）分叉，路径彼此隔离：

| 分支 | 当前 HEAD | 相对 `main` | 所在 Worktree | 工作区状态 | 改动目录范围 |
| --- | --- | --- | --- | --- | --- |
| `main` | `d833a66` | `0` | 无独立检出（`origin/main` 同步） | — | 基准主干 |
| `codex/mdn-foundry-company-ontology` | `a770ab2` | `+1` | `/Users/proerror/.codex/worktrees/mdn-foundry-company/Forge` | **干净**（与 `origin/codex/mdn-foundry-company-ontology` 同步） | `README.md`（+1 行）、`mdn-foundry/*` |
| `codex/lucy-client-archive` | `e3d6320` | `+2`（`66a8130`, `e3d6320`） | `/Users/proerror/.codex/worktrees/lucy-client-archive/Forge` | **干净**（与 `origin/codex/lucy-client-archive` 同步） | `clients/lucy/*` |
| `codex/nova-agentic-deck-release` | `74cc131` | `+13` | `/Users/proerror/Documents/Forge`（主工作区） | **有 96 项未提交改动**（35 个已跟踪修改 + 61 个未跟踪文件/目录；无远程跟踪分支） | 已提交仅 `clients/nova/*`；未提交含 `AGENTS.md`、`CLAUDE.md`、`OPERATING-SYSTEM.md`、`methodology.md`、`clients/nova/*`、`clients/lucy/`、`clients/pay-it-forward/`、`for百行智能/`、`contracts/*`、`templates/*` 等 |

### 本次四条并行 Swarm 分支（均基于 `a770ab2`）

| Swarm 分支 | 负责人 | 专属文件所有权（严格互不重叠） | 预期冲突 |
| --- | --- | --- | --- |
| `swarm/arch-crm` | `@arch-crm` | `mdn-foundry/docs/CRM-INTEGRATION-ADR.md`、`mdn-foundry/docs/CRM-MAPPING-SPEC.md` | 无 |
| `swarm/ledger-audit` | `@ledger-audit` | `mdn-foundry/docs/INITIAL-LEDGER-AUDIT.md`、`mdn-foundry/data/initial-ledger-seed.json` | 无 |
| `swarm/ontology-dev` | `@ontology-dev` | `mdn-foundry/ontology.mjs`、`implementation.mjs`、`package-installation.mjs`、`verify-installation.mjs`、`CONTEXT.md`、`README.md` | 无 |
| `swarm/pa-branch` | `@pa-branch` | `mdn-foundry/pa/PA-ACCESS-GUIDE.md`、`mcp-permissions-matrix.json`、`verify-pa-mcp.mjs`、`BRANCH-RELEASE-CHECKLIST.md` | 无 |

---

## 2. 主工作区保护红线（强制约束）

`/Users/proerror/Documents/Forge` 当前停在 `codex/nova-agentic-deck-release` 且保留着 96 项正在进行中的客户交付、发票、协议模板与工作流改动。合入与发布过程中必须严守：

1. **严禁**在 `/Users/proerror/Documents/Forge` 内执行任何写状态或切分支命令（包括 `git checkout`、`git switch`、`git merge`、`git rebase`、`git stash`、`git reset`、`git clean`）。
2. 所有合入操作**必须**在干净的专用 worktree 中完成（优先使用独立的临时集成 worktree，验证全部通过后再更新 `codex/mdn-foundry-company-ontology`）。
3. **严禁**对 `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry` 执行任何修改；Foundry 引擎只读消费其 `dist/engine` 制品。
4. **严禁**在未经人工明确授权的情况下执行 `git push`。

---

## 3. 四条线无冲突合入 `codex/mdn-foundry-company-ontology` 精确步骤

### Step 0：前置基线与文件所有权核查（只读）

在任一 worktree 执行只读核查，确认四条分支均干净基于 `a770ab2`、不含 `74cc131`（`nova` 分支提交），且未越界修改他人文件：

```sh
BASE="a770ab2"
for b in swarm/arch-crm swarm/ledger-audit swarm/ontology-dev swarm/pa-branch; do
  echo "=== $b ==="
  git merge-base "$BASE" "$b"
  git log --oneline "${BASE}..${b}"
  git diff --name-only "${BASE}..${b}"
done

# 确认主工作区未被扰动（应维持 96 项脏状态，不增不减）
git -C /Users/proerror/Documents/Forge status --porcelain | wc -l
```

通过条件：
- 每条分支的 `merge-base` 均为 `a770ab2...`；
- 四条分支的 `git diff --name-only` 集合**两两交集为空**；
- 均无任何 `clients/`、`contracts/`、`AGENTS.md` 等 `mdn-foundry/` 之外的改动。

### Step 1：创建干净的集成验证 Worktree（不碰主工作区与现有 worktree）

```sh
INTEGRATION_DIR="/tmp/forge-mdn-integration-$(date +%Y%m%d-%H%M%S)"
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge \
  worktree add -b codex/mdn-foundry-integration "$INTEGRATION_DIR" codex/mdn-foundry-company-ontology
cd "$INTEGRATION_DIR"
git status -sb
```

### Step 2：按依赖顺序无冲突合入四条分支

```sh
# 1. 架构决策与来源映射规范
git merge --no-ff swarm/arch-crm -m "merge: integrate CRM architecture ADR and mapping spec"

# 2. 首版真实经营与项目只读核对台账
git merge --no-ff swarm/ledger-audit -m "merge: integrate initial company ledger audit and seed"

# 3. MDNCompany 0.2.0 本体、实现与安装验证
git merge --no-ff swarm/ontology-dev -m "merge: integrate MDNCompany 0.2.0 ontology and verification"

# 4. PA 受控接入套件与发布核查清单
git merge --no-ff swarm/pa-branch -m "merge: integrate PA MCP access suite and branch release checklist"

# 校验合并后文件清单与干净状态
git status -sb
git diff --stat a770ab2..HEAD
```

### Step 3：在集成 Worktree 中执行完整端到端验收门禁

```sh
FOUNDRY_ENGINE_DIR="/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine"
MDN_PKG_DIR="$(mktemp -d /tmp/mdn-company-pkg-XXXXXX)"

# Gate 2: 打包并执行 Foundry v0.3.0 静态定义与哈希检查
MANIFEST="$(node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$MDN_PKG_DIR")"
EIGOS_SOLUTION_MANIFEST="$MANIFEST" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check

# Gate 3: 运行核心安装与 0.2.0 业务闭环验证（若无现成 PG17，先拉临时回环容器）
PG_CID="$(docker run --detach --rm --publish 127.0.0.1::5432 --env POSTGRES_PASSWORD=synthetic-only postgres:17)"
PG_ADDR="$(docker port "$PG_CID" 5432/tcp)"
export MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@${PG_ADDR}/postgres"

# 等待 PG17 就绪后并行/顺序执行两个端到端验证
node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"
node mdn-foundry/pa/verify-pa-mcp.mjs "$FOUNDRY_ENGINE_DIR" "$INTEGRATION_DIR/mdn-foundry"

# 清理临时容器与打包目录
docker stop "$PG_CID"
rm -rf "$MDN_PKG_DIR"
```

### Step 4：快进合入目标分支 `codex/mdn-foundry-company-ontology`（仍仅限本地）

确认 Step 3 全部通过后，在 `/Users/proerror/.codex/worktrees/mdn-foundry-company/Forge`（该 worktree 当前干净且签出 `codex/mdn-foundry-company-ontology`）执行快进合入：

```sh
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge status -sb
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge merge --ff-only codex/mdn-foundry-integration
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge log --oneline -n 8
```

### Step 5：清理临时集成 Worktree（保留各分支或按需回收）

```sh
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge worktree remove "$INTEGRATION_DIR"
git -C /Users/proerror/.codex/worktrees/mdn-foundry-company/Forge branch -d codex/mdn-foundry-integration
```

> 若后续决定回收临时 `swarm/*` 分支及其 worktree，必须在确认 `codex/mdn-foundry-company-ontology` 已包含所有提交且验收通过后再清理，切勿删除未合入的分支。

---

## 4. 与其他业务分支合入 `main` 的隔离策略

| 目标动作 | 建议时机 | 与 `mdn-foundry` 冲突风险 | 备注 |
| --- | --- | --- | --- |
| `codex/mdn-foundry-company-ontology` → `main` | 四线合入且门禁全绿、人工批准后即可独立合入 | 仅涉及 `README.md`（+1 行）与 `mdn-foundry/`，与 `lucy` / `nova` 路径零重叠 | 建议通过 PR 或干净临时 worktree `--no-ff` 合入 `main` |
| `codex/lucy-client-archive` → `main` | 独立节奏，随时可合入 | 仅涉及 `clients/lucy/*`，零重叠 | 注意主工作区 `/Users/proerror/Documents/Forge` 中存在未跟踪的 `clients/lucy/`，合入前勿污染主工作区 |
| `codex/nova-agentic-deck-release` → `main` | **延后**：待主工作区 96 项未提交改动分拣提交后再处理 | 已提交仅 `clients/nova/*`；但未提交改动涉及 `AGENTS.md`、`OPERATING-SYSTEM.md`、`methodology.md` 等根文件 | 不阻塞 `codex/mdn-foundry-company-ontology` 的合入与发布 |

---

## 5. 发布前验收门禁清单（Release Gates）

所有门禁项须逐条打勾并留存命令输出，全部通过后方可由操作者显式批准执行 `git push`：

- [ ] **Gate 1 — Git 卫生与主工作区保护**：
  - `git -C /Users/proerror/Documents/Forge status --porcelain` 与开工前一致，无意外写入或分支切换；
  - `codex/mdn-foundry-company-ontology` 仅包含 `README.md` 与 `mdn-foundry/**` 变更，未混入 `codex/nova-agentic-deck-release` 提交或任何凭证/秘密文件；
  - 未执行任何未经授权的 `git push`。
- [ ] **Gate 2 — Foundry `v0.3.0` 安装打包与定义校验**：
  - `package-installation.mjs` 成功产出 `ontology.json`、`implementation.mjs`、`installation.json`；
  - `EIGOS_SOLUTION_MANIFEST=... node .../dist/engine/apps/engine.js check` 返回退出码 0，报告预期对象/链接/动作/函数数量及摘要。
- [ ] **Gate 3 — `MDNCompany 0.2.0` 核心闭环回归**：
  - `node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"` 在回环临时 PG17 上全部通过并输出 JSON 验收摘要。
- [ ] **Gate 4 — PA MCP/HTTP 权限硬边界与多入口一致性**：
  - `node mdn-foundry/pa/verify-pa-mcp.mjs "$FOUNDRY_ENGINE_DIR"` 在回环临时 PG17 + 真实 Foundry `v0.3.0` Gateway 上全部通过：
    - Dots / Grok / Hermes 三个只读 MCP 客户端读回完全一致的 `Commitment`、`DeliverableVersion`、`Evidence` 与 `CommitmentStateLog`；
    - 只读 PA 调用写 Action 返回 `403`；
    - 原生 `resource_grants` 缺权返回 `403`；
    - 共享 `owner` 下受控整理 PA 调用 `RecordAcceptance` 返回 `403`，白名单整理动作成功；
    - 经营操作者 `sonic-operator` 正常完成 `RecordAcceptance` 并通过 `list_action_log` + `edit_history` 回读完整 `executor.id` 归因。
- [ ] **Gate 5 — 跨模块契约与事实脱敏一致性**：
  - `CRM-MAPPING-SPEC.md`、`initial-ledger-seed.json`、`ontology.mjs`、`mcp-permissions-matrix.json` 四者在对象名、Provenance 字段、Action 名和权限分级上完全一致；
  - 台账与示例中无编造签约事实、无泄露真实凭据或未脱敏敏感 PII。
- [ ] **Gate 6 — 人工发布批准（非自动）**：
  - 仅在操作者明确确认后，再执行 `git push origin codex/mdn-foundry-company-ontology` 或创建 PR。
