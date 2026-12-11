# ADR-001：Operation Forge CRM 与 MDNCompany 架构整合决策

- **状态**：Accepted（面向 `MDNCompany 0.3.0` 与 Foundry `v0.3.0` 落地）
- **日期**：2026-11-29（初版 2026-11-28，升级对齐 `MDNCompany 0.3.0` Palantir Ontology 合规修订）
- **适用范围**：`ManDoNothing` / `Operation Front` 公司经营本体（`MDNCompany 0.3.0`）、既有 CRM 本体体系（`operation-forge-ontology`）、Forge 业务文件系统（`Forge`）、项目独立本体（`EIGOS`、`TOC`、客户独立本体）及个人私域边界。
- **配套规范**：字段级映射、统一 `ProvenanceTracked` 契约、Backing `dataSources`、Gateway 默认拒绝门禁与安全边界、HITL `Scenario Review` 与 `ProjectSummary` 联邦规范见 [CRM-MAPPING-SPEC.md](CRM-MAPPING-SPEC.md)。

---

## 1. 背景与现状盘点

ManDoNothing 当前并行存在两套经过真实业务验证的本体与工作区体系，以及多个独立的业务项目本体：

| 体系 | 技术栈与存储 | 当前真实规模与成熟能力 | 核心强项 | 结构性局限 |
| --- | --- | --- | --- | --- |
| **Operation Forge CRM**（`operation-forge-ontology`） | Python 引擎（`of_*.py`）+ OWL 2 DL / SHACL（`of-crm*.ttl`）+ 本地 RDF 快照（`data/state.ttl`）+ 飞书 Base 13 表 / 3 看板 | 91 类、32 对象属性、70 数据属性、40 Action、35 Function、6 Interface；当前 `data/state.ttl` 实盘已有 **35 客户、46 联系人、34 商机、95 活动、4 交付、13 合作方**（`ARCHITECTURE-ONEPAGER.md` 2026-11-10 文档基线为 31 客户 / 43 联系人 / 30 商机 / 89 活动 / 4 交付 / 5 合作方、3,984 信号中 233 已归户）；19 项每日体检、微信/飞书/邮箱/任务/日历采集与归户、`of_watch` + 快照 diff、提案审批流、`as_of` 时间旅行 | 面向一线 BD/获客的高频信号采集、归户、飞书 Base 双向协作与时间载体（任务/日历）同步；每日自动化运维闭环极成熟 | 以单文件 Turtle + 飞书 Base 为存储，缺乏强事务乐观锁、版本化交付与验收状态机、细粒度多 PA 服务端授权（MCP/A2A）与跨项目联邦抽象 |
| **MDNCompany**（`Forge/mdn-foundry/` on Foundry `v0.3.0`） | MDN Man Do Nothing Foundry Engine（TypeScript + Rust Query Kernel + WASM Function Host + Indexing 队列）+ 独立 PostgreSQL 17 + Gateway（HTTP / MCP / A2A）+ Workbench | `0.1.0` 打通交付验收闭环；`0.3.0` 升级至全公司经营 Palantir Ontology 合规版本：**20 ObjectTypes、5 Interfaces（`ProvenanceTracked`/`Accountable`/`Blockable`/`Scenario`/`ProcessLog`）、10 Shared Properties、52 LinkTypes、2 Backing `dataSources`（`CrmOrganizationSource`、`CrmPersonSource`）、36 Actions、58 Functions 与 4 套强约束 Machinery 状态机** | 强一致 PG17 事务、原生 Indexing（`submit_index` + `edit_policy: user_wins`）、4 套共享跃迁表的 Machinery 流程状态机（`Commitment`/`Decision`/`Opportunity`/`CommercialMilestone`）、单一事实规范链接、默认拒绝 Gateway 策略门禁、HITL `Scenario Review` 审批合并、Apollo 风格版本锁定安装 | 尚无微信/飞书消息采集器与低摩擦表格看板 UI，不适合在早期直接替代一线 CRM 的高频信号归户工作流 |
| **Forge 业务文件系统**（`Forge/clients/`） | Git 仓库 Markdown + PDF/DOCX/ZIP 归档 | 标准化客户工作区（`contracts/`、`proposals/`、`invoices/`、`deliverables/`）与 `D / E / A / P / H` 交付闭环模板 | 合同原件、SHA-256 归档、交付索引、验收原话与 POC/交接记录的可审计底稿 | 文件系统是记录与检查流程，不是实时查询与并发写入控制平面 |
| **独立项目本体**（`EIGOS`、`TOC`、客户独立本体） | 各自独立的 Foundry 安装与 PG17 数据库 | `EIGOS`（生活服务与个人/朋友 PA 协作）、`TOC`（Golf + Conference 双域调度与 TAK/LiveKit 边缘桥接）、客户私有部署 | 领域深度高，独立管理凭据、数据隔离、发布周期与 SLA | 绝不能与公司经营库混表或共享凭据，但公司负责人需要跨项目查看里程碑、阻塞与风险摘要 |

