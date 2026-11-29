# MDNCompany 0.3.0 来源映射、Provenance 与 ProjectSummary 规范

- **版本**：`0.3.0-spec`
- **日期**：2026-11-29
- **上游架构决策**：[CRM-INTEGRATION-ADR.md](CRM-INTEGRATION-ADR.md)
- **对应本体契约**：`MDNCompany 0.3.0`（20 ObjectTypes、5 Interfaces、10 Shared Properties、52 LinkTypes、2 Backing Data Sources、36 Actions、58 Functions、4 Machinery ProcessLogs）
- **覆盖范围**：
  1. 统一 `ProvenanceTracked` 与 `Accountable` / `Blockable` 接口契约、单一 Canonical ID 规范、去重与幂等规则；
  2. 真实 Backing `dataSources`（`CrmOrganizationSource`、`CrmPersonSource`）+ `submit_index` + `edit_policy: user_wins` 与流程对象例外（`Opportunity`）边界；
  3. `operation-forge-ontology`（CRM 6 类对象：`Account` / `Partner` / `Contact` / `Opportunity` / `Activity` / `Delivery`）→ `MDNCompany 0.3.0` 字段级、枚举级与强类型链接映射；
  4. `Forge` 交付闭环记录（合同/SOW 与 `D / E / A / P / H` 编号）→ `MDNCompany 0.3.0` 单一事实规范链接映射；
  5. `EIGOS` / `TOC` / 客户独立本体 → `MDNCompany 0.3.0` 的 `ProjectSummary` 联邦发布契约、默认拒绝安全边界与 HITL `Scenario Review` 流程。

---

## 1. 统一 Provenance 契约、接口体系与 Canonical ID 规范

### 1.1 `sharedProperties`（10）与 `interfaceTypes`（5）

`MDNCompany 0.3.0` 彻底移除全部冗余文本归属属性（11 个历史文本属性与旧 `primaryOwner` 共享属性均已删除），统一以规范对象链接作为单一事实源，通过 Foundry `v0.3.0` 原生 `sharedProperties` 与 `interfaceTypes` 支撑跨类型多态查询与原生 Object Set Search Around：

