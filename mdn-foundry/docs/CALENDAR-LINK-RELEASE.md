# MDNCompany 0.8.3 日程与关系发布验收

## 五条关系

ScheduleEvent 的负责人、组织与商机关系，以及 Evidence 的组织与商机关系均使用 Foundry Link Property `sourceAuthority`。对账通过编辑事务创建边时写入该归属。同一条历史边即使与来源 ID 一致，也保留原归属。来源清空或明确换人时，只清除或替换已标记为来源的边。遇到归属不明的边、源匹配歧义、目标缺失或不可读时，保留现有关系，供人工确认。

现有边与拟变更可通过只读 `InspectSourceLinks` 或以下命令核对。报告包含查到的来源对象数、当前目标、边归属、标准化来源 ID、拟新增或清除和待确认原因。旧版方案的边在报告里按归属不明处理。

```sh
node mdn-foundry/deploy/apply-field-authority.mjs --report --home '<MDNCompany 安装目录>'
```

活动 ScheduleEvent 仅沿 `mergedInto` 和关联的已定案 `mergeDecision` 解析有效组织，保留原始来源 ID。已完成或取消的 ScheduleEvent 和 Evidence 保留观察时的组织关系。归并链读不完整时进入待确认。对账规则同时响应来源变化、目标新增和组织状态变化。

支持规则冷却的引擎上，新建的 ScheduleEvent、Evidence、Organization 修改对账规则设置 `cooldownSeconds=0`，避免连续更改在冷却期内被忽略。Person 和 Opportunity 仅在新增时触发。所有规则仍受引擎的频率、并发、每日上限和风暴保护约束。

安装器只复用已启用、无异常且定义匹配的现有规则。遇到暂停、停用、异常、旧绑定或修改规则的有效冷却非零时，预检停止。当前引擎重新保存已有规则会清空匹配记录，可能重放存量对象。此时需单独安排保留原观测、运行身份和自定义限制的迁移，不要删除重建或直接重新保存。

## 日程和来源身份

日程实例按提供方、日历 ID、外部事件 ID 识别。旧 `evt-` 和 `sched-` 有唯一实例映射时沿用原主键。跨日历同号独立处理。既有重号、无法确认日历的旧记录、同一实例的矛盾快照和多个实例认领同一条待同步日程，均由 `pipeline-inputs/calendar-identity-review.json` 列出。待确认的日程及其完成证据暂停出现在新的来源快照中，供审批后再处理。管道使用 upsert，缺席的行继续留存。

渠道消息导致新建时，`sync-schedules.mjs` 先等待 ScheduleEventSource Indexing 回执，再通过 `RequestSelfExternalAction` 派发。已有日历实例由 `RecordScheduleObservation` 绑定到同一对象。补登沿用同一去重键和已有派发。改期继续使用 `RequestScheduleEventReschedule`，客户日程走现有审批，时间由后续日历快照更新。业务名称匹配仅产出单一候选的权威 ID。共享别名或多笔活跃商机通过 `InspectSourceLinks` 读回原因和候选。

本机渠道抽取及 Indexer 负责日历读取和摄入。旧的 schedule-sync 是可选日程写入入口，resident 安装器保留已有配置或按 `--enable-schedule-sync` 显式注册。

## 发布准备

- 先保存字段与关系只读报告，以及日历身份待确认文件。复核每个重号的日历实例、现有对象与证据，由负责人确认处理方式。
- 授权切换后，先更新安装包和抽取器，再用新快照验证日历和会议纪要管道 1.0.1。激活脚本等到新构建和 Indexing 回执成功，再停用两个旧版本调度。失败时保留旧调度。
- 分别核对 Apollo 目标、活动定义摘要、CRM 回写边界和字段覆盖审批。补全存量关系前确认规则版本与运行身份。

## 隔离验收

```sh
node mdn-foundry/verify-installation.mjs "$MDN_FOUNDRY_ENGINE_DIR" --schedule-contract-only
node mdn-foundry/verify-field-authority-links.mjs "$MDN_FOUNDRY_ENGINE_DIR"
node mdn-foundry/sync/verify-crm-sync.mjs "$MDN_FOUNDRY_ENGINE_DIR" --source-identity-only
node mdn-foundry/sync/verify-schedule-sync.mjs "$MDN_FOUNDRY_ENGINE_DIR" --company-only
```

上述验证使用回环 PostgreSQL、隔离网关和日历桩。GitHub PR 检查构建 Foundry v0.20.2、Forge 合并树和候选安装包，并设置 `MDN_BASELINE_MANIFEST` 验证实际版本升级。
