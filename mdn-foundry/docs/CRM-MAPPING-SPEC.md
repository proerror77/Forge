# MDNCompany 0.3.0 来源映射、Provenance 与 ProjectSummary 规范

- **版本**：`0.3.0-spec`
- **日期**：2026-11-29
- **上游架构决策**：[CRM-INTEGRATION-ADR.md](CRM-INTEGRATION-ADR.md)
- **对应本体契约**：`MDNCompany 0.3.0`（20 ObjectTypes、5 Interfaces、11 Shared Properties、49 Links、4 Backing Data Sources、38 Actions、61 Functions、4 Machinery ProcessLogs）
- **覆盖范围**：
  1. 统一 `ProvenanceTracked` 契约、共享属性与接口、单一 Canonical ID 规范、去重与幂等规则；
  2. Backing `dataSources` 与系统同步 Action / 人工编辑 Action 边界分离；
  3. `operation-forge-ontology`（CRM 6 类对象：`Account` / `Partner` / `Contact` / `Opportunity` / `Activity` / `Delivery`）→ `MDNCompany 0.3.0` 字段级、枚举级与强类型链接映射；
  4. `Forge` 交付闭环记录（合同/SOW 与 `D / E / A / P / H` 编号）→ `MDNCompany 0.3.0` 映射；
  5. `EIGOS` / `TOC` / 客户独立本体 → `MDNCompany 0.3.0` 的 `ProjectSummary` 联邦发布契约、OSP/PSP 行列安全与 HITL `Scenario Review` 流程。

---

## 1. 统一 Provenance 契约、接口体系与 Canonical ID 规范

### 1.1 `sharedProperties`（11）与 `interfaceTypes`（5）

`MDNCompany 0.3.0` 通过 Foundry `v0.3.0` 原生 `sharedProperties` 与 `interfaceTypes` 消除跨对象重复声明，并支撑跨类型多态查询与原生 Object Set Search Around：

| Interface | 共享属性 / 接口链接契约 | 实现对象类型 |
| --- | --- | --- |
| **`ProvenanceTracked`** | `sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`（**不可变首次记录时间**）、`updatedAt`、`confirmationState` | `Project`、`Commitment`、`Evidence`、`Organization`、`Person`、`Opportunity`、`WorkItem`、`Dependency`、`Decision`、`Asset`、`ProjectSummary`、`CommercialMilestone`（12 类） |
| **`OwnedRecord`** | `primaryOwner` + 接口链接 `ownerPerson → Person` | `Project`（`primaryOwnerPerson`）、`Commitment`、`Opportunity`、`WorkItem`、`Asset`（`maintainer` / `maintainerPerson`）（5 类） |
| **`Blockable`** | `id`、`name` + 接口反向链接 `blockingDependencies → Dependency`（并约束 `RecordDependency.objectParameters.blockedTarget: 'Blockable'`） | `Commitment`、`WorkItem`、`Project`、`CommercialMilestone`（4 类） |
| **`Scenario`** | Foundry `v0.3.0` 原生 Scenario 元数据接口 | `OntologyScenario` |
| **`ProcessLog`** | Foundry Machinery 不可变状态迁移日志接口 | `CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（4 类） |

### 1.2 `ProvenanceTracked` 核心字段契约（7 字段）

所有外部系统同步或映射进入 `MDNCompany 0.3.0` 的对象与证据记录，均遵守以下 7 个核心 Provenance 字段（手工创建对象可填 `sourceSystem = 'mdn_company_manual'` 与 `confirmationState`；来源映射导入时须按规则完整填充）：

| 字段 | 类型 / 格式 | 必填性 | 语义与取值约定 |
| --- | --- | --- | --- |
| `sourceSystem` | `string`（1–200） | 来源同步必填；手工默认 `mdn_company_manual` | 权威来源系统标识：`operation_forge_crm` \| `forge_repo` \| `feishu_base` \| `feishu_im` \| `feishu_mail` \| `feishu_doc` \| `wechat` \| `gmail` \| `github` \| `gitlab` \| `eigos_foundry` \| `toc_foundry` \| `client_foundry` \| `mdn_operator_confirmation` \| `initial_ledger_audit` \| `mdn_company_manual` |
| `sourceId` | `string`（1–200） | 来源同步必填 | 来源系统内的稳定原始主键。例如 CRM 实体的 `acc_recvk7RE13eb36` / `opp_recvk7RPbPi1R4` / `del_recvlIDdQQPRak` / `par_local-1c4f39d88a32799c783b` / `con_rec...` / `act_rec...`；Forge 记录的 `nova:D-001` / `nova:E-003` / `nova:A-001` |
| `sourceVersion` | `string`（1–2000） | 来源同步与 `Evidence` 必填 | 来源快照摘要、Git commit SHA、文件 SHA-256 或对象 revision。例如 `ttl:724dfd85d537`、`git:a770ab2`、`sha256:5eb468f1...` |
| `occurredAt` | ISO 8601 `date-time`（带时区） | `Evidence` / `ProjectSummary` 必填；主数据同步缺失时回退快照时间 | 业务事实实际发生时间（消息时间、合同签回时间、最近接触时间、发布时间） |
| `recordedAt` | ISO 8601 `date-time`（带时区） | 创建时服务端自动写入 | **不可变首次记录时间**：仅在对象创建时写入一次，后续所有 `Update*` / `Sync*` / `Advance*` / `Resolve*` 动作**严禁修改 `recordedAt`** |
| `updatedAt` | ISO 8601 `date-time`（带时区） | 每次创建与编辑由服务端自动更新 | 对象最后一次状态或字段变更时间 |
| `confirmationState` | `string`（枚举） | 来源同步默认 `provisional` | `unconfirmed`（未核实线索）\| `provisional`（来源同步或候选登记）\| `confirmed`（合同/权威证据或经营操作者确认）\| `superseded`（已被新版本或合并替代）\| `revoked`（已被撤回或作废） |

> **保护不变式**：
> 1. 任何 `unconfirmed` 或 `provisional` 对象都不得自动触发 `Commitment.state = 'fulfilled'`、`AcceptanceReview.result = 'accepted'` 或 `CommercialMilestone` 已满足付款条件。
> 2. 外部管道同步（`SyncOrganizationFromSource` / `SyncPersonFromSource` / `SyncOpportunityFromSource`）**严禁将 `confirmationState = 'confirmed'` 降级**，且对处于 `superseded` / `revoked` 的对象一律由 Guard 返回 `409 Conflict` 拒绝覆盖。

```mermaid
stateDiagram-v2
    [*] --> unconfirmed : 自动信号抽取 / 待核查条目
    [*] --> provisional : CRM 增量同步 / 候选 Delivery
    [*] --> confirmed : 合同原件 / 经营操作者直接确认
    unconfirmed --> provisional : 完成来源归户与初核
    unconfirmed --> revoked : 判定误报 / 非商务私域
    provisional --> confirmed : 操作者依据 SOW / 证据确认
    provisional --> revoked : 历史遗留 / 无效候选项剔除
    confirmed --> superseded : 产生替代版本或经 Decision 合并归档
    confirmed --> revoked : 源方撤销授权或勘误作废