| Interface | 共享属性 / 接口链接 / 接口动作契约 | 实现对象类型 |
| --- | --- | --- |
| **`ProvenanceTracked`** | `sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`（**不可变首次记录时间**）、`updatedAt`、`confirmationState` | `Project`、`Commitment`、`Evidence`、`Organization`、`Person`、`Opportunity`、`WorkItem`、`Dependency`、`Decision`、`Asset`、`ProjectSummary`、`CommercialMilestone`（12 类） |
| **`Accountable`** | 纯链接契约（无冗余文本属性）：`accountablePerson → Person`（`cardinality: 'one'`，`required: false`） | `Project`（`primaryOwnerPerson`）、`Commitment`（`ownerPerson`）、`Opportunity`（`ownerPerson`）、`WorkItem`（`ownerPerson`）、`Decision`（`deciderPerson`）、`Dependency`（`blockerOwnerPerson`）、`Asset`（`maintainerPerson`）（**全部 7 类**） |
| **`Blockable`** | `id`、`name` + 反向链接 `blockingDependencies → Dependency` + 接口动作 `recordBlocker`（映射至 `RecordDependency`，`target → blockedTarget`） | `Commitment`、`WorkItem`、`Project`、`CommercialMilestone`（4 类） |
| **`Scenario`** | Foundry `v0.3.0` 原生 Scenario 元数据接口 | `OntologyScenario` |
| **`ProcessLog`** | Foundry Machinery 不可变状态迁移日志接口 | `CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（4 类） |

### 1.2 `ProvenanceTracked` 核心字段契约（7 字段）

| 字段 | 类型 / 格式 | 必填性 | 语义与取值约定 |
| --- | --- | --- | --- |
| `sourceSystem` | `string`（1–200） | 来源同步必填；手工默认 `mdn_company_manual` | 权威来源系统标识：`operation_forge_crm` \| `forge_repo` \| `feishu_base` \| `feishu_im` \| `feishu_mail` \| `feishu_doc` \| `wechat` \| `gmail` \| `github` \| `gitlab` \| `eigos_foundry` \| `toc_foundry` \| `client_foundry` \| `mdn_operator_confirmation` \| `initial_ledger_audit` \| `mdn_company_manual` |
| `sourceId` | `string`（1–200） | 来源同步必填 | 来源系统内的稳定原始主键。例如 CRM 实体的 `acc_recvk7RE13eb36` / `opp_recvk7RPbPi1R4` / `del_recvlIDdQQPRak` / `par_local-1c4f39d88a32799c783b` / `con_rec...`；Forge 记录的 `nova:D-001` / `nova:E-003` / `nova:A-001` |
| `sourceVersion` | `string`（1–2000） | 来源同步与 `Evidence` 必填 | 来源快照摘要、Git commit SHA、文件 SHA-256 或对象 revision。例如 `ttl:724dfd85d537`、`git:a770ab2`、`sha256:5eb468f1...` |
| `occurredAt` | ISO 8601 `date-time`（带时区） | `Evidence` / `ProjectSummary` 必填；主数据同步缺失时回退快照时间 | 业务事实实际发生时间（消息时间、合同签回时间、最近接触时间、发布时间） |
| `recordedAt` | ISO 8601 `date-time`（带时区） | Action 创建时服务端写入；**排除出数据源映射** | **不可变首次记录时间**：后续编辑 Action 严禁篡改 |
| `updatedAt` | ISO 8601 `date-time`（带时区） | Action 创建与编辑时服务端更新；**排除出数据源映射** | 对象最后一次 Action 状态或字段变更时间 |
| `confirmationState` | `string`（枚举） | **排除出数据源映射**；人工核实后经 Action 维护 | `unconfirmed` \| `provisional` \| `confirmed` \| `superseded` \| `revoked` |

> **保护不变式**：
> 1. 任何 `unconfirmed` 或 `provisional` 对象都不得自动触发 `Commitment.state = 'fulfilled'`、`AcceptanceReview.result = 'accepted'` 或 `CommercialMilestone` 已满足付款条件。
> 2. `Organization` 与 `Person` 启用 Foundry 引擎级 `edit_policy: 'user_wins'`，且 `legalName`、`confirmationState`、`recordedAt`、`updatedAt` 均排除出 `CrmOrganizationSource` / `CrmPersonSource` 数据源映射；因此后续 `submit_index` 重入库**原生绝不覆盖人工确认的 `legalName` 或降级 `confirmationState = 'confirmed'`**，且同步器对处于 `superseded`/`revoked` 的对象自动跳过。

```mermaid
stateDiagram-v2
    [*] --> unconfirmed : 自动信号抽取 / 待核查条目
    [*] --> provisional : 来源候选登记
    [*] --> confirmed : 合同原件 / 经营操作者通过 UpdateOrganizationProfile 确认
    unconfirmed --> provisional : 完成来源归户与初核
    unconfirmed --> revoked : 判定误报 / 非商务私域
    provisional --> confirmed : 操作者依据 SOW / 证据确认
    provisional --> revoked : 历史遗留 / 无效候选项剔除
    confirmed --> superseded : 产生替代版本或经 Decision 合并归档
    confirmed --> revoked : 源方撤销授权或勘误作废
