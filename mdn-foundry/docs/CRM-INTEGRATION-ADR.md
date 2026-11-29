# ADR-001：Operation Forge CRM 与 MDNCompany 架构整合决策

- **状态**：Accepted（面向 `MDNCompany 0.3.0` 与 Foundry `v0.3.0` 落地）
- **日期**：2026-11-29（初版 2026-11-28，升级对齐 `MDNCompany 0.3.0` Palantir Ontology 合规契约）
- **适用范围**：`ManDoNothing` / `Operation Front` 公司经营本体（`MDNCompany 0.3.0`）、既有 CRM 本体体系（`operation-forge-ontology`）、Forge 业务文件系统（`Forge`）、项目独立本体（`EIGOS`、`TOC`、客户独立本体）及个人私域边界。
- **配套规范**：字段级映射、统一 `ProvenanceTracked` 契约、Backing `dataSources`、OSP/PSP 安全、HITL `Scenario Review` 与 `ProjectSummary` 联邦规范见 [CRM-MAPPING-SPEC.md](CRM-MAPPING-SPEC.md)。

---

## 1. 背景与现状盘点

ManDoNothing 当前并行存在两套经过真实业务验证的本体与工作区体系，以及多个独立的业务项目本体：

| 体系 | 技术栈与存储 | 当前真实规模与成熟能力 | 核心强项 | 结构性局限 |
| --- | --- | --- | --- | --- |
| **Operation Forge CRM**（`operation-forge-ontology`） | Python 引擎（`of_*.py`）+ OWL 2 DL / SHACL（`of-crm*.ttl`）+ 本地 RDF 快照（`data/state.ttl`）+ 飞书 Base 13 表 / 3 看板 | 91 类、32 对象属性、70 数据属性、40 Action、35 Function、6 Interface；当前 `data/state.ttl` 实盘已有 **35 客户、46 联系人、34 商机、95 活动、4 交付、13 合作方**（`ARCHITECTURE-ONEPAGER.md` 2026-11-10 文档基线为 31 客户 / 43 联系人 / 30 商机 / 89 活动 / 4 交付 / 5 合作方、3,984 信号中 233 已归户）；19 项每日体检、微信/飞书/邮箱/任务/日历采集与归户、`of_watch` + 快照 diff、提案审批流、`as_of` 时间旅行 | 面向一线 BD/获客的高频信号采集、归户、飞书 Base 双向协作与时间载体（任务/日历）同步；每日自动化运维闭环极成熟 | 以单文件 Turtle + 飞书 Base 为存储，缺乏强事务乐观锁、版本化交付与验收状态机、细粒度多 PA 服务端授权（MCP/A2A）与跨项目联邦抽象 |
| **MDNCompany**（`Forge/mdn-foundry/` on Foundry `v0.3.0`） | MDN Man Do Nothing Foundry Engine（TypeScript + Rust Query Kernel + WASM Function Host）+ 独立 PostgreSQL 17 + Gateway（HTTP / MCP / A2A）+ Workbench | `0.1.0` 打通交付验收闭环；`0.3.0` 升级至全公司经营 Palantir Ontology 合规版本：**20 ObjectTypes、5 Interfaces（`ProvenanceTracked`/`OwnedRecord`/`Blockable`/`Scenario`/`ProcessLog`）、11 Shared Properties、49 Links、4 Backing `dataSources`、38 Actions、61 Functions 与 4 套 Machinery 状态机** | 强一致 PG17 事务、原生 4 套 Machinery 流程状态机（`Commitment`/`Decision`/`Opportunity`/`CommercialMilestone`）、声明式 Guard、OSP/PSP 行列级安全与 Fail-Closed 门禁、HITL `Scenario Review` 审批合并、Apollo 风格版本锁定安装 | 尚无微信/飞书消息采集器与低摩擦表格看板 UI，不适合在早期直接替代一线 CRM 的高频信号归户工作流 |
| **Forge 业务文件系统**（`Forge/clients/`） | Git 仓库 Markdown + PDF/DOCX/ZIP 归档 | 标准化客户工作区（`contracts/`、`proposals/`、`invoices/`、`deliverables/`）与 `D / E / A / P / H` 交付闭环模板 | 合同原件、SHA-256 归档、交付索引、验收原话与 POC/交接记录的可审计底稿 | 文件系统是记录与检查流程，不是实时查询与并发写入控制平面 |
| **独立项目本体**（`EIGOS`、`TOC`、客户独立本体） | 各自独立的 Foundry 安装与 PG17 数据库 | `EIGOS`（生活服务与个人/朋友 PA 协作）、`TOC`（Golf + Conference 双域调度与 TAK/LiveKit 边缘桥接）、客户私有部署 | 领域深度高，独立管理凭据、数据隔离、发布周期与 SLA | 绝不能与公司经营库混表或共享凭据，但公司负责人需要跨项目查看里程碑、阻塞与风险摘要 |