```

### 1.3 单一 Canonical ID 规范、去重与幂等规则

全仓库（本体定义、映射规范、首版种子 `initial-ledger-seed.json`、同步器 `sync-crm-state.mjs`、回放与验证脚本）严格统一采用**连字符前缀键**（100% 满足 Foundry `key` 正则 `^[A-Za-z0-9][A-Za-z0-9._-]*$`，上限 80 字符；严禁混用历史点分前缀 `org.crm.*`）：

| 对象 / 来源实体 | `sourceId`（保留原始主键） | `MDNCompany 0.3.0` Canonical `id` | 说明 |
| --- | --- | --- | --- |
| CRM `Account` → `Organization` | `acc_recvk7RE13eb36` | `org-acc_recvk7RE13eb36` | 双身份合并（安势/滴滴/去哪儿）统一归并至 `Account` 侧 Canonical ID |
| CRM 独立 `Partner` → `Organization` | `par_local-49552fa8092436b2c7e9` | `org-par_local-49552fa8092436b2c7e9` | 兼容 `par_local-*` 与 `par_rec*` 两类真实 ID |
| 手工 / 内部 `Organization` | `Forge/AGENTS.md` 等 | `org-<slug>`（如 `org-mandonothing`、`org-toc-lead`） | 稳定人工标识 |
| CRM `Contact` → `Person` | `con_reczz28X54ZbqwIW` | `person-con_reczz28X54ZbqwIW` | 稳定联系人主键 |
| 内部 `Person` | `internal:person:sonic` | `person-<slug>`（如 `person-sonic`） | 作为公司内部所有权/决策/验收规范链接目标 |
| CRM `Opportunity` → `Opportunity` | `opp_recvk7RPbPi1R4` | `opp-opp_recvk7RPbPi1R4` | 稳定商机主键 |
| 手工 `Opportunity` | `operator-confirmation:...` | `opp-<slug>`（如 `opp-toc-lead`） | 售前早期线索 |
| CRM `Activity` → `Evidence` | `act_rec...` | `ev-act_rec...` | 外部独立登记证据（`RecordEvidence`） |
| Action 派生 `Evidence` | — | `scope:<commId>` / `verification:<delivId>` / `decision:<delivId>` / `decision-basis:<decId>:<rev>` / `billing-receipt:<msId>:<rev>` / `summary-source:<sumId>` | 由 `implementation.mjs` 确定性派生 |
| `Project` | `del_recvlIDdQQPRak` / 手工 | `proj-<sourceId>` 或 `proj-<slug>` / `prod-<slug>`（如 `proj-nova-phase1`、`proj-eigos`） | 已确认正式项目稳定主键 |
| `Commitment` / `AcceptanceCriterion` | `nova:D-001` 等 | `comm-<slug>`（或约定交付键如 `nova-p1-fwa-benchmark-repo`）；标准 `<commId>` 及 1:N 附加 `<commId>:ac-<k>` | 支持 1:N 多项验收标准 |
| `DeliverableVersion` / `AcceptanceReview` | — | `<commId>:<version>` / `<delivId>` | 每次提交唯一版本键，不可覆写 |
| `WorkItem` / `Dependency` / `Decision` / `Asset` / `CommercialMilestone` | — | `wi-<slug>` / `dep-<slug>` / `dec-<slug>` / `asset-<slug>` / `ms-<slug>` | 统一连字符前缀 |
| `ProjectSummary` | 四元组 `(inst, ont, obj, ver)` | `ps-<sha256(4-tuple)[:24]>`（或显式传入稳定 `ps-<slug>`） | 四元组直接查询去重，不再暴露冗余 `dedupeKey` 业务属性 |

**幂等键与防冲突规则**：
- 同步器调用 Action 时构造确定性 `requestId`：
  - 创建：`crm-sync:<ObjectType>:create:<id>:<digest12>`
  - 增量更新：`crm-sync:<ObjectType>:update:<id>:r<expectedRevision>:<patchDigest12>`
  - 阶段推进：`crm-sync:Opportunity:advance:<id>:<from>-to-<to>:r<expectedRevision>`
- **同 `requestId` 重试**：Foundry 原生幂等返回原已提交对象引用，0 重复记录；
- **并发修订冲突**：携带 `expectedRevision` 发生并发变更时返回 **HTTP 409 Conflict**；
- **跨源合并（Entity Resolution）**：严禁按中文名/拼音模糊自动合并；CRM 同步仅执行已批准 ID 映射表（`APPROVED_PARTNER_TO_ACCOUNT_MERGE`），线上合并必须经 `MergeOrganizations` 并绑定已定案（`status = 'decided'`）的治理 `Decision`，建立 `OrganizationMergedInto` 与 `OrganizationMergeDecision` 链接。

---

## 2. Backing `dataSources` 与系统同步 / 人工编辑分离

为避免将全部外部同步与人工决策混用同一组 Action（Golden Hammer），`MDNCompany 0.3.0` 显式声明 4 个 Foundry `dataSources` 并将**系统同步字段**与**人工核实 Edit-Only 字段**彻底分离：

| `dataSources` 声明 | 绑定对象类型 | 同步读取函数 | 管道同步 Action | 人工拥有 / Edit-Only 字段与受保护边界 |
| --- | --- | --- | --- | --- |
| `CrmOrganizationSource` | `Organization` | `ReadCrmOrganizationSnapshot` | `SyncOrganizationFromSource` | **`legalName`（显式排除出数据源与同步 Action 参数）**、`confirmationState = 'confirmed'`、已确认组织的非降级 `orgRole`、以及 `superseded`/`revoked` 终态；仅 `UpdateOrganizationProfile` / `MergeOrganizations` 可修改 |
| `CrmPersonSource` | `Person` | `ReadCrmPersonSnapshot` | `SyncPersonFromSource` | 仅同步脱敏 `channelRef`、`roleTitle`、`contactValidity` 与增量 M:N `organizations` 链接；不降级 `confirmed`，人工维护走 `UpdatePersonProfile` |
| `CrmOpportunitySource` | `Opportunity` | `ReadCrmOpportunitySnapshot` | `SyncOpportunityFromSource` / `AdvanceOpportunityStage` | 支持同阶段增量更新（`nextAction`、`nextActionDue`、`amount`、`currency`、`pricingStatus`、`winRate`）；**严禁篡改 `won`/`lost` 终态**，不降级 `confirmed`；人工维护走 `UpdateOpportunityDetails` / `AdvanceOpportunityStage` |
| `CrmActivityEvidenceSource` | `Evidence` | `ReadCrmActivityEvidenceSnapshot` | `RecordEvidence` | 仅承载脱敏关键结论与来源 URI，通过 `EvidenceOrganization` / `EvidenceOpportunity` 挂接，绝不复制原始微信/飞书聊天记录 |

---

## 3. Operation Forge CRM → MDNCompany 0.3.0 精确映射

> **来源基线**：`/Users/proerror/Documents/operation-forge-ontology`（`of-crm.ttl`、`of-crm-actions-partners.ttl`、`of-crm-spt.ttl`、`packs/operation-forge/pack.json`、`data/state.ttl`）。

### 3.1 `of:Account` → `Organization`（结构化属性直映，严禁 Kitchen Sink）

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3tzvTUtZS4aDI`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`org-acc_<id>`）+ `sourceId`（`acc_<id>`） | 稳定主键，永不因改名变更 |
| `of:name` | `客户名称` | `name` | 保留经营通用名；**绝不覆盖**人工核实 `legalName` |
| （合同原件 / 尽调人工补充，**非 CRM**） | — | `legalName`（Edit-Only） | 可选；未确认时必须为 `null`/省略，**严禁填入 `"待确认"` 或说明文字**；仅由 `UpdateOrganizationProfile` 或种子合同已核实项写入 |
| `of:alias` | `别名` | `aliases` | 数组去重排序；增量同步采用**并集合并**，不丢失人工补充别名 |
| `of:hasCustomerStatus` | `客户状态` | `customerStatus`（受控枚举）+ 默认 `orgRole` | 见下表枚举映射；不覆盖已合并的 `mixed` 或已确认 `client` |
| `of:industry` | `行业` | `industry`（结构化字段） | 直接写入 `Organization.industry`，**严禁拼接进 `notes`** |
| `of:sourceChannel` | `来源渠道` | `sourceChannel`（结构化字段） | 直接写入 `Organization.sourceChannel`，**严禁拼接进 `notes`** |
| `of:customerType` | `客户类型` | `customerType`（结构化字段） | 直接写入 `Organization.customerType`，**严禁拼接进 `notes`** |
| `of:lastContactDate` | `最近沟通日期` | `occurredAt` | ISO 8601 `date-time`；缺失回退快照修改时间 |
| （双身份归并元数据） | — | `notes`（仅非结构化说明） | 仅保留简洁归并索引（如 `归并来源: par_...`），**绝不拷贝 CRM 原始 `of:notes` 聊天细节或拼接结构化字段** |
| — | — | `sourceSystem` / `sourceVersion` / `confirmationState` | `operation_forge_crm` / `ttl:<sha256前12位>` / 默认 `provisional`（不降级已有 `confirmed`） |