```

### 1.3 单一 Canonical ID 规范、去重与幂等规则

全仓库（本体定义、映射规范、首版种子 `initial-ledger-seed.json`、同步器 `sync-crm-state.mjs`、回放与验证脚本）严格统一采用**连字符前缀键**（100% 满足 Foundry `key` 正则 `^[A-Za-z0-9][A-Za-z0-9._-]*$`，上限 80 字符；严禁混用历史点分前缀 `org.crm.*`）：

| 对象 / 来源实体 | `sourceId`（保留原始主键） | `MDNCompany 0.3.0` Canonical `id` | 入库通道与前缀守卫 |
| --- | --- | --- | --- |
| CRM `Account` → `Organization` | `acc_recvk7RE13eb36` | `org-acc_recvk7RE13eb36` | **仅限 `CrmOrganizationSource` (`submit_index`)**；`CanRegisterOrganization` 拒绝手工注册 `org-acc_*` |
| CRM 独立 `Partner` → `Organization` | `par_local-49552fa8092436b2c7e9` | `org-par_local-49552fa8092436b2c7e9` | **仅限 `CrmOrganizationSource` (`submit_index`)**；`CanRegisterOrganization` 拒绝手工注册 `org-par_*` |
| 手工 / 内部 `Organization` | `Forge/AGENTS.md` 等 | `org-<slug>`（如 `org-mandonothing`、`org-toc-lead`） | `RegisterOrganization` |
| CRM `Contact` → `Person` | `con_reczz28X54ZbqwIW` | `person-con_reczz28X54ZbqwIW` | **仅限 `CrmPersonSource` (`submit_index`)** + `LinkCrmRelationships`；`CanRegisterPerson` 拒绝手工注册 `person-con_*` |
| 手工 / 内部 `Person` | `internal:person:sonic` 等 | `person-<slug>`（如 `person-sonic`、`person-nova-client-engineer`） | `RegisterPerson` + `LinkCrmRelationships` |
| CRM `Opportunity` → `Opportunity` | `opp_recvk7RPbPi1R4` | `opp-opp_recvk7RPbPi1R4` | 流程对象例外：`RecordOpportunity` / `UpdateOpportunityDetails` / `AdvanceOpportunityStage` |
| 手工 `Opportunity` | `operator-confirmation:...` | `opp-<slug>`（如 `opp-toc-lead`） | `RecordOpportunity` |
| 外部独立登记 `Evidence` | `act_rec...` 等 | `ev-<slug>` | 人工/受控调用 `RecordEvidence`（CRM `Activity` 刻意排除出数据源自动入库） |
| Action 派生 `Evidence` | — | `scope:<commId>` / `verification:<delivId>` / `decision:<delivId>` / `decision-basis:<decId>:<rev>` / `billing-receipt:<msId>:<rev>` / `summary-source:<sumId>` | 由 `implementation.mjs` 确定性派生 |
| `Project` | `del_recvlIDdQQPRak` / 手工 | `proj-<slug>`（如 `proj-nova-phase1`、`proj-eigos`） | `RegisterProject`（CRM `Delivery` 绝不写入） |
| `Commitment` / `AcceptanceCriterion` | `nova:D-001` 等 | `nova-p1-fwa-benchmark-repo` 等；标准 `<commId>` 及 1:N 附加 `<commId>:ac-<k>` | `RecordCommitment` / `AddAcceptanceCriterion` |
| `DeliverableVersion` / `AcceptanceReview` | — | `<commId>:<version>` / `<delivId>` | `SubmitDeliverable` / `RecordAcceptance` |
| `WorkItem` / `Dependency` / `Decision` / `Asset` / `CommercialMilestone` | — | `wi-<slug>` / `dep-<slug>` / `dec-<slug>` / `asset-<slug>` / `ms-<slug>` | 对应专属 Action |
| `ProjectSummary` | 四元组 `(inst, ont, obj, ver)` | `ps-<sha256(4-tuple)[:24]>`（或显式 `ps-<slug>`） | `PublishProjectSummary`（携带结构化 `evidence` 对象） |

**幂等键、流偏移与防冲突规则**：
- **`submit_index` 流偏移**：按 `(source, stream)` 单调递增 `offset = lastOffset + 1`，在 checkpoint 文件（`mdn-crm-sync-checkpoint-v3`）中持久化 `streamOffsets`、`streamObservedAt` 与 `streamTransactionIds`，并在提交后轮询 `index_status` 直至 `state === 'applied'`；
- **Action 确定性 `requestId`**：
  - 链接对账：`crm-sync:Link:Person:<id>:<digest12>` / `crm-sync:Link:Opportunity:<id>:<digest12>`
  - 商机创建：`crm-sync:Opportunity:create:<id>:<digest12>`
  - 商机同阶段更新：`crm-sync:Opportunity:update:<id>:r<expectedRevision>:<patchDigest12>`
  - 商机阶段推进：`crm-sync:Opportunity:advance:<id>:<from>-to-<to>:r<expectedRevision>`
- **跨源合并（Entity Resolution）**：严禁按中文名/拼音模糊自动合并；CRM 同步仅执行已批准 ID 映射表（`APPROVED_PARTNER_TO_ACCOUNT_MERGE`），线上合并必须经 `MergeOrganizations` 并绑定已定案（`status = 'decided'`）的治理 `Decision`。

---

## 2. 真实 Backing `dataSources`、冲突策略与流程对象例外

`MDNCompany 0.3.0` 彻底移除旧版双写同步 Action 与伪数据源，仅对真正通过 `submit_index` 入库的两类主数据声明 Backing `dataSources`：

| 实体 | 入库方式 | Backing `dataSource` / Action | 冲突裁决与人工保护机制 |
| --- | --- | --- | --- |
| **`Organization`** | **真实 Datasource Indexing** | `CrmOrganizationSource`（reader: `ReadCrmOrganizationSnapshot`）→ `POST /ontology/services/submit_index` + `index_status` | 映射严格排除 `legalName`、`confirmationState`、`recordedAt`、`updatedAt`；开启 `edit_policy: 'user_wins'` 后，人工通过 `UpdateOrganizationProfile` 写入的 `legalName` 与 `confirmationState='confirmed'` 在后续重入库中原生保留；`CanRegisterOrganization` 阻止手工创建 `org-acc_*`/`org-par_*` |
| **`Person`** | **真实 Datasource Indexing + 纯链接 Action** | `CrmPersonSource`（reader: `ReadCrmPersonSnapshot`）→ `POST /ontology/services/submit_index` + `LinkCrmRelationships` | 映射严格排除 `confirmationState`、`recordedAt`、`updatedAt`；开启 `edit_policy: 'user_wins'`；索引应用后调用纯链接 Action `LinkCrmRelationships` 精确对账 M:N `PersonOrganization`；`CanRegisterPerson` 阻止手工创建 `person-con_*` |
| **`Opportunity`** | **显式流程对象例外（Action + Machinery）** | `RecordOpportunity` / `UpdateOpportunityDetails` / `AdvanceOpportunityStage` + `LinkCrmRelationships` | 不走 `submit_index`：确保全部阶段迁移受共享 `OPPORTUNITY_LEGAL_TRANSITIONS` 约束并写入不可变 `OpportunityStageLog`；CRM 非法跃迁（如回退 ≥ 2 步或篡改 `won`/`lost`）被拒写并记录 `reason: 'illegal_transition'` |
| **`Activity`** | **刻意排除出数据源入库** | 仅只读统计 `activitySummary`；需留证时人工调用 `RecordEvidence` | 避免海量私聊碎片污染公司经营库 |

---

## 3. Operation Forge CRM → MDNCompany 0.3.0 精确映射

> **来源基线**：`/Users/proerror/Documents/operation-forge-ontology`（`of-crm.ttl`、`of-crm-actions-partners.ttl`、`of-crm-spt.ttl`、`packs/operation-forge/pack.json`、`data/state.ttl`）。

### 3.1 `of:Account` → `Organization`（`CrmOrganizationSource`）

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3tzvTUtZS4aDI`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名 / `feishuRecordId` | `record_id` | `id`（`org-acc_<id>`）+ `sourceId`（`acc_<id>`） | 稳定主键，永不因改名变更 |
| `of:name` | `客户名称` | `name` | 保留经营通用名；**绝不覆盖**人工核实 `legalName` |
| （合同原件 / 尽调人工补充，**非 CRM**） | — | `legalName`（Edit-Only，排除出数据源） | 未确认时必须为 `null`/省略，严禁填 `"待确认"`；仅由 `UpdateOrganizationProfile` 维护，受 `user_wins` 保护 |
| `of:alias` | `别名` | `aliases` | 与现存别名并集合并去重排序 |
| `of:hasCustomerStatus` | `客户状态` | `customerStatus`（受控枚举）+ 默认 `orgRole` | 见下表枚举映射；不降级已确认 `client`/`internal`/`mixed` |
| `of:industry` | `行业` | `industry`（结构化字段） | 直接写入，严禁拼接进 `notes` |
| `of:sourceChannel` | `来源渠道` | `sourceChannel`（结构化字段） | 直接写入，严禁拼接进 `notes` |
| `of:customerType` | `客户类型` | `customerType`（结构化字段） | 直接写入，严禁拼接进 `notes` |
| `of:lastContactDate` | `最近沟通日期` | `occurredAt` | ISO 8601 `date-time`；缺失回退快照修改时间 |
| （双身份归并元数据） | — | `notes` | 仅保留简洁归并索引（如 `归并来源: par_...`），绝不拷贝原始聊天细节 |
| — | — | `sourceSystem` / `sourceVersion` | `operation_forge_crm` / `ttl:<sha256前12位>`（`confirmationState` 不进数据源行） |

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

