# 外联复盘的隔离验收

这项验证只回答一个问题。某次外联提案经审批、合并并派发后，同一渠道的同一线程里是否出现了独立、已确认的入站记录？有回复不表示外联带来了成交，也不能证明客户因这封邮件而回复。

## 运行

使用同时支持 MDNCompany 0.10.8 派生属性、原审批人跨域确认和证据版本复核的 Foundry 构建目录，以及现有安装的只读定义和独立的回环 PostgreSQL 测试库。旧引擎在原审批人确认时会报告对象不可用。测试库密码须为 `synthetic-only`。定义文件不含业务行。验证器校验定义摘要、域名和版本，仅加载本仓库的实现代码。

```sh
node --test mdn-foundry/test/outreach-decisions.test.mjs
MDN_FOUNDRY_ENGINE_DIR="/path/to/dist/engine" \
MDN_COMPANY_DEFINITION="$HOME/.mdn-company/installation/ontology.json" \
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:5432/postgres" \
node mdn-foundry/verify-outreach-decisions.mjs
```

三个更正案例分别使用随机临时 schema，退出时清理。仅在该沙箱内为现有的 CommercialDecisionRecord 和 CommercialDecisionObservation 装配一条 `sandboxOnly` 策略与两个只读函数。它不改变安装包、默认编译、权限或生产配置。该例不启动 Worker，连接器被替换为失败断言，排队、派发回执、入站和人工判断均为合成数据。

## 读回的事实

1. 原生 Scenario 生成待审的二级邮件或即时消息草稿。策略只接受一条明确的线程与新增派发关系，不接收创建人工任务。线程 ID 用于跨轮匹配，决策标题按固定格式精确绑定本次派发 ID。
2. 独立审阅身份 `synthetic-reviewer` 提交理由、备选和拒绝理由。重复批准仅留下一个决策。验证器合并提案，批准派发，在隔离库中模拟回执。
3. 原生 `markReadyForReview` 只核对决策关联。结果确认时才读回同一线程的派发与最新入站。来源引用、版本、可见字段、渠道、线程标识、对端指纹和时间缺一不可。这里试用 14 天观察窗口，要求入站严格晚于外发。外发回执和入站记录的消息标识必须可见、非空，去除首尾空白后必须不同。错误引用或同一消息回流都会被拒绝。复核结果不返回两端的外部消息标识。
4. 原作者 `synthetic-author` 创建观测并提交复核。原审批人 `synthetic-reviewer` 通过 `confirmOutcome` 独立确认，验证器从作者数据域读回确认人和观测关联。审阅人仍无法直接查询作者域中的决策。原作者和拥有同等业务权限的无关用户均不能代签，拒绝后决策和观测关联保持原样。
5. 评估函数将核实过的派发和入站对象引用与版本放入 `actualMetrics.evidenceRefs`。线程继续正常更新后，同一审阅人审批下一轮提案时，`decisionMemory.prior` 返回一条经验。验证器显式提交经验引用和版本，并读回 `adoptedFrom`。
6. 三个案例分别只更正入站消息、外发回执或观测。前两个案例另外断言观测没有改变。三次更正都会让旧经验不再返回，重复采纳和合并均失败。原决策继续保留历史记录。

## 尚未启用的能力

验证使用新建的合成审批和证据。没有为历史记录回填审批关系或证据版本，也没有接入真实提供方、启用生产决策策略或把经验自动写入模型提示。