**核心架构问题**：如何让 `MDNCompany` 成为公司统一的“承诺、交付、验收与跨项目经营事实底座”，同时避免破坏 `operation-forge-ontology` 已稳定运行的 35 客户 / 34 商机 / 13 合作方与飞书 Base 协作及多渠道信号采集体系，并彻底杜绝“假数据源 + 双写 Action”反模式？

---

## 2. 备选方案对比与架构决策

### 2.1 候选方案评估

| 评估维度 | 方案 A：立即全量迁入 Foundry（一次性替代 CRM） | 方案 B：永久双轨独立（CRM 与 MDNCompany 永久平行，仅靠双写 Action） | 方案 C（**推荐**）：分阶段收敛——主数据走原生 `submit_index` + `user_wins`，流程对象走受控 Action + Machinery，按对象分阶段切换 Single Writer |
| --- | --- | --- | --- |
| **业务连续性与中断风险** | **高风险**。需重写 8 个渠道采集器（微信/飞书/Gmail/BOSS/短信）、信号归户、`of_carriers` 任务日历同步与飞书 Base 13 表双向投影，期间 BD 跟进易中断。 | **低风险**。短期不破坏现有 CRM 与飞书日常使用。 | **低风险**。Stage 0/1 零改动 CRM 采集与飞书工作流，先在 `MDNCompany` 跑通权威交付与原生索引入库。 |
| **事实唯一性（Single Writer）** | 高（全量在 PG17），但过渡期长、上线前无可用经营底座。 | **差**。若保留并行同步 Action 与手工 Action 双入口，会导致来源基线与人工编辑混写、缺乏引擎级 `source_values`/`object_edits` 冲突裁决。 | **高**。主数据（`Organization`/`Person`）走 Foundry 原生 `submit_index` + `user_wins`，流程对象（`Opportunity`）走共享跃迁表 Action，交付/验收/决策/资产由 `MDNCompany` 独占 Single Writer。 |
| **多 PA 接入与服务端安全** | 高，但交付周期过长（数月）。 | **割裂**。PA 需同时理解 Python MCP（CRM 20 工具）与 Foundry MCP 两套身份与权限模型。 | **高**。Stage 1 起所有公司经营查询与多 PA（Dots/Grok/Hermes）统一经 `MDNCompany` Foundry Gateway 默认拒绝白名单出入口，服务端强制 403 边界。 |
| **技术债与长期维护成本** | 短期工程量巨大，可能为兼容飞书表格细节污染核心公司本体。 | **高**。长期维护双写同步胶水与重复文本归属字段。 | **可控最优**。移除全部冗余文本归属属性与双写同步 Action，以规范图谱链接与真实 Indexing 管道维持低债架构。 |
| **回滚与验证能力** | 难以回滚。 | 无切换动作，但长期债务累积。 | **强**。每个阶段均可按对象独立回滚，且每步切换都有可量化门禁（`of_drift`、回放脚本、PA 覆盖扫描与独立 Schema 迁移演练）。 |

### 2.2 明确架构决策（Decision）

**采用方案 C：双轨演进 + 原生 Datasource Indexing（`submit_index` + `user_wins`）+ 显式流程对象例外 + 分对象渐进切换 Single Writer。**