### 3.2 `of:Partner` → `Organization`（`CrmOrganizationSource`，独立 `partnerStatus` 枚举）

CRM 中 `Account` 与 `Partner` 统一建模为 `Organization`；双身份机构（安势信息 `org-acc_recvsTjDsJu0fh`、滴滴出行 `org-acc_reczz28aaOaKk7pq`、去哪儿 `org-acc_reczz28dLjVVX9ft`）按 `APPROVED_PARTNER_TO_ACCOUNT_MERGE` 归并并置 `orgRole = 'mixed'`：

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblEUz4ZBdpWHFEw`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`par_...`） | `record_id` | 独立合作方 `id = org-par_<id>`；已归并双身份写入对应 `org-acc_<id>` | 严格按 ID 映射表驱动 |
| `of:name` | `合作方名称` | `name`（归并且名称不同时并入 `aliases`） | 必填显示名 |
| `of:partnerType` | `合作类型` | `partnerType`（受控枚举） | `PT_Channel→channel`、`PT_Delivery→delivery`、`PT_Tech→tech`、`PT_Referral→referral`、`PT_Supplier→supplier`、`PT_Other→other` |
| `of:partnerStatus`（legacy fallback `of:notes` 精确状态行） | `合作状态` | **`partnerStatus`（受控枚举）** | `洽谈中→discussing`、`对接中→onboarding`、`合作中→active`、`暂停→paused`、`已终止→terminated`；严禁写入 `customerStatus` 或 `notes` |
| `of:cooperationMode`（legacy fallback `of:notes` `合作模式` 短行） | `合作模式` | **`cooperationMode`（结构化字段）** | 直接写入，严禁拼接进 `notes` |
| `of:partnerHasContact` | `关联联系人` | M:N Link `PersonOrganization`（经 `LinkCrmRelationships`） | 与 `contactOfAccount` 统一解析为规范 `Organization` 列表 |
| — | — | `orgRole` | 独立合作方：`PT_Supplier → vendor`，其余 `partner`；双身份归并：`mixed` |

### 3.3 `of:Contact` → `Person`（`CrmPersonSource`）+ `LinkCrmRelationships`

**入库过滤与脱敏硬规则**：
- 若 `Contact` 未关联任何商务 `Account`/`Partner`，且 `of:notes` / `of:role` 明确标明“非客户/同行/朋友/私域往来”，**禁止同步进入 `MDNCompany`**；
- **严禁将个人手机号、`wxid_*`、`ou_*`、`oc_*`、`@chatroom`、明文邮箱或私人聊天原文写入 `MDNCompany`**。

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tblHaKXE4ti2er1J`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`con_...`） | `record_id` | `id`（`person-con_<id>`）+ `sourceId`（`con_<id>`） | 稳定主键 |
| `of:name` | `姓名` | `name` | 必填显示名 |
| `of:jobTitle` + `of:role` | 职位 / 角色 | `roleTitle` | 去重拼接并强制脱敏 |
| `of:contactValidity` | `联系人有效性` | `contactValidity` | `CV_Reachable → reachable`，其余 `pending` |
| `of:email` / `of:feishuOpenId` / `of:phone` / `of:wechatId` | 联系渠道 | `channelRef`（**脱敏引用**） | 仅存 `crm:<sourceId>:channels=<sorted-types>`，受策略脱敏保护 |
| `of:contactOfAccount` / `of:contactOfPartner` | `所属客户` / 合作方 | **M:N Link `PersonOrganization`** | `submit_index` 应用后调用 `LinkCrmRelationships({ person, organizations })` 精确对账 |

