# MDNCompany 0.2.0 来源映射、Provenance 与 ProjectSummary 规范

- **版本**：`0.2.0-spec`
- **日期**：2026-11-28
- **上游架构决策**：[CRM-INTEGRATION-ADR.md](CRM-INTEGRATION-ADR.md)
- **覆盖范围**：
  1. 统一 Provenance 契约、确定性标识、去重键与幂等规则；
  2. `operation-forge-ontology`（CRM 6 类对象：`Account` / `Partner` / `Contact` / `Opportunity` / `Activity` / `Delivery`）→ `MDNCompany 0.2.0` 字段级与链接级映射；
  3. `Forge` 交付闭环记录（合同/SOW 与 `D / E / A / P / H` 编号）→ `MDNCompany 0.2.0` 映射；
  4. `EIGOS` / `TOC` / 客户独立本体 → `MDNCompany 0.2.0` 的 `ProjectSummary` 联邦发布契约及过期/撤销语义。

---

## 1. 统一 Provenance 契约、去重与幂等规则

### 1.1 Provenance 核心字段契约

所有从外部系统同步或映射进入 `MDNCompany` 的对象与证据记录，均遵守以下 6 个核心 Provenance 字段（手工直接在 `MDNCompany` 创建的对象，可仅填 `sourceSystem = 'mdn_company_manual'` 与 `confirmationState`；来源映射导入时 6 项均需按规则填充）：

| 字段 | 类型 / 格式 | 必填性 | 语义与取值约定 |
| --- | --- | --- | --- |
| `sourceSystem` | `string`（枚举） | 来源同步必填；手工创建默认 `mdn_company_manual` | 权威来源系统标识：`operation_forge_crm` \| `forge_repo` \| `feishu_base` \| `feishu_im` \| `feishu_mail` \| `feishu_doc` \| `wechat` \| `gmail` \| `github` \| `gitlab` \| `eigos_foundry` \| `toc_foundry` \| `client_foundry` \| `mdn_company_manual` |
| `sourceId` | `string`（1–200 字符） | 来源同步必填 | 来源系统内的稳定原始主键。例如 CRM 实体的 `acc_recvk7RE13eb36` / `opp_recvk7RPbPi1R4` / `del_recvlIDdQQPRak` / `par_local-1c4f39d88a32799c783b` / `con_rec...` / `act_rec...`；Forge 记录的 `nova:D-001` / `nova:E-003` / `nova:A-001`；飞书消息的 `oc_2fc2c634...:433` |
| `sourceVersion` | `string`（1–200 字符） | 来源同步与 `Evidence` 必填 | 来源版本、快照标识、Git commit SHA、文件 SHA-256 或对象 revision。例如 `ttl-2026-11-28`、`git:a770ab2`、`sha256:5eb468f1...`、`rev:3` |
| `occurredAt` | ISO 8601 `date-time`（带时区） | `Evidence` / `ProjectSummary` 必填；主数据同步缺失时可空并在核对层标“待确认” | 业务事实实际发生时间（如消息发送时间、会议时间、合同签回时间、发布时间） |
| `recordedAt` | ISO 8601 `date-time`（带时区） | 必填（写入时自动生成或保留来源采集时间） | 该记录被写入 `MDNCompany` 或进入权威日志的时间 |
| `confirmationState` | `string`（枚举） | 来源同步必填；默认 `provisional` | `unconfirmed`（未核实线索/自动抽取）\| `provisional`（只读来源映射或候选登记，如 CRM `Delivery`）\| `confirmed`（经合同/权威证据或经营操作者确认）\| `superseded`（已被新版本替代）\| `revoked`（已被撤回或作废） |

> **与 `MDNCompany 0.1.0` 向后兼容说明**：`0.1.0` 的 `Evidence` 对象已包含必填字段 `kind`、`sourceRef`、`sourceVersion`、`occurredAt`、`recordedAt`。`0.2.0` 完整保留这些字段（`sourceRef` 承载可定位 URI/路径），并将 `sourceSystem`、`sourceId`、`confirmationState` 作为可选扩展字段挂接在 `Evidence` 及来源映射对象上，确保所有 `0.1.0` Action 调用签名与回放脚本无缝兼容。

### 1.2 `confirmationState` 合法状态流转

```mermaid
stateDiagram-v2
    [*] --> unconfirmed : 自动信号抽取 / 待核查条目
    [*] --> provisional : CRM 只读映射 / 候选 Delivery
    [*] --> confirmed : 合同原件 / 操作者直接登记
    unconfirmed --> provisional : 完成来源归户与初核
    unconfirmed --> revoked : 判定误报/非商务私域
    provisional --> confirmed : 操作者依据 SOW/证据确认
    provisional --> revoked : 历史遗留/无效候选项剔除
    confirmed --> superseded : 产生替代版本或新决定
    confirmed --> revoked : 源方撤销授权或勘误作废
```

**硬约束**：任何 `unconfirmed` 或 `provisional` 对象都不得自动触发 `Commitment.state = 'fulfilled'`、`AcceptanceReview.result = 'accepted'` 或 `CommercialMilestone` 已满足付款条件。

### 1.3 确定性标识（Canonical ID）、去重键与幂等规则