核心架构原则如下：
1. **不立即推翻 `operation-forge-ontology`**：其多渠道信号采集（微信/飞书/邮箱/BOSS）、归户逻辑（`of_attribution`）、每日 19 项体检、时间载体同步（`of_carriers`）与飞书 Base 协作看板继续稳定服务于一线 BD 线索推进。
2. **`MDNCompany` 从第一天起就是「承诺、交付、验收、经营决策、公司资产与跨项目摘要」的唯一写入权威**：绝不在 CRM 的 `Delivery` 表里扩展复杂验收状态机，而是把 CRM `Delivery` 降级为只读立项候选输出（`deliveryCandidates[]`），由 `MDNCompany` 承载可审计的 `Project → Commitment → DeliverableVersion → AcceptanceReview` 链路。
3. **真实 Datasource 入库 vs 流程对象例外的清晰分流**：
   - **`Organization` 与 `Person`（主数据）→ 真实 Backing `dataSources` + `submit_index` + `edit_policy: user_wins`**：
     - `MDNCompany 0.3.0` 仅保留 **`CrmOrganizationSource`** 与 **`CrmPersonSource`** 两个真实数据源，彻底删除旧版双写同步 Action（历史 `Sync*FromSource` 已删除），并新增 `CanRegisterOrganization` / `CanRegisterPerson` 守卫禁止人工注册接口占用 CRM 保留前缀（`org-acc_`、`org-par_`、`person-con_`）；
     - 两个数据源映射均显式排除人工/编辑态字段（`legalName`、`confirmationState`、`recordedAt`、`updatedAt`），由 Foundry 引擎 `source_values` + `object_edits` 在 **`edit_policy = 'user_wins'`** 下原生裁决：CRM 后续 `submit_index` 重新入库可更新 `industry`、`partnerStatus`、`roleTitle` 等外部字段，同时**原生、不可绕过地保留人工通过 `UpdateOrganizationProfile` 确认的 `legalName` 与 `confirmationState = 'confirmed'`**；
     - 索引事务达到 `state = 'applied'` 后，由纯链接 Action **`LinkCrmRelationships`** 幂等对账 M:N `PersonOrganization` 与商机关联链接。
   - **`Opportunity`（显式、有据的流程对象例外）→ 受控 Action + 强约束 Machinery（`OpportunityStageLog`）**：
     - `Opportunity` 不是扁平主数据，而是带有受控生命周期状态机与不可变迁移审计日志（`OpportunityStageLog`）的流程对象；Foundry `submit_index` 批量入库仅处理属性基线合并，不执行业务状态机 Guard，也不生成 Machinery `ProcessLog`。
     - 因此 `MDNCompany 0.3.0` 显式决定 **`Opportunity` 不走 `submit_index`**（历史数据源声明已移除），而统一通过 **`RecordOpportunity`**（创建，必填 `ownerPerson`）、**`UpdateOpportunityDetails`**（同阶段更新）与 **`AdvanceOpportunityStage`**（合法阶段迁移，共享 `OPPORTUNITY_LEGAL_TRANSITIONS` 跃迁表）写入。
     - 当 CRM `state.ttl` 出现违反 `0.3.0` 跃迁表的阶段回跳（如回退 ≥ 2 步 `negotiation → lead`）或终态篡改（`won`/`lost`）时，同步器**拒绝写入**并在报告 `illegalTransitions[]` 中以 `reason: "illegal_transition"` 留痕，等待经营操作者介入核对。
   - **`Activity`（刻意排除出数据源入库）**：
     - CRM `Activity` 含大量碎片沟通与高敏私聊上下文，不声明 Backing `dataSource`，Stage 1 同步器仅输出只读脱敏聚合统计（`activitySummary`）；确需留证的关键商务触点通过人工/受控 Action **`RecordEvidence`** 显式落盘并链接 `EvidenceOrganization` / `EvidenceOpportunity`。
4. **长期终态（Stage 2 之后）**：`MDNCompany`（Foundry PG17）成为公司级全部核心主数据的统一写入权威；`operation-forge-ontology` 收缩为「外部渠道信号采集与归户边缘服务」，受控提案统一经 Foundry `v0.3.0` 原生 **HITL `Scenario Review`（`SubmitScenarioReviewForMerge` → `ApproveAndMergeScenarioReview` → `MergeScenarioProposal`）** 审批后原子合入；飞书 Base 收缩为只读看板与受控提案入口。

---

## 3. 三层领域边界（公司经营域 / 项目业务域 / 个人私域）

为防止数据污染、凭据越界与权限扩散，所有对象和系统必须严格归属以下三层边界之一：

```mermaid
flowchart TB
    subgraph L3["第三层：个人私域（Personal Private Domain）"]
        Priv["私人日程明细 / 个人微信聊天原文 / 私人手机与家庭关系<br/>CRM 未归户私人信号（3,751+ 条）/ 个人 PA 私密记忆"]
    end

    subgraph L2["第二层：项目业务域（Project Operational Domains · 各自独立安装）"]
        EIGOS["EIGOS 独立 Foundry 安装<br/>生活服务对象 / 供应商连接器 / 个人与朋友 PA 协作"]
        TOC["TOC 独立 Foundry 安装<br/>Golf + Conference / ArrivalPlan / TAK & LiveKit 边缘桥"]
        ClientProj["客户独立业务本体 / 私有代码库<br/>客户生产环境 / 业务数据 / 私有凭据"]
    end

    subgraph L1["第一层：公司经营域（Company Operations · MDNCompany on Foundry PG17）"]
        MDN["MDNCompany 本体（唯一经营事实底座）<br/>Organization / Person(索引) / Opportunity / Project / Commitment<br/>WorkItem / Dependency / Decision / DeliverableVersion<br/>AcceptanceCriterion / AcceptanceReview / Evidence<br/>CommercialMilestone / Asset / ProjectSummary"]
        CRM["Operation Forge CRM（售前线索采集与 Stage 0-1 主数据来源）"]
        ForgeRepo["Forge 仓库（合同原件 / SOW / D-E-A-P-H 底稿归档）"]
        Feishu["飞书 Base（协作视图 / 下游投影）"]
    end

    CRM -- "Organization/Person: submit_index + user_wins<br/>Opportunity: 受控 Action + Machinery" --> MDN
    ForgeRepo -- "合同/SOW 与 D/E/A/P/H 证据引用" --> MDN
    MDN -. "Stage 2 单向只读看板投影" .-> Feishu
    CRM <--> Feishu

    EIGOS -- "获准发布的 ProjectSummary（结构化 Evidence + 最小披露）" --> MDN
    TOC -- "获准发布的 ProjectSummary（正式立项后启用）" --> MDN
    ClientProj -- "获准发布的 ProjectSummary（脱敏摘要）" --> MDN

    Priv -. "仅经本人显式授权：可用时间窗口 / 已确认商务事实" .-> MDN
```

