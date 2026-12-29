# MDN Ontology MCP Gateway (`mdn` — Palantir OMCP Architecture)

遵循 **Palantir Ontology MCP (OMCP)** 架构设计的统一本机 MCP 网关（`http://127.0.0.1:4782/mcp`），将两套物理隔离的 Foundry Ontology（`MDNCompany` 与 `PersonalLife`）以**声明式 App Scope + 调用方身份传播 + 非提权上游凭据绑定**暴露给 **Hermes**、**Codex** 及最小权限 PA 客户端。

## 每个任务先看本体

初始化说明按调用身份列出可用域和安装版本。先调用 `mdn_ontology_overview` 并指定任务对应的域，核对 `definitionDigest` 和上游 `health.definitionDigest`。无目录权限时，只按 `tools/list` 给出的工具和绑定工作。缺少当前对象或必要依据时停止写入。

- `objectTypes[].paths` 给出关系名、方向、目标类型和可直接用于 `get_object.followLinks` 的端名 `end`。例如从商机沿 `organization` 到组织，从组织沿 `opportunities` 返回商机。
- `objectTypes[].interfaces` 列出本对象的接口属性、关系端和当前身份能使用的动作映射。跨类型 SQL 查询仍以 `sqlTool.interfaces` 为准。目录只含定义，行和属性值权限由上游在读取时检查。
- `actionTools[].bindings` 和工具描述提示对象参数的目标类型。先读当前业务事实，再按具体工具的参数约束和审批要求执行。启用 `includePropertyDetails: false` 时省略属性、路径和接口明细。

网关在每次派发业务动作或创建 Scenario 前，单独请求对应上游的健康信息，重新核对本地路由及上游凭据，HTTP 请求还会复核调用身份。不能确认活动定义与安装定义一致时返回 `503 ONTOLOGY_DEFINITION_UNAVAILABLE`，不派发写入。这个检查无需额外的对象查询或新的调用参数。发现和执行分属两次请求，网关无法证明外部模型读过返回值，也不能替代上游提交时的权限与版本校验。

## 核心安全与架构边界

1. **有效权限交集模型（`Caller Permission ∩ App Scope ∩ Upstream Authorization`）**：
   - 每个 Bearer Token 解析为结构化调用主体 `principal = { alias, clientId, role, ontologies, allowedTools, deniedTools, upstreamTokens, upstreamAliases }`。
   - 合法角色严格限定为 `'viewer' | 'reviewer' | 'operator'`，未知或缺失角色一律 **Fail-Closed（403）** 拒绝；非 `operator` 令牌若省略 `ontologies` 默认回退为空集 `[]`（Fail-Closed），仅本地既有 `operator` 令牌在省略 `ontologies` 时兼容保留 `['company', 'personal']`。
   - 命名空间与角色过滤同时作用于发现面（`tools/list`、`mdn_ontology_overview`）与执行面（`tools/call`）：
     - 未授权 `'personal'` 的调用方在 `tools/list` 与 `mdn_ontology_overview` 中完全不可见任何 `personal_*` 工具或个人本体元数据；手写调用 `personal_*` 或 `mdn_ontology_overview({ ontology: 'personal' })` 直接返回 `403`（`isError: true`），对 `:4781` 发起 **0 次**上游请求（`'company'` 对称同理）。
     - `viewer`（只读）禁止发现或执行任何 `Action` 工具（如 `company_RecordAcceptance`、`company_ResolveDecision`）及受限查询（`restrictedQueries`，默认包含 `GetExecutiveOverviewIncludingRestricted`）。
     - `reviewer` 仅允许读取及携带 `_scenarioId` 进行 Scenario 提案暂存（禁止直接修改实时账本状态），并可通过 `allowedTools` / `deniedTools` 进一步收敛工具白名单/黑名单。
   - 提供只读 `mdn_whoami` 工具并在 `mdn_ontology_overview` 中回传 `caller: { clientId, role, ontologies }` 供客户端与验收测试自检。