### 3.4 `of:Opportunity` → `Opportunity`（流程对象例外 + `OpportunityStageLog` Machinery）

| CRM 字段 / 谓词（`of:`） | 飞书 Base 列（`tbl3jEDpS7YNphIJ`） | `MDNCompany 0.3.0` 目标字段 | 转换规则与边界说明 |
| --- | --- | --- | --- |
| URI 本地名（`opp_...`） | `record_id` | `id`（`opp-opp_<id>`）+ `sourceId`（`opp_<id>`） | 先合并无类型碎片 `of:opp_<feishuRecordId>` |
| `of:name` | `机会名称` | `name` | 必填标题 |
| `of:opportunityOfAccount` | `客户` | Link `OpportunityOrganization` | 强类型组织链接（增量变化由 `LinkCrmRelationships` 对账） |
| `of:hasPrimaryContact`（Account 侧） | 首要联系人 | Link `OpportunityPrimaryContact` | 可选主联系人链接（增量变化由 `LinkCrmRelationships` 对账） |
| — | — | **必填 Link `OpportunityOwnerPerson`**（无文本归属字段） | 默认归属内部负责人 `person-sonic`，实现 `Accountable` 接口；查询函数经 `batchFollow` 派生 `primaryOwnerName` |
| `of:hasStage` | `销售阶段` | `stage`（强约束 Machinery + `OpportunityStageLog`） | `SS_Lead`/`SS_Contacted → lead`、`SS_Qualified → qualified`、`SS_Proposal → proposal`、`SS_Negotiation → negotiation`、`SS_Won → won`、`SS_Lost → lost`；合法跃迁表：`research < lead < qualified < proposal < negotiation`（前进任意步/`won`、任意活跃→`lost`、最多回退 1 步、`won`/`lost` 终态锁定）；**非法 CRM 跃迁不写入并在报告记为 `reason: "illegal_transition"`** |
| `of:opportunityType` | `机会类型` | `opportunityType`（受控枚举） | `OT_Sales→sales`、`OT_Recruiting→recruiting`、`OT_Financing→financing`、`OT_Channel→channel`、`OT_Research→research` |
| `of:amountUSD` + `of:currency` | `金额` + `币种` | **`amount` + ISO 4217 `currency` 枚举** | `RMB` 归一 `CNY`；有金额缺币种默认 `USD` |
| `of:pricingStatus` | `定价状态` | `pricingStatus` | `PS_Priced → quoted`（`won` 时 `contracted`）、`PS_Unpriced → unpriced`、`PS_NA → 省略` |
| `of:winRate` | `赢率 %` | `winRate`（0–100 百分数） | 若上游为 `0 < raw <= 1` 小数自动归一为百分数 |
| `of:nextAction` + `of:nextActionDue` | `下一步动作` + 截止时间 | `nextAction` + `nextActionDue` | 同阶段走 `UpdateOpportunityDetails`；合法阶段变更走 `AdvanceOpportunityStage` |

