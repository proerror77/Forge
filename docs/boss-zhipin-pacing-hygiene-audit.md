# Boss Zhipin 本地节流与合规健康审计报告（Item #96）

> **审计边界声明（严格只读、零绕过）**
> 本报告基于对本地配置文件与运行日志的 **100% 只读审计** 完成，未对 `~/Documents/boss-zhipin/`、`~/Library/Application Support/boss-auto-zhipin/` 或任何线上账号做任何修改，也未向 `zhipin.com` 发起任何网络请求。
> 本报告**不提供、不讨论、不建议**任何验证码破解、风控绕过、登录墙绕过或反检测伪装技术；所有建议严格限定在**保守人工节奏节流、工作时段约束、熔断止损与治理架构优化**范畴。

---

## 1. 执行摘要

截至 **2026-12-09 03:04:01 Asia/Shanghai (CST)**，本地 Boss Zhipin 助手的 `ledger.json` 中 `siteHealth` 已处于 **`restricted`（reason: `访问受限`）** 状态。

通过对 `~/Library/Application Support/boss-auto-zhipin/config.local.json`、`data/events.jsonl`（2026-11-28 至 2026-12-09 共 617 条事件）及 `~/Documents/boss-zhipin/engine/` 源码的只读对照审计，确认触发 `访问受限` 的四个直接实证根因：

1. **全天候 24/7 无静默时段运行**：`config.local.json` 将 `automation.activeHours` 设为 `{ start: 0, end: 0, timeZone: "Asia/Shanghai" }`，覆盖了引擎默认 `08:00–22:00`，触发 `automation_budget.js` 中 `start === end` 恒真分支，导致脚本在 **凌晨 00:38、01:00、03:02–03:04 CST** 持续运行并直接触发风控。
2. **日均与单轮投递上限过高、冷却过短**：`dailySuccessfulAppliesTarget: 150`、`maxAppliesPerTick: 50`、`maxAppliesPerRun: 120`，且将轮次冷却 `cooldownMs` 从引擎默认 **20 分钟（1,200,000 ms）** 压低至 **3 分钟（180,000 ms）**。单日最高达 **153 次投递动作**（2026-12-07：87 applied + 17 failed + 49 revived）。
3. **固定 ~40 秒机械节拍（Jitter 归零缺陷 + 重复复活投递）**：`userscript/boss-copilot.user.js`（L3929–3933）用 `Math.max(10..14s, minApplicationIntervalMs/1000)` 计算间隔，因 `minApplicationIntervalMs = 30000`（30s）恒大于 10–14s 随机值，**彻底抹除了随机抖动**；叠加 5s 轮询与页面开销，形成近乎精确的 **39.4s–40.3s 节拍器脉冲**，并产生了 **210 次 `application_revived` 重复复活投递**。
4. **遇风险提示后过早恢复运行**：在 2026-12-07 09:51:05 CST 出现 `验证码` 后仅 **19 秒**（09:51:24 CST）即切回 `healthy` 并继续高频投递；2026-12-01 出现 `site_response_business_rejected` 后仅 **1 分 47 秒**即恢复，缺乏长冷却熔断机制。

---

## 2. 实证运行日志分析（`events.jsonl`）

### 2.1 审计数据源（只读）

| 数据源 | 观察规模 | 关键发现 |
| --- | --- | --- |
| `config.local.json` | 323 行 | `activeHours: 0–0`、`cooldownMs: 180000`、`dailySuccessfulAppliesTarget: 150`、`maxAppliesPerTick: 50`、`maxAppliesPerRun: 120` |
| `data/events.jsonl` | 617 条事件（11-28 至 12-09） | `application_updated: 363`、`application_revived: 210`、`site_health_updated: 12`、`pause_notify: 9`、`manual_recovery_confirmed: 4` |
| `data/ledger.json` | `siteHealth` 快照 | `status: "restricted"`, `reason: "访问受限"`, `restrictedAt: "2026-12-08T19:04:01.102Z"`（即 `2026-12-09 03:04:01 CST`） |
| `engine/lib/automation_budget.js` | 258 行 | `if (hours.start === hours.end) return true;`（L50）；默认 `minApplicationIntervalMs: 30000`、`cooldownMs: 1200000`、`maxApplications: null` |
| `engine/userscript/boss-copilot.user.js` | 4,341 行 | L3929–3933 节流计算抹除随机抖动；`scanTimer = setInterval(scan, 5000)`（L4264） |

