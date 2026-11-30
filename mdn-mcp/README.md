# MDN Ontology MCP Gateway (`mdn` — Palantir OMCP Architecture)

遵循 **Palantir Ontology MCP (OMCP)** 架构设计的统一本机 MCP 网关（`http://127.0.0.1:4782/mcp`），将两套物理隔离的 Foundry Ontology（`MDNCompany 0.3.0` 与 `PersonalLife 1.0.0`）以**声明式 App Scope + 领域强类型工具**暴露给 **Hermes** 与 **Codex**。

## 为什么符合 Palantir OMCP 架构

1. **业务消费（OMCP）与平台运维/构建（PMCP）严格分离**：
   - `mdn` 仅面向业务消费（查询对象、调用领域 Query Function、提交受控 Action Type）。
   - **明确移除**：任意 JS 代码执行（`execute_ontology` / `execute_action`）、176 个底层引擎运维/迁移工具后门，以及泛型 `apply_action` / `evaluate_ontology` 元工具。
2. **领域强类型工具自动编译（零 Schema 漂移）**：
   - 网关直接读取现网已发布的 `~/.mdn-company/installation/ontology.json` 与 `~/.mdn-personal/installation/ontology.json`，依据 [`app-scopes.json`](app-scopes.json) 自动把每个授权的 Query Function 和 Action Type 编译成带真实 JSON Schema 参数与 MCP `annotations` 的独立工具（如 `personal_ScheduleEvent`、`personal_GetPersonalDailyBriefing`、`company_AdvanceOpportunityStage`、`company_GetExecutiveOverview`）。
3. **App-Scoped Object Reader**：
   - 每个本体仅提供 `*_query_objects` 与 `*_get_object`（支持同时 `followLinks`），`objectType` 受枚举与服务端白名单双重限制，隐藏支持类型（如 `ExternalSyncRecord`）和内部状态日志默认不可见且 Fail-Closed 拒绝。
4. **双库物理隔离与回环安全边界**：
   - `company_*` → `http://127.0.0.1:4780/mcp`（`MDNCompany 0.3.0`，PG `eigos_v030`）
   - `personal_*` → `http://127.0.0.1:4781/mcp`（`PersonalLife 1.0.0`，PG `eigos_personal_v100`）
   - 仅监听 `127.0.0.1:4782` + `Host` 白名单 + Bearer Token 鉴权（`~/.mdn-mcp/` 权限 `700`，凭据 `600`）。

## 运维与验收命令

```bash
# 部署 / 刷新 OMCP 网关与 App Scope 清单（自动保留已有 Token）
node mdn-mcp/setup-mdn-mcp.mjs

# 端到端 OMCP 架构、安全边界与双本体实盘校验
node mdn-mcp/verify-mdn-mcp.mjs

# 客户端连接检查
hermes mcp test mdn
codex mcp get mdn
```