### 三层边界硬约束

| 边界层 | 物理与身份隔离 | 允许存放的内容 | 严禁越界的内容 | 跨层交互唯一合法通道 |
| --- | --- | --- | --- | --- |
| **第一层：公司经营域（`MDNCompany`）** | 公司专属 Foundry 安装 + 独立 PG17 + 公司 Principal/Grant 策略 | 客户/合作方组织、联系人经营索引（脱敏渠道引用）、商机、正式项目与规范归属链接、承诺、工作项、阻塞依赖、待决事项、交付版本、验收标准/结论、证据索引、商业款项节点、公司资产、获准的项目摘要 | 客户私有业务表、项目供应商 API 密钥、私人微信聊天原文、个人银行卡/手机号原文、未经核实的自动推断直接标为“已签约/已验收” | 对上通过 Foundry Gateway（HTTP/MCP/A2A 默认拒绝白名单）服务操作者与 PA；对下通过 `submit_index` / 商机 Action / `PublishProjectSummary` 接收事实 |
| **第二层：项目业务域（EIGOS / TOC / 客户本体）** | **每项目独立安装、独立数据库、独立发布摘要与独立身份域** | 项目专属业务对象、领域规则、私有连接器凭据、项目文件与索引、项目 Agent 记忆 | 不得反向直写 `MDNCompany` 数据库；不得把客户私有生产数据未经脱敏和授权同步到公司库 | 仅通过 `PublishProjectSummary`（携带结构化 `evidence` 记录与 `disclosureLevel`）向公司层发布带版本的 `ProjectSummary` |
| **第三层：个人私域** | 个人设备 / 个人账号 / 独立私密空间 | 私人生活事务、非商务社交（如 CRM 中已识别为“非客户/朋友/闲聊”的个人往来）、私人日程细节、个人财务与私人 PA 记忆 | 严禁全量自动导入公司经营本体或向公司 PA 开放检索 | 仅在本人明确授权后，提供**可用时间窗口**或**经本人确认的商务事实摘要**（通过显式 Action 提交，标注 `confirmationState: 'confirmed'`） |

---

## 4. 对象级写入权威（Single Writer）、飞书 Base 投影定位与演进阶段

### 4.1 三阶段演进路线与切换门禁

| 阶段 | 核心目标 | CRM（`operation-forge-ontology`）定位 | `MDNCompany`（Foundry PG17）定位 | 飞书 Base 定位 | 进入下一阶段的硬门禁（Cutover Gate） |
| --- | --- | --- | --- | --- | --- |
| **Stage 0：只读核对与来源映射（已完成基线）** | 建立全公司只读核对台账（`INITIAL-LEDGER-AUDIT.md`），用合成与真实种子回放验证 `MDNCompany 0.3.0` 与 PA 权限边界 | 保持全部售前对象（Account/Partner/Contact/Opportunity/Activity）与飞书同步正常运行，**零破坏** | 隔离试点运行；承载交付闭环、资产与项目摘要，对 CRM 数据做只读映射核对 | 继续作为 CRM 的受控协作面（`of_watch` + 提案机制） | ① 核对台账逐项确认无归属冲突；② `MDNCompany 0.3.0` 打包、`engine.js check`、`verify-installation.mjs` 全绿；③ 默认拒绝 Gateway 策略、覆盖扫描、分角色 OSDK 与 HITL `Scenario Review` 实测通过 |
| **Stage 1：交付与经营权威落 Foundry（当前目标）** | `MDNCompany 0.3.0` 上线单一经营操作者正式实例，成为交付承诺、验收、决策、资产与联邦摘要的唯一写入权威 | 继续作为**售前主数据（`Account`/`Partner`/`Contact`/`Opportunity`）的唯一写入权威**：`Organization`/`Person` 经 **`submit_index`** (`CrmOrganizationSource`/`CrmPersonSource`) + `user_wins` + `LinkCrmRelationships` 入库；`Opportunity` 经流程对象例外 Action 同步；`Delivery` 与 `Activity` 仅作只读审计输出 | 成为 `Project`（已确认）、`Commitment`（含 1:N `AcceptanceCriterion`）、`DeliverableVersion`、`AcceptanceReview`、`WorkItem`/`Dependency`（`Blockable` 单目标链接）/`Decision`、`CommercialMilestone`、`Asset`、`ProjectSummary` 的 **Single Writer** | 售前表继续由 CRM 投影；交付表（`tbl7DbWfHcCiLAlO`）改为接收 `MDNCompany` 的只读状态摘要，禁止在飞书直接改写验收结论 | ① CRM 连续 14 天 `of_drift --strict` 零未决差异；② `MDNCompany` 覆盖所有在执行客户项目与自有产品；③ Foundry Indexer → 飞书 Base 单向投影验证通过；④ 经营操作者确认 Workbench / PA 入口可覆盖日常商机更新 |
| **Stage 2：全经营主数据收敛 Foundry（长期终态）** | `Organization` / `Person` / `Opportunity` 写入权威按对象迁入 `MDNCompany`，彻底消除两套本体并行维护 | 拆分为无主数据权威的**信号采集与归户边缘服务**（经 `Scenario Review` 提案提交至 `MDNCompany` Gateway） | 成为公司经营层**全部核心对象的 Single Writer** | **纯只读业务看板与受控提案输入面**（人工改表仅触发 Scenario 提案，经 `ApproveAndMergeScenarioReview` 审批合并后再单向投影回表） | 每次单对象切换均完成：① 全量 ID 对账；② 写入口冻结与切换窗口验证；③ 7 天双读零偏差；④ 回滚剧本验证 |