**`of:CustomerStatus` → `Organization.customerStatus` 受控枚举映射**：

| CRM 枚举（`of:`） | 中文标签 | `MDNCompany 0.3.0` `customerStatus` | 默认 `orgRole` |
| --- | --- | --- | --- |
| `of:CS_TargetCustomer` / `of:CS_Target` | 目标客户 | `target` | `prospect` |
| `of:CS_Contacted` | 已接触 | `contacted` | `prospect` |
| `of:CS_ProposalSent` | SOW已发送 | `proposal_sent` | `prospect` |
| `of:CS_Negotiation` | 谈判中 | `negotiation` | `prospect` |
| `of:CS_Signed` | 已签约 | `signed` | `client`（须结合合同证据核验） |
| `of:CS_Paused` | 暂停 | `paused` | `prospect`（保留已有更强角色） |
| `of:CS_Churned` | 流失 | `churned` | `prospect`（保留已有更强角色） |

### 3.2 `of:Partner` → `Organization`（独立 `partnerStatus` 枚举，严禁污染 `customerStatus`）

CRM 中 `Account` 与 `Partner` 统一建模为 `Organization`；双身份机构（安势信息 `org-acc_recvsTjDsJu0fh`、滴滴出行 `org-acc_reczz28aaOaKk7pq`、去哪儿 `org-acc_reczz28dLjVVX9ft`）按 ID 映射表归并并置 `orgRole = 'mixed'`，同时保留双侧结构化字段：

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblEUz4ZBdpWHFEw`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`par_...`） | `record_id` | 独立合作方 `id = org-par_<id>`；已归并双身份写入对应 `org-acc_<id>` | 严格按 ID 映射表驱动 |
| `of:name` | `合作方名称` | `name`（归并且名称不同时并入 `aliases`） | 必填显示名 |
| `of:partnerType` | `合作类型` | `partnerType`（受控枚举） | `PT_Channel→channel`、`PT_Delivery→delivery`、`PT_Tech→tech`、`PT_Referral→referral`、`PT_Supplier→supplier`、`PT_Other→other` |
| `of:partnerStatus`（legacy fallback `of:notes` 精确状态行） | `合作状态` | **`partnerStatus`（受控枚举）** | `洽谈中→discussing`、`对接中→onboarding`、`合作中→active`、`暂停→paused`、`已终止→terminated`；**严禁将中文合作状态写入 `customerStatus` 或 `notes`** |
| `of:cooperationMode`（legacy fallback `of:notes` `合作模式` 短行） | `合作模式` | **`cooperationMode`（结构化字段）** | 直接写入 `Organization.cooperationMode`，**严禁拼接进 `notes`** |
| `of:partnerHasContact` | `关联联系人` | M:N Link `PersonOrganization` | 与 `contactOfAccount` 统一解析为规范 `Organization` 列表 |
| `of:partnerHasActivity` | `关联活动` | Link `EvidenceOrganization` | 指向 `Evidence(kind='outreach_activity')` |
| — | — | `orgRole` | 独立合作方：`PT_Supplier → vendor`，其余 `partner`；双身份归并：`mixed` |

### 3.3 `of:Contact` → `Person` + M:N Link `PersonOrganization`

**入库过滤与脱敏硬规则**：
- 若 `Contact` 未关联任何商务 `Account`/`Partner`，且 `of:notes` / `of:role` 明确标明“非客户/同行/朋友/私域往来”，**禁止同步进入 `MDNCompany`**；
- **严禁将个人手机号、`wxid_*`、`ou_*`、`oc_*`、`@chatroom`、明文邮箱或私人聊天原文写入 `MDNCompany`**。

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblHaKXE4ti2er1J`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`con_...`） | `record_id` | `id`（`person-con_<id>`）+ `sourceId`（`con_<id>`） | 稳定主键 |
| `of:name` | `姓名` | `name` | 必填显示名 |
| `of:jobTitle` + `of:role` | 职位 / `角色` | `roleTitle` | 去重拼接并强制脱敏 |
| `of:contactValidity` | `联系人有效性` | `contactValidity` | `CV_Reachable → reachable`，其余按 `pending` 处理 |
| `of:email` / `of:feishuOpenId` / `of:phone` / `of:wechatId` | 联系渠道 | `channelRef`（**脱敏引用**） | 仅存 `crm:<sourceId>:channels=<sorted-types>`（如 `crm:con_...:channels=email,feishu`）；绝不落明文联系方式，且受 PSP 属性安全策略保护 |
| `of:contactOfAccount` / `of:contactOfPartner` | `所属客户` / 合作方 | **M:N Link `PersonOrganization`**（`Person.organizations ↔ Organization.people`） | 解析全部关联组织（自动兼容双身份归并），通过 `SyncPersonFromSource` 增量补齐新增组织链接 |