**核心架构问题**：如何让 `MDNCompany` 成为公司统一的“承诺、交付、验收与跨项目经营事实底座”，同时避免破坏 `operation-forge-ontology` 已稳定运行的 35 客户 / 34 商机 / 13 合作方（按 `data/state.ttl` 实盘；2026-11-10 文档基线为 31 客户 / 30 商机）与飞书 Base 协作及多渠道信号采集体系？

---

## 2. 备选方案对比与架构决策

### 2.1 候选方案评估

| 评估维度 | 方案 A：立即全量迁入 Foundry（一次性替代 CRM） | 方案 B：永久双轨独立（CRM 与 MDNCompany 永久平行，仅靠定时同步） | 方案 C（**推荐**）：分阶段收敛——先保留 CRM 独立运行 + 版本化来源映射同步，再按对象分阶段切换 Single Writer |
| --- | --- | --- | --- |
| **业务连续性与中断风险** | **高风险**。需重写 8 个渠道采集器（微信/飞书/Gmail/BOSS/短信）、信号归户、`of_carriers` 任务日历同步与飞书 Base 13 表双向投影，期间 BD 跟进易中断。 | **低风险**。短期不破坏现有 CRM 与飞书日常使用。 | **低风险**。Stage 0/1 零改动 CRM 采集与飞书工作流，先在 `MDNCompany` 跑通权威交付与只读核对。 |
| **事实唯一性（Single Writer）** | 高（全量在 PG17），但过渡期长、上线前无可用经营底座。 | **差**。客户/商机/交付状态长期两头写，必然出现“CRM 标 `PS_Delivered` 而 Foundry 仍 `in_review`”的语义撕裂，人工对账成本持续攀升。 | **高**。每一阶段对每类对象严格指定**唯一写入权威（Single Writer）**，另一侧只作来源或只读投影，杜绝双写漂移。 |
| **多 PA 接入与服务端安全** | 高，但交付周期过长（数月）。 | **割裂**。PA 需同时理解 Python MCP（CRM 20 工具）与 Foundry MCP 两套身份与权限模型，容易口径不一致。 | **高**。Stage 1 起所有公司经营查询与多 PA（Dots/Grok/Hermes）统一经 `MDNCompany` Foundry Gateway 出入口，服务端强制 403 边界。 |
| **技术债与长期维护成本** | 短期工程量巨大，可能为兼容飞书表格细节污染核心公司本体。 | **高**。长期维护 Python/OWL + TS/Foundry 两套本体引擎与双向同步胶水代码。 | **可控最优**。保留 CRM 作为“售前信号采集与线索工作台”，交付/验收/资产/项目摘要原生建在 Foundry；仅当 CRM 售前主数据稳定度与 Workbench/飞书投影就绪后，再决定是否将 `Organization`/`Opportunity` 写入权威迁入 Foundry。 |
| **回滚与验证能力** | 难以回滚。 | 无切换动作，但长期债务累积。 | **强**。每个阶段均可按对象独立回滚，且每步切换都有可量化门禁（`of_drift`、回放脚本、PA 校验）。 |