### 2.2 按日活动量与风险触发统计（Asia/Shanghai）

| 日期 (CST) | `applied` | `failed` | `revived` | 合计投递动作 | 凌晨事件 (00:00–06:59) | `restricted` 次数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2026-11-28 | 25 | 2 | 15 | 42 | 0 | 0 |
| 2026-11-29 | 30 | 2 | 57 | 89 | 0 | 0 |
| 2026-11-30 | 0 | 0 | 0 | 0 | **2** | **1**（00:38 `安全验证`） |
| 2026-12-01 | **81** | 8 | 43 | **132** | 0 | **1**（13:34 `site_response_business_rejected`） |
| 2026-12-02 | 52 | 2 | 14 | 68 | 0 | **1**（19:48 `安全验证`） |
| 2026-12-03 | 0 | 0 | 0 | 0 | **4** | **2**（01:00 业务拒收 → 01:01 `访问受限`） |
| 2026-12-07 | **87** | **17** | **49** | **153** | 0 | **1**（09:51 `验证码`） |
| 2026-12-08 | 46 | 9 | 32 | 87 | 0 | 0 |
| 2026-12-09 | 0 | 2 | 0 | 2 | **6** | **2**（03:03 业务拒收 → 03:04 `访问受限`） |

### 2.3 站点限制事件完整时间线（CST）

1. **2026-11-30 00:38:24 CST** — `restricted`（`安全验证`）← 午夜时段触发
2. **2026-12-01 13:34:07 CST** — `restricted`（`site_response_business_rejected`）→ **1 分 47 秒后**（13:35:54）恢复 `healthy`，当日累计 132 次动作
3. **2026-12-02 19:48:40 CST** — `restricted`（`安全验证`）→ 22:08:59 恢复 `healthy`
4. **2026-12-03 01:00:56 CST** — `restricted`（`site_response_business_rejected`）→ **6 秒后**（01:01:02）升级为 `访问受限` ← 凌晨 1 点触发
5. **2026-12-07 09:51:05 CST** — `restricted`（`验证码`）→ **19 秒后**（09:51:24）恢复 `healthy`，当日累计 153 次动作（含 17 次失败）
6. **2026-12-09 03:02:22 CST** — `application_updated (failed, ui_only_unbound_response)` → **03:03:55 CST** `site_response_business_rejected` → **6 秒后（03:04:01 CST）** 升级为 `访问受限` ← 凌晨 3 点触发

### 2.4 机械节拍（~40s `application_revived` 脉冲）实证

在 210 次 `application_revived` 事件（209 个相邻间隔）中，**41 个间隔（近 20%）** 高度集中在 **35–45 秒**区间，且突发期内呈现几乎无熵的 39.4s–40.3s 节拍器特征（实录样本，2026-11-29 CST）：

```text
18:31:04.111  application_revived
18:31:43.957  application_revived   (+39.85s)
18:32:24.032  application_revived   (+40.08s)
18:33:04.301  application_updated   (+40.27s)
18:33:43.894  application_revived   (+39.59s)
18:34:24.122  application_revived   (+40.23s)
18:35:04.265  application_revived   (+40.14s)
18:35:43.610  application_revived   (+39.35s)
--- 约 3m45s 冷却（对应 config.local.json 中 cooldownMs=180000ms） ---
18:39:29.022  application_revived
18:40:09.222  application_revived   (+40.20s)
```

**代码根因定位**：
- `userscript/boss-copilot.user.js` L3929–3933：
  ```js
  let interval = 10 + Math.floor(Math.random() * 5); // 恒在 [10, 14] 秒
  const budgetIntervalMs = enforced ? Number(budget?.limits?.minApplicationIntervalMs) : 0; // 默认 30000 ms (30s)
  if (Number.isFinite(budgetIntervalMs) && budgetIntervalMs > 0) {
    interval = Math.max(interval, budgetIntervalMs / 1000); // Math.max(10..14, 30) === 30（随机抖动完全消失）
  }
  ```
