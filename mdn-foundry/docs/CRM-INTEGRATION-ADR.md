# ADR-001：Operation Forge CRM 与 MDNCompany 架构整合决策

- **状态**：Proposed（面向 `MDNCompany 0.2.0` 与 Foundry `v0.3.0` 落地）
- **日期**：2026-11-28
- **适用范围**：`ManDoNothing` / `Operation Front` 公司经营本体（`MDNCompany`）、既有 CRM 本体体系（`operation-forge-ontology`）、Forge 业务文件系统（`Forge`）、项目独立本体（`EIGOS`、`TOC`、客户独立本体）及个人私域边界。
- **配套规范**：字段级映射、统一 Provenance 契约与 `ProjectSummary` 联邦规范见 [CRM-MAPPING-SPEC.md](CRM-MAPPING-SPEC.md)。

---

## 1. 背景与现状盘点

ManDoNothing 当前并行存在两套经过真实业务验证的本体与工作区体系，以及多个独立的业务项目本体：

| 体系 | 技术栈与存储 | 当前真实规模与成熟能力 | 核心强项 | 结构性局限 |
| --- | --- | --- | --- | --- |
| **Operation Forge CRM**（`operation-forge-ontology`） | Python 引擎（`of_*.py`）+ OWL 2 DL / SHACL（`of-crm*.ttl`）+ 本地 RDF 快照（`data/state.ttl`）+ 飞书 Base 13 表 / 3 看板 | 91 类、32 对象属性、70 数据属性、40 Action、35 Function、6 Interface；当前 `data/state.ttl` 实盘已有 **35 客户、46 联系人、34 商机、95 活动、4 交付、13 合作方**（`ARCHITECTURE-ONEPAGER.md` 2026-11-10 文档基线为 31 客户 / 43 联系人 / 30 商机 / 89 活动 / 4 交付 / 5 合作方、3,984 信号中 233 已归户）；19 项每日体检、微信/飞书/邮箱/任务/日历采集与归户、`of_watch` + 快照 diff、提案审批流、`as_of` 时间旅行 | 面向一线 BD/获客的高频信号采集、归户、飞书 Base 双向协作与时间载体（任务/日历）同步；每日自动化运维闭环极成熟 | 以单文件 Turtle + 飞书 Base 为存储，缺乏强事务乐观锁、版本化交付与验收状态机、细粒度多 PA 服务端授权（MCP/A2A）与跨项目联邦抽象 |
| **MDNCompany**（`Forge/mdn-foundry/` on Foundry `v0.3.0`） | MDN Man Do Nothing Foundry Engine（TypeScript + Rust Query Kernel + WASM Function Host）+ 独立 PostgreSQL 17 + Gateway（HTTP / MCP / A2A）+ Workbench | `0.1.0` 已打通 `Project → Commitment → DeliverableVersion → AcceptanceReview` 交付验收闭环，并在 NOVA 一期隔离回放中实证验证（乐观锁 409、幂等重放、内部验证不可冒充验收）；`0.2.0` 扩展至全公司经营层 | 强一致 PG17 事务、原生 Machinery 流程状态机、声明式 Guard、服务端 Principal/Scope/Grant 硬权限边界、多 PA（Dots/Grok/Hermes）同源只读与受控写入、Apollo 风格版本锁定安装 | 尚无微信/飞书消息采集器与低摩擦表格看板 UI，不适合在早期直接替代一线 CRM 的高频信号归户工作流 |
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
3. **版本化来源映射（Versioned Source Mapping）连接两套体系**：CRM（`data/state.ttl` + 审计链）与 Forge 仓库（合同/SOW + `D/E/A/P/H` 记录）通过带有统一 Provenance 契约（`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`、`confirmationState`）的幂等同步进入 `MDNCompany`，先只读核对、再按门禁逐对象切换写入权威。
4. **长期终态（Stage 2 之后）**：`MDNCompany`（Foundry PG17）成为公司级全部核心主数据的统一写入权威；`operation-forge-ontology` 收缩为「外部渠道信号采集与归户边缘服务（Signal Collector & Attribution Edge）」，飞书 Base 收缩为「由 Foundry Indexer 驱动的只读业务看板与受控提案入口」。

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
| **Stage 0：只读核对与来源映射（当前）** | 建立全公司只读核对台账（`INITIAL-LEDGER-AUDIT.md`），用合成与回放数据验证 `MDNCompany 0.2.0` 与 PA MCP 权限边界 | 保持全部售前对象（Account/Partner/Contact/Opportunity/Activity）与飞书同步正常运行，**零破坏** | 隔离试点运行；承载交付闭环、资产与项目摘要，对 CRM 数据做只读映射核对 | 继续作为 CRM 的受控协作面（`of_watch` + 提案机制） | ① 核对台账逐项确认无归属冲突；② `MDNCompany 0.2.0` 打包、`engine.js check`、`verify-installation.mjs` 全绿；③ Dots/Grok/Hermes 只读 PA MCP 一致性及 403 越权拦截实测通过 |
| **Stage 1：交付与经营权威落 Foundry（近期目标）** | `MDNCompany` 上线单一经营操作者正式实例，成为交付承诺、验收、决策、资产与联邦摘要的唯一写入权威 | 继续作为**售前主数据（`Account`/`Partner`/`Contact`/`Opportunity`/`Activity`）的唯一写入权威**；`Delivery` 表冻结新复杂逻辑，仅作立项候选项同步至 `MDNCompany` | 成为 `Project`（已确认）、`Commitment`、`DeliverableVersion`、`AcceptanceReview`、`WorkItem`/`Dependency`/`Decision`、`CommercialMilestone`、`Asset`、`ProjectSummary` 的 **Single Writer** | 售前表继续由 CRM 投影；交付表（`tbl7DbWfHcCiLAlO`）改为接收 `MDNCompany` 的只读状态摘要，禁止在飞书直接改写验收结论 | ① CRM 连续 14 天 `of_drift --strict` 零未决差异；② `MDNCompany` 覆盖所有在执行客户项目与自有产品；③ Foundry Indexer → 飞书 Base 单向投影验证通过；④ 经营操作者确认 Workbench / PA 入口可覆盖日常商机更新 |
| **Stage 2：全经营主数据收敛 Foundry（长期终态）** | `Organization` / `Person` / `Opportunity` 写入权威按对象迁入 `MDNCompany`，彻底消除两套本体并行维护 | 拆分为无主数据权威的**信号采集与归户边缘服务**（采集微信/飞书/邮箱信号 → 产结构化事件/提案提交至 `MDNCompany` Gateway） | 成为公司经营层**全部核心对象的 Single Writer** | **纯只读业务看板与受控提案输入面**（人工改表仅触发提案，经审批后由 `MDNCompany` Action 写入再单向投影回表） | 每次单对象切换均完成：① 全量 ID 对账；② 写入口冻结与切换窗口验证；③ 7 天双读零偏差；④ 回滚剧本验证 |