1. **稳定对象 ID 生成规则（Canonical ID）**：
   - 严禁使用随运行变化的随机 UUID 作为跨源映射对象的主键；
   - CRM 来源实体按以下确定性格式生成 `MDNCompany` 的 `id`（符合 `^[A-Za-z0-9][A-Za-z0-9._-]*$` 或扩展冒号规则，若 Foundry `key` 正则仅允许 `[A-Za-z0-9._-]`，则将分隔符统一为 `.` 或 `-`；本规范以**点分安全键**作为跨校验器兼容格式，同时在 `sourceId` 中保留原始带前缀 ID）：

   | 来源实体 | `sourceId`（保留原值） | `MDNCompany` Canonical `id`（兼容 `^[A-Za-z0-9][A-Za-z0-9._-]*$`） |
   | --- | --- | --- |
   | CRM `Account` | `acc_recvk7RE13eb36` | `org.crm.acc_recvk7RE13eb36` |
   | CRM `Partner` | `par_local-1c4f39d88a32799c783b` | `org.crm.par_local-1c4f39d88a32799c783b` |
   | CRM `Contact` | `con_reczz28X54ZbqwIW` | `person.crm.con_reczz28X54ZbqwIW` |
   | CRM `Opportunity` | `opp_recvk7RPbPi1R4` | `opp.crm.opp_recvk7RPbPi1R4` |
   | CRM `Activity` | `act_rec...` | `ev.crm.act_rec...` |
   | CRM `Delivery` | `del_recvlIDdQQPRak` | `proj.crm.del_recvlIDdQQPRak` |
   | Forge 交付项 | `nova:D-001` | `comm.forge.nova.D-001` |
   | Forge 证据项 | `nova:E-003` | `ev.forge.nova.E-003` |
   | Forge 验收项 | `nova:A-001` | `rev.forge.nova.A-001` |
   | 联邦项目摘要 | `<inst>:<ont>:<obj>:<ver>` | `ps.<inst>.<ont>.<obj>.<ver>`（超 80 字符时对后段取 SHA-256 前 16 位并在字段保留完整四元组） |

