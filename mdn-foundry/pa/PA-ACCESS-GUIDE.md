# Dots / Grok / Hermes 接入 MDN Foundry（PA MCP / SDK 指南）

本指南定义 Dots、Grok、Hermes 等个人/团队 PA 接入 `MDNCompany` 本体（运行于 **MDN Foundry `v0.3.0`**，源码提交 `5b8a42c`）的统一协议、认证与服务端硬权限边界。配套权限矩阵见 [mcp-permissions-matrix.json](mcp-permissions-matrix.json)，自动化端到端验证脚本见 [verify-pa-mcp.mjs](verify-pa-mcp.mjs)。

## 1. 架构总览：多入口共享同一事实底座

Dots、Grok、Hermes 均不维护独立的经营状态副本，也不直接读/写 PostgreSQL 或客户交付目录。三者通过同一个 Foundry `v0.3.0` Gateway 访问当前已激活（active）的 `MDNCompany` release 与 projection：

```mermaid
flowchart LR
    Dots["Dots PA\nclientId: pa-dots-readonly"] --> Gate["Gateway + Action Policy Gate"]
    Grok["Grok PA\nclientId: pa-grok-readonly"] --> Gate
    Hermes["Hermes PA\nclientId: pa-hermes-readonly"] --> Gate
    Curator["受控整理 PA\nclientId: pa-curator-internal"] --> Gate
    Sonic["经营操作者 Sonic\nclientId: sonic-operator"] --> Gate
    Gate --> Host["MDN Foundry v0.3.0 Gateway\nPOST /mcp · /ontology/* · /a2a"]
    Host --> Access["Runtime Access\nOAuth Scopes + resource_grants"]
    Access --> PG[("MDNCompany 专属 PostgreSQL 17\nobjects · links · actions · edit_history")]
```

一致性保障来自引擎本身：
1. **单发布源**：每次读回均绑定同一活动发布哈希 `release` 与定义摘要 `definitionDigest`（可通过 `GET /health` 或 MCP `describe_ontology` 核对）。
2. **对象修订与证据同源**：`Commitment.revision`、`DeliverableVersion.version`、`DeliverableVersion.artifactRef` 及关联 `Evidence`（`sourceRef`、`sourceVersion`、`occurredAt`、`recordedAt`）全部直接从同一 `owner` 视图的 PostgreSQL 投影实时查询，无客户端私有缓存分叉。
3. **写操作原子性与乐观并发**：所有变更必须经过发布后的 Action 提交，带 `requestId` 幂等键和 `expectedRevision` 修订检查；提交后自动落盘 `actions`、`action_changes`、`edit_history` 与 `CommitmentStateLog`。

---

## 2. Foundry `v0.3.0` 真实端点与认证机制

以下路由直接核对自 `MDN-Man-Do-Nothing-Foundry/apps/gateway/host.ts`、`auth.ts` 与 `packages/sdk/`：

### 2.1 Gateway 端点清单

| 协议 | 端点 | 所需 Scope / 认证 | 用途 |
| --- | --- | --- | --- |
| Health / 发现 | `GET /health`、`GET /.well-known/oauth-protected-resource`、`GET /.well-known/agent-card.json` | 公开（无鉴权） | 校验当前 `ontologyRelease`、`definitionDigest` 与 OAuth/A2A 元数据 |
| 身份回查 | `GET /identity` | Bearer Token | 回读 Gateway 解析后的 `{ owner, scopes, clientId }` |
| **MCP（主力 PA 入口）** | **`POST /mcp`**（Streamable HTTP；`GET /mcp` 返回 `405 Allow: POST`） | Bearer Token + 工具级 Scope | 暴露 `describe_ontology`、`query_ontology`、`execute_ontology`、`evaluate_ontology`、`apply_ontology_action`、`ontology_*` 服务工具 |
| HTTP 只读 | `GET /ontology`、`POST /ontology/query`、`POST /ontology/functions` | `ontology:read` | 获取权限裁剪后的定义、查询对象/链接、调用只读 Function |
| HTTP 写入 | `POST /ontology/actions` | `ontology:write` + `apply_action` grant | 提交已发布的 Action（须含 `action`、`requestId`、`input`） |
| HTTP 平台服务 | `POST /ontology/services/:operation` | 按服务区分 `ontology:read` / `ontology:write` | `read_object`、`follow_links`、`list_action_log`、`edit_history`、`execution_trace`、`validate_action` 等 |
| A2A | `POST /a2a`（须带请求头 `A2A-Version: 1.0`） | Bearer Token + `tasks:*` / `ontology:write` | 异步 Agent 任务编排（`SendMessage` / `GetTask` / `CancelTask`） |

> 注意：`host.ts` 强制校验 `Host` 头与 `PUBLIC_URL` 的主机名一致，并拒绝非 `PUBLIC_URL` 的浏览器 `Origin`（返回 `403`）。

