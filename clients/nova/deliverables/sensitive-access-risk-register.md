# NOVA Sensitive Access Risk Register

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 用途：记录在项目沟通、GitLab / Multica、部署与自动化过程中观察到的敏感访问风险。
>
> 原则：本文件不记录真实 token、cookie、AK/SK、password、session、可直连内网 IP 或完整访问 URL；只记录类别、风险、证据入口、处置建议和 owner。

---

## 1. 处理原则

群组、任务记录或自动化日志中如果出现 token、cookie、API key、内网 IP、服务入口、GitLab URL、Multica URL、Kubernetes endpoint、云资源标识等资料，不应复制到顾问交付包。

正确处理方式是：

1. 将真实值保留在客户受控系统中。
2. 在交付文件中记录证据入口和风险类别。
3. 对 token / key / session 进行 rotation。
4. 将长期凭证改为短期凭证或受控 service account。
5. 将 Agent 可用 CLI 包进 Tool Broker / Sandbox / Policy Gate。
6. 对外文档使用遮罩格式，例如 `token: ****abcd`、`10.x.x.x`、`172.x.x.x`、`internal-gitlab.example`。

---

## 2. 当前观察到的风险类别

| 风险类别 | 当前观察 | 风险 | 建议处置 |
| --- | --- | --- | --- |
| Token / API key 在群组可见 | 群组讨论中曾出现可被看到的 token / key 类资料 | 可能被复制、转发、进入截图或 Agent 上下文 | 立即 rotation；后续只通过 secret manager / GitLab protected variables 管理 |
| Cookie / session 信息外显 | 自动化或调试过程中可能出现 session / cookie 片段 | 可被误用为登录态或接口调用凭据 | 清理历史消息中的敏感片段；缩短 session TTL；启用重新登录或 revoke |
| 内网 IP / 服务地址外显 | 群组中可见内部服务 IP、端口或访问入口 | 暴露内部拓扑、部署方式和攻击面 | 对外交付只记录 `internal service endpoint`；真实地址保留在客户 CMDB / GitLab / Multica |
| GitLab / Multica 内部 URL 外显 | 项目执行需要共享入口 | 如进入外部文档，会扩大访问面 | 交付文件只记录 evidence source，不写完整 URL；由客户 owner 控制访问 |
| Agent CLI 权限边界不清 | Agent 需要调用 git、docker、kubectl、helm、aliyun 等 CLI | 可能误用生产凭证或执行高风险命令 | 通过 Tool Broker、命令 allowlist、短期凭证、环境隔离和审计日志控制 |
| CI/CD variables 管理不统一 | token 可能分散在脚本、群组、runner 或手动配置中 | 无法审计、无法快速 revoke | 收敛到 GitLab protected / masked variables 或云端 secret manager |

---

## 3. 建议的访问治理模型

```text
Human / Agent
  ↓
GitLab Issue / MR
  ↓
Policy Gate
  ↓
Tool Broker
  ↓
Ephemeral Runner / Sandbox
  ↓
Short-lived Credential
  ↓
Audit Log
```

这个模型的关键不是禁止 Agent 使用工具，而是让所有工具调用都进入受控路径。

---

## 4. 凭证管理建议

| 对象 | 建议 |
| --- | --- |
| GitLab token | 使用 project / group scoped token；最小权限；定期 rotation；启用 masked / protected variables |
| Multica access token | 不放入群组或 repo；通过受控配置或 secret manager 注入 |
| Cloud AK/SK | 不给 Agent 裸 AK/SK；改用 RAM role、STS、短期凭证和 action allowlist |
| Kubernetes credential | 使用 namespace-scoped service account；dev / staging / prod 分离 |
| Docker registry credential | 放入 GitLab CI variables；只允许 runner 在 build / deploy job 中读取 |
| Webhook secret | 使用独立 secret；出现外显后立即 rotate |
| Session / cookie | 不用于自动化长期凭证；出现外显后 revoke / expire |

---

## 5. IP / 服务入口记录建议

内部 IP、端口和服务入口可以在客户自己的 CMDB、GitLab wiki、Multica 管理记录或私有运维文档中保留，但不建议写入顾问交付正文。

交付文件建议使用以下格式：

| 资产类别 | 交付文件写法 | 真实值保存位置 |
| --- | --- | --- |
| GitLab 私有入口 | `Customer private GitLab` | 客户 GitLab / 内部文档 |
| Multica 私有入口 | `Customer private Multica` | 客户 Multica / 内部文档 |
| 内网服务 IP | `internal service endpoint` | 客户 CMDB / 运维文档 |
| K8S API endpoint | `Kubernetes control-plane endpoint` | 客户云账号 / 运维文档 |
| Staging URL | `staging environment URL` | 客户 GitLab environment / Multica trace |

---

## 6. 后续行动清单

| 优先级 | 行动 | Owner |
| --- | --- | --- |
| P0 | 对群组中曾出现的 token / API key / webhook secret / cookie 做 rotation 或 revoke | 客户 technical owner |
| P0 | 确认 production 凭证没有进入 Agent 上下文、群组截图、repo 或 CI log | 客户 security / technical owner |
| P1 | 将 CI/CD 凭证收敛到 GitLab protected / masked variables | DevOps / technical owner |
| P1 | 建立 Agent CLI allowlist / denylist | Consultant + technical owner |
| P1 | 为 Agent runner 建立 dev / staging / prod 权限隔离 | DevOps / technical owner |
| P2 | 建立敏感信息外显处理 SOP：发现、截图、撤回、rotate、记录、复盘 | Project owner |
| P2 | 在 `CLAUDE.md` / `AGENTS.md` 中加入“不得输出、复制、总结真实 secrets / internal endpoints”规则 | Consultant |

---

## 7. 对客户说明口径

> 本周项目沟通中已经观察到 token、访问入口和内部服务信息可能在群组或调试上下文中可见。交付文件不会复制这些真实值，而是将其作为敏感访问治理风险记录下来。建议客户对已外显凭证执行 rotation / revoke，并将 GitLab CI/CD、Multica、云资源和 Agent CLI 权限统一收敛到 protected variables、secret manager、Tool Broker、Sandbox 和 Policy Gate 中。