### 2.2 明确架构决策（Decision）

**采用方案 C：双轨演进 + 版本化来源映射 + 分对象渐进切换 Single Writer。**

核心原则如下：
1. **不立即推翻 `operation-forge-ontology`**：其多渠道信号采集（微信/飞书/邮箱/BOSS）、归户逻辑（`of_attribution`）、每日 19 项体检、时间载体同步（`of_carriers`）与飞书 Base 协作看板继续稳定服务于一线 BD 线索推进。
2. **`MDNCompany` 从第一天起就是「承诺、交付、验收、经营决策、公司资产与跨项目摘要」的唯一写入权威**：绝不在 CRM 的 `Delivery` 表里扩展复杂验收状态机，而是把 CRM `Delivery` 降级为候选立项来源，由 `MDNCompany` 承载可审计的 `Project → Commitment → DeliverableVersion → AcceptanceReview` 链路。
3. **Backing `dataSources` + 版本化来源映射 + 系统同步/人工编辑分离**：CRM（`data/state.ttl` + 审计链）通过 `MDNCompany 0.3.0` 声明的 4 个 Backing `dataSources`（`CrmOrganizationSource`、`CrmPersonSource`、`CrmOpportunitySource`、`CrmActivityEvidenceSource`）与专用管道同步 Action（`SyncOrganizationFromSource`、`SyncPersonFromSource`、`SyncOpportunityFromSource`）增量进入 `MDNCompany`，实现统一 `ProvenanceTracked`（`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、不可变 `recordedAt`、`updatedAt`、`confirmationState`）与连字符 Canonical ID（`org-acc_...` / `person-con_...` / `opp-opp_...`），**严格保护人工核实字段（如 `Organization.legalName` 与 `confirmationState='confirmed'`）不被管道同步覆盖**。
4. **长期终态（Stage 2 之后）**：`MDNCompany`（Foundry PG17）成为公司级全部核心主数据的统一写入权威；`operation-forge-ontology` 收缩为「外部渠道信号采集与归户边缘服务（Signal Collector & Attribution Edge）」，其自动提案与受控整理 PA 统一经 Foundry `v0.3.0` 原生 **HITL `Scenario Review`（`SubmitScenarioReviewForMerge` → `ApproveAndMergeScenarioReview` → `MergeScenarioProposal`）** 提交经营操作者审批后原子合入；飞书 Base 收缩为「由 Foundry Indexer 驱动的只读业务看板与受控提案入口」。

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

    CRM -- "版本化来源映射（带 Provenance / 脱敏）" --> MDN
    ForgeRepo -- "合同/SOW 与 D/E/A/P/H 证据引用" --> MDN
    MDN -. "Stage 2 单向只读看板投影" .-> Feishu
    CRM <--> Feishu

    EIGOS -- "获准发布的 ProjectSummary（最小披露）" --> MDN
    TOC -- "获准发布的 ProjectSummary（最小披露）" --> MDN
    ClientProj -- "获准发布的 ProjectSummary（脱敏摘要）" --> MDN

    Priv -. "仅经本人显式授权：可用时间窗口 / 已确认商务事实" .-> MDN
```

### 三层边界硬约束