### 2.2 认证与 Principal 映射（`apps/gateway/auth.ts`）

生产环境必须使用 `EIGOS_AUTH_MODE=jwt`（仅 `RS256`、`ES256`、`EdDSA`，校验 `exp`、`iat`、`sub`、`tenant_id`、`scope`）：
- `owner = sha256(canonical([issuer, tenant_id, sub]))`
- `scopes = payload.scope.split(/\s+/).filter(Boolean)`
- `clientId = payload.client_id ?? payload.azp`（长度 1–200，**将写入 `actions.executor_id` 与 `edit_history.executor_id` 用于操作者审计归因**）

本地回环隔离验证可使用 `EIGOS_AUTH_MODE=development`（或测试中向 `createHostApp(..., verify)` 注入多 Principal 解析器）。

### 2.3 SDK 接入方式（`@mdn-foundry/sdk`）

Foundry `v0.3.0` 提供两类官方 TypeScript 客户端：
1. **`OntologyClient`（`packages/sdk/client.ts`）**：面向确定性 HTTP 调用（CLI、批处理、内部整理脚本、操作者审计台）：
   ```ts
   import { OntologyClient } from '@mdn-foundry/sdk';

   const client = new OntologyClient({
     baseUrl: 'https://foundry.internal.example',
     token: () => fetchScopedAccessToken('pa-dots-readonly', ['ontology:read']),
     ontology: 'MDNCompany',
   });

   const { items: commitments } = await client.query({ type: 'Commitment', where: { state: 'in_review' } });
   ```
2. **`PersonalAgentClient`（`packages/sdk/pa-client.ts`）**：面向 PA 客户端，其中 `query()` 直接使用 `@modelcontextprotocol/client` 的 `StreamableHTTPClientTransport` 连接 `${baseUrl}/mcp` 调用 `query_ontology`，A2A 任务通过 `/a2a` 提交。

---

## 3. Dots / Grok / Hermes 接入配置与标准查询流

### 3.1 身份与 Scope 分配

三个 PA 入口在默认只读模式下**必须各自使用独立的 OAuth Client ID**（便于审计与单端吊销），但读取同一个公司台账 `owner`：

| 入口 | 推荐 `clientId` | OAuth `scopes` | 写 Action 行为 |
| --- | --- | --- | --- |
| Dots（只读） | `pa-dots-readonly` | `ontology:read` | 服务端返回 `403`；可调用 6 个只读经营查询函数（`GetExecutiveOverview` 等） |
| Grok（只读） | `pa-grok-readonly` | `ontology:read` | 服务端返回 `403`；可调用 6 个只读经营查询函数（`GetExecutiveOverview` 等） |
| Hermes（只读） | `pa-hermes-readonly` | `ontology:read` | 服务端返回 `403`；可调用 6 个只读经营查询函数（`GetExecutiveOverview` 等） |
| 内部整理助手（受控） | `pa-curator-internal` | `ontology:read ontology:write` | 仅放行 7 个内部整理 Action（`RecordWorkItem` / `UpdateWorkItemStatus` / `RecordDependency` / `ResolveDependency` / `RecordDecision` / `PublishProjectSummary` / `SubmitDeliverable`）；`RecordAcceptance`、`ResolveDecision` 及商业/款项/CRM Action 一律返回 `403` |
| Sonic（经营操作者） | `sonic-operator` | `ontology:read ontology:write tasks:read tasks:write` | 完整 21 个经营 Action 写权限 + `RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` 独占权限 + 全量审计回读 |

### 3.2 MCP 客户端配置模板（Dots / Grok / Hermes 通用）

任何支持 MCP Streamable HTTP（`POST /mcp`）的宿主（Dots / Grok / Hermes）均可采用同一配置结构，仅替换独立颁发的 Bearer Token：

```json
{
  "mcpServers": {
    "mdn-company": {
      "transport": "streamable-http",
      "url": "https://<gateway-host>/mcp",
      "headers": {
        "Authorization": "Bearer ${MDN_PA_READONLY_TOKEN}"
      }
    }
  }
}
```

### 3.3 推荐只读查询流（确保版本与证据一致）

1. **发现当前定义与摘要**：调用 `describe_ontology`（不带参数获取目录索引和 `definition` 摘要，或带 `names: ["Project", "Commitment", "DeliverableVersion", "Evidence", "AcceptanceReview"]` 读取精确字段契约）。
2. **读取在办承诺**：调用 `query_ontology`，例如：
   ```json
   {
     "query": {
       "type": "Commitment",
       "where": { "state": "in_review" }
     }
   }
   ```