### 4.2 逐对象 Single Writer、入库机制与切换矩阵

| `MDNCompany 0.3.0` 对象 | Stage 0–1 唯一写入权威（Single Writer） | Stage 2 唯一写入权威 | 同步 / 入库通道与上游底稿 | 飞书 Base 投影定位 | 切换点与关键约束 |
| --- | --- | --- | --- | --- | --- |
| **`Organization`**（融合 CRM `Account` + `Partner` + 内部主体） | **CRM**（外部字段经 `submit_index` / `CrmOrganizationSource` 入库）；**MDNCompany**（人工主体 `RegisterOrganization`、Edit-Only `legalName`/`confirmationState='confirmed'` 经 `UpdateOrganizationProfile`、`MergeOrganizations`） | **MDNCompany** | Backing `CrmOrganizationSource`（CRM `Account`/`Partner`）；Forge 签署版合同 | Stage 1：CRM 托管投影；Stage 2：Foundry 单向只读投影 | `CanRegisterOrganization` 拒绝手工注册 `org-acc_`/`org-par_`；`edit_policy = user_wins` 原生保护人工 `legalName` 与 `confirmed`；结构化 `customerStatus` / `partnerStatus` / `partnerType` / `industry` / `sourceChannel` / `customerType` / `cooperationMode` 零 Kitchen Sink |
| **`Person`**（自然人经营索引，M:N `PersonOrganization`） | **CRM**（外部联系人经 `submit_index` / `CrmPersonSource` + `LinkCrmRelationships` 入库）；**MDNCompany**（内部规范人员 `person-sonic`、`person-nova-client-engineer` 经 `RegisterPerson`） | **MDNCompany**（脱敏索引）；私密通讯录留 CRM/私域 | Backing `CrmPersonSource`（CRM `Contact`）；内部成员清单 | Stage 1：CRM 托管投影；Stage 2：脱敏姓名/角色只读投影 | `CanRegisterPerson` 拒绝手工注册 `person-con_`；非商务私域联系人不入库；仅存脱敏 `channelRef`；作为全部规范归属/决策/验收链接目标（实现 `Accountable`） |
| **`Opportunity`**（**流程对象例外** + `OpportunityStageLog` Machinery） | **CRM**（经 `RecordOpportunity` / `UpdateOpportunityDetails` / `AdvanceOpportunityStage` + `LinkCrmRelationships`）；**MDNCompany** 可登记 `research` 早期研究项 | **MDNCompany** | 流程对象 Action 例外（非 `submit_index`）；CRM `Opportunity` + Forge `proposals/` | Stage 1：CRM 托管投影；Stage 2：Foundry 只读看板 + Scenario 提案 | 共享 `OPPORTUNITY_LEGAL_TRANSITIONS` 约束跃迁（前进任意步/won/lost、最多回退 1 步、`won`/`lost` 终态锁定）；非法 CRM 跃迁拦截并记为 `illegal_transition`；统一 `amount` + ISO 4217 `currency`；强制 `ownerPerson` 链接（实现 `Accountable`） |
| **`Project`**（实现 `ProvenanceTracked`/`Accountable`/`Blockable`） | **MDNCompany**（CRM `Delivery` 仅产出只读 `deliveryCandidates[]`） | **MDNCompany** | CRM `Delivery`（只读候选）；Forge 签署版 MSA/SOW | `tbl7DbWfHcCiLAlO` 仅展示多维状态摘要（单向只读） | **Stage 1 即生效**：CRM `Delivery` 绝不写入 `Project`；所有归属均为规范链接（`ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`、`ProjectCommissionerOrg`、`ProjectExecutorOrg`、`ProjectOrganization`、`ProjectOpportunity`），零冗余文本归属属性 |
| **`Commitment`**（含 1:N `AcceptanceCriterion` + `CommitmentCurrentDelivery`） | **MDNCompany** | **MDNCompany** | Forge 签署版 SOW、`deliverables/README.md` (`D-xxx`) | 可选只读汇总视图，禁止在飞书直接改写状态 | **原生 Single Writer**；必填 `ownerPerson` 与 `recipientOrg`（`CommitmentRecipientOrg`）；受 `CommitmentStateLog` Machinery 与乐观锁约束 |
| **`DeliverableVersion`**（交付版本） | **MDNCompany** | **MDNCompany** | Forge 交付索引（`D-xxx`）、`evidence-index.md`（`E-xxx`）、Git commit / ZIP SHA-256 | 只读展示版本号与提交时间 | **原生 Single Writer**；绑定 `CommitmentCurrentDelivery` 与独立 `internal_verification` 证据，禁止覆写历史版本 |
| **`AcceptanceReview`**（验收结论 + 必填 `ReviewReviewerPerson`） | **MDNCompany**（**仅限获准经营操作者**） | **MDNCompany**（**仅限获准经营操作者**） | Forge `acceptance-note.md`（`A-xxx`）与客户/操作者独立确认记录 | 仅投影结论摘要与证据编号，**严禁飞书表直接触发验收通过** | **最高权限门禁**：服务端仅对经营操作者开放 `RecordAcceptance`，所有 PA 与 `crm_sync` 一律 403；必填规范 `reviewerPerson`；`CanRecordAcceptance` 硬校验当前版本、隶属标准及 `decisionEvidence` 独立性 |
| **`Asset`**（公司资产 + 必填 `AssetOwnerOrg` / `AssetMaintainerPerson`） | **MDNCompany** | **MDNCompany** | 官网、Foundry 引擎、CRM 本体包、Forge 模板包、TOC 售前原型参考包 | 可选只读资产清单 | **原生 Single Writer**；实现 `Accountable` 与 `ProvenanceTracked`，零文本 owner/maintainer 字段 |
| **`ProjectSummary`**（跨项目联邦摘要 + `SummarySupersedes` + 结构化 `ProjectSummaryEvidence`） | **来源项目本体生成 + `MDNCompany` 受控接收（`PublishProjectSummary`）** | 同左 | EIGOS / TOC / 客户独立 Foundry 安装 | 可选只读跨项目驾驶舱 | 强制关联 `Project`、`expiresAt > occurredAt`、受控 `summaryKind`、结构化 `evidence` 对象（取代旧裸字符串引用）、四元组同内容幂等 200 / 异内容 409 |
| **`WorkItem` / `Dependency` / `Decision` / `CommercialMilestone` / `Evidence`** | **MDNCompany**（CRM `Activity` 刻意排除出数据源入库，仅需留证时走 `RecordEvidence`） | **MDNCompany** | Forge `weekly-log.md`、`P-xxx`、`H-xxx`、`invoices/` | 只读阻塞/待决/应收看板 | `Dependency` 仅接受单一 `blockedTarget: Blockable` 并创建唯一具体链接（同时暴露 `Blockable.actions.recordBlocker`）；`Decision` 强制 `deciderPerson` 且 `DecisionStatusLog` 永久保留被替代前原定案记录；`CommercialMilestone` 移除了 `disputed → paid`（`paid` 仅可由 `invoiced` 到达） |