| 边界层 | 物理与身份隔离 | 允许存放的内容 | 严禁越界的内容 | 跨层交互唯一合法通道 |
| --- | --- | --- | --- | --- |
| **第一层：公司经营域（`MDNCompany`）** | 公司专属 Foundry 安装 + 独立 PG17 + 公司 Principal/Grant 策略 | 客户/合作方组织、联系人经营索引（脱敏渠道引用）、商机、正式项目与归属边界、承诺、工作项、阻塞依赖、待决事项、交付版本、验收标准/结论、证据索引、商业款项节点、公司资产、获准的项目摘要 | 客户私有业务表、项目供应商 API 密钥、私人微信聊天原文、个人银行卡/手机号原文、未经核实的自动推断直接标为“已签约/已验收” | 对上通过 Foundry Gateway（HTTP/MCP/A2A）服务操作者与 PA（Dots/Grok/Hermes）；对下通过来源映射与 `ProjectSummary` 接收事实 |
| **第二层：项目业务域（EIGOS / TOC / 客户本体）** | **每项目独立安装、独立数据库、独立发布摘要与独立身份域**（遵循 Foundry 安装隔离契约） | 项目专属业务对象（如 EIGOS 酒店/出行订单、TOC `ArrivalPlan`/`Vehicle`/`TakObservation`）、领域规则、私有连接器凭据、项目文件与索引、项目 Agent 记忆 | 不得反向直写 `MDNCompany` 数据库；不得把客户私有生产数据未经脱敏和授权同步到公司库 | 仅通过 `PublishProjectSummary`（遵循最小披露与 `disclosureLevel`）向公司层发布带版本和证据引用的 `ProjectSummary` |
| **第三层：个人私域** | 个人设备 / 个人账号 / 独立私密空间 | 私人生活事务、非商务社交（如 CRM 中已识别为“非客户/朋友/闲聊”的个人往来）、私人日程细节、个人财务与私人 PA 记忆 | 严禁全量自动导入公司经营本体或向公司 PA 开放检索 | 仅在本人明确授权后，提供**可用时间窗口**或**经本人确认的商务事实摘要**（通过显式 Action 提交，标注 `confirmationState: 'confirmed'`） |

> **关键治理案例**：在 `operation-forge-ontology` 中，3,984 条采集信号里仅有 233 条已归户到客户，其余 3,751 条多为群聊、公众号与私人往来；同时 `Contact` 中包含若干已标注“非客户/同行/朋友”的跨租户个人联系人。本 ADR 明确规定：**未归户信号与非商务个人联系人绝不进入 `MDNCompany`**。

---

## 4. 对象级写入权威（Single Writer）、飞书 Base 投影定位与演进阶段

### 4.1 三阶段演进路线与切换门禁

| 阶段 | 核心目标 | CRM（`operation-forge-ontology`）定位 | `MDNCompany`（Foundry PG17）定位 | 飞书 Base 定位 | 进入下一阶段的硬门禁（Cutover Gate） |
| --- | --- | --- | --- | --- | --- |
| **Stage 0：只读核对与来源映射（已完成基线）** | 建立全公司只读核对台账（`INITIAL-LEDGER-AUDIT.md`），用合成与真实种子回放验证 `MDNCompany 0.3.0` 与 PA 权限边界 | 保持全部售前对象（Account/Partner/Contact/Opportunity/Activity）与飞书同步正常运行，**零破坏** | 隔离试点运行；承载交付闭环、资产与项目摘要，对 CRM 数据做只读映射核对 | 继续作为 CRM 的受控协作面（`of_watch` + 提案机制） | ① 核对台账逐项确认无归属冲突；② `MDNCompany 0.3.0` 打包、`engine.js check`、`verify-installation.mjs`（22/22）全绿；③ Fail-Closed 门禁、OSP/PSP 行列安全、分角色 OSDK 与 HITL `Scenario Review` 实测通过 |
| **Stage 1：交付与经营权威落 Foundry（当前目标）** | `MDNCompany 0.3.0` 上线单一经营操作者正式实例，成为交付承诺、验收、决策、资产与联邦摘要的唯一写入权威 | 继续作为**售前主数据（`Account`/`Partner`/`Contact`/`Opportunity`/`Activity`）的唯一写入权威**，经 4 个 Backing `dataSources` 与 `Sync*FromSource` Action 增量同步至 Foundry；`Delivery` 表冻结新复杂逻辑，仅作只读立项候选输出 | 成为 `Project`（已确认）、`Commitment`（含 1:N `AcceptanceCriterion`）、`DeliverableVersion`、`AcceptanceReview`、`WorkItem`/`Dependency`（`Blockable` 接口）/`Decision`、`CommercialMilestone`、`Asset`、`ProjectSummary` 的 **Single Writer** | 售前表继续由 CRM 投影；交付表（`tbl7DbWfHcCiLAlO`）改为接收 `MDNCompany` 的只读状态摘要，禁止在飞书直接改写验收结论 | ① CRM 连续 14 天 `of_drift --strict` 零未决差异；② `MDNCompany` 覆盖所有在执行客户项目与自有产品；③ Foundry Indexer → 飞书 Base 单向投影验证通过；④ 经营操作者确认 Workbench / PA 入口可覆盖日常商机更新 |
| **Stage 2：全经营主数据收敛 Foundry（长期终态）** | `Organization` / `Person` / `Opportunity` 写入权威按对象迁入 `MDNCompany`，彻底消除两套本体并行维护 | 拆分为无主数据权威的**信号采集与归户边缘服务**（采集微信/飞书/邮箱信号 → 产结构化事件并通过 `Scenario Review` 提案提交至 `MDNCompany` Gateway） | 成为公司经营层**全部核心对象的 Single Writer** | **纯只读业务看板与受控提案输入面**（人工改表仅触发 Scenario 提案，经 `ApproveAndMergeScenarioReview` 审批合并后再单向投影回表） | 每次单对象切换均完成：① 全量 ID 对账；② 写入口冻结与切换窗口验证；③ 7 天双读零偏差；④ 回滚剧本验证 |