3. **调用 `MDNCompany 0.2.0` 只读经营查询函数（无需写权限，仅需 `ontology:read`）**：通过 MCP `evaluate_ontology`（或 HTTP `POST /ontology/functions`）一键拉取经营首页五问：
   - `GetExecutiveOverview`（聚合全部经营指标与待办）
   - `ListPendingDecisions`（待决定事项）
   - `ListAttentionCommitments`（未兑现且受阻或临近到期的承诺）
   - `ListActiveOpportunities`（推进中商机）
   - `ListPendingAcceptances`（已内部验证、等待正式验收的交付版本）
   - `ListOwnedProductsAndAssets`（自有产品目标与公司资产台账）
4. **沿图关系回查当前版本与证据**：调用 `ontology_follow_links`（或使用 `execute_ontology` 在单次只读 Code Mode 中组合最多 12 次查询，减少多轮往返）：
   - `Commitment` → `scopeEvidence`（范围确认来源 `confirmed_scope`）
   - `Commitment` → `deliveryVersions`（全部交付版本与 `currentDeliveryId`）
   - `DeliverableVersion` → `verification`（内部验证证据 `internal_verification`）
   - `DeliverableVersion` → `review` → `decisionEvidence`（独立验收结论与 `acceptance_decision` 证据）
   - `Commitment` → `stateLogs`（`CommitmentStateLog` 流程状态变迁）与 `Decision` → `statusLogs`（`DecisionStatusLog`）
5. **回答用户时必须附带**：`Commitment.revision`、当前 `DeliverableVersion.version` 与 `artifactRef`、以及对应 `Evidence.sourceRef` / `sourceVersion` / `occurredAt`。若无独立 `acceptance_decision` 证据，**不得**将内部验证表述为“客户已验收”。

---

## 4. 服务端硬边界：为什么绝不能只靠 Prompt 限制 PA 权限

仅在 System Prompt 或 Agent 指令中写“请勿调用 `RecordAcceptance` / 请勿修改数据”**不是安全控制**：
- 外部文档、邮件、聊天记录或客户消息可能触发间接提示词注入（Indirect Prompt Injection）；
- 长对话上下文压缩后，模型可能遗忘软约束或误判工具语义；
- 不同 PA 宿主（Dots / Grok / Hermes）的插件层或重试逻辑可能直接拼装工具调用参数。

因此，所有权限边界必须在服务端强制执行，形成**三层纵深防御**（详见 [mcp-permissions-matrix.json](mcp-permissions-matrix.json)）：

1. **第一层：OAuth Transport Scopes（Gateway 硬门禁）**
   - 只读 PA 的 Token 仅包含 `ontology:read`，不含 `ontology:write` 与 `tasks:write`。
   - 调用 `POST /ontology/actions`、MCP `apply_ontology_action` / `complete_with_action` / `create_scenario` 或任何写 `ontology_*` 服务时，Gateway 在进入 runtime 前直接执行 `requireScope(p, 'ontology:write')` 并返回 **`403`**（MCP 返回 `isError: true` 且 `structuredContent.status = 403`）。
   - 同时，缺少 `ontology:write + tasks:write` 时，`host.ts` 根本不会为该会话注册 `execute_ontology_action` 工具。

2. **第二层：Foundry Runtime `resource_grants`（PostgreSQL 细粒度资源授权）**
   - `packages/runtime/access.ts` 对每次读/写逐项核验 `view_definition`、`view_objects`、`view_property`、`execute_function`、`apply_action` 与 `dispatch_source`。
   - 若主体缺少 `apply_action` on `MDNCompany/action/RecordAcceptance`，即使拥有 `ontology:write`，`Access.action()` 仍会抛出 `PermissionDenied`（**`403`**）。
   - 敏感对象或字段可进一步在 PostgreSQL 配置 `object_policies`（如按 `disclosureLevel` 过滤 `ProjectSummary`）和 `property_security`（屏蔽敏感字段）。

3. **第三层：共享 Owner 场景下的 Gateway Action Policy Gate（针对 `v0.3.0` 架构边界的显式加固）**
   - **如实记录 Foundry `v0.3.0` 的当前边界**：在 `v0.3.0` 中，`objects.owner` 与 `resource_grants.subject` 均以 `principal.owner` 为键（且开启 `EIGOS_ENFORCE_OWNER_RLS=true` 后由 PG RLS 强制按 `owner` 隔离）。
   - 这意味着：如果受控整理 PA（`pa_curator`）与经营操作者（`operator`）需要在**同一个公司台账 `owner`** 上协作（整理 PA 为 Sonic 的项目创建/更新 `WorkItem`、附加内部 `Evidence` 或提交内部草案），仅靠 `resource_grants` 无法把同一个 `owner` 拆成两套 `apply_action` 集合。
   - **当前推荐落地方式（零引擎魔改、立即可用）**：在 Foundry Gateway 入口层挂载基于 [mcp-permissions-matrix.json](mcp-permissions-matrix.json) 的服务端 Policy Gate（Express 中间件或前置 `agentgateway` 策略层），按已验证的 `(clientId, scopes)` 解析角色：
     - `pa_curator` 仅放行白名单内的内部整理 Action；任何不在白名单内的 Action（尤其是 `RecordAcceptance`、`RegisterProject`、`RecordCommitment` 及商业/外部变更动作）在 HTTP `/ontology/actions`、批量 `/ontology/services/apply_action_batch`、MCP `apply_ontology_action` / `complete_with_action` / `execute_ontology_action` 以及 `/a2a` 上一律直接返回 **`403`**。
   - **后续演进路径**：待公司进入多成员协作阶段，可结合 Foundry 原生的 **Scenario Review**（`create_scenario` → `invite_scenario_reviewers` → 操作者 `ApproveAndMergeScenarioReview`）或引擎层将 `workspace/tenant` 与 `principal.subject` 解耦，使跨身份协作和原生按用户 `resource_grants` 一体化。