2. **去重键（Deduplication Key）**：
   - 一般来源导入对象：`(sourceSystem, targetObjectType, sourceId)` 决定对象唯一身份；`(sourceSystem, targetObjectType, sourceId, sourceVersion)` 决定一次快照版本写入；
   - `DeliverableVersion`：`(commitmentId, version)` 唯一；
   - `ProjectSummary`：`(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 四元组全局唯一。

3. **幂等键（Idempotency Key）与重试/冲突行为**：
   - 同步作业调用 Foundry Action 时，必须构造确定性请求头/幂等键：
     `sync:<sourceSystem>:<targetObjectType>:<sourceId>:<sourceVersion>`
   - **同键同输入重试**：Foundry 幂等返回原已提交对象，不产生重复记录或重复审计事件；
   - **同键不同输入**：Foundry 返回 **HTTP 409 Conflict**，人工排查来源版本未递增或篡改问题；
   - **乱序旧版本到达**：同步器比对已入库对象的 `sourceVersion` / `occurredAt`，旧版本不覆写当前态，仅可按需记录至审计日志或忽略；
   - **跨源合并（Entity Resolution）**：仅按精确 `sourceId` 或已批准的 `MergeDecision` 映射表归并；严禁按公司中文名/拼音模糊自动合并（避免历史别名误合并）。

---

## 2. Operation Forge CRM → MDNCompany 0.2.0 精确映射

> **来源基线**：`/Users/proerror/Documents/operation-forge-ontology`（`of-crm.ttl`、`of-crm-actions-partners.ttl`、`of-crm-spt.ttl`、`packs/operation-forge/pack.json`、`packs/operation-forge/catalog.json`、`data/state.ttl`）。

### 2.1 `of:Account` → `Organization`

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3tzvTUtZS4aDI`） | `MDNCompany 0.2.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`org.crm.acc_<recordId>`）+ `sourceId`（`acc_<recordId>`） | 稳定主键，永不因改名变更 |
| `of:name` | `客户名称` | `name` | 保留经营通用名；**不覆盖**经合同确认的 `legalName` |
| （合同原件补充，非 CRM） | — | `legalName` | 可选；签署合同后以签约主体为准（如 `Nova Technology International Limited`） |
| `of:alias` | `别名` | `aliases` | 多值以数组或分号归一保存，用于搜索与人工核对 |
| `of:hasCustomerStatus` | `客户状态` | `customerStatus`（来源快照）+ 推导默认 `orgRole` | 见下表枚举映射；若 `sourceChannel` 标明招聘线，则 `orgRole = 'prospect'` 或标注 `notes` 不混为顾问客户 |
| `of:customerType` | `客户类型` | `notes`（结构化摘要） | 保留原始分类语义 |
| `of:industry` | `行业` | `notes`（结构化摘要，按 `VT_Industry` 归一） | `0.2.0` `Organization` 保持精简核心属性，行业标签落 `notes` 并在 CRM 保留原列 |
| `of:sourceChannel` | `来源渠道` | `notes`（结构化摘要） | 用于区分招聘线公司与商务客户（`of:Account` 注释明确招聘线公司也存于此表） |
| `of:lastContactDate` | `最近沟通日期` | `occurredAt`（最近接触参考） | ISO 8601 日期转时间；缺失保留空 |
| `of:notes` | `备注` | `notes`（脱敏摘要） | **过滤**私人手机号、银行账号或未脱敏聊天原文 |
| — | — | `sourceSystem` / `sourceVersion` / `confirmationState` | `operation_forge_crm` / 快照版本 / `provisional`（签约核对后升 `confirmed`） |

**`of:CustomerStatus` 枚举映射**：

| CRM 枚举（`of:`） | 中文标签 | `MDNCompany.Organization.customerStatus` | 默认 `orgRole` 映射 |
| --- | --- | --- | --- |
| `of:CS_TargetCustomer` | 目标客户 | `target` | `prospect` |
| `of:CS_Contacted` | 已接触 | `contacted` | `prospect` |
| `of:CS_ProposalSent` | SOW已发送 | `proposal_sent` | `prospect` |
| `of:CS_Negotiation` | 谈判中 | `negotiation` | `prospect` |
| `of:CS_Signed` | 已签约 | `signed` | `client`（须以合同证据复核，不单凭表格标签视为已签） |
| `of:CS_Paused` | 暂停 | `paused` | 保留原角色 |
| `of:CS_Churned` | 流失 | `churned` | 保留原角色（标记历史） |

### 2.2 `of:Partner` → `Organization`

CRM 中 `Account` 与 `Partner` 均为 `of:Organization` 子类且在 OWL 中互斥（`AllDisjointClasses`）；在 `MDNCompany` 中统一建模为 `Organization`，通过 `orgRole` 与 `partnerType` 区分（若同一机构兼具客户与合作方身份，人工确认合并后置 `orgRole = 'mixed'`）：

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblEUz4ZBdpWHFEw`） | `MDNCompany 0.2.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`par_...`）+ `feishuRecordId` | `record_id` | `id`（`org.crm.par_<id>`）+ `sourceId` | 兼容 `par_local-<hash>` 与 `par_rec...` 两类真实 ID |
| `of:name` | `合作方名称` | `name` | 必填显示名 |
| `of:partnerType` | `合作类型` | `partnerType` | `PT_Channel→channel`、`PT_Delivery→delivery`、`PT_Tech→tech`、`PT_Referral→referral`、`PT_Supplier→supplier`、`PT_Other→other` |
| `of:partnerStatus`（legacy fallback `of:notes`） | `合作状态` | `customerStatus` 或 `notes` 标注合作状态 | 仅只读解析 `洽谈中/对接中/合作中/暂停/已终止`；不自动迁移 CRM legacy 字段（遵循 `CRM-GOVERNANCE.md`） |
| `of:cooperationMode`（legacy fallback `of:notes`） | `合作模式` | `notes`（结构化摘要） | 保留合作模式说明 |
| `of:contactName`（legacy fallback `of:role`） | `对接人` | 仅作 `notes` 文本参考；若有 `of:partnerHasContact` 则建 `PersonOrganization` Link | 无独立 `Contact` ID 时不自动捏造 `Person` 对象 |
| `of:partnerHasContact` | `关联联系人` | Link `PersonOrganization` | 指向对应 `Person` |
| `of:partnerHasActivity` | `关联活动` | `Evidence.sourceRef` / Link 关联 | 指向对应 `Evidence(outreach_activity)` |
| — | — | `orgRole` | 固定映射为 `partner`（`PT_Supplier` 可映射为 `vendor`） |

### 2.3 `of:Contact` → `Person` + Link `PersonOrganization`

**入库过滤与脱敏硬规则**：
- 若 `Contact` 未关联任何商务 `Account`/`Partner`/`Opportunity`，且备注已标明“非客户/同行/朋友/私域往来”，**禁止同步进入 `MDNCompany`**（留存于私域或 CRM 备查）。
- **严禁将个人 `wechatId` 原文、私人 `phone` 原文及私人聊天记录原文写入 `MDNCompany` 公司经营表**。

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblHaKXE4ti2er1J`） | `MDNCompany 0.2.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`person.crm.con_<recordId>`）+ `sourceId` | 稳定主键 |
| `of:name` | `姓名` | `name` | 必填显示名 |
| `of:role` / `of:jobTitle` | `角色` / 职位 | `roleTitle` | 合并展示职务与决策角色 |
| `of:contactValidity` | `联系人有效性` | `contactValidity` | `of:CV_Reachable → reachable`、`of:CV_Pending → pending`（缺失按 `pending` 处理，不假定可触达） |
| `of:email` / `of:feishuOpenId` / `of:wechatId` | `邮箱` / `飞书 Open ID` / `微信号` | `channelRef`（**脱敏引用**） | 仅记录可用渠道类型与 CRM 回跳引用（例如 `crm:con_rec...:channels=feishu,email`）；工作邮箱在获准商务范围可按需脱敏保留，私人微信/手机号**绝不落明文** |
| `of:contactOfAccount` / `of:contactOfPartner` | `所属客户` / 合作方 | Link `PersonOrganization`（`Person.organization → Organization.people`） | 保持 1 对多归属关系；历史跨租户个人号无归属组织时暂缓入公司库 |
| `of:introducedBy` / `of:indirectlyIntroducedBy` | 引荐人 | `Evidence` 或 `notes`（脱敏引荐出处） | 仅在商务商机需要溯源时记录引荐出处，不把个人社交图谱全量导入公司本体 |
| `of:hasPrimaryContact`（Account 侧） | 首要联系人 | `roleTitle` 标记或项目角色说明 | 具体项目中的提需求/确认范围/验收角色在 `Commitment` 与 `AcceptanceReview.reviewer` 中按项目显式绑定 |

### 2.4 `of:Opportunity` → `Opportunity` + Link `OpportunityOrganization`

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3jEDpS7YNphIJ`） | `MDNCompany 0.2.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`opp.crm.opp_<recordId>`）+ `sourceId` | 稳定主键 |
| `of:name` | `机会名称` | `name` | 必填标题 |
| `of:opportunityOfAccount` | `客户` | Link `OpportunityOrganization`（`Opportunity.organization → Organization.opportunities`） | 必填单归属（OWL `FunctionalProperty`） |
| `of:hasStage` | `销售阶段` | `stage`（见下表枚举映射）+ 可选备注保留原始阶段 | **重要**：CRM 有 7 个阶段，而 `MDNCompany 0.2.0` 枚举为 7 个（增加 `research`，合并 `SS_Lead`/`SS_Contacted` 为 `lead`） |
| `of:opportunityType` | `机会类型` | `opportunityType` | `OT_Sales→sales`、`OT_Recruiting→recruiting`、`OT_Financing→financing`、`OT_Channel→channel`（早期研究由 MDNCompany 标 `research`） |
| `of:amountUSD` + `of:currency` | `金额 USD` + `币种` | `amountUsd` + `currency` | 对齐 FIBO `MonetaryAmount`：非销售型（渠道合作）允许为空；若 `amountUsd` 有值而 `currency` 缺省，按 `of-crm-spt.ttl` 规则默认 `USD` 并标注来源口径 |
| `of:pricingStatus` | `定价状态` | `pricingStatus`（可选，枚举 `unpriced \| indicative \| quoted \| contracted`） | `PS_Priced → quoted`（已签约时 `contracted`）、`PS_Unpriced → unpriced`、`PS_NA → 省略/空`（非报价类商机不强填） |
| `of:winRate` + `of:winRateBasis` | `赢率 %` + `赢率口径` | `winRate`（0–100）；口径留存 CRM 或关联证据 | 区分“阶段基准”与“手工评估”，不把预测赢率当承诺收入 |
| `of:riskLevel` | `风险等级` | 留存 CRM 或关联风险 `Evidence` / `Decision` | `0.2.0` `Opportunity` 不单设字段，高风险项可提升为 `Decision` 或 `Dependency` |
| `of:nextAction` + `of:nextActionDue` | `下一步动作` + `下一步截止日期` | `nextAction` + `nextActionDue` | **人拥有字段**（见 `pack.json ownership`）：Stage 1 只读同步自 CRM，PA 只能提案不得直写 |
| `of:closedOn` + `of:closedReason` | 关闭日期 / `关闭原因` | 留存 CRM 与闭环 `Evidence`（并可记入 `occurredAt`） | 闭环审计留痕 |
| `of:spicedSituation` ~ `of:spicedDecision` | SPICED 资格要素 | 留存 CRM 或按需引用为 `Evidence`（不膨胀核心 Schema） | 保持公司经营对象精简，SPICED 细节留在 CRM 或按需以引用查看 |
| （Account 首要联系人 / 商机对接人） | 首要联系人 | Link `OpportunityPrimaryContact`（`Opportunity.primaryContact → Person.opportunities`，可选） | 有明确商机主联系人时绑定 |
| — | — | `primaryOwner` | CRM 单人默认映射为当前经营操作者；多成员扩展后按真实归属填写 |

**`of:SalesStage` → `MDNCompany.Opportunity.stage` 精确枚举映射**：

| CRM 阶段（`of:`） | 中文标签 | `MDNCompany 0.2.0` `Opportunity.stage` | 差异说明 |
| --- | --- | --- | --- |
| （非 CRM，早期探索/研究） | 早期研究 | `research` | 明确与正式商机和交付项目分离 |
| `of:SS_Lead` | 线索 Lead | `lead` | 可在 `notes` / `sourceStage` 保留 `SS_Lead` |
| `of:SS_Contacted` | 已接触 Contacted | `lead` | 归入 `lead`，在 `notes` / `sourceStage` 保留 `SS_Contacted` 以防无损回溯丢失粒度 |
| `of:SS_Qualified` | 需求确认 Qualified | `qualified` | 1:1 映射 |
| `of:SS_Proposal` | 方案/SOW Proposal | `proposal` | 1:1 映射 |
| `of:SS_Negotiation` | 谈判 Negotiation | `negotiation` | 1:1 映射 |
| `of:SS_Won` | 已赢单 Won | `won` | 1:1 映射；**注意**：`won` 仅代表商务赢单记录，仍需合同原件确认正式交付范围 |
| `of:SS_Lost` | 已丢单 Lost | `lost` | 1:1 映射 |

### 2.5 `of:Activity` → `Evidence(kind = 'outreach_activity')`

`Activity` 在 CRM 中记录销售接触事件；进入 `MDNCompany` 时**不另建冗余活动表**，而是映射为可追溯的 `Evidence` 对象（`kind = 'outreach_activity'`），支撑商机与项目的接触溯源：

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblZWJfh5Ua1TLIa`） | `MDNCompany 0.2.0` `Evidence` 字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`ev.crm.act_<recordId>`）+ `sourceId` | 稳定主键 |
| `of:activitySubject` | `活动主题` | `name` | 必填显示标题 |
| `of:hasActivityType` | `活动类型` | `kind = 'outreach_activity'`（备注保留类型：`客户沟通/发送资料/会议/报价合同/跟进提醒`） | 若为明确客户签收/合同回传邮件，须以原始邮件/文件另建 `confirmed_scope` 或 `acceptance_decision` 证据，不直接用 CRM 活动记录替代 |
| `of:activityTime` | `活动时间` | `occurredAt` | ISO 8601 date-time |
| `of:keyConclusion` / `of:activityContent` | `关键结论` / `活动内容` | `sourceRef` 指向 CRM 记录 URI（`crm://activity/act_<id>`），`notes` 仅放**脱敏关键结论** | **严禁拷贝完整微信/飞书聊天原文** |
| `of:activityOfAccount` / `of:activityOfOpportunity` / `of:activityOfPartner` | `客户` / `机会` / 合作方 | 关联至对应 `Organization` / `Opportunity` | 保留归属关系 |
| — | — | `sourceSystem` / `sourceVersion` / `recordedAt` / `confirmationState` | `operation_forge_crm` / 快照版本 / 同步时间 / `provisional` |