> **字段权威（MDNCompany 0.8.2）。** 上表的对象级写入权威已细化到字段：每个字段只有一个负责方，规则在 `implementation.mjs` 的 `FIELD_AUTHORITY`，设计见 `docs/FIELD-AUTHORITY-DESIGN.md`。与上表不同之处：`Opportunity` 的 `stage`、`nextAction`、`nextActionDue` 归 MDN，CRM 同步只在新建商机时给出起始值，不再调用 `AdvanceOpportunityStage`；合并进来的组织名称记在 MDN 负责的 `mergedAliases`，CRM 组织的 `aliases`、`orgRole` 等字段只随 CRM 更新；`ScheduleEvent` 的时间、地点和议程归日历，MDN 改期经 `RequestScheduleEventReschedule` 向日历发送更新。

---

## 5. 冲突处理与一致性治理策略

双轨并行及多来源汇聚期间，必须采用确定性、可审计的冲突裁决规则，严禁任何“最后写入覆盖（Last-Write-Wins）”的静默覆盖：

| 冲突场景 | 具体表现示例 | 确定性裁决策略 | 审计与留痕方式 |
| --- | --- | --- | --- |
| **1. 显示名 vs 法定主体名不一致** | CRM `Account acc_recvk7RE13eb36` 使用历史中文/简称，而签署版协议主体为 `Nova Technology International Limited` | **原生 `edit_policy: user_wins` + 数据源字段排除**：`legalName` 与 `confirmationState` 显式排除出 `CrmOrganizationSource`；人工通过 `UpdateOrganizationProfile` 写入 `object_edits` 后，引擎在后续每次 `submit_index` 重入库时原生保证人工覆盖字段优先，同时 `aliases` 保持并集合并。 | `source_values` 与 `object_edits` / `edit_history` 在 PG17 事务内分表留痕 |
| **2. CRM 粗粒度状态 vs Foundry 多维状态冲突** | CRM `Delivery del_recvlIDdQQPRak` 状态为 `PS_Delivered`，而交付结案包尚需独立验收确认 | **禁止跨维度自动推导**：CRM `PS_Delivered` 仅保留在只读 `deliveryCandidates[]` 参考，**绝不**自动推进 `acceptanceStage = 'accepted'` 或 `Commitment.state = 'fulfilled'`。 | 保持 `Commitment` 状态机与 `AcceptanceReview` 独立留证 |
| **3. CRM 商机阶段非法回跳或终态篡改** | CRM `state.ttl` 将 `negotiation` 商机回退至 `lead`（回退 ≥ 2 步），或企图修改终态 `won` 商机 | **共享跃迁表 + 同步器/Guard 双重拦阻**：同步器比对 `OPPORTUNITY_LEGAL_TRANSITIONS`，对非法阶段变更**拒绝写入**并在同步报告 `illegalTransitions[]` 记为 `reason: "illegal_transition"`；即便绕过同步器直调 `AdvanceOpportunityStage`，`CanAdvanceOpportunityStage` 仍返回 409。 | 同步报告 `illegalTransitions[]` 与 `OpportunityStageLog` 双重留痕 |
| **4. 并发修改与陈旧版本提交** | 两个客户端同时修改同一 `Commitment` 或提交旧版本验收 | **乐观锁 + 强类型版本链接校验**：Foundry `expectedRevision` 校验失败返回 **HTTP 409**；验收提交非 `CommitmentCurrentDelivery` 当前链接版本时 `CanRecordAcceptance` 拒绝。 | 冲突请求被服务端拦截，不污染事务日志 |
| **5. 索引流偏移重放与断点缺失** | 定时同步任务重试同一份 `state.ttl` 快照，或丢失 checkpoint 在已有流上运行 `--apply` | **单调流偏移与严格断点校验**：`submit_index` 依赖 checkpoint 持久化的 `streamOffsets` 单调递增；缺失 checkpoint 撞上已占用 offset 返回 409 时直接明确报错中止，绝不盲猜偏移量；`PublishProjectSummary` 同四元组同内容返回 `200`、异内容返回 **HTTP 409**。 | `index_streams` / `index_transactions` 与 checkpoint `streamTransactionIds` 可追溯 |
| **6. 非权威端手工修改与 PA 提案** | Stage 1 下操作者在飞书表手工改状态，或受控整理 PA 希望提交经营修订 | **Single Writer + HITL `Scenario Review`**：非权威端改动不得直写权威账本，统一在持久化 `OntologyScenario` 暂存并通过 `SubmitScenarioReviewForMerge` 提交，由独立身份经营操作者审阅并调用 `ApproveAndMergeScenarioReview` 触发 `MergeScenarioProposal` 原子合入。 | `OntologyScenario` 快照与审阅日志永久留痕 |
| **7. 跨源实体疑似重复（Entity Resolution）** | CRM `Account` 与 `Partner` 出现同名机构 | **宁缺毋滥，严禁自动模糊合并**：同步期仅按 `APPROVED_PARTNER_TO_ACCOUNT_MERGE` 精确 ID 映射归并；线上合并必须调用 `MergeOrganizations` 并由 `CanMergeOrganizations` 强校验已定案治理 `Decision(status='decided')`，将源组织置为终态 `superseded`。 | 合并决定作为 `Decision(status='decided')` 永久留痕 |
| **8. 内部验证冒充客户验收** | 调用方用内部测试/发件记录作为 `RecordAcceptance` 的 `decisionEvidence` | **代码级硬 Guard 拦截**：`CanRecordAcceptance` 强制校验 `decisionEvidence` 与 `DeliverableVersion.verification` 的 `(sourceRef, sourceVersion)` 必须不同，违者返回 HTTP 409 拒绝。 | 保留未通过记录与原状态，防止静默误标完成 |