### 4.2 逐对象 Single Writer、Backing DataSource 与切换矩阵

| `MDNCompany 0.3.0` 对象 | Stage 0–1 唯一写入权威（Single Writer） | Stage 2 唯一写入权威 | Backing DataSource / 上游底稿 | 飞书 Base 投影定位 | 切换点与关键约束 |
| --- | --- | --- | --- | --- | --- |
| **`Organization`**（融合 CRM `Account` + `Partner` + 内部主体） | **CRM**（系统同步字段经 `SyncOrganizationFromSource` 增量同步）；**MDNCompany**（内部主体、Edit-Only 人工 `legalName`、`confirmationState='confirmed'` 与 `MergeOrganizations`） | **MDNCompany** | `CrmOrganizationSource`（CRM `Account`/`Partner`）；Forge 签署版合同 | Stage 1：CRM 托管投影；Stage 2：Foundry 单向只读投影 | 拆分为结构化 `customerStatus` / `partnerStatus` / `partnerType` / `industry` / `sourceChannel` / `customerType` / `cooperationMode`（零 Kitchen Sink）；`SyncOrganizationFromSource` **绝不覆写 `legalName` 或降级 `confirmed`**；重复实体合并须经 `MergeOrganizations` 并关联已定案 `Decision` |
| **`Person`**（自然人经营索引，M:N `PersonOrganization`） | **CRM**（外部联系人经 `SyncPersonFromSource` 增量同步）；**MDNCompany**（内部规范负责人 `person-sonic` 与人工档案维护） | **MDNCompany**（脱敏索引）；私密通讯录留 CRM/私域 | `CrmPersonSource`（CRM `Contact`）；内部成员清单 | Stage 1：CRM 托管投影；Stage 2：脱敏姓名/角色只读投影 | 非商务私域联系人不入库；仅存脱敏 `channelRef` 且受 PSP 属性级安全控制；作为 10 条规范归属/决策/验收链接的目标 |
| **`Opportunity`**（商机 + `OpportunityStageLog` Machinery） | **CRM**（经 `SyncOpportunityFromSource` 同阶段增量同步 + `AdvanceOpportunityStage` 推进阶段）；**MDNCompany** 可登记 `research` 早期研究项 | **MDNCompany** | `CrmOpportunitySource`（CRM `Opportunity`）；Forge `proposals/` | Stage 1：CRM 托管投影；Stage 2：Foundry 只读看板 + Scenario 提案 | 统一使用 `amount` + ISO 4217 `currency` 枚举（无 `amountUsd`）；`won`/`lost` 终态锁定拒绝同步篡改；关联 `OpportunityOwnerPerson` 实现 `OwnedRecord` |
| **`Project`**（项目，实现 `ProvenanceTracked`/`OwnedRecord`/`Blockable`） | **MDNCompany**（CRM `Delivery` 仅产出只读 `deliveryCandidates[]`） | **MDNCompany** | CRM `Delivery`（只读候选）；Forge 签署版 MSA/SOW | `tbl7DbWfHcCiLAlO` 仅展示多维状态摘要（单向只读） | **Stage 1 即生效**：CRM `Delivery` 绝不写入 `Project`；关联 `ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`、`ProjectOrganization`、`ProjectOpportunity` |
| **`Commitment`**（承诺 + 1:N `AcceptanceCriterion` + `CommitmentCurrentDelivery`） | **MDNCompany** | **MDNCompany** | Forge 签署版 SOW、`deliverables/README.md` (`D-xxx`) | 可选只读汇总视图，禁止在飞书直接改写状态 | **原生 Single Writer**；受 `CommitmentStateLog` Machinery 与乐观锁约束，支持 1:N `AddAcceptanceCriterion` |
| **`DeliverableVersion`**（交付版本） | **MDNCompany** | **MDNCompany** | Forge 交付索引（`D-xxx`）、`evidence-index.md`（`E-xxx`）、Git commit / ZIP SHA-256 | 只读展示版本号与提交时间 | **原生 Single Writer**；每次提交绑定 `CommitmentCurrentDelivery` 与独立 `internal_verification` 证据，禁止覆写历史版本 |
| **`AcceptanceReview`**（验收结论 + `ReviewReviewerPerson`） | **MDNCompany**（**仅限获准经营操作者**） | **MDNCompany**（**仅限获准经营操作者**） | Forge `acceptance-note.md`（`A-xxx`）与客户/操作者独立确认记录 | 仅投影结论摘要与证据编号，**严禁飞书表直接触发验收通过** | **最高权限门禁**：服务端仅对经营操作者开放 `RecordAcceptance`，所有 PA 一律 403；`CanRecordAcceptance` 硬校验当前版本、隶属标准及 `decisionEvidence` 独立性 |
| **`Asset`**（公司资产 + `AssetOwnerOrg` / `AssetMaintainerPerson`） | **MDNCompany** | **MDNCompany** | 官网、Foundry 引擎、CRM 本体包、Forge 模板包、TOC 售前原型参考包 | 可选只读资产清单 | **原生 Single Writer**；支持 `RegisterAsset` / `UpdateAsset` 全生命周期维护 |
| **`ProjectSummary`**（跨项目联邦摘要 + `SummarySupersedes` + `ProjectSummaryEvidence`） | **来源项目本体生成 + `MDNCompany` 受控接收（`PublishProjectSummary`）** | 同左 | EIGOS / TOC / 客户独立 Foundry 安装 | 可选只读跨项目驾驶舱 | 强制关联 `Project`、`expiresAt > occurredAt`、受控 `summaryKind`、四元组同内容幂等 200 / 异内容 409、OSP 隔离 `executive_only` |
| **`WorkItem` / `Dependency` / `Decision` / `CommercialMilestone` / `Evidence`** | **MDNCompany**（`Evidence` 经 `CrmActivityEvidenceSource` / `RecordEvidence` 关联 `EvidenceOrganization` & `EvidenceOpportunity`） | **MDNCompany** | Forge `weekly-log.md`、`P-xxx`、`H-xxx`、`invoices/`、CRM `Activity` | 只读阻塞/待决/应收看板 | `Dependency` 通过 `Blockable` 接口与 4 条强类型链接替代字符串多态；`Decision` 经 `DecisionStatusLog` 永久保留被替代前的原定案记录；`CommercialMilestone` 经 `CommercialMilestoneStatusLog` + Guard 前置校验合法跃迁、正式验收与收款凭证 |