### 3.4 `of:Opportunity` → `Opportunity` + Links + `OpportunityStageLog` Machinery

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3jEDpS7YNphIJ`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`opp_...`） | `record_id` | `id`（`opp-opp_<id>`）+ `sourceId`（`opp_<id>`） | 稳定主键；同步器先合并无类型碎片 `of:opp_<feishuRecordId>` |
| `of:name` | `机会名称` | `name` | 必填标题 |
| `of:opportunityOfAccount` | `客户` | Link `OpportunityOrganization`（`Opportunity.organization → Organization.opportunities`） | 强类型组织链接 |
| `of:hasPrimaryContact`（Account 侧） | 首要联系人 | Link `OpportunityPrimaryContact`（`Opportunity.primaryContact → Person.primaryOpportunities`） | 可选主联系人链接 |
| — | — | `primaryOwner` + Link `OpportunityOwnerPerson`（`Opportunity.ownerPerson → Person.ownedOpportunities`） | 规范默认归属内部负责人 `person-sonic`（`primaryOwner = 'Sonic'`），实现 `OwnedRecord` 接口 |
| `of:hasStage` | `销售阶段` | `stage`（受控枚举 + `OpportunityStageLog` Machinery） | `SS_Lead`/`SS_Contacted → lead`、`SS_Qualified → qualified`、`SS_Proposal → proposal`、`SS_Negotiation → negotiation`、`SS_Won → won`、`SS_Lost → lost`；MDNCompany 另支持 `research` |
| `of:opportunityType` | `机会类型` | `opportunityType`（**受控枚举**） | `OT_Sales→sales`、`OT_Recruiting→recruiting`、`OT_Financing→financing`、`OT_Channel→channel`、`OT_Research→research`；缺失时省略（严禁填 `"待确认"`） |
| `of:amountUSD` + `of:currency` | `金额` + `币种` | **`amount` + ISO 4217 `currency` 枚举** | **彻底消除 `amountUsd` 误命名**：支持 `USD \| CNY \| HKD \| SGD \| EUR \| GBP \| JPY \| ZAR \| AUD \| CAD \| CHF \| INR \| KRW \| TWD`（`RMB` 自动归一 `CNY`；有金额缺币种按 `of-crm-spt.ttl` 默认 `USD`） |
| `of:pricingStatus` | `定价状态` | `pricingStatus`（`unpriced \| indicative \| quoted \| contracted`） | `PS_Priced → quoted`（`won` 时 `contracted`）、`PS_Unpriced → unpriced`、`PS_NA → 省略` |
| `of:winRate` | `赢率 %` | `winRate`（0–100 百分数） | 若上游为 `0 < raw <= 1` 小数自动归一为 `0–100` 百分数 |
| `of:nextAction` + `of:nextActionDue` | `下一步动作` + 截止时间 | `nextAction` + `nextActionDue` | 同阶段变更通过 `SyncOpportunityFromSource` 增量同步（脱敏）；阶段变化通过 `AdvanceOpportunityStage` 走 `OpportunityStageLog` 状态机；终态 `won`/`lost` 锁定拒绝同步篡改 |

### 3.5 `of:Activity` → `Evidence(kind = 'outreach_activity')` + Links

- Stage 1 增量同步默认仅输出只读 `activitySummary`（严禁复制聊天原文）；
- 需要将关键商务触点登记为证据时，通过 `RecordEvidence`（或 `CrmActivityEvidenceSource`）落为 `Evidence(id = 'ev-act_<id>', kind = 'outreach_activity')`，并通过 **`EvidenceOrganization`** 与 **`EvidenceOpportunity`** 强类型链接关联到对应 `Organization` / `Opportunity`，`notes` 仅保留脱敏关键结论。

### 3.6 `of:Delivery` → 只读 `deliveryCandidates[]`（Single Writer 保护）

- **Stage 1 铁律**：CRM `Delivery` **绝不自动创建或修改 `MDNCompany` 的 `Project` / `Commitment` / `DeliverableVersion` / `AcceptanceReview`**；
- `of:hasProjectStatus == PS_Cancelled` 或关联 `Opportunity == SS_Lost` 的 3 条历史遗留记录，同步器只读标注 `excluded_historical_lost_or_cancelled`；
- 已在 `MDNCompany` 确认建档的项目（如 NOVA `del_recvlIDdQQPRak` → `proj-nova-phase1`）只读标注 `already_confirmed_in_foundry_readonly`；
- 新赢单候选仅标注 `provisional_candidate_requires_contract_review`，待核对合同/SOW 后由经营操作者调用 `RegisterProject`（关联 `ProjectOrganization`、`ProjectOpportunity`、`ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`）正式立项。

---

## 4. Forge 业务文件系统（合同/SOW 与 D/E/A/P/H 记录）→ MDNCompany 0.3.0 映射

### 4.1 强类型图谱关系与 4 套 Machinery 状态机

`MDNCompany 0.3.0` 彻底消除字符串伪外键与字符串多态：

| 业务领域 | `0.3.0` 强类型链接与结构升级 | 对应 Machinery ProcessLog 与 Guard |
| --- | --- | --- |
| **项目与归属** | `ProjectBusinessOwnerOrg`（`Project → Organization`）、`ProjectPrimaryOwnerPerson`（`Project → Person`）、`ProjectOrganization`（`clientOrganization` ↔ `clientProjects`）、`ProjectOpportunity` | `UpdateProjectDimensions` 保留不可变 `recordedAt` |
| **承诺与 1:N 验收标准** | `CommitmentCurrentDelivery`（取代 `currentDeliveryId`）、`CriterionCommitment` 升级为 **1:N**（`criteria`）、`CommitmentOwnerPerson`、`ReviewReviewerPerson` | `CommitmentStateLog`（`open → in_review → needs_changes / fulfilled`）；`AddAcceptanceCriterion` / `UpdateCommitmentMetadata` 在 `fulfilled` 终态拒绝；`CanRecordAcceptance` 校验当前版本、隶属标准及独立验收来源 |
| **工作项与 `Blockable` 依赖** | 彻底移除 `blockingTargetType`/`blockingTargetId`；`RecordDependency(blockedTarget: Blockable)` 绑定 4 条显式链接：`DependencyBlockedCommitment`、`DependencyBlockedWorkItem`、`DependencyBlockedProject`、`DependencyBlockedMilestone` + `DependencyBlockerOwnerPerson` | `CanRecordDependency` 校验接口目标无冲突、`CanResolveDependency` 仅允许解除 `active` 依赖 |
| **决定事项** | `DecisionSupersedes`（取代 `supersededById`）、`DecisionDeciderPerson`、`DecisionProject`、`DecisionEvidence` | `DecisionStatusLog`（`pending → decided → superseded`）；`CanResolveDecision` + `ResolveDecision` 在 `decided → superseded` 时**永久保留原 `decisionOutcome` / `rationale` / `decidedAt` / `decidedBy`**，仅新增 `supersededAt` / `supersededByActor` / `supersededReason` |
| **商业节点** | `CommercialMilestoneProject`、`CommercialMilestoneCommitment`、`CommercialMilestoneReceipt`（ISO 4217 `currency` 枚举） | `CommercialMilestoneStatusLog`（`scheduled → trigger_met → invoiced → paid`，及 `disputed`/`waived`）；`CanAdvanceCommercialMilestone` Guard 前置校验合法跃迁、正式验收、开票引用及收款凭证 |
| **公司资产** | `AssetOwnerOrg`、`AssetMaintainerPerson`、`AssetProject` | `RegisterAsset` / `UpdateAsset`（实现 `OwnedRecord` 与 `ProvenanceTracked`） |

### 4.2 NOVA 一期实证映射基线（Canonical ID 统一版）

| 层次 | 原始来源（CRM / Forge / 确认记录） | `MDNCompany 0.3.0` 映射落点与关键字段 |
| --- | --- | --- |
| **内部主体与负责人** | `Forge/AGENTS.md` | `Organization(id='org-mandonothing', legalName=null, orgRole='internal', confirmationState='confirmed')` + `Person(id='person-sonic', name='Sonic')` → M:N Link `PersonOrganization` |
| **客户组织** | CRM `acc_recvk7RE13eb36` + 签署版协议 `clients/nova/20260604205134390.pdf` | `Organization(id='org-acc_recvk7RE13eb36', legalName='Nova Technology International Limited / 暖哇科技國際有限公司', orgRole='client', customerStatus='signed', customerType='保险科技', sourceSystem='operation_forge_crm', sourceId='acc_recvk7RE13eb36', confirmationState='confirmed')` |
| **商机** | CRM `opp_recvk7RPbPi1R4` | `Opportunity(id='opp-opp_recvk7RPbPi1R4', stage='won', amount=45000, currency='USD', pricingStatus='contracted', winRate=60)` → Links `OpportunityOrganization` + `OpportunityOwnerPerson(person-sonic)` |
| **项目** | CRM `del_recvlIDdQQPRak` + Exhibit A + 2026-11-28 操作者确认 | `Project(id='proj-nova-phase1', kind='client_delivery', commercialStage='closed', deliveryStage='delivered', deploymentStage='not_applicable', acceptanceStage='accepted', billingStage='paid', dataScope='client_confidential', ipReusePolicy='company_reusable')` → Links `ProjectOrganization` + `ProjectOpportunity` + `ProjectBusinessOwnerOrg(org-mandonothing)` + `ProjectPrimaryOwnerPerson(person-sonic)` |
| **承诺 1（FWA 基准仓库）** | Exhibit A A.3(2) & A.7 + 客户 fork 回传（E-03–E-07） | `Commitment(id='nova-p1-fwa-benchmark-repo', state='fulfilled')` → `CommitmentCurrentDelivery(nova-p1-fwa-benchmark-repo:2026-06-23-share)` → `AcceptanceReview(result='accepted')` + `CommitmentStateLog` |
| **承诺 2（8 月最终结案包）** | 8/12 范围确认 + 8/18 ZIP + `operator-confirmation:2026-11-28:nova-phase1-closeout` | `Commitment(id='nova-p1-final-closeout-pack', state='fulfilled')` → `AcceptanceReview(reviewer='Sonic', reviewerPerson=person-sonic, result='accepted')`；内部验证与操作者验收决定来源严格分离，保留历史飞书发件回执未查回的诚实说明 |

---

## 5. `ProjectSummary` 联邦契约、OSP/PSP 安全与 HITL Scenario Review

### 5.1 `ProjectSummary` 契约（`0.3.0` 强类型版）

| 字段 / 链接 | 类型 / 枚举 | 必填 | `0.3.0` 约束与规则 |
| --- | --- | --- | --- |
| `project`（`ProjectSummaryProject`） | `ref('Project')` | **是**（`objectParameters` 强校验） | 必须指向已存在的公司侧 `Project`（防止悬空摘要） |
| `sourceInstallation` / `sourceOntology` / `sourceObjectId` / `summaryVersion` | `id` / `id` / `id` / `key` | 是 | **四元组唯一键**；未显式传 `id` 时确定性生成 `ps-<sha256(4-tuple)[:24]>`，不再暴露冗余 `dedupeKey` 业务属性 |
| `summaryKind` | `milestone \| blocker \| risk \| release \| status_snapshot` | 可选（受控枚举） | 严禁自由文本类别（如历史 `release_and_readiness` 归一为 `release`） |
| `occurredAt` / `expiresAt` | ISO 8601 `date-time` | `occurredAt` 必填 | `CanPublishProjectSummary` 强制校验 `expiresAt > occurredAt` |
| `disclosureLevel` | `company_internal \| executive_only \| partner_shareable \| public` | 是 | 决定 OSP 行级安全与经营查询可见性 |
| `evidenceRef` + Link `ProjectSummaryEvidence` | `text` + `Evidence` | `evidenceRef` 必填 | 每次发布自动建立（或显式绑定）`ProjectSummaryEvidence` 链接指向 `Evidence(kind='project_summary_source')` |
| Link `SummarySupersedes` | `ProjectSummary.supersedes → ProjectSummary.supersededBy` | 可选 | 取代字符串 `supersedesId`；发布新版本自动将前序 `active` 版本标为 `stale`（保留不可变 `recordedAt`） |
| 幂等与防篡改语义 | — | 强制 | **同四元组 + 同内容（即使不同 `requestId`）→ 200 幂等返回原对象**；**同四元组 + 不同内容 → 409 Conflict 防篡改** |

### 5.2 OSP / PSP 行级与属性级安全（Object & Property Security）

`MDNCompany 0.3.0` 结合 Foundry `v0.3.0` 原生安全原语与 Gateway Fail-Closed 策略门禁实现双层防护：
1. **Fail-Closed 门禁**：未在 `pa/mcp-permissions-matrix.json` 注册的 `clientId` 一律返回 `403 Forbidden`，绝不放行。
2. **行级安全（OSP — `eigos.object_policies` + Gateway 策略中间件）**：
   - `ProjectSummary` 中 `disclosureLevel = 'executive_only'` 对所有非经营操作者（含所有 PA 角色）完全不可见（覆盖 `/ontology/query`、`read_object`、`follow_links`、`evaluate_set`、`GetExecutiveOverview` 与 `/mcp`）；
   - `GetExecutiveOverview` 默认 `includeExecutiveOnly = false`（返回 `disclosureContext = 'standard'`），只读令牌或 `pa-*` 客户端传 `includeExecutiveOnly: true` 不会提权；
   - `Project` 中 `dataScope = 'client_confidential'` 按最小权限角色子集控制访问范围。
3. **属性级安全（PSP — `eigos.property_security` + Gateway 脱敏中间件）**：
   - 敏感商业与渠道属性（`CommercialMilestone.amount`、`CommercialMilestone.invoiceRef`、`CommercialMilestone.paymentEvidenceRef`、`Person.channelRef`）对受限 PA 角色置空/屏蔽，仅向授权角色暴露。
4. **最小权限角色子集与受限 OSDK**：通过 `pa/mcp-permissions-matrix.json` 与 `pa/scoped-osdk.mjs` 区分 `pa_sales_readonly`、`pa_delivery_readonly`、`pa_executive_readonly`、`pa_curator` 与 `operator` 角色子集，配合 Foundry 原生 `evaluate_set` / `aggregate_set` / `traverse` 进行标准筛选与统计。

### 5.3 HITL `Scenario Review` 人工审批合并闭环

对于 `pa_curator` 或 CRM 提案型自动化流程，严禁直接修改权威账本的高敏状态，统一走 Foundry `v0.3.0` 原生 **HITL Scenario Review** 闭环：
1. 提案方（`pa_curator`）在独立持久化 Scenario（`OntologyScenario`）中暂存变更（如新增 `WorkItem` / `Dependency` 或草拟 `Decision`）；
2. 提案方调用 `SubmitScenarioReviewForMerge`（指定经营操作者作为独立审核人，并在 `merge` 中绑定 `MergeScenarioProposal` 与 `expectedRevision = revision + 1`）；
3. 经营操作者（独立身份）通过 `ontology_pending_scenario_reviews` / `ontology_inspect_scenario_review` 检查对象、链接与冲突差异，确认无误后调用 `ApproveAndMergeScenarioReview` 原子批准并合并至实时账本（或调用 `RejectScenarioReview` 退回）；
4. 服务端持续对 `pa_curator` 硬拦截直写 `RecordAcceptance`、`ResolveDecision`、`AdvanceCommercialMilestone` 与自合并（403）。

---

## 6. 核对与回归检查清单（`MDNCompany 0.3.0`）

1. **Canonical ID 100% 统一**：规范文档、种子 `initial-ledger-seed.json`、同步器 `sync-crm-state.mjs`、回放与验证脚本全部统一为 `org-acc_...` / `org-par_...` / `person-con_...` / `opp-opp_...` 连字符前缀，零 `org.crm.*` 残留。
2. **零 Kitchen Sink 与零 Misnomer**：`Organization.notes` 不含 `行业:` / `来源渠道:` / `客户类型:` / `合作状态:` / `合作模式:`；`Organization.customerStatus` 不含中文合作状态；`Opportunity` 统一使用 `amount` + ISO 4217 `currency` 枚举（无 `amountUsd`）。
3. **种子与同步人工字段卫生**：`Organization.legalName` 绝不含 `"待确认"` 说明 prose（未确认用 `null`/省略）；CRM 增量同步更新已有 `Organization` / `Person` / 同阶段 `Opportunity` 时，**永不覆写已确认 `legalName`、`confirmationState = 'confirmed'`、不可变 `recordedAt` 或已终结 `won`/`lost` 商机**。
4. **语义隔离与脱敏红线**：`of:PS_Delivered` 绝不触发 `AcceptanceReview`；`internal_verification` 绝不可冒充 `acceptance_decision`；全量入库对象与同步报告经 `scanSensitiveLeakage` 校验 0 手机号 / `wxid_*` / `ou_*` / `oc_*` / `@chatroom` / 明文邮箱泄漏。