> **字段权威（MDNCompany 0.8.2）。** 冲突不再靠 `user_wins` 裁决：MDN 内部写入来源负责的字段时，守卫直接拒绝；上线后来源字段改用 `latest_value`，只让上线前留下的人工值在来源下一次提交时让位。第 1 条里 `legalName` 等 MDN 负责的字段不由数据源提供，人工值照旧保留；第 3 条中 CRM 同步已不推进商机阶段，阶段由 MDN 维护。详见 `docs/FIELD-AUTHORITY-DESIGN.md`。

---

## 6. 安全边界、默认拒绝白名单、受限 OSDK 与 HITL Scenario Review

本架构决策直接约束所有 PA、同步进程与自动化代理的接入方式（具体权限矩阵、策略中间件与受限客户端由 `mdn-foundry/pa/` 与 `mdn-foundry/deploy/` 落地）：

1. **统一事实入口与默认拒绝（Default-Deny）白名单**：
   - 所有 PA 与同步客户端均只对接 `MDNCompany 0.3.0` 的 Foundry Gateway（HTTP / MCP / `scoped-osdk.mjs`），未在 `pa/mcp-permissions-matrix.json` 注册的 `clientId` 一律返回 `403 Forbidden`；
   - 每个非 `operator` 角色（`pa_sales_readonly`、`pa_delivery_readonly`、`pa_executive_readonly`、`pa_readonly`、`pa_curator`、`crm_sync`、`operator_reviewer`）均配置显式白名单（`allowedHttpEndpoints`、`allowedServices`、`allowedMcpTools`、`allowedFunctions`、`allowedActions`），未列入的任何现有或未来引擎服务/工具一律 403，且非 JSON / SSE 响应对受限角色 fail-closed 拦截。