### 4.2 逐对象 Single Writer、投影与切换矩阵

| `MDNCompany 0.2.0` 对象 | Stage 0–1 唯一写入权威（Single Writer） | Stage 2 唯一写入权威 | 上游来源 / 参考底稿 | 飞书 Base 投影定位 | 切换点与关键约束 |
| --- | --- | --- | --- | --- | --- |
| **`Organization`**（融合 CRM `Account` + `Partner` + 内部主体） | **CRM**（外部客户/合作方）；**MDNCompany**（内部主体与法定签约主体名补充） | **MDNCompany** | CRM `Account` (`tbl3tzvTUtZS4aDI`)、`Partner` (`tblEUz4ZBdpWHFEw`)；Forge 合同签约主体 | Stage 1：CRM 双向托管投影；Stage 2：Foundry 单向只读投影 | CRM 仅负责显示名、客户状态与合作状态；法定签约主体名（`legalName`）以 Forge 签署合同为权威并在 `MDNCompany` 补充，禁止反向覆盖 CRM 历史显示名 |
| **`Person`**（自然人经营索引） | **CRM**（外部联系人）；**MDNCompany**（内部负责人） | **MDNCompany**（脱敏索引）；私密通讯录留 CRM/私域 | CRM `Contact` (`tblHaKXE4ti2er1J`)；Forge `contacts.md` | Stage 1：CRM 托管投影；Stage 2：脱敏姓名/角色只读投影 | 非商务熟人/朋友不进入 `MDNCompany`；私人微信号/手机号原文不入公司 PG 库，仅保留 `contactValidity` 与脱敏 `channelRef` |
| **`Opportunity`**（商机） | **CRM**（销售/渠道/招聘/融资商机）；**MDNCompany** 可登记 `research` 早期研究项 | **MDNCompany** | CRM `Opportunity` (`tbl3jEDpS7YNphIJ`)；Forge `proposals/` | Stage 1：CRM 托管投影（含 `nextAction` 人拥有字段保护）；Stage 2：Foundry 只读看板 + 提案触发 | 早期研究（`research`）与正式商机/已签约项目严格分离；`Opportunity.stage = won` 不自动等于已立项交付，须经委托/SOW 确认 |
| **`Project`**（项目） | **MDNCompany**（CRM `Delivery` 仅产出 `provisional` 候选引用） | **MDNCompany** | CRM `Delivery` (`tbl7DbWfHcCiLAlO`)；Forge 签署版 MSA/SOW；内部立项授权 | `tbl7DbWfHcCiLAlO` 仅展示项目多维状态摘要（Stage 1 过渡后改为单向只读） | **切换点（Stage 1 即生效）**：CRM `Delivery` 不再作为项目多维状态权威；项目一经进入 `MDNCompany` 并确认 `confirmed`，其五维状态（`commercial/delivery/deployment/acceptance/billing`）仅由 `MDNCompany` Action 维护 |
| **`Commitment`**（承诺 + `AcceptanceCriterion`） | **MDNCompany** | **MDNCompany** | Forge 签署版 SOW、`notes/requirements.md`、`deliverables/README.md` (`D-xxx`) | 可选只读汇总视图（到期/阻塞看板），禁止在飞书直接改写状态 | **原生 Single Writer**；严格受 `commitmentMachinery`（`open → in_review → needs_changes / fulfilled`）与乐观锁约束 |
| **`DeliverableVersion`**（交付版本） | **MDNCompany** | **MDNCompany** | Forge 交付索引（`D-xxx` 版本）、`evidence-index.md`（`E-xxx`）、Git commit / ZIP SHA-256 / 群发布原消息 | 只读展示版本号与提交时间 | **原生 Single Writer**；每次提交必须唯一版本键并附带内部验证 `Evidence`，拒绝覆写历史版本 |
| **`AcceptanceReview`**（验收结论） | **MDNCompany**（**仅限获准经营操作者**） | **MDNCompany**（**仅限获准经营操作者**） | Forge `acceptance-note.md`（`A-xxx`）与客户独立确认原消息/邮件/合同条款 | 仅投影结论摘要与证据编号，**严禁飞书表直接触发验收通过** | **最高权限门禁**：服务端仅对经营操作者开放 `RecordAcceptance`，所有 PA（含受控整理 PA）一律 403；Guard 硬校验 `decisionEvidence` 独立于内部验证 |
| **`Asset`**（公司资产） | **MDNCompany** | **MDNCompany** | `mandonothingpage`（Forge Landing Page）、`MDN-Man-Do-Nothing-Foundry`、`operation-forge-ontology`、`eigo8` 等仓库与发布摘要 | 可选只读资产清单 | **原生 Single Writer**；明确记录归属、维护者、版本、适用范围与 IP 复用边界 |
| **`ProjectSummary`**（跨项目联邦摘要） | **来源项目本体生成 + `MDNCompany` 受控接收（`PublishProjectSummary`）** | 同左 | EIGOS / TOC / 客户独立 Foundry 安装的已提交对象与 ProcessLog | 可选只读跨项目经营驾驶舱 | **联邦单向权威**：事实源自项目方，但进入公司视图必须经 `MDNCompany` 校验披露级别、来源版本去重键与过期/撤销状态 |
| **`WorkItem` / `Dependency` / `Decision` / `CommercialMilestone` / `Evidence`** | **MDNCompany**（`Evidence` 可承载 CRM `Activity` 与 Forge `E/P/H` 的只读引用） | **MDNCompany** | Forge `weekly-log.md`、`poc-learning-log.md`（`P-xxx`）、`handover-drill.md`（`H-xxx`）、`invoices/`、CRM `Activity` | 只读阻塞/待决/应收看板 | `CommercialMilestone` 严禁将内部验证混同为满足付款条件；`P-xxx`/`H-xxx` 严禁混同为客户验收 |

