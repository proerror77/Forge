# PersonalLife 日程补偿与旧触发冻结

旧规则把确认时间加一小时当成日程完结时机。现在只按 Event.window.endAt 加 30 分钟判断。完成只表示日程结束，不证明参加。正式工作流保留，安装器不再创建旧规则。日历同步与晨报不再自动完结日程，lifecycle-sweep 仅对日程做预览，原有其他职责保持不变。

## 安装交接

1. 发布控制器先取得平台和个人安装维护锁，验证签名、安装和网关，停止本任务相关调度并排空。核对并备份旧脚本、作业、原发布和规则。原地安装需要同时部署 sync/event-clock.mjs、sync/run-life-automation.mjs 与 sync/sync-personal-life.mjs 的日程改动。按当前实装逐项合并，不要覆盖同期采集、账单和提醒改动。不要为迁移运行完整安装器。
2. 仅对已有旧规则的安装，导入 deploy/event-clock-migration.mjs，传入同一已认证 PersonalLife 原生运行时的 db、Access、principal、metadata、release。调用 previewEventFreeze(context) 取只读快照。比对批准计划的规则、工作流、版本、发布和指纹，确认旧工作流无在途运行。旧规则已禁用时只读核验。新安装无需旧规则。
3. 在恢复副本上调用 freezeEventRule(context, expected, archive) 并复核。archive(kind, value) 由控制器在受限目录独占写入 intent、confirmed，分别刷盘并保留。正式操作须先通过副本和独立复审，让控制器在持锁期间执行同一调用。它只按原 revision 修改 enabled，保持原游标和审核历史。网络断开、提交状态不明、写后回读失败时维持暂停，按原事务号和独立预检查证，禁止自动重发或重放历史。
4. 本机执行 run-life-automation.sh --job event-clock --dry-run。只读核查过期 proposed 的复核摘要、已到期数量、下个时间点。启用前确认没有旧任务、并行日程驱动、取消历史歧义或越权候选。eventClockPlist(homeDir, nodeBin) 只生成本机 300 秒周期配置，默认不注册。由获准发布控制器管理安装、启动和回退。若已有主调度器，须避免重复执行。
5. 在下一次运行中，核对 release、verified 中的 requestId、实际 Event 状态及修订变化。候选已改期或取消会计入 invalidated。重复请求按发布、对象、修订和结束时间去重；出现空操作或写后核验失败时报告错误，先核查原请求回执。该扫描依赖机器在线，常规延迟可达一个周期，离线恢复后重扫。
6. 回退先停本作业、排空并核对所有已完结的真实对象。恢复已验证脚本前像，保留旧规则冻结、原业务结果及审计。重新允许旧驱动前必须另行核对语义和游标，不通过 save_rule 重建旧规则。
