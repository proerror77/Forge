# 飞书多维表格 CRM / Sales BI

## Base

名称：`Operation Forge CRM & Sales BI`

链接：`https://mandonothing.feishu.cn/base/XVInbfyvlaQpVRsp1A4cKI3vnXb`

Base token：`XVInbfyvlaQpVRsp1A4cKI3vnXb`

位置：`NOVA 暖哇科技 - Operation Forge` 客户文件夹

## 数据表

| 表名 | 用途 |
|---|---|
| 客户 Accounts | 多客户主数据、客户状态、签约主体状态、客户主页 |
| 联系人 Contacts | 客户联系人、角色、飞书 Open ID / Chat ID |
| 机会 Opportunities | 销售漏斗、金额、阶段、赢率、风险、下一步动作 |
| 销售活动 Activities | 沟通、会议、资料发送、合同推进记录 |
| 合同文件 Documents | SOW、MSA、Order Form、附件与发送状态 |

## BI 仪表盘

名称：`Sales BI Dashboard`

Dashboard ID：`blkDjbImjqx6rZIG`

组件：

- `Pipeline 金额 USD`
- `机会数量`
- `销售阶段漏斗`
- `阶段金额分布`
- `风险等级分布`

## 初始数据

已写入暖哇科技 / NOVA：

- 客户记录：`recvk7RE13eb36`
- 联系人记录：马渭刚，`recvk7RKYTV5ix`
- 机会记录：`NOVA - Operation Forge Phase 1 SOW #001A`，金额 USD 45,000，阶段 `方案/SOW Proposal`
- 销售活动：2026-05-20 10:18 已发送 SOW 飞书文件链接
- 合同文件：`SOW-001A-Operation-Forge-Phase1-NOVA-zh.pdf`

## 当前销售口径

- Pipeline 金额按 `机会 Opportunities`.`金额 USD` 聚合。
- 漏斗阶段按 `销售阶段` 聚合。
- 转换分析以 `机会 Opportunities`.`销售阶段` 和 `实际签约日期` 为核心口径。
- 风险分布按 `风险等级` 聚合。
- 不维护回款日期。
- 不维护预计阶段停留天数。
- 每次客户接触、会议、发送资料、合同推进都沉淀在 `销售活动 Activities` 作为 Contact Log。

## 签约推进字段

`机会 Opportunities` 增加签约检查清单和下一步动作字段：

- `SOW 范围确认`
- `付款条件确认`
- `签约主体确认`
- `AI 工具费用边界确认`
- `MSA 已发送`
- `正式签约包已发送`
- `下一步负责人`
- `下一步截止日期`
- `下一步状态`

已创建视图：

- `签约检查清单`
- `下一步行动`

暖哇当前状态：

- `下一步状态`：等待客户
- `下一步负责人`：Sonic
- `下一步截止日期`：2026-05-23
- 六项签约检查清单当前均未勾选，等待客户确认后逐项更新。

## Contact Log 设计

`销售活动 Activities` 是销售过程记录表，每条记录可以关联客户、机会和外部链接。

关键字段：

- `活动主题`
- `客户`
- `机会`
- `活动类型`
- `活动时间`
- `Log 状态`
- `参与人`
- `活动内容`
- `会议/沟通纪要链接`
- `相关文件链接`
- `关键结论`
- `待办事项`
- `下一步`
- `客户关切点`
- `已回应方式`

已创建视图：

- `Contact Log`：按活动时间倒序显示全部接触记录。
- `需跟进 Log`：筛选 `需跟进` / `阻塞` 状态。
- `Objection Log`：筛选带有客户关切点的记录，方便复盘 objection handling。

## Stakeholder Map

`联系人 Contacts` 增加 stakeholder 字段：

- `影响力`：高 / 中 / 低
- `态度`：支持 / 中立 / 有疑虑 / 反对
- `决策角色`：经济决策人 / 技术评估 / 法务采购 / 使用者 / 推荐人 / 接洽窗口

已创建视图：

- `Stakeholder Map`

马渭刚当前标记：

- `影响力`：中
- `态度`：中立
- `决策角色`：接洽窗口

## 后续增强建议

- 增加 `来源渠道`、`实际签约日期` 的 BI 统计。
- 增加 `Lost Reason` 与 `Win Reason`，做销售复盘。
- 建立表单，让销售新增客户/机会时不用直接编辑底层表。
- 建立自动化：当机会阶段进入 `方案/SOW Proposal` 时自动创建 follow-up 活动。