### 3.5 `of:Activity` → 仅只读统计摘要（刻意排除出数据源入库）

- Stage 1 增量同步默认仅输出只读 `activitySummary`（总数、类型分布、起止时间，绝不复制聊天原文）；
- 需要将关键商务触点登记为可追溯证据时，由人工/受控流程显式调用 **`RecordEvidence`** 落为 `Evidence(kind = 'outreach_activity')` 并通过 `EvidenceOrganization` / `EvidenceOpportunity` 链接关联。

### 3.6 `of:Delivery` → 只读 `deliveryCandidates[]`（Single Writer 保护）

- **Stage 1 铁律**：CRM `Delivery` **绝不自动创建或修改 `MDNCompany` 的 `Project` / `Commitment` / `DeliverableVersion` / `AcceptanceReview`**；
- 3 条 `PS_Cancelled` / `SS_Lost` 历史遗留记录只读标注 `excluded_historical_lost_or_cancelled`；
- NOVA（`del_recvlIDdQQPRak` → `proj-nova-phase1`）只读标注 `already_confirmed_in_foundry_readonly`；
- 新赢单候选仅标注 `provisional_candidate_requires_contract_review`，核对合同后由经营操作者调用 `RegisterProject` 正式立项。

---

## 4. Forge 业务文件系统与单一事实规范链接映射（Item 4 / 5 / 6）

### 4.1 强类型图谱关系与 4 套强约束 Machinery 状态机

`MDNCompany 0.3.0` 彻底移除 11 个重复文本归属/引用属性（包括历史项目/承诺/商机/工作项/依赖/决定/资产/验收上的纯文本人名、组织名与摘要裸字符串引用），全部改由强类型图谱链接表达，并在只读查询函数中通过 `batchFollow` 派生展示名：

| 业务领域 | `0.3.0` 规范链接（单一事实源） | 强约束 Machinery ProcessLog 与 Guard |
| --- | --- | --- |
| **项目与归属** | 必填 `ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`；可选 `ProjectCommissionerOrg`、`ProjectExecutorOrg`、`ProjectOrganization`、`ProjectOpportunity` | 查询函数派生 `businessOwnerName`、`primaryOwnerName`、`commissionerName`、`executorName` |
| **承诺与 1:N 验收标准** | 必填 `CommitmentOwnerPerson`、`CommitmentRecipientOrg`；`CommitmentCurrentDelivery`；1:N `CriterionCommitment`；验收必填 `ReviewReviewerPerson` | `CommitmentStateLog`（`open → in_review → needs_changes / fulfilled`）；`CanRecordAcceptance` 校验当前版本、隶属标准及独立验收来源 |
| **工作项与 `Blockable` 单目标依赖** | `WorkItemOwnerPerson`（必填）；`RecordDependency` 仅接受单一 `blockedTarget: Blockable` 并创建唯一具体链接（`DependencyBlockedCommitment` / `WorkItem` / `Project` / `Milestone`），同时暴露 `Blockable.actions.recordBlocker`；可选 `DependencyBlockerOwnerPerson` | `CanRecordDependency` / `CanResolveDependency` |
| **决定事项** | 必填 `DecisionDeciderPerson`；`DecisionSupersedes`、`DecisionProject`、`DecisionEvidence`（保留审计操作者 `decidedBy`/`supersededByActor`） | `DecisionStatusLog`（`pending → decided → superseded`）；被替代时永久保留原定案记录 |
| **商业节点** | `CommercialMilestoneProject`、`CommercialMilestoneCommitment`、`CommercialMilestoneReceipt`（ISO 4217 `currency`） | `CommercialMilestoneStatusLog`（共享 `MILESTONE_LEGAL_TRANSITIONS`：**移除 `disputed → paid`，`paid` 仅可由 `invoiced` 到达**，`disputed → trigger_met \| invoiced \| waived`） |
| **公司资产** | 必填 `AssetOwnerOrg`（全部公司资产指向 `org-mandonothing`）、`AssetMaintainerPerson`（`person-sonic`）；可选 `AssetProject` | 实现 `Accountable` 与 `ProvenanceTracked` |