- 叠加 5 秒固定 `scanTimer`（L4264）与 5 秒详情评估耗时，导致连续操作以 **40.0 ± 0.5 秒** 的强周期信号暴露。

---

## 3. 建议的保守人工节奏参数方案（供后续人工审核采用）

> 说明：以下为**只读配置建议参考**，本次任务未改动 `config.local.json` 或 `~/Documents/boss-zhipin/engine/`。

### 3.1 现状 vs. 保守治理目标对比

| 参数项 | 当前 `config.local.json`（高风险） | 建议保守值（合规人工节奏） | 治理意图 |
| --- | --- | --- | --- |
| `automation.activeHours` | `start: 0, end: 0`（24/7 无休） | **`09:30–21:30 Asia/Shanghai`**（当前整数配置先行 `start: 10, end: 21`，升级 `inActiveHours()` 后支持 `09:30–21:30`） | 彻底杜绝 00:00–09:00 凌晨异常时段操作 |
| `supervisor.dailySuccessfulAppliesTarget` | `150` | **`<= 25`（硬上限 `30`）** | 贴合正常求职者每日精投数量，降低日累计风控分 |
| `supervisor.maxAppliesPerTick` / `apply.maxAppliesPerRun` | `50` / `120` | **`<= 5` / `<= 15`** | 避免单次突发脉冲，强制分段分散到全天 |
| `automation.maxApplications`（单轮上限） | `null`（引擎默认无上限） | **`5`** | 与 per-tick 上限对齐，每 5 次强制进入冷却 |
| `automation.cooldownMs`（轮次冷却） | `180000`（3 分钟） | **`1800000`–`2700000`（30–45 分钟，带随机浮动）** | 打破连续短休循环，模拟人工批处理节奏 |
| 操作间隔抖动 | `Math.max(10..14s, 30s)` → 固定 30s | **随机 `60–180s`（基底 60s + 随机 0–120s 指数/均匀抖动）** | 修复 `Math.max` 归零缺陷，彻底消除 ~40s 节拍器信号 |
| 重复复活投递 (`application_revived`) | 自动复活重投（210 次） | **默认关闭自动重投**（仅对人工复核清单开放） | 减少 36%+ 冗余低收益点击 |
| `chat.pollIntervalMs` | `25000`（25s 高频轮询） | **`120000`–`300000`（2–5 分钟）或改为只读手动触发** | 降低会话页后台轮询频率 |
| 遇 `restricted` / `访问受限` / `验证码` 策略 | 19 秒或 2 分钟即可能恢复 | **立即 Fail-Closed 停机 >= 24 小时**（次日 09:30 后需人工确认解锁） | 防止触发升级封禁，严禁遇限自动重试 |

### 3.2 建议的参考配置片段（需人工核对后手动应用）

```json
{
  "automation": {
    "maxOperations": 20,
    "maxApplications": 5,
    "maxDetailReads": 15,
    "maxContinuousMs": 480000,
    "cooldownMs": 1800000,
    "minDetailIntervalMs": 25000,
    "minApplicationIntervalMs": 60000,
    "maxApplicationJitterMs": 120000,
    "activeHours": {
      "start": "09:30",
      "end": "21:30",
      "timeZone": "Asia/Shanghai"
    },
    "stopImmediatelyOnRestricted": true,
    "minRestrictionCooldownHours": 24
  },
  "apply": {
    "maxAppliesPerRun": 15
  },
  "supervisor": {
    "maxAppliesPerTick": 5,
    "dailySuccessfulAppliesTarget": 25,
    "hardDailyApplyCap": 30
  }
}
```

> **代码层面最小改动建议**（待人工排期处理 `~/Documents/boss-zhipin/engine/` 时参考）：
> 1. 在 `lib/automation_budget.js` 中扩展 `inActiveHours()` 支持 `HH:MM` 字符串（精确实现 `09:30–21:30 Asia/Shanghai`），并禁止 `start === end` 静默退化为 24/7（除非显式设置 `allow24x7: true`）。
> 2. 在 `userscript/boss-copilot.user.js` L3929–3933 将 `interval` 修正为 `baseSec + Math.floor(Math.random() * jitterSec)`（即 `60 + random(0..120)` 秒），而非 `Math.max(smallJitter, baseSec)`。
> 3. 在 `lib/site_health.js` 与 `userscript_gate_server.js` 中对 `site_response_business_rejected`、`访问受限`、`验证码` 写入至少 24 小时熔断锁定，禁止前端心跳自动把 `restricted` 重置回 `healthy`。