4. **对外副作用隔离红线**
   - 即使操作者具备 `MDNCompany` 写权限，对外发送消息/邮件、商务条件变更、生产环境发布仍须遵守 `AGENTS.md` 与 Foundry `dispatch_source` + `ActionConfirmation`（`webhookApprovalCapability`）审批机制，绝不因 PA 接入而自动获得对外执行权。

---

## 5. 经营操作者（Sonic）审计回读方式

Foundry `v0.3.0` 在 Action 提交事务内原子记录审计证据，操作者（需 `ontology:read`，追踪执行链还需 `tasks:read`）可通过四条互补路径回读：

| 审计维度 | HTTP 端点 | MCP 工具 | 回读字段与核查点 |
| --- | --- | --- | --- |
| **Action 流水** | `POST /ontology/services/list_action_log` | `ontology_list_action_log` | `release`、`items[].{ requestId, action, appliedAt, executorKind }`；核查是否出现异常 Action 或非预期 release 写入 |
| **对象级变更与执行者归因** | `POST /ontology/services/edit_history` | `ontology_edit_history` | 传 `{ object: { type, id } }`；逐修订回读 `before` / `after` 属性快照、`action`、`requestId` 与 **`executor: { kind, id }`（其中 `id` 即发起请求的 `clientId`）**，精确区分是 `pa-curator-internal` 还是 `sonic-operator` 所写 |
| **因果执行追踪** | `POST /ontology/services/execution_trace` | `ontology_execution_trace` | 传 `{ requestId }` 或 `{ taskId }`（需 `ontology:read + tasks:read`）；追查关联 Scenario、审批快照、外部 Source 调用及读取依赖 |
| **Machinery 流程日志** | `POST /ontology/query`（`type: "CommitmentStateLog"`） | `query_ontology` / `ontology_follow_links`（`stateLogs`） | 核对承诺每次状态跃迁（`open → in_review → needs_changes → fulfilled`）的顺序与绑定 `release` |

---

## 6. 自动化端到端验证

运行 [verify-pa-mcp.mjs](verify-pa-mcp.mjs) 即可在回环临时 PostgreSQL 17 + 真实 Foundry `v0.3.0` Gateway（含真实 MCP Streamable HTTP 客户端）上复现全部验收场景：

```sh
# 方式 A：脚本自动拉起并清理临时 Docker postgres:17 容器
node mdn-foundry/pa/verify-pa-mcp.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine

# 方式 B：复用已启动的回环临时 PG17（口令须为 synthetic-only）
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:5432/postgres" \
  node mdn-foundry/pa/verify-pa-mcp.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine

# 方式 C：指定外部/集成后的 mdn-foundry 目录（兼容 0.1.0 与 0.2.0）
node mdn-foundry/pa/verify-pa-mcp.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine /path/to/mdn-foundry
```

验证覆盖：
1. Dots / Grok / Hermes 三个独立只读 MCP 客户端读回完全一致的 `Commitment`、`DeliverableVersion`、`Evidence` 与 `CommitmentStateLog`；
2. 三个只读 PA 在 HTTP `/ontology/actions` 与 MCP `apply_ontology_action` / `create_scenario` 上均被服务端 `403` 拒绝；
3. Foundry `v0.3.0` 原生 `resource_grants` 缺少 `apply_action:MDNCompany/action/RecordAcceptance` 时直接返回 `403`；
4. 共享公司台账的受控整理 PA 允许执行白名单内部整理动作，但调用 `RecordAcceptance` 在 HTTP 与 MCP 均被 `403` 拒绝；
5. 经营操作者 `sonic-operator` 正常完成 `RecordAcceptance`，三只读 PA 立即读回 `fulfilled` 与独立验收证据，操作者通过 `list_action_log` 与 `edit_history` 回读完整 `executor.id`（`clientId`）归因。