2. **诚实说明生产安全边界与引擎已知限制**：
   - 在当前单经营者共享账本部署模式（所有 PA 共享数据 `owner = sonic`）下，生产环境的逐角色隔离边界由 **Default-Deny Gateway 策略中间件 + 通用递归响应脱敏器 + OAuth Scope 门禁** 强制执行（覆盖行级 `executive_only`/`client_confidential` 过滤、属性级 `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}` 与 `Person.channelRef` 置空，以及对含脱敏策略的角色全面封禁 `machinery_analysis` 等流程分析泄漏面）；
   - Foundry 原生 PG `object_policies` / `property_security` 在**独立 owner 主体**（如 `operator_reviewer`，`owner = sonic-reviewer`）之间生效并已端到端验证，但在共享同一 `owner` 的主体间不作区分（详见 `pa/PA-ACCESS-GUIDE.md` 中的引擎能力演进项：将安全主体 `subject/clientId` 与数据归属 `owner` 解耦）。
3. **函数级披露隔离（业务逻辑零鉴权代码）**：
   - `GetExecutiveOverview` 无条件仅返回标准公开经营视图（`disclosureContext = 'standard'`，排除 `executive_only` 摘要与 `client_confidential` 项目），业务逻辑内不检查 `clientId` 或 token scope；
   - `GetExecutiveOverviewIncludingRestricted`（`disclosureContext = 'restricted_included'`）仅对 `operator` / `operator_reviewer` 开放，所有 PA 与 `crm_sync` 调用一律返回 403。
4. **最小权限 `crm_sync` 角色与 HITL `Scenario Review` 闭环**：
   - CRM 增量同步器使用独立最小权限角色 `crm_sync`（`clientId: crm-sync-ingest`，令牌环境变量 `MDN_CRM_SYNC_TOKEN`），仅获授只读比对查询、`submit_index`/`index_status`、`LinkCrmRelationships` 与商机同步 Action，无权调用 `RecordAcceptance`、`UpdateOrganizationProfile`、`MergeOrganizations`、`ResolveDecision` 或 `GetExecutiveOverviewIncludingRestricted`；
   - `pa_curator` 仅可在独立 `OntologyScenario` 中起草变更并经 `SubmitScenarioReviewForMerge` → 独立审核人 `ApproveAndMergeScenarioReview` 原子合并。
5. **对外副作用分离**：发邮件、发飞书/微信消息、推送 Git 远端、生产发布均不属于 `MDNCompany` 的隐式副作用，仍沿用各自独立授权与既有执行系统。

---

## 7. 演进后果与残余风险

- **正面收益**：
  1. 零停机保护既有 35 客户 / 34 商机 / 13 合作方（`data/state.ttl` 实盘）与飞书 13 表日常运作；
  2. `Organization`/`Person` 采用真实的 Foundry `submit_index` + `edit_policy: user_wins` 入库机制，彻底告别“伪数据源 + 双写 Action”，同时为 `Opportunity` 保留了受 Machinery 强约束的流程对象边界；
  3. 全部归属与证据均收敛为单一规范图谱链接（零文本归属副本），支持跨 7 类对象的 `Accountable` 接口多态查询；
  4. 交付与验收的强一致状态机和独立证据门禁立即可用于真实客户（如 NOVA 及后续项目）。
- **已知代价与残余风险**：
  1. Stage 0–1 期间需维护 `sync/sync-crm-state.mjs` 定时运行并妥善保管 checkpoint 文件中的 `streamOffsets`；
  2. 若 CRM 与 Foundry 对同一活跃商机出现跨 2+ 步回跳分歧，同步器会安全拒写并记入 `illegalTransitions[]`，需经营操作者核实后在权威侧收口；
  3. 历史遗留数据（如 CRM 中 3 条 Lost 机会的遗留 `Delivery` 行、缺法定主体名的 `Account`）需通过只读核对台账人工补齐或显式标注待确认，不可自动推定；
  4. Stage 2 启动前提是 Foundry Indexer → 飞书 Base 只读投影与 Workbench 日常操作体验达到一线 BD 效率要求，在此之前不强行下线 `operation-forge-ontology` 的售前主数据写入权。