---

## 5. 冲突处理与一致性治理策略

双轨并行及多来源汇聚期间，必须采用确定性、可审计的冲突裁决规则，严禁任何“最后写入覆盖（Last-Write-Wins）”的静默覆盖：

| 冲突场景 | 具体表现示例 | 确定性裁决策略 | 审计与留痕方式 |
| --- | --- | --- | --- |
| **1. 显示名 vs 法定主体名不一致** | CRM `Account acc_recvk7RE13eb36` 使用历史中文/简称，而签署版协议主体为 `Nova Technology International Limited` | **字段职责分离 + Edit-Only 保护**：`name` 保留经营通用名，`aliases` 采用并集合并保留历史别名，`legalName` 严格取自已签合同并显式排除出 `CrmOrganizationSource` 与 `SyncOrganizationFromSource` 参数，来源同步**绝不覆写**。 | `Organization` 上同时记录 `sourceId`（CRM）与合同 `Evidence` 引用 |
| **2. CRM 粗粒度状态 vs Foundry 多维状态冲突** | CRM `Delivery del_recvlIDdQQPRak` 状态为 `PS_Delivered`（已交付），而交付结案包尚需独立验收确认 | **禁止跨维度自动推导**：CRM `PS_Delivered` 仅保留在只读 `deliveryCandidates[]` 或 `Project.deliveryStage` 参考，**绝不**自动推进 `acceptanceStage = 'accepted'` 或 `Commitment.state = 'fulfilled'`。 | 保持 `Commitment` 状态机与 `AcceptanceReview` 独立留证 |
| **3. 并发修改与陈旧版本提交** | 两个客户端或同步作业同时修改同一 `Commitment` 或提交旧版本验收 | **乐观锁 + 强类型版本链接校验**：Foundry `expectedRevision` 校验失败返回 **HTTP 409**；验收提交非 `CommitmentCurrentDelivery` 当前链接版本时 `CanRecordAcceptance` 拒绝。 | 冲突请求被服务端拦截，不污染事务日志 |
| **4. 同步重放与乱序投递** | 定时同步任务重试同一份 `state.ttl` 快照，或旧版本 `ProjectSummary` 晚于新版本到达 | **确定性去重与幂等**：同 `requestId` 重试幂等返回原对象；`PublishProjectSummary` 同四元组同内容返回 `200`、同四元组异内容返回 **HTTP 409**；新版本通过 `SummarySupersedes` 链接将前序 `active` 置为 `stale` 并保留不可变 `recordedAt`。 | Action 回执保存 `requestId` 与四元组输入摘要 |
| **5. 非权威端手工修改与 PA 提案** | Stage 1 下操作者在飞书 `Delivery` 表手工改状态，或受控整理 PA 希望提交经营修订 | **Single Writer + HITL `Scenario Review`**：非权威端改动不得直写权威账本，统一在持久化 `OntologyScenario` 暂存并通过 `SubmitScenarioReviewForMerge` 提交，由独立身份经营操作者审阅并调用 `ApproveAndMergeScenarioReview` 触发 `MergeScenarioProposal` 原子合入。 | `OntologyScenario` 快照与审阅日志永久留痕 |
| **6. 跨源实体疑似重复（Entity Resolution）** | CRM `Account` 与 `Partner` 出现同名机构，或 Forge 客户目录与 CRM 缺少直接 `sourceId` 关联 | **宁缺毋滥，严禁自动模糊合并**：同步期仅按 `APPROVED_PARTNER_TO_ACCOUNT_MERGE` 精确 ID 映射归并；线上合并必须调用 `MergeOrganizations` 并由 `CanMergeOrganizations` 强校验已定案治理 `Decision(status='decided')`，建立 `OrganizationMergedInto` 与 `OrganizationMergeDecision` 链接并将源组织置为终态 `superseded`。 | 合并决定作为 `Decision(status='decided')` 永久留痕，旧组织拒绝后续来源覆盖（409） |
| **7. 内部验证冒充客户验收** | 调用方用内部测试/发件记录作为 `RecordAcceptance` 的 `decisionEvidence` | **代码级硬 Guard 拦截**：`CanRecordAcceptance` 强制校验 `decisionEvidence` 与 `DeliverableVersion.verification` 的 `(sourceRef, sourceVersion)` 必须不同，违者返回 HTTP 409 拒绝。 | 保留未通过记录与原状态，防止静默误标完成 |