---

## 5. 冲突处理与一致性治理策略

双轨并行及多来源汇聚期间，必须采用确定性、可审计的冲突裁决规则，严禁任何“最后写入覆盖（Last-Write-Wins）”的静默覆盖：

| 冲突场景 | 具体表现示例 | 确定性裁决策略 | 审计与留痕方式 |
| --- | --- | --- | --- |
| **1. 显示名 vs 法定主体名不一致** | CRM `Account recvk7RE13eb36` 使用历史中文/简称，而签署版协议主体为 `Nova Technology International Limited` | **字段职责分离**：`name` 保留经营通用名，`aliases` 保留 CRM 历史别名，`legalName` 严格取自已签合同。不反向强改 CRM 历史 ID。 | `Organization` 上同时记录 `sourceId`（CRM）与合同 `Evidence` 引用 |
| **2. CRM 粗粒度状态 vs Foundry 多维状态冲突** | CRM `Delivery recvlIDdQQPRak` 状态为 `PS_Delivered`（已交付），而 NOVA 8 月结案包尚缺客户收悉/验收独立证据 | **禁止跨维度自动推导**：CRM `PS_Delivered` 仅映射为 `Project.deliveryStage = 'delivered'`（或来源状态参考），**绝不**自动推进 `acceptanceStage = 'accepted'` 或 `Commitment.state = 'fulfilled'`。 | 保持 `Commitment.state = 'in_review'` 与 0 条 `AcceptanceReview`，并在核对台账标注证据缺口 |
| **3. 并发修改与陈旧版本提交** | 两个客户端或同步作业同时修改同一 `Commitment` 或提交旧版本验收 | **乐观锁 + 版本校验**：Foundry `expectedRevision` 校验失败返回 **HTTP 409**；验收提交非 `currentDeliveryId` 时 `CanRecordAcceptance` 拒绝。 | 冲突请求被服务端拦截，不污染事务日志 |
| **4. 同步重放与乱序投递** | 定时同步任务重试同一份 `state.ttl` 快照，或旧版本 `ProjectSummary` 晚于新版本到达 | **确定性去重键 + 版本单调性**：同 `idempotencyKey` 且输入一致 → 幂等返回原对象；同键但内容不同 → 返回 **HTTP 409**；晚到的低版本摘要只允许写入历史证据或被忽略，不得把 `active` 新版本回退为旧版本。 | Action 回执保存 `idempotencyKey` 与输入摘要 |
| **5. 非权威端手工修改** | Stage 1 下操作者在飞书 `Delivery` 表手工改状态，或在 Stage 2 下在飞书表改商机阶段 | **Single Writer 拒绝静默覆盖**：非权威端改动仅能生成 `unconfirmed` 观察事件或待决 `Decision`（对应 CRM `of_watch` 提案原则），只有通过权威端 Action 提交才生效，随后投影覆回看板。 | 写入 `Evidence` 或待决 `Decision`，由操作者显式裁决 |
| **6. 跨源实体疑似重复（Entity Resolution）** | CRM `Account` 与 `Partner` 出现同名机构，或 Forge 客户目录与 CRM 缺少直接 `sourceId` 关联 | **宁缺毋滥，严禁自动模糊合并**：仅当存在稳定 `sourceId` 精确匹配时自动绑定；名称相似但无 ID 锚点时，保留独立记录并生成待决 `Decision`，由经营操作者确认合并映射表后再绑定。 | 合并结论作为 `Decision(status='decided')` 永久留痕，旧 `sourceId` 保留在别名映射中 |
| **7. 内部验证冒充客户验收** | 调用方用内部测试/发件记录作为 `RecordAcceptance` 的 `decisionEvidence` | **代码级硬 Guard 拦截**：`CanRecordAcceptance` 强制校验 `decisionEvidence` 与 `DeliverableVersion.verification` 的 `(sourceRef, sourceVersion)` 必须不同，违者返回 HTTP 409/拒绝。 | 保留未通过记录与原状态，防止静默误标完成 |

---

## 6. 安全边界与多 PA 接入影响

本架构决策直接约束 Dots、Grok、Hermes 等 PA 入口的集成方式（具体权限矩阵由 `mdn-foundry/pa/` 落地）：
1. **统一事实入口**：三个 PA 均只对接 `MDNCompany` 的 Foundry Gateway（MCP / HTTP / SDK），不再直接读取本地 `state.ttl` 或拼凑飞书多维表格，保证不同入口对同一承诺返回完全一致的版本与证据。
2. **服务端强制分级**：
   - 只读 PA：仅授予对象与经营查询读权限，调用任意写 Action 服务端返回 403；
   - 受控整理 PA：仅允许创建/更新内部 `WorkItem`、附加内部 `Evidence`、登记 `Dependency` 或提交待决 `Decision`，服务端禁止调用 `RecordAcceptance` 与商业条件修改；
   - 经营操作者：独占 `RecordAcceptance`、合同范围确认与跨源实体合并裁决权限。
3. **对外副作用分离**：发邮件、发飞书/微信消息、推送 Git 远端、生产发布均不属于 `MDNCompany` 的隐式副作用，仍沿用各自独立授权与既有执行系统。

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