### 2.6 `of:Delivery` → `Project`（候选引用）+ Links

遵循 `mdn-foundry/README.md` 与 `of-crm.ttl` 口径：
- **过滤规则**：`of-crm.ttl` 明确说明“历史上 3 条 Lost 机会的 `Delivery` 行属台账遗留，不再新增”。同步器遇到 `deliveryOfOpportunity.hasStage == SS_Lost` 的历史 `Delivery` 行时，**默认跳过不建正式项目**（或在只读核对台账中标为 `confirmationState = 'revoked'` 历史遗留项）。
- **两步立项规则**：CRM 中赢单机会对应的 `Delivery` 首先以 `confirmationState = 'provisional'` 登记为候选 `Project` 引用；必须与 Forge 签署版合同/SOW 及交付索引核对后，方升级为 `confirmationState = 'confirmed'` 并补齐归属边界与 `Commitment`。

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl7DbWfHcCiLAlO`） | `MDNCompany 0.2.0` `Project` 字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`proj.crm.del_<recordId>`）+ `sourceId` | 稳定主键 |
| `of:name` | `交付名称` | `name` | 必填显示名 |
| — | — | `kind` | 默认 `client_delivery` |
| `of:deliveryOfAccount` | `客户` | Link `ProjectOrganization`（`Project.clientOrganization → Organization.projects`）+ `commissioner`（核对合同后取 `legalName`） | 客户主体以签署协议为准 |
| `of:deliveryOfOpportunity` | `机会` | Link `ProjectOpportunity`（`Project.originOpportunity → Opportunity.projects`） | 追溯赢单商机 |
| `of:hasProjectStatus` | `项目状态` | `deliveryStage`（见下表枚举映射） | **铁律**：仅映射 `deliveryStage`；**绝不**自动写入 `acceptanceStage`、`deploymentStage` 或 `billingStage` |
| `of:actualStartDate` / `of:actualEndDate` | `实际开始日` / `实际结束日` | 保留于项目时间参考 / 核对记录 | 实际结束日不等于客户验收日或收款结清日 |
| — | — | `businessOwner` / `primaryOwner` / `executor` / `objective` / `dataScope` / `ipReusePolicy` | 初始可由核对清单填充；`dataScope` 枚举 `company_internal \| project_restricted \| client_confidential \| public_safe`，`ipReusePolicy` 枚举 `company_reusable \| client_exclusive \| joint_licensed \| open_source \| undetermined` |
| — | — | `commercialStage` / `acceptanceStage` / `deploymentStage` / `billingStage` | **不从 CRM 猜测**；严格遵循 `0.2.0` 枚举：`commercialStage` (`uncontracted \| discussion \| scoping \| contracted \| amendment \| closed`)、`deliveryStage` (`not_started \| in_progress \| waiting_client \| blocked \| handover \| delivered \| paused \| cancelled`)、`deploymentStage` (`not_applicable \| staging \| pilot \| production \| retired`)、`acceptanceStage` (`not_started \| pending_review \| partial \| accepted \| needs_changes`)、`billingStage` (`not_applicable \| unbilled \| invoiced \| partial_paid \| paid \| disputed`) |

**`of:ProjectStatus` → `MDNCompany.Project.deliveryStage` 枚举映射**：

| CRM 枚举（`of:`） | 中文标签 | `MDNCompany.Project.deliveryStage` | 是否可自动推导 `acceptanceStage = 'accepted'` |
| --- | --- | --- | --- |
| `of:PS_NotStarted` | 待启动 | `not_started` | ❌ 否 |
| `of:PS_InProgress` | 进行中 | `in_progress` | ❌ 否 |
| `of:PS_WaitingClient` | 等待客户 | `waiting_client` | ❌ 否 |
| `of:PS_Blocked` | 阻塞 | `blocked` | ❌ 否 |
| `of:PS_Delivered` | 已交付 | `delivered` | ❌ **严禁**（见 NOVA 8 月结案包实证案例） |
| `of:PS_Paused` | 暂停 | `paused` | ❌ 否 |
| `of:PS_Cancelled` | 已取消 | `cancelled` | ❌ 否 |

---

## 3. Forge 业务文件系统（合同/SOW 与 D/E/A/P/H 记录）→ MDNCompany 0.2.0 映射

> **来源基线**：`/Users/proerror/Documents/Forge/OPERATING-SYSTEM.md` 与 `templates/delivery/{README,evidence-index,acceptance-note,poc-learning-log,handover-drill}-template.md`。

### 3.1 记录类型总览映射

| Forge 记录类别 | 本地目录 / 文件 | 编号格式 | `MDNCompany 0.2.0` 目标对象与链接 | 核心语义边界 |
| --- | --- | --- | --- | --- |
| **合同 / SOW / 变更单** | `clients/<slug>/contracts/current/`、`CURRENT-CONTRACT-PACKAGE.md`、`notes/requirements.md` | 签署版 PDF + SHA-256 | 升级 `Project`（`confirmationState = 'confirmed'`、`commercialStage = 'contracted'`、`commissioner`、`dataScope`、`ipReusePolicy`）+ 创建 `Commitment`、`AcceptanceCriterion`、`Evidence(kind='confirmed_scope')`、`CommercialMilestone` | 现行合同是验收机制与付款条件的最高依据；口头讨论与顾问推断仅留在 `requirements.md` 待决区，不直接建正式 `Commitment` |
| **交付项（`D`）** | `clients/<slug>/deliverables/README.md` | `D-001` … | `Commitment`（对应 SOW 承诺项）+ 每次实际提交对应一个 `DeliverableVersion`（`version` 不可覆写） | 交付项 `D` 编号保持稳定；同一 `D-xxx` 经历修改重提时，对应同一 `Commitment` 下的多个 `DeliverableVersion` |
| **证据项（`E`）** | `clients/<slug>/deliverables/evidence-index.md` | `E-001` … | `Evidence`（按实际证明性质区分 `kind`：`confirmed_scope` / `internal_verification` / `delivery_dispatch` / `acceptance_decision` / `poc_learning` / `handover_drill` / `billing_receipt`） | **文件存在 ≠ 实际执行；发件/投递 ≠ 客户收悉 ≠ 客户验收**；`Evidence` 仅存授权非敏感索引与 SHA-256/消息定位，不复制客户私有数据 |
| **客户确认与验收（`A`）** | `clients/<slug>/deliverables/acceptance-note.md` | `A-001` … | 当反馈性质为有效结论（`验收通过` / `要求补充` / `不接受` / 明确的局部 `部分接受` 对应拆分项）时，经经营操作者调用 `RecordAcceptance` 创建 `AcceptanceReview` + `Evidence(kind='acceptance_decision')` | **铁律**：`待确认` / `收悉` / 客户沉默 **绝不创建** `AcceptanceReview(result='accepted')`；替代记录必须新建 `A` 编号并保留历史；`authorityBasis` 必须写明确认人授权或合同完成条款 |
| **POC 学习回写（`P`）** | `clients/<slug>/deliverables/poc-learning-log.md` | `P-001` … | `WorkItem`（POC 实验任务）+ `Evidence(kind='poc_learning')` + 若涉及继续/调整/停止或正式实施约束回写则关联 `Decision` | **铁律**：POC 支持假设 ≠ 正式实现/上线/客户验收；预测价值、实测结果、客户认可三者分开记录，不转为收益保证 |
| **独立交接演练（`H`）** | `clients/<slug>/deliverables/handover-drill.md` | `H-001` … | `WorkItem`（交接演练任务）+ `Evidence(kind='handover_drill')`；演练缺口转为 `WorkItem` 或 `Dependency` | **铁律**：顾问介入或代操作须标“需协助”，严禁写成独立完成；演练通过不自动代表全阶段验收，客户对接手范围的确认仍须关联独立 `A-xxx` |
| **请款与收款凭证** | `clients/<slug>/invoices/` | Invoice / Receipt PDF | `CommercialMilestone` + `Evidence(kind='billing_receipt')` + 更新 `Project.billingStage` | 请款发出 ≠ 到账；内部验证通过 ≠ 满足合同付款条件 |

### 3.2 Forge 交付索引 8 状态 → `MDNCompany` 状态映射表

| Forge `deliverables/README.md` 交付状态 | `Commitment.state`（Machinery） | `Project.deliveryStage` 参考 | `Project.acceptanceStage` 参考 | 触发的 `MDNCompany` Action |
| --- | --- | --- | --- | --- |
| `未开始` | `open` | `not_started` | `not_started` | `RecordCommitment` |
| `进行中` | `open` | `in_progress` | `not_started` | 更新 `WorkItem` / `UpdateProjectDimensions` |
| `待验证` | `open` | `in_progress` | `not_started` | 尚无 `internal_verification` 证据，不得 `SubmitDeliverable` |
| `已验证待发送` | `open`（或保留 `in_review` 前置） | `in_progress` | `not_started` | 已具备内部验证 `E-xxx`，等待对外发送授权 |
| `已发送待确认` | `in_review` | `waiting_client` / `delivered` | `pending_review` | `SubmitDeliverable`（绑定 `version` + `internal_verification`）+ 另存 `delivery_dispatch` 证据 |
| `需补充` | `needs_changes` | `in_progress` | `needs_changes` | `RecordAcceptance(result='needs_changes')`（保留旧版本，下一次须提交新 `version`） |
| `已验收` | `fulfilled` | `delivered` | `accepted`（或 `partial` 若仅单项） | `RecordAcceptance(result='accepted')`（须绑定独立 `acceptance_decision` 与 `authorityBasis`） |
| `不适用` | 不建 `Commitment` 或单独标注范围依据 | 按 SOW 记录 | 省略（不填 `acceptanceStage`） | 留证说明不适用及范围依据 |

### 3.3 端到端实证映射示例（NOVA 一期 SOW #001A，依据 2026-11-28 回放报告）

下表全部取自真实隔离回放报告 `/Users/proerror/Documents/forge-validation/2026-11-28-mdn-foundry-nova/REPORT.md`（不编造任何未证实状态）：

| 层次 | 原始来源（CRM / Forge / 飞书） | `MDNCompany 0.2.0` 映射落点与关键字段 |
| --- | --- | --- |
| **组织** | CRM `Account recvk7RE13eb36`（历史显示名）+ 签署版协议 `clients/nova/20260604205134390.pdf` | `Organization(id='org.crm.acc_recvk7RE13eb36', legalName='Nova Technology International Limited', orgRole='client', sourceSystem='operation_forge_crm', sourceId='acc_recvk7RE13eb36', confirmationState='confirmed')` |
| **商机** | CRM `Opportunity recvk7RPbPi1R4` | `Opportunity(id='opp.crm.opp_recvk7RPbPi1R4', stage='won', sourceSystem='operation_forge_crm', sourceId='opp_recvk7RPbPi1R4', confirmationState='confirmed')` → Link `OpportunityOrganization` |
| **项目** | CRM `Delivery recvlIDdQQPRak`（来源状态 `PS_Delivered`）+ 签署协议 Exhibit A | `Project(id='proj.crm.del_recvlIDdQQPRak', kind='client_delivery', commissioner='Nova Technology International Limited', commercialStage='contracted', deliveryStage='delivered', acceptanceStage='partial', sourceSystem='operation_forge_crm', sourceId='del_recvlIDdQQPRak', confirmationState='confirmed')` |
| **承诺 1（已闭环）** | 协议 Exhibit A A.3(2) & A.7（SHA-256 `5eb468f1...`）+ Forge `02-training-and-enablement-pack.md` §4.1 | `Commitment`（提供 FWA 手动演练基准仓库）+ `AcceptanceCriterion`（合理提供训练材料）+ `Evidence(kind='confirmed_scope', sourceVersion='sha256:5eb468f1...')`；`DeliverableVersion(version='2026-06-23-share')`；`AcceptanceReview(result='accepted', authorityBasis='Exhibit A A.3(2) & A.7 合同完成条件 + 客户 6/25 回传同名 fork 分支与 6/26 项目群确认')` → `Commitment.state = 'fulfilled'` |
| **承诺 2（保留缺口）** | 8/12 范围确认 + 8/18 发件 ZIP（与 Forge 归档 SHA-256 一致，但缺客户收悉/确认独立依据） | `Commitment`（8 月最终结案包）+ `DeliverableVersion` → 保持 `Commitment.state = 'in_review'`，**`AcceptanceReview` 数量为 0**，绝不因 CRM `PS_Delivered` 或发件记录自动标为 `fulfilled` |

---

## 4. `ProjectSummary` 联邦发布契约（EIGOS / TOC / 客户独立本体 → MDNCompany）

独立项目（`EIGOS`、`TOC`、客户私有本体）拥有各自独立的数据库、凭据与发布周期。它们向 `MDNCompany` 上报进展、阻塞、发布与风险时，**只允许通过 `ProjectSummary` 契约发布经授权披露的经营摘要**。

### 4.1 `ProjectSummary` 字段契约

| 字段 | 类型 / 枚举 | 必填 | 说明与校验规则 |
| --- | --- | --- | --- |
| `id` | `string`（稳定键） | 是 | 推荐由四元组确定性生成（或服务端按 `dedupeKey` 唯一校验） |
| `name` | `string`（1–2000） | 是 | 经营可读的简短摘要标题 |
| `project` | `Link: ProjectSummaryProject → Project`（`ProjectSummary.project → Project.summaries`） | 是 | 必须指向 `MDNCompany` 中已存在的 `Project`（如 `EIGOS` 自有产品项目或 `TOC` 独立项目） |
| `sourceInstallation` | `string`（1–200） | 是 | 来源安装唯一标识，如 `eigos-prod`、`toc-foundry-pilot`、`client-nova-foundry` |
| `sourceOntology` | `string`（1–200） | 是 | 来源本体名及发布版本，如 `EigosCore@0.4.0`、`TocSolution@0.2.1` |
| `sourceObjectId` | `string`（1–200） | 是 | 来源本体中的稳定对象 ID（如 `Goal:q4-travel-loop`、`Event:golf-2026`、`Release:2026.11.28`） |
| `summaryVersion` | `string`（`^[A-Za-z0-9][A-Za-z0-9._-]*$`） | 是 | 来源方发布的单调版本号或内容摘要版本（如 `v1`、`2026-11-28.1`） |
| `dedupeKey` | `string`（1–2000） | 是（由 `PublishProjectSummary` 持久化写入） | 基于四元组 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 生成的持久化去重键，用于防重、同键内容冲突校验（409）与历史回查 |
| `summaryKind` | `milestone` \| `blocker` \| `risk` \| `release` \| `status_snapshot` | 可选（推荐默认 `status_snapshot`） | 摘要类别，支撑经营首页按阻塞/风险/里程碑聚合 |
| `summaryText` | `string`（1–8000） | 可选（推荐） | 经脱敏的经营摘要正文，**禁止包含客户原始业务数据、凭据、token、私人对话或未授权 PII** |
| `occurredAt` | ISO 8601 `date-time` | 是 | 项目内该事实实际发生时间 |
| `recordedAt` | ISO 8601 `date-time` | 是（服务端自动写入） | 进入 `MDNCompany` 的记录时间 |
| `expiresAt` | ISO 8601 `date-time` | 可选 | 摘要有效期截止时间；动态快照（`status_snapshot`/`blocker`）推荐设置 TTL（默认 14 天），不可变回执（`release`/`milestone`）可不设过期 |
| `disclosureLevel` | `company_internal` \| `executive_only` \| `partner_shareable` \| `public` | 是 | 授权披露范围：决定哪些公司成员/PA/外部方可读（如 `executive_only` 仅经营操作者可见，通用只读 PA 过滤） |
| `status` | `active` \| `stale` \| `revoked` | 是 | 当前有效性状态（新发布默认为 `active`） |
| `evidenceRef` | `string`（1–2000） | 是 | 项目侧可核查的证据指针（如发布清单 SHA-256、ProcessLog URI、验收报告路径，**不要求公司侧直接连库读取私密正文**） |
| `supersedesId` | `string`（`ProjectSummary.id`） | 可选 | 指向被本版本替代的前序 `ProjectSummary` ID |
| `revocationReason` | `string`（1–2000） | 可选（`status='revoked'` 时必填） | 撤销原因说明（如“勘误撤回”“客户撤回披露授权”“试点终止”） |

### 4.2 三类项目源的发布边界与禁止披露清单

| 项目源 | 典型 `sourceInstallation` / `sourceOntology` | 允许发布的 `ProjectSummary` 内容 | 严禁进入 `ProjectSummary` 的内容 |
| --- | --- | --- | --- |
| **EIGOS（自有产品）** | `eigos-main` / `EigosCore@<ver>` | 产品里程碑、验收通过的出行/酒店闭环数量指标、关键架构阻塞、引擎依赖版本、发布回执摘要 | 个人用户真实订单详情、实时 GPS 位置、个人与朋友 PA 对话内容、商户/供应商 OAuth Token 与密钥 |
| **TOC（独立业务项目）** | `toc-solution` / `TocSolution@<ver>` | 方案构建/测试通过摘要、双域（Golf + Conference）Machinery/Scenario 演练里程碑、边缘桥接阻塞项与商业推进前置风险 | 参会嘉宾个人身份/航班隐私细节、TAK CoT 实时坐标流、LiveKit PTT 原始音频与转写全文、Edge Bridge 密钥 |
| **客户独立本体项目** | `client-<slug>-<env>` / `<ClientOntology>@<ver>` | 获合同/客户明确授权的阶段里程碑、部署健康摘要、交付阻塞与需要公司协调的依赖项 | 客户生产库业务数据、客户员工 PII、私有代码片段、未获客户授权的内部缺陷细节 |

### 4.3 去重、版本演进、过期（`stale`）与撤销（`revoked`）语义

1. **发布与去重（`PublishProjectSummary`）**：
   - **唯一性键**：`(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)`；
   - **幂等重放**：同一四元组且核心内容（`name`、`summaryText`、`occurredAt`、`disclosureLevel`、`evidenceRef`）一致的重复投递，服务端直接返回原 `ProjectSummary` 对象；
   - **版本篡改冲突**：同一四元组但内容不一致时，服务端返回 **HTTP 409 Conflict**（要求发布方递增 `summaryVersion`，严禁原地篡改已发布版本）；
   - **自动替代链**：当同一 `(sourceInstallation, sourceOntology, sourceObjectId)` 发布更新的 `summaryVersion` 时，新版本以 `status = 'active'` 入库并通过 `supersedesId` 指向前序 `active` 版本，前序版本同步标记为 `status = 'stale'`（保留历史可追溯）。

2. **过期语义（`stale` · `MarkProjectSummaryStale`）**：
   - 以下两种情况 `ProjectSummary` 进入 `stale`：
     1. 同 `(sourceInstallation, sourceOntology, sourceObjectId)` 通过 `PublishProjectSummary` 发布新 `summaryVersion` 并声明 `supersedesId`，自动将前序 `active` 版本置为 `stale`；
     2. 超过 `expiresAt` 或经巡检确认已过期时，显式调用 `MarkProjectSummaryStale`（校验 `CanMarkProjectSummaryStale`：仅 `active` 状态可标旧）将 `status` 转为 `stale`。
   - **可读性与消费规则**：`stale` 摘要**保留可读**，但在公司经营首页默认标注“已过期/非最新”，提醒经营操作者向项目方核实最新进展；**绝不**将 `stale` 摘要当作当前有效阻塞或最新进展汇报给 PA。

3. **撤销语义（`revoked` · `RevokeProjectSummary`）**：
   - 当项目方发现事实勘误、撤回披露授权或来源对象作废时，通过 `RevokeProjectSummary`（校验 `CanRevokeProjectSummary`，携带 `summary` 引用、`expectedRevision`、`revocationReason`）将 `status` 转为 `revoked`；
   - **不可物理删除**：已撤销记录永久保留在 PG 审计历史中，且 `status = 'revoked'` 为终态（不可再复活为 `active`；如需更正须发布新 `summaryVersion`）；
   - **查询隔离**：经营总览与通用只读 PA 默认过滤 `status === 'revoked'` 的记录，仅在显式审计回看模式展示撤销原因与时间。

```mermaid
stateDiagram-v2
    [*] --> active : PublishProjectSummary（dedupeKey 四元组唯一校验通过）
    active --> stale : PublishProjectSummary(supersedesId) 或 MarkProjectSummaryStale（超时/巡检）
    active --> revoked : RevokeProjectSummary（必填 revocationReason）
    stale --> revoked : RevokeProjectSummary（事后撤回授权/勘误作废）
    revoked --> [*] : 终态（保留审计，禁止物理删除或复活）