---

## 6. 安全边界、OSP/PSP、受限 OSDK 与 HITL Scenario Review

本架构决策直接约束所有 PA 与自动化代理的接入方式（具体权限矩阵与受限客户端由 `mdn-foundry/pa/` 与 `mdn-foundry/deploy/` 落地）：
1. **统一事实入口与 Fail-Closed 门禁**：所有 PA 均只对接 `MDNCompany 0.3.0` 的 Foundry Gateway（MCP / HTTP / `scoped-osdk.mjs`），不再直接读取本地 `state.ttl` 或拼凑飞书多维表格；未在 `pa/mcp-permissions-matrix.json` 注册的 `clientId` **默认 Fail-Closed 返回 403 Forbidden**。
2. **真实 OSP（行级）与 PSP（属性级）动态安全**：
   - Foundry 原生 `eigos.object_policies` / `eigos.property_security` 与 Gateway 策略中间件双层生效；
   - `ProjectSummary(disclosureLevel='executive_only')` 对所有非经营操作者完全不可见（覆盖 query、read_object、follow_links、evaluate_set、`GetExecutiveOverview` 与 MCP）；
   - `CommercialMilestone.amount`、`invoiceRef`、`paymentEvidenceRef` 与 `Person.channelRef` 按角色策略向受限 PA 脱敏置空。
