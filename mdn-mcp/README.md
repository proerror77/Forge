# Unified MDN Ontology MCP Gateway (`mdn`)

将两套物理隔离的 Foundry Ontology（`MDNCompany 0.3.0` 与 `PersonalLife 1.0.0`）聚合挂载到统一的本机 Streamable HTTP MCP 网关 `http://127.0.0.1:4782/mcp`，供 **Hermes** 与 **Codex** 直接使用。

## 架构与隔离边界

- **统一入口**：`http://127.0.0.1:4782/mcp`（LaunchAgent：`com.mandonothing.mdn-mcp.gateway`，仅绑定回环 `127.0.0.1` + `Host` 白名单 + Bearer Token 校验）。
- **底层双库物理隔离**：
  - `company_*` → `http://127.0.0.1:4780/mcp`（`MDNCompany 0.3.0`，PG schema `eigos_v030`，使用 `~/.mdn-company/tokens.json` 的 `operator` 凭据）。
  - `personal_*` → `http://127.0.0.1:4781/mcp`（`PersonalLife 1.0.0`，PG schema `eigos_personal_v100`，使用 `~/.mdn-personal/tokens.json` 的 `operator` 凭据）。
- **27 个清晰工具 + 全量 176 工具直通**：
  - `mdn_list_ontologies`：查看两套本体实时状态与命名空间说明。
  - `company_*`（12 个高频读写工具）与 `personal_*`（12 个高频读写工具）。
  - `mdn_list_upstream_tools` + `mdn_call_upstream_tool`：按需发现并调用任一本体全部 176 个 Foundry Operator 工具（含审计日志、Scenario 审批、Machinery、Indexing、语义检索等），避免 352 工具撑爆上下文或触发客户端工具数上限。

## 运维与验收命令

```bash
# 安装 / 更新并重启 LaunchAgent
node mdn-mcp/setup-mdn-mcp.mjs

# 端到端健康、安全与双本体读写权限验证
node mdn-mcp/verify-mdn-mcp.mjs

# 客户端连接检查
hermes mcp test mdn
codex mcp get mdn
```

> **安全红线**：本目录与 Git 仓库不含任何 Token；所有运行时文件与凭据均保存在 `~/.mdn-mcp/`（目录 `700`，凭据与客户端配置 `600`）。
