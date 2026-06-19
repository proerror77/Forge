# Google Calendar CRM 导入记录 — 2026-05-20

## 时间范围

查询范围：`2026-04-20 00:00` 至 `2026-05-20 23:59`，时区 `Asia/Shanghai`。

## 导入原则

- 只导入明确出现公司名、项目方或主办单位的商务 / 面试 / 会议 / 活动触点。
- 跳过私人行程与公司名不足的事件，例如剪发、私人咖啡、泛称 `Meeting with Josh`、`兼职沟通`、`长安会` 等。
- 对公司名或商业性质不完全确定的事件，在 CRM 中标记为 `公司名待确认` 或通过备注说明。

## 已导入 CRM 的对象

| 公司 / 项目 | 日期 | 来源事件 | CRM 处理 |
|---|---:|---|---|
| 上海二三四五网络科技有限公司 / STONEHILL | 2026-04-23 | 视频面试：AI Agent 资深架构师 / 专家 | Account + Contact + Opportunity + Contact Log |
| 纳纳科技 | 2026-04-24 | BOSS 视频面试：AI应用优化经理 | Account + Contact + Opportunity + Contact Log |
| 上海东浩兰生威客引力信息科技有限公司 / WAIC CONNECT | 2026-04-27 | WAIC CONNECT 第一公里实验场 | Account + Contact + Opportunity + Contact Log |
| 上海六信合投资 | 2026-04-28 | Conference call：AI自动化流程搭建专家 | Account + Contact + Opportunity + Contact Log |
| 博远微加 | 2026-05-07 | BOSS 视频面试：联合创始人/CTO（AI方向） | Account + Contact + Opportunity + Contact Log |
| 盈舟贸易 | 2026-05-19 | 商务 meeting：盈舟贸易（电商） | Account + Contact + Opportunity + Contact Log；公司名待确认 |
| 上海维蔬鲜商贸 | 2026-05-20 | 会谈：AI Agent 后端工程师岗位 | Account + Contact + Opportunity + Contact Log |

## 跳过事件

- `兼职沟通（飞书会议）`：公司名不足。
- `面试：AI Agent 资深架构师 / 专家`：标题与描述未给明确公司名，可能与其他面试重复。
- `Meeting`：无公司名。
- `Meeting with Josh`：无公司名。
- `回复 Rose：确认周一约客户时间`：任务提醒，不是已发生客户会议。
- 私人/生活/公众活动：剪发、咖啡、泰拳大师课等。

## CRM 结果

CRM Base：`https://mandonothing.feishu.cn/base/XVInbfyvlaQpVRsp1A4cKI3vnXb`

导入后数量：

- 客户 Accounts：8 条（含原暖哇）
- 机会 Opportunities：8 条
- 销售活动 Activities：8 条

所有导入机会的初始阶段为 `线索 Lead`，金额 `USD 0`，赢率 `0.1`。后续需要人工判断是否转为真实 Operation Forge 商机。