3. **最小权限角色子集与 HITL `Scenario Review` 闭环**：
   - 将单一宽泛只读拆分为按业务域最小化的角色子集（`pa_sales_readonly`、`pa_delivery_readonly`、`pa_executive_readonly`、`pa_curator`、`operator`），配合 `pa/scoped-osdk.mjs` 绑定 `MDNCompany 0.3.0` 定义摘要；
   - `pa_curator` 仅可在独立 `OntologyScenario` 中起草变更并调用 `SubmitScenarioReviewForMerge` 发起审批，由独立身份 `operator` 通过 `ApproveAndMergeScenarioReview` 原子合并；服务端持续对 `pa_curator` 硬拦截直写 `RecordAcceptance`、`ResolveDecision`、`AdvanceCommercialMilestone` 与自合并（403）。
4. **对外副作用分离**：发邮件、发飞书/微信消息、推送 Git 远端、生产发布均不属于 `MDNCompany` 的隐式副作用，仍沿用各自独立授权与既有执行系统。

---

## 7. 演进后果与残余风险

- **正面收益**：
  1. 零停机保护既有 35 客户 / 34 商机 / 13 合作方（`data/state.ttl` 实盘）与飞书 13 表日常运作；
  2. 交付与验收的强一致状态机和独立证据门禁立即可用于真实客户（如 NOVA 及后续项目）；
  3. 清晰隔离公司经营、项目业务（EIGOS/TOC/客户本体）与个人私域，防止多项目扩展时的模型膨胀与凭据泄露。
- **已知代价与残余风险**：
  1. Stage 0–1 期间需维护一套轻量的「CRM `state.ttl` → `MDNCompany`」单向只读/同步映射脚本，并定期比对 `sourceVersion`；
  2. 历史遗留数据（如 CRM 中 3 条 Lost 机会的遗留 `Delivery` 行、缺联系渠道的 `CV_Pending` 联系人、缺法定主体名的 `Account`）需通过只读核对台账人工补齐或显式标注待确认，不可自动推定；
  3. Stage 2 启动前提是 Foundry Indexer → 飞书 Base 只读投影与 Workbench 日常操作体验达到一线 BD 效率要求，在此之前不强行下线 `operation-forge-ontology` 的售前主数据写入权。