### 4.2 NOVA 一期实证映射基线（Canonical ID + 规范链接版）

| 层次 | 原始来源（CRM / Forge / 确认记录） | `MDNCompany 0.3.0` 映射落点与规范链接 |
| --- | --- | --- |
| **内部主体与规范人员** | `Forge/AGENTS.md` + NOVA 演练回传证据 | `Organization(id='org-mandonothing', legalName=null, orgRole='internal', confirmationState='confirmed')`；`Person(id='person-sonic')` → `org-mandonothing`；`Person(id='person-nova-client-engineer', name='NOVA 客户工程师（演练回传侧）', confirmationState='provisional')` → `org-acc_recvk7RE13eb36` |
| **客户组织** | CRM `acc_recvk7RE13eb36` + 签署版协议 `clients/nova/20260604205134390.pdf` | 经 `CrmOrganizationSource` (`submit_index`) 入库后，经 `UpdateOrganizationProfile` 写入合同核实 `legalName='Nova Technology International Limited / 暖哇科技國際有限公司'` 与 `confirmationState='confirmed'`，受 `user_wins` 永久保护 |
| **商机** | CRM `opp_recvk7RPbPi1R4` | `Opportunity(id='opp-opp_recvk7RPbPi1R4', stage='won', amount=45000, currency='USD', pricingStatus='contracted', winRate=60)` → `OpportunityOrganization` + `OpportunityOwnerPerson(person-sonic)` |
| **项目** | CRM `del_recvlIDdQQPRak` + Exhibit A + 2026-11-28 操作者确认 | `Project(id='proj-nova-phase1', kind='client_delivery', commercialStage='closed', deliveryStage='delivered', deploymentStage='not_applicable', acceptanceStage='accepted', billingStage='paid', dataScope='client_confidential', ipReusePolicy='company_reusable')` → `ProjectBusinessOwnerOrg(org-mandonothing)` + `ProjectExecutorOrg(org-mandonothing)` + `ProjectCommissionerOrg(org-acc_recvk7RE13eb36)` + `ProjectOrganization(org-acc_recvk7RE13eb36)` + `ProjectPrimaryOwnerPerson(person-sonic)` + `ProjectOpportunity` |
| **承诺 1（FWA 基准仓库）** | Exhibit A A.3(2) & A.7 + 客户 fork 回传（E-03–E-07） | `Commitment(id='nova-p1-fwa-benchmark-repo', state='fulfilled')` → `CommitmentOwnerPerson(person-sonic)` + `CommitmentRecipientOrg(org-acc_recvk7RE13eb36)` + `CommitmentCurrentDelivery` → `AcceptanceReview(result='accepted', reviewerPerson=person-nova-client-engineer)` |
| **承诺 2（8 月最终结案包）** | 8/12 范围确认 + 8/18 ZIP + `operator-confirmation:2026-11-28:nova-phase1-closeout` | `Commitment(id='nova-p1-final-closeout-pack', state='fulfilled')` → `CommitmentOwnerPerson(person-sonic)` + `CommitmentRecipientOrg(org-acc_recvk7RE13eb36)` → `AcceptanceReview(result='accepted', reviewerPerson=person-sonic)`；内部验证与操作者验收来源严格分离 |

---

## 5. `ProjectSummary` 联邦契约、默认拒绝安全与 HITL Scenario Review

### 5.1 `ProjectSummary` 契约（`0.3.0` 结构化 Evidence 版）