2. **非提权上游凭据选择（严禁静默回退 `operator`）**：
   - 网关转发至 `:4780`（`MDNCompany`）或 `:4781`（`PersonalLife`）时按严格顺序解析上游 Token：
     1. `principal.upstreamTokens[ontology]`（显式直绑凭据，非 `operator` 禁止绑定上游 `operator` 凭据）；
     2. `principal.upstreamAliases[ontology]` 在上游 `tokens.json` 中的映射；
     3. `principal.clientId` 或 `principal.alias` 在上游 `tokens.json` 中的键名或 `record.clientId` 匹配（直接对接 `:4780` `resident-host.mjs` + `mcp-permissions-matrix.json` 的各 PA 独立凭据，如 `pa-sales-readonly`、`pa-hermes-readonly`、`pa-curator-internal`）；
     4. `principal.role` 在上游 `tokens.json` 中的同名条目（如 `viewer` / `reviewer`）；
     5. **仅当** `principal.role === 'operator'`（且非受限 PA `clientId`）且授权该本体时，才允许使用 `up.tokenAlias`（`operator`）。任何非 `operator` 调用方若在步骤 1–4 未命中非 `operator` 上游凭据，立即 **Fail-Closed（403 / `isError: true`）** 拒绝，绝不回退 `operator`。
   - 每次上游调用均透传 `x-mdn-caller-client-id` 与 `x-mdn-caller-role` 请求头，并输出脱敏结构化审计日志（包含 `clientId`、`role`、`tool`、`ontology`、`upstreamAliasUsed`）。

3. **业务消费（OMCP）与平台运维（PMCP）分离 & `/health` 最小披露**：
   - 明确移除任意 JS 代码执行（`execute_ontology` / `execute_action`）、底层运维工具及泛型元工具；自动依据 [`app-scopes.json`](app-scopes.json) 与已发布 `ontology.json` 编译强类型工具。
   - 未携带有效 Bearer Token 时，`GET /health` 仅返回最小状态 `{ ok, service: "mdn-mcp", status }`（200/503），不泄露 `definitionDigest`、`releaseId`、本体版本或上游地址；携带有效 Bearer Token 时仅返回 `principal.ontologies` 授权范围内的详情。
   - `get_object.followLinks` 接受目录里的 Link apiName，例如 `OpportunityOrganization`，也接受已有的关系端名 `organization`，结果以请求中提供的名字为键。自关联的 apiName 使用目录公布的出端，反向遍历使用反向关系端名。有效关系没有目标时返回空数组，未知关系或发布定义摘要不匹配时在该键下返回错误。

4. **读取并发与过载处理**
   - 每个本体独立限制 8 个对象点读、2 个重查询。带有效关联遍历的对象读取按重查询计。写入、场景操作和健康探针不占这些读取名额。
   - 等候的读取按 `clientId` 轮转，同一身份依到达顺序派发。每个身份最多等候 64 个点读、12 个重查询，每域两类队列的总上限分别为 128 和 24。每个队列按 HTTP 批次计入请求体大小，单身份最多 8 MiB，所有身份合计最多 16 MiB。
   - 每次读取进入限流队列后，累计等候最多 2 秒，并受上游剩余时间限制。纯点读大批次按域逐项取用空闲名额，尚未取出的项与整批共享上游截止时间。取出前的批内等待计入审计 `queueWaitMs`，不计入限流队列的 2 秒预算。
   - 满载或排队过期时工具返回 `429 ONTOLOGY_READ_BUSY`。断连释放等候名额，已派发的上游请求不重放。排队后重新核对调用身份、工具路由和上游凭据绑定。

## `~/.mdn-mcp/tokens.json` 令牌配置示例

```json
{
  "schemaVersion": "2.0.0",
  "tokens": {
    "hermes": {
      "token": "mdn_mcp_...",
      "clientId": "mdn-hermes-operator",
      "role": "operator",
      "ontologies": ["company", "personal"]
    },
    "company-sales-viewer": {
      "token": "mdn_mcp_...",
      "clientId": "pa-sales-readonly",
      "role": "viewer",
      "ontologies": ["company"],
      "upstreamAliases": { "company": "sales-readonly" },
      "allowedTools": [
        "mdn_whoami",
        "mdn_ontology_overview",
        "company_query_objects",
        "company_get_object",
        "company_ListActiveOpportunities"
      ]
    }
  }
}
```

## 测试、运维与验收命令

```bash
# 运行独立自动化安全与权限交集测试套件（临时目录 + Mock 上游网关）
node --test mdn-mcp/gateway.test.mjs

# 部署 / 刷新 OMCP 网关与结构化 Token 清单（自动保留已有 Token 与自定义受限客户端）
node mdn-mcp/setup-mdn-mcp.mjs

# 端到端 OMCP 架构、安全边界与双本体实盘校验
node mdn-mcp/verify-mdn-mcp.mjs

# 客户端连接检查
hermes mcp test mdn
codex mcp get mdn
```
