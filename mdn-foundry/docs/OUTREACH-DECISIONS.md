# 外联复盘的隔离验收

这项验证只回答一个问题。某次外联提案经审批、合并并派发后，同一渠道的同一线程里是否出现了独立、已确认的入站记录？有回复不表示外联带来了成交，也不能证明客户因这封邮件而回复。

## 运行

用支持 0.10.8 派生属性的 Foundry 引擎构建目录、现有安装的只读定义和独立的回环 PostgreSQL 测试库。测试库密码须为 `synthetic-only`。定义文件不含业务行。验证器校验定义摘要、域名和版本，仅加载本仓库的实现代码。

```sh
node --test mdn-foundry/test/outreach-decisions.test.mjs
MDN_FOUNDRY_ENGINE_DIR="/path/to/dist/engine" \
MDN_COMPANY_DEFINITION="$HOME/.mdn-company/installation/ontology.json" \
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:5432/postgres" \
node mdn-foundry/verify-outreach-decisions.mjs
```

验证器使用随机临时 schema，退出时清理。仅在该沙箱内为现有的 CommercialDecisionRecord 和 CommercialDecisionObservation 装配一条 `sandboxOnly` 策略与两个只读函数。它不改变安装包、默认编译、权限或生产配置。该例不启动 Worker，连接器被替换为失败断言，排队、派发回执、入站和人工判断均为合成数据。

## 读回的事实

1. 原生 Scenario 生成待审的二级邮件或即时消息草稿。策略只接受一条明确的线程与新增派发关系，不接收创建人工任务。线程 ID 用于跨轮匹配，决策标题按固定格式精确绑定本次派发 ID。
2. 独立审阅身份 `synthetic-reviewer` 提交理由、备选和拒绝理由。重复批准仅留下一个决策。验证器合并提案，批准派发，在隔离库中模拟回执。
3. 原生 `markReadyForReview` 只核对决策关联。结果确认时才读回同一线程的派发与最新入站。来源引用、版本、可见字段、渠道、线程标识、对端指纹和时间缺一不可。这里试用 14 天观察窗口，要求入站严格晚于外发。外发回执和入站记录的消息标识必须可见、非空，去除首尾空白后必须不同。错误引用或同一消息回流都会被拒绝。复核结果不返回两端的外部消息标识。
4. 对这套验证身份，审阅人直接确认时返回 `NOT_FOUND`。原生服务按调用者数据域查找记录。因此演练中的结果由原数据域身份 `synthetic-author` 记入。此处没有验证跨身份独立确认和真实提供方。
5. 新一轮提案进入同一审阅人的审阅上下文后，`decisionMemory.prior` 返回一条经验。验证器显式提交经验引用和版本，并读回 `adoptedFrom`。改变观测后，旧经验不再返回，重复采纳与合并都会失败。

## 尚未启用的能力

原生引擎在采纳和合并时重验的是 CommercialDecisionObservation 的版本、摘要和可见性。单独修改底层 CommunicationIntake 不会自动更新这条观测。真实接入前仍需明确授权的结果确认身份、真实观测来源和来源更正如何使观测失效。验证器只在审阅上下文验证复用，没有把人工经验自动写入模型提示。