| 字段 / 链接 | 类型 / 枚举 | 必填 | `0.3.0` 约束与规则 |
| --- | --- | --- | --- |
| `project`（`ProjectSummaryProject`） | `ref('Project')` | **是** | 必须指向已存在的公司侧 `Project` |
| `sourceInstallation` / `sourceOntology` / `sourceObjectId` / `summaryVersion` | `id` / `id` / `id` / `key` | 是 | **四元组唯一键**；未显式传 `id` 时确定性生成 `ps-<sha256(4-tuple)[:24]>` |
| `summaryKind` | `milestone \| blocker \| risk \| release \| status_snapshot` | 可选（受控枚举） | 严禁自由文本类别 |
| `occurredAt` / `expiresAt` | ISO 8601 `date-time` | `occurredAt` 必填 | `CanPublishProjectSummary` 强制校验 `expiresAt > occurredAt` |
| `disclosureLevel` | `company_internal \| executive_only \| partner_shareable \| public` | 是 | 控制公开范围与经营视图可见性 |
| `evidence` → Link `ProjectSummaryEvidence` | 结构化 `evidence` 记录（`sourceRef`, `sourceVersion`, `occurredAt`, 可选 `sourceSystem`, `sourceId`, `confirmationState`, `notes`） | **是** | 彻底取代旧裸字符串引用；每次发布自动创建 `Evidence(kind='project_summary_source')` 并建立 `ProjectSummaryEvidence` 链接 |
| Link `SummarySupersedes` | `ProjectSummary.supersedes → ProjectSummary.supersededBy` | 可选 | 发布新版本自动将前序 `active` 版本标为 `stale` |
| 幂等与防篡改语义 | — | 强制 | 比对摘要属性及所链接 `Evidence` 的 `sourceRef`/`sourceVersion`/`occurredAt`/`notes`：**同四元组同内容返回 `200`，异内容返回 `409 Conflict`** |

### 5.2 函数级披露拆分与默认拒绝安全边界

1. **函数级披露拆分（业务逻辑零鉴权代码）**：
   - `GetExecutiveOverview({ referenceTime?, withinDays? })` 无条件返回标准经营视图（`disclosureContext = 'standard'`），永远排除 `executive_only` 摘要与 `client_confidential` 项目（及其关联决定/承诺/验收/摘要/商业节点）；
   - `GetExecutiveOverviewIncludingRestricted({ referenceTime?, withinDays? })` 返回包含受限内容的完整经营视图（`disclosureContext = 'restricted_included'`），**仅限 `operator` 与 `operator_reviewer` 调用**，所有 PA 与 `crm_sync` 一律 403。
2. **默认拒绝（Default-Deny）Gateway 白名单与响应脱敏**：
   - 在单经营者共享账本（共享 `owner = sonic`）生产部署中，逐角色隔离由 Gateway 策略中间件（`pa/mcp-permissions-matrix.json` 显式白名单 + 通用递归响应脱敏器 + 非 JSON/SSE fail-closed 拦截）强制执行；
   - 对带有行/属性脱敏策略的所有受限角色全面封禁 `machinery_analysis`、`save_machinery_cases`、`process_status`、`machinery_next_actions`；
   - Foundry 原生 PG `object_policies` / `property_security` 为独立 `owner` 主体（如 `operator_reviewer`）配置并验证生效。
3. **HITL `Scenario Review` 人工审批合并闭环**：
   - `pa_curator` 在持久化 `OntologyScenario` 暂存变更并调用 `SubmitScenarioReviewForMerge`，由独立身份 `operator_reviewer` 检视差异后调用 `ApproveAndMergeScenarioReview` 触发 `MergeScenarioProposal` 原子合入。

---

## 6. 核对与回归检查清单（`MDNCompany 0.3.0`）

1. **真实 Datasource 与零双写**：`Organization`/`Person` 走 `CrmOrganizationSource`/`CrmPersonSource` (`submit_index` + `user_wins`) 与 `LinkCrmRelationships`；历史双写同步 Action 已彻底删除；`CanRegisterOrganization`/`CanRegisterPerson` 拦截 CRM 保留前缀。
2. **单一事实规范链接**：已移除全部 11 个重复文本归属/引用属性；全部责任人通过 `Accountable`（7 类）与规范 Person/Org 链接表达；`ProjectSummary` 强制携带结构化 `evidence` 记录。
3. **强约束状态机与非法跃迁保护**：`Opportunity` 共享 `OPPORTUNITY_LEGAL_TRANSITIONS`（CRM 非法跃迁拦截记为 `illegal_transition`）；`CommercialMilestone` 禁止 `disputed → paid`。
4. **语义隔离与脱敏红线**：`of:PS_Delivered` 绝不触发 `AcceptanceReview`；`internal_verification` 绝不可冒充 `acceptance_decision`；全量入库对象与同步报告经 `scanSensitiveLeakage` 校验 0 PII 泄漏。
