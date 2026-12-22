# PersonalLife 日程到期与降级

原触发器按确认后停留一小时判断，可能提前或永远错过日程结束。启用新版 Foundry 后，唯一自动写入路径是 `ConfirmedEventEndAtRule` 调用原 `AutoCompletePastConfirmedEventWorkflow`。只扫描 `status=confirmed` 的 Event，按 `window.endAt` 加 1800 秒到期。动作固定以当前对象、`$revision` 和 30 分钟宽限执行。完结仅表示活动已结束，不证明参加。真实执行在对象写事务中再次读取数据库时间，主机时间不参与判定。指定的 referenceTime 只能收紧实时截止时间，独立场景评估仍保留固定基准。原生扫描、动作与只读预览均将结束时间不足毫秒的非零部分向上取整。

旧引擎可运行 `run-life-automation.sh --job event-clock --dry-run` 查看候选、下次到期时间和过期提议的复核摘要。旧补偿的 `--apply` 会被拒绝，安装器不注册补偿作业。生命周期扫描、日历同步和晨报不自动完结日程。原始微信采集与本迁移无关。

## 交接和开通

1. 新装调用 `prepareEventClock(call)`。只有工作流、发布和相关规则均不存在时，才创建并发布工作流。重装只读核对，不重发已有草稿、替换规则或重置游标。改名、额外步骤、参数歧义、缺失发布和列表截断均中止。安装交接的 `automate.eventClock` 仅表示观察到的绑定，不构成授权。原位迁移不重跑完整安装器。
2. 发布控制器先在副本演练。取得平台和个人安装维护锁，固定安装、签名、现役发布、工作流 ID、修订、发布代次以及新旧规则 ID。备份旧脚本、作业、游标、审批、规则、匹配记录和执行回执。停止外部写入与本地补偿，先用原索引器排空所有属主的任务，包括失败和等待审批的任务，再停索引器并复查。不得取消或重放历史。部署只读预览代码时保留同期采集等其他改动。
3. 给迁移模块传入同一已认证 PersonalLife 运行时的 `db, metadata, Access, Objects, principal, release, automation`。从批准清单提供 `binding = {workflowId, revision, generation, legacyId, nativeId}`，代次为十进制字符串。只有已确认不存在的规则才可传 null。任何预检都不能替代安装清单。控制器的 `requireDrain()` 必须依据实时检查返回 `{maintenanceLocked:true, compensationStopped:true, indexersStopped:true, inFlight:0, dueAtSupported:true}`。在写事务中复核，不得硬编码成功。迁移模块不会自行获取机器锁或停进程。
4. 有旧规则时先 `previewEventFreeze(context)`，核对原审批和发布。仅对启用的原规则执行 `freezeEventRule(context, expected, archive)`。它只改 enabled，完整核对游标、提交水位、修订和其他字段指纹。已冻结则比对原终态。全新安装可跳过此步。
5. `previewNativeEventClock(context)` 在事务中核对原发布、唯一绑定、冻结和无在途，固定候选 ID、版本与结束时间的摘要。单次上限是全部可见 confirmed 日程 100 条，包含尚未到期的活动。核查过期候选和取消历史，任何歧义均暂停。用获准计划执行 `setNativeEventClock(context, expected, true, archive)`。新增通过同一事务内的 Foundry 原生规则服务完成。把独立读回的 `current.id` 记入新清单的 `nativeId`，保留原清单。再次提交准确的已启用状态不会改写规则。
6. 每次变更的 `archive(kind, value)` 要独占创建受限文件并刷盘，分别保留 intent 的事务号和前像、confirmed 的独立读回。提交结果未知时保持暂停，按事务号、原回执和状态核对，禁止自动重发。恢复兼容索引器后，查 `inspect_workflow_evidence` 的 `effect=verified` 及对象状态和修订，核对改期、取消和未来活动没有写入，再恢复上游。

## 降级

沿用双锁和排空顺序，保持原生规则启用直至原索引器排空，停索引器，再使用已批准的原始安装清单调用 `previewNativeEventClockStop(context)` 做仅限停用的预检。原生规则报告扫描错误时仍可停用，原错误保留。预检会核对执行身份、发布、旧规则冻结和在途任务，固定错误、游标、整行和匹配集的摘要，跳过业务候选读取。错误或水位发生变化时重新核实，不自动重试。该预检不能用于开通。执行 `setNativeEventClock(context, expected, false, archive)`，只关闭已核准的原生规则，保持匹配集、发布、旧规则冻结、原审批和业务结果。确认独立读回后才能启动不支持 dueAt 的旧引擎。旧引擎仅预览。重新升级不得自动清空或重建冻结的规则，需另行复核原生匹配和取消历史。

## 隔离验证

运行 `node --test personal-foundry/deploy/event-clock-migration.test.mjs personal-foundry/sync/{event-clock,run-life-automation}.test.mjs`。另将 `PERSONAL_CLOCK_TEST_ENGINE` 指向编译好的 Foundry dist/engine、`PERSONAL_CLOCK_TEST_HOST` 指向本地 function-host 可执行文件、`PERSONAL_CLOCK_TEST_WASM` 指向本体已绑定的 ParsePersonalPipelineRow 组件，再运行 `node --test personal-foundry/deploy/event-clock-pg.test.mjs`。测试自行创建临时 PG17 容器和回环函数宿主，打包仓库内的 PersonalLife，使用合成日程，无需现网凭据。