---

## 4. 与开源 MCP / CLI 方案的稳定性与治理对比

以下仅从**架构稳定性、节流约束与风险治理边界**角度对比主流开源方案与 Forge 现有路线（不涉及任何风控绕过）：

| 维度 | 本地现有 `boss-zhipin/engine`（Userscript + Gate Server） | `yahao333/zhipin-mcp`（Go + `go-rod` + MCP） | `PMJ520/boss-zhipin-mcp`（Python + MCP 聚合工具） | Forge 新方案（`collect-social-job-leads.mjs` 只读采集 + Tier-2 人工审批） |
| --- | --- | --- | --- | --- |
| **交互模式** | 常驻浏览器 Userscript + 本地 Gate Server 主动点击 | MCP 工具驱动 `go-rod` 浏览器会话，支持定时 Cron | MCP 工具链封装多招聘平台查询与候选人/岗位辅助 | **100% 本地只读解析**（零 HTTP 请求 `zhipin.com`），只消费已有落盘数据 |
| **默认节流与日上限** | 引擎虽有预算模块，但 `config.local.json` 被放宽至 150/日、24/7、固定 30s/40s | 内置每日上限默认 **30 封**、随机延时（3–8s，仍偏短，生产使用建议拉长至 60–180s） | 偏重交互式 MCP 按需调用，缺乏统一的跨会话硬熔断账本 | 无需限速风险（Boss 通道 0 次线上请求）；小红书通道强制 2–5s 随机间隔 + 数量硬上限 |
| **风控熔断治理** | 虽检测 `访问受限`/`验证码`，但实测 19s/2m 即恢复，易二次触发 | 依赖单进程状态与 Cookie 持久化，若配无人值守 Cron 同样有触发限流风险 | 依赖调用方 Agent 提示词约束，缺少强制确定性熔断层 | **确定性 Fail-Closed**：XHS 遇登录失效/验证码/429 立即停机；Boss 零在线写操作 |
| **外联与合规边界** | 历史配置曾开启自动投递；聊天自动发送已关闭（`autoReplySend: false`） | 具备自动投递与自动聊天能力，若无人审阅易造成不当外发 | 偏辅助筛选，但仍直接挂载浏览器会话 | **Tier-2 HITL 审批门禁**：所有外联邮件/跟进草稿停留在 `ExternalDispatch (status=draft)`，经飞书卡片由 Sonic 拍板，零自动发送 |
| **维护稳定性** | DOM 选择器与 `site_response` 耦合深（已出现 `detail_mismatch` 与 `ui_only_unbound_response`） | Go 单二进制部署简洁，但同样受前端 DOM 变更影响 | 多平台维护面广，单平台接口/页面变更易产生漂移 | 解耦于前端 DOM，仅做只读线索提取、高 ICP 聚合并汇入 MDNCompany 本体管线 |

### 4.1 架构收敛建议

1. **线索回收优先走只读离线管线**：使用 `mdn-foundry/sync/collect-social-job-leads.mjs` 从已有本地聊天记录与 `gate-decisions.jsonl` 中持续回收高价值暖回复（询问收费/合作/简历/邮箱）和高 ICP AI 招聘企业信号，零新增账号风控暴露。
2. **任何线上写操作（投递/打招呼/回复）保持严格人类在环**：若后续确需重启本地 Boss 辅助流程，必须先停用 24/7 运行、将日上限收敛至 `<= 25–30`、修复 `60–180s` 随机抖动并启用 24h 强制熔断，且高意向暖线索统一由 Sonic 人工回复或通过 MDNCompany 邮件草稿审批触达。
3. **跨渠道分散获客**：将高意向 AI Agent 岗位与企业 AI 合作线索拓展至小红书只读采集（文本 + macOS Vision OCR 提取图内邮箱）与已有微信/飞书/邮件渠道，避免对单一招聘平台产生高频自动化依赖。