```

---

## 5. 执行与核对检查清单（供导入器与 `0.2.0` 验证对齐）

1. **ID 与外键完整性**：每个导入的 `Opportunity` 必须能解析到 `Organization`；每个导入的 `Project`（来自 CRM `Delivery`）必须核对对应 `Opportunity` 非 `SS_Lost` 后再入候选。
2. **语义隔离红线**：
   - 检查无任何 `of:PS_Delivered` 直接写入 `AcceptanceReview`；
   - 检查无任何 `DeliverableVersion.verification` 被复用为 `AcceptanceReview.decisionEvidence`；
   - 检查无任何私人 `wechatId` / 私人手机号 / 未归户信号正文进入 `MDNCompany`；
   - 检查所有 `ProjectSummary` 均具备 `sourceInstallation`、`sourceOntology`、`sourceObjectId`、`summaryVersion`、`dedupeKey`、`occurredAt`、`disclosureLevel`、`status`、`evidenceRef`，并经 `ProjectSummaryProject` 关联至公司侧 `Project`。
3. **跨模块对齐核查点**：本规范的对象名、核心字段、枚举、Link 名、Action 名（含 `PublishProjectSummary` / `MarkProjectSummaryStale` / `RevokeProjectSummary`）、Provenance 6 字段与 `ProjectSummary` 契约均已对齐 `MDNCompany 0.2.0`（`ontology.mjs`），并与首版台账种子（`data/initial-ledger-seed.json`）及 PA 权限矩阵（`pa/mcp-permissions-matrix.json`）保持一致。
