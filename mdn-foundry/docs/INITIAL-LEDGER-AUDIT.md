# MDN 第一版真实公司经营与项目只读核对台账（Initial Ledger Audit）

> 盘点基准时间：`2026-11-28`（Asia/Shanghai）；`0.3.0` 合规修订：`2026-11-29`  
> 经营确认修订：`2026-11-28` 经营操作者（Sonic，`person-sonic`）确认两项业务事实：① **NOVA 一期已结案**（`nova-p1-final-closeout-pack` 达 `fulfilled`、`acceptanceStage: accepted`，保留历史飞书发件回执未自动查回的诚实说明）；② **TOC 当前仅为 `lead` 商机**（移出正式 `projects[]` 与 `projectSummaries[]`，重分类为 `opp-toc-lead`，保留 `toc-foundry-solution` 为售前技术原型/方案参考资产）  
> 适用目标：`MDNCompany 0.3.0` 只读导入校验与经营核对基线（连字符 Canonical ID、真实 `CrmOrganizationSource`/`CrmPersonSource` Datasource 入库 + `user_wins`、单一事实规范链接取代重复文本归属属性、规范人员 `person-sonic` 与 `person-nova-client-engineer`、结构化 `ProjectSummary.evidence` 记录、ISO 4217 金额币种、未确认 `legalName` 统一以 `null` 表达）  
> 结构化种子文件：`mdn-foundry/data/initial-ledger-seed.json`（`schemaVersion: mdn-company-ledger-seed-v0.3.0`）  
> 作业模式：**全量只读盘点 + 操作者确认更新**（未改动 `/Users/proerror/Documents/Forge` 主工作区或任何上游仓库/CRM/飞书系统）

---

## 1. 盘点口径、来源清单与脱敏边界

### 1.1 只读真实来源清单（7 类本地来源 + 2026-11-28 经营操作者确认）

| 编号 | 来源系统 / 仓库 | 本地路径 | 快照版本 / 提交 / 修改时间 | 盘点覆盖规模 |
|---|---|---|---|---|
| S-1 | Operation Forge CRM 本地本体快照 | `/Users/proerror/Documents/operation-forge-ontology/data/state.ttl`（及 `packs/operation-forge/pack.json`、`docs/ARCHITECTURE-ONEPAGER.md`） | `state.ttl` mtime `2026-11-27T19:22:55+08:00`；pack `v1.0.0`（注意：该目录无 `.git` 仓库） | 35 Account、34 Opportunity、13 Partner、4 Delivery、46 Contact、95 Activity、3 Schedule |
| S-2 | Forge 客户工作区与业务规范 | `/Users/proerror/Documents/Forge/`（`DOCUMENT-INVENTORY.md`、`OPERATING-SYSTEM.md`、`clients/{nova,yingzhou-trading,lucy,pay-it-forward}/`、`for百行智能/`、`research/`） | 主仓停于 `codex/nova-agentic-deck-release`（含未提交变更，只读核对）；公司本体基线 `codex/mdn-foundry-company-ontology` (`a770ab2`) | 4 个客户工作区 + 1 个提案目录（百型智能）+ 6 篇研究文件与 Ontology 资料库 |
| S-3 | 自有官网（ManDoNothing / 原 Forge Landing page） | `/Users/proerror/Documents/mandonothingpage/`（`README.md`、`DESIGN.md`、`index.html`、`package.json`） | `package.json` `0.1.0`；分支 `codex/answer-first-seo-geo-2026-11-23` (`da654d2`)，`origin/main` `7ad58d0` | 中英双语官网（`/`、`/zh/`）、Cloudflare Pages + 2 个私有 Workers（邮件/CRM） |
| S-4 | 自有产品 EIGOS | `/Users/proerror/Documents/eigo8/`（`AGENTS.md`、`.foundry-inventory.json`、`docs/architecture/ontology.md`、`vendor/mdn-foundry/manifest.json`、`README.md`、`package.json`） | `package.json` `0.2.0`；HEAD `cb6b7d78`（`origin/main` `6a30b8a2`）；锁定 Foundry `v0.3.0` (`5b8a42ce`) | 生活服务 Ontology 应用、独立 PG17 运行层与多供应商连接器 |
| S-5 | TOC 售前技术原型与方案参考工作区（原暂列独立项目，2026-11-28 确认为 `lead` 商机） | `/Users/proerror/Documents/toc/`（`toc-foundry-solution/README.md`、`manifest.json`、`package.json`、`TOC-WORKTREE-AUDIT-AND-CLEANUP.md`、`protocol-x-rns-full/README.md`） | `@toc/foundry-solution` `1.0.0`（面向 `@mdn-foundry/engine` `v0.2.1`，`definitionDigest` `fdf68beb...`）；`protocol-x-rns-full` `main` `483b571`；`golf-ops-starter` `3deaa03` | 高尔夫 + 会议双域售前原型 Ontology 包（11 ObjectType / 4 Interface）+ Android/Web/RNS 原型 + 14 个 worktree 盘点（**非已签约客户交付项目**） |
| S-6 | 公共技术资产 MDN Foundry | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/`（`README.md`、`package.json`） | `@mdn-foundry/engine` **`v0.3.0`**；HEAD `5b8a42c`（`tag: v0.3.0`） | 可安装 Ontology Engine、TypeScript SDK、Browser Workbench、Rust Kernel & Function Host |
| S-7 | NOVA 一期只读映射与隔离回放报告 | `/Users/proerror/Documents/forge-validation/2026-11-28-mdn-foundry-nova/REPORT.md` | 2026-11-28 回放报告（基于 Forge `a770ab2` + Foundry `0.2.1` `f785af4` + `MDNCompany 0.1.0`） | NOVA 一期两条承诺（FWA 基准仓库、8 月结案包）的真实证据核对与隔离回放基线 |
| S-8 | 经营操作者确认记录（Sonic） | `operator-confirmation:2026-11-28:nova-phase1-closeout`、`operator-confirmation:2026-11-28:toc-lead` | `2026-11-28`（经营操作者 Sonic 明确确认） | ① 确认 NOVA 一期已结案（补录操作者确认验收记录，保留历史回执未查回说明）；② 确认 TOC 当前仅为 `lead` 商机，移出正式项目与摘要 |

### 1.2 事实与证据纪律

1. **绝不编造与结构化卫生**：凡未经合同、签署件或独立证据确认的法律主体、签约状态、金额、交付落地状态或客户验收结论，在审计叙述中明确标明「待确认」，在结构化种子 `initial-ledger-seed.json` 与 `MDNCompany 0.3.0` 中一律以 **`null`/省略 + `confirmationState` + `notes`/`openQuestions`** 表达，**严禁在 `Organization.legalName` 等类型化属性中写入 `"待确认"` 占位文本**。
2. **六维状态严格分离**（不得合并为一个笼统“完成”）：
   - **内部验证（`internal_verification`）**：如 ZIP SHA-256 校验、自动化测试、`synthetic` 回归；不等于客户验收或生产生效。
   - **文件发送（`delivery_dispatch`）**：如邮件进入“已发送”或投递状态 `4`、报价发入飞书群；不等于客户收悉、接受或合同成立。
   - **客户验收（`acceptance_decision`）**：须绑定具体版本、合同条款或授权确认人及独立来源证据。
   - **商业收款（`billing_receipt`）**：开票/收款结清独立于交付包书面验收，互相不得替代。
   - **预测价值（`projected_value`）** 与 **实测效果（`measured_outcome`）**：官网示例、提案目标、架构建议与真实生产运行结果严格分开。
3. **脱敏边界**：本文档及 `initial-ledger-seed.json` 不含任何 API Key、凭据、Token、银行账号/SWIFT 码、个人手机号、私人微信 ID（已剥离 `wxid_*` / 个人微信号 / 群 `@chatroom` 标识）、个人邮箱、个人飞书 `open_id` 或微信/飞书私人聊天原文；外部记录仅保留稳定实体 ID、文件路径、Git Commit SHA、SHA-256 摘要或脱敏业务摘要。

---

## 2. CRM 本体快照全景与跨源核对发现

基于 `operation-forge-ontology/data/state.ttl`（mtime `2026-11-27T19:22:55+08:00`），CRM 实际实例规模已高于 2026-11-10 架构页记载的旧数字（31 客户 / 30 商机 / 5 合作方）：

| 实体类型 | 当前快照数量 | 状态 / 阶段分布 |
|---|---:|---|
| `Account`（客户） | 35 | `CS_Signed`: 1、`CS_TargetCustomer`: 2、`CS_Target`: 1、`CS_Contacted`: 5、`CS_Churned`: 26 |
| `Opportunity`（商机） | 34 | `SS_Won`: 1、`SS_Qualified`: 1、`SS_Contacted`: 1、`SS_Lead`: 6、`SS_Lost`: 25 |
| `Partner`（合作方） | 13 | 类型：`PT_Channel`: 5、`PT_Tech`: 5、`PT_Delivery`: 1、`PT_Supplier`: 1、`PT_Other`: 1；状态：`合作中`: 1、`对接中`: 1、`洽谈中`: 4、`暂停`: 1、未填写: 6 |
| `Delivery`（交付记录） | 4 | `PS_Delivered`: 1（NOVA Phase 1）、`PS_Cancelled`: 3（盈舟贸易、上海维蔬鲜商贸、上海怀已付信息科技） |
| `Contact`（联系人） | 46 | 本次台账仅作规模统计，不向种子文件写入个人联系方式明文 |
| `Activity`（活动记录） | 95 | 归属各 Account / Opportunity 的沟通记录，台账仅引用稳定 ID 与脱敏结论 |
| `Schedule`（排程） | 3 | 3 条均已停用（`scheduleEnabled: false`，历史 Lucy/Walter 自动跟进任务） |

### 2.1 跨源差异、历史别名与数据卫生缺口（导入 `MDNCompany 0.3.0` 前必读）

| 编号 | 问题类别 | 涉及稳定 ID / 路径 | 核对发现与处理原则 |
|---|---|---|---|
| G-01 | **签约主体 vs CRM 历史别名** | CRM `acc_recvk7RE13eb36` vs Forge `clients/nova/` | CRM 显示名仍为历史名称「上海暖哇科技有限公司 / 暖哇科技 / NOVA」，而回签合同主体为 **`Nova Technology International Limited / 暖哇科技國際有限公司`**。映射至 `Organization` 时必须将 `legalName` 与 `aliases` 分离。 |
| G-02 | **中英文客户名映射** | CRM `acc_recvk8LZVdqrzQ` (`opp_recvk8M13aVibl`) vs Forge `clients/pay-it-forward/` | Forge 仅存英文报价 `pif-merchant-app-stabilization-pilot-quotation.pdf`（USD 20,000），缺少 `README.md`；CRM 中对应「上海怀已付信息科技」，`opp_recvk8M13aVibl` 关闭原因为 PIF 报价后无回应，2026-09-06 关闭 Lost、`del_recvlIDkETHLZ9` 为 `PS_Cancelled`。 |
| G-03 | **Forge 文档滞后于 CRM 关闭事实** | CRM `acc_recvk8Hl7gVcan` (`opp_recvk8HlVMbkWC`, `del_recvlIDgNiyWae`) vs Forge `clients/yingzhou-trading/README.md` & `DOCUMENT-INVENTORY.md` | Forge 文档仍将盈舟贸易标为「报价提案阶段」，但 CRM 已于 `2026-08-04` 确认流失（需求与预算不匹配、SOW 边界无法收敛），状态为 `CS_Churned` / `SS_Lost` / `PS_Cancelled`。台账以较新的 CRM 关闭结论为准，并标注 Forge 文档待同步。 |
| G-04 | **跨源孤立提案目录（无商机记录）** | CRM `acc_recvvV3tmWFScE` vs Forge `for百行智能/` | Forge 存在 `for百行智能/`（对象为 Baixyn 百型智能，目录沿用旧拼写“百行”，含私有 V6 演示稿，未外发）；CRM 仅建 Account（`CS_Churned`，备注标明“求职/招聘线·非销售客户，不进销售机会漏斗”），无 Opportunity。另 CRM `acc_reczz28KxSJCfgO7`（业基科技 / Honlitech）亦为无 Opportunity 的 `CS_Churned` 账户。 |
| G-05 | **Account / Partner 双身份重复实体** | `滴滴出行` (`acc_reczz28aaOaKk7pq` + `par_reczz28acbuvoC9e`)、`去哪儿` (`acc_reczz28dLjVVX9ft` + `par_local-1c4f39d88a32799c783b`)、`安势信息` (`acc_recvsTjDsJu0fh` + `par_recvw2tSIZJUmb`) | 3 家机构在 CRM 中同时出现在 Account 与 Partner 两张表。导入 `MDNCompany 0.3.0` 时按单一 `Organization` 实体归并（`orgRole: "mixed"`），以结构化 `customerStatus` / `partnerStatus` / `partnerType` / `cooperationMode` 表达，避免重复组织记录。 |
| G-06 | **取消的 `Delivery` 不得转正为已签约项目** | `del_recvlIDgNiyWae`（盈舟）、`del_recvlIDiKJD9wz`（维蔬鲜）、`del_recvlIDkETHLZ9`（怀已付/PIF） | CRM 存在 3 条 `PS_Cancelled` 的 Delivery 记录，均无已签署合同或 SOW，属于早期售前/需求跟进阶段创建的占位记录。台账将其纳入 `cancelledDeliveryCandidates`，**不混入已确认交付项目**。 |
| G-07 | **ID 格式混用与测试脏锚点** | `acc_local-310847655db74e5526c8`、`opp_local-3acd9cc8b4166a490690`、7 个 `par_local-*`；`opp_reczz28SPLyp1uT7` | 部分新建记录使用 `local-*` 前缀（同时拥有 `feishuRecordId`），需在映射规范中明确主键优先级；`opp_reczz28SPLyp1uT7`（Lucy）的 `hasEvidenceAnchor` 含两条历史测试残留标识（`mail:proposal-test`、`wechat:L2-approval-test`），正式导入前须剔除。 |
| G-08 | **CRM 仓库无 Git 版本控制** | `/Users/proerror/Documents/operation-forge-ontology` | 该目录不是 Git 仓库，版本追溯仅依赖 `data/history/state-YYYY-MM-DD.ttl` 日快照与 `state.ttl` 文件时间/哈希，需在同步策略中显式记录快照哈希。 |

---

## 3. 分类一：已确认客户交付项目（Confirmed Client Delivery）

当前全部本地来源中，**唯一经已签合同/SOW 与交付证据交叉核验的已确认客户交付项目**为 NOVA Phase 1。

### 3.1 NOVA — Operation Forge Phase 1 SOW #001A

| 核对维度 | 核对事实与边界 |
|---|---|
| **项目类别 / 稳定标识** | `client_delivery`；CRM：`acc_recvk7RE13eb36` / `opp_recvk7RPbPi1R4` / `del_recvlIDdQQPRak` |
| **业务所有者** | ManDoNothing（对外顾问与产品化服务品牌；历史合同沿用旧名 `Operation Forge`，按 `AGENTS.md` 保留已签合同原文） |
| **客户 / 委托方** | `Nova Technology International Limited / 暖哇科技國際有限公司`（CRM 历史显示名：`上海暖哇科技有限公司 / 暖哇科技 / NOVA`；上海/无锡主体仅作历史背景） |
| **执行方** | ManDoNothing（服务方签约法律主体与全局汇款指示主体 `Abundant Wins Limited` 的对应关系：**待确认**） |
| **主负责人** | Sonic（客户接洽窗口：马渭刚） |
| **合同与商业事实** | 回签协议归档：`clients/nova/20260604205134390.pdf`（SHA-256 `5eb468f124b5f93cfeaa21a078c7d038bd3d8b3acde39d5137dc629e5bff294c`，2026-06-04 回签，约定 90 天 LLM-Assisted Engineering Workflow Pilot，总额 **USD 45,000** / USD 15,000 × 3 个月；发票起算基准日 `2026-05-25`，CRM 记录实际交付区间 `2026-06-07` 至 `2026-08-25`）。 |
| **五维解耦状态** | - **商务（`commercialStage`）**：`closed` — 已签约、Phase 1 商机 `SS_Won` 已闭环（Phase 2 商机 `opp_recvqVfI2W0MwD` 已于 2026-09-06 关闭 `SS_Lost`）<br>- **交付（`deliveryStage`）**：`delivered` — 五类 SOW 交付包（Readiness/Training/Workflow/Pilot Execution/Governance & Final）及补充评估已整理发出；CRM 来源状态 `PS_Delivered`，2026-11-28 经营操作者确认一期已结案<br>- **部署（`deploymentStage`）**：`not_applicable` — 本阶段不承接生产部署；repo 规则文件仅确认模板交付，客户正式 repo 落地状态**未确认**；Multica 仅确认 self-host 安装与 health/readiness，持续运行**未确认**<br>- **验收（`acceptanceStage`）**：**`accepted`** — 两项承诺均已达 `fulfilled`：① 承诺 1（FWA 基准仓库）经客户回传 fork 独立印证；② 承诺 2（8 月最终结案包）于 **2026-11-28 由经营操作者（Sonic）明确确认 NOVA 一期已结案**并补录独立验收记录（`operator-confirmation:2026-11-28:nova-phase1-closeout`）。**诚实边界说明**：历史飞书发件会话原消息归档仍未自动查回客户侧书面回执，本次结案状态系依据 2026-11-28 经营操作者确认记录，绝不编造客户书面原消息。<br>- **开票与收款（`billingStage`）**：`paid` — 本地已编目发票 `INV-NOVA-2026-002`（$20,000）、`003`（$15,000）、`004`（$5,000）共 $40,000（2026-07-14 邮件投递状态 `4`）；CRM 记 `2026-09-25` 用户确认尾款全额收到（首笔 $5,000 发票及银行回单本地未归档，**待确认**） |
| **已核对承诺清单** | 1. **`nova-p1-fwa-benchmark-repo`**（提供 FWA 手动演练基准仓库）：依据 Exhibit A A.3(2) & A.7，版本 `2026-06-23-share`（公开基准 repo `proerror77/nwfwa`，现已转私有）。2026-06-25/26 客户工程师回传同名 fork（`Arweil/nwfwa:feature/frontend-rewrite`，commit `d33bcf7e...`）并在项目群说明因无原仓库写权限而 fork（E-03–E-07）→ 达 **`fulfilled`**（1 条 `AcceptanceReview`，规范验收人链接 `reviewerPersonId: "person-nova-client-engineer"`，承诺对象 `recipientOrgId: "org-acc_recvk7RE13eb36"`）。注：客户代码评审、回源 PR、合并、Actions `staging-proof` 失败项（run `28161992813`）均独立保持未完成/未确认。<br>2. **`nova-p1-final-closeout-pack`**（8 月最终结案包）：制品 `nova-phase1-final-closeout-2026-08-18.zip`（SHA-256 `b54c8c5b128c7c4e8ccf7843010201c73a2c7ae4cc2347cc3e0fecf194ce987c`），2026-08-18 13:41 CST 邮件发出（飞书邮件 ID `MTI0NWY1NjMtMjQzZC00OWM4LTlkZDUtYzNjY2ZhM2ZkM2E5`，ZIP 完整性通过）。**2026-11-28 更新**：经营操作者（Sonic）明确确认 NOVA 一期已结案，补录独立验收记录（规范验收人链接 `reviewerPersonId: "person-sonic"`、承诺对象 `recipientOrgId: "org-acc_recvk7RE13eb36"`、`authorityBasis: "2026-11-28 经营操作者确认 NOVA 一期已结案；合同 Exhibit A 采用合理提供条件"`、`decisionEvidence.sourceRef: "operator-confirmation:2026-11-28:nova-phase1-closeout"`，与内部验证来源 `Forge/clients/nova/notes/actions/2026-08-18-phase1-final-closeout-email.md` 严格独立）→ 更新为 **`fulfilled`**（1 条 `AcceptanceReview`）。**严守诚实边界**：历史飞书发件会话原消息归档仍未自动查回客户侧书面回执，本次结案状态系依据 2026-11-28 经营操作者确认记录，绝不编造客户书面原消息。 |
| **非 SOW 补充材料边界** | 结案包中另附的 `nova-agent-os-strategic-partnership-current.html`、`nova-agentic-system-foundation-self-contained-20260727.html`、`nova-graph-engineering-and-agent-system-recommendations.md` 均明示为**非 SOW 参考材料**，不构成二期启动或新增承诺。 |
| **数据隔离边界** | 客户涉及保险/医疗风控场景，默认敏感数据边界；本阶段不访问客户生产环境，不复制客户私有 GitLab 代码/日志/私有编号/凭据至 Forge 或 `MDNCompany`；公司侧仅保留非敏感索引（E-01–E-10）、脱敏摘要与可核验哈希。 |
| **IP 复用说明** | 通用 SDD/TDD 方法论与工作流模板归 ManDoNothing 可复用；本阶段不含源代码/仓库所有权移交，也不向客户授予 Foundry 引擎商业许可；具体定制成果归属以回签协议 Exhibit A 及主约英文正式文本为准。 |
| **来源引用** | `operation-forge-ontology/data/state.ttl` (`acc_recvk7RE13eb36`, `opp_recvk7RPbPi1R4`, `del_recvlIDdQQPRak`)；`Forge/clients/nova/README.md`、`20260604205134390.pdf`、`deliverables/phase-1-deliverables-index.md`、`deliverables/evidence-index.md`、`deliverables/final-pilot-report-and-sow-closeout-memo.md`、`invoices/README.md`、`notes/actions/2026-08-18-phase1-final-closeout-email.md`；`forge-validation/2026-11-28-mdn-foundry-nova/REPORT.md`；`operator-confirmation:2026-11-28:nova-phase1-closeout` |
| **缺失 / 待确认项** | ~~1. 8 月最终结案包结案状态~~（**已于 2026-11-28 经经营操作者 Sonic 确认闭环**，保留历史飞书发件会话原消息归档仍未自动查回客户侧书面回执的备查备注）；<br>1. 首笔 USD 5,000 发票及全部收款水单本地未编目归档；<br>2. 客户签约主体注册地址/注册号及服务方签约法律主体与收款主体（`Abundant Wins Limited`）的合同对应说明未在 README 补齐；<br>3. 客户私有 repo 实际落地（E-08）、Multica 持续运行（E-09）与风险整改（E-10）未核实；<br>4. 飞书妙搭预览链接（`app_17axtm804a7`）历史出现内嵌预览连接重置，现况待确认。 |

---

## 4. 分类二：活跃商业机会、提案阶段客户与历史已关闭商机

> **严格区分**：以下所有商业机会均处于「线索 / 接洽 / 需求确认 / 报价提案」或「历史已关闭（Lost）」状态，**无一构成已签约交付项目**。报价发出或邮件投递成功不代表客户接受、合同成立或项目启动。

### 4.1 活跃商业机会（共 9 项：CRM 非 Lost/非 Won 8 项 + 2026-11-28 确认为 Lead 的 TOC 1 项）

| 商机名称 | 稳定 ID（Account / Opportunity） | 阶段与类型 | 报价 / 商业事实 | 业务所有者 / 委托方 / 执行方 / 主负责人 | 数据隔离边界与 IP 复用 | 来源引用与缺失待确认项 |
|---|---|---|---|---|---|---|
| **南非车机 TPS 平台（Lucy / 祿喜）** | `acc_reczz28SPLoX9vsF` / `opp_reczz28SPLyp1uT7`（+ Forge `clients/lucy/`） | `SS_Qualified` / `OT_Sales` / `PS_Priced` | 2026-10-30 邮件发出首年 **USD 800,000** 报价（前 6 月建设 $600k + 后 6 月持续服务 $200k，PDF SHA-256 `331c1e45...`，飞书投递状态 `4`，**非接受/非签约**）。11/4 客户将主开发移回台湾，我方角色待定；下步跟进 12 月访华窗口。 | 所有者：ManDoNothing；委托方：主体待确认（联系人 Lucy / 祿喜）；执行方：待确认（未签约）；主负责人：Sonic | 隔离：客户功能清单（`南非APP及平台功能.xlsx`，SHA-256 `2db73348...`）与会面录音按售前保密保存，不进公开或他客空间；IP：尚未签协议，归属待定 | 来源：`state.ttl`、`Forge/clients/lucy/{README.md,notes/client-brief.md,notes/requirements.md,notes/actions/2026-10-30-quotation-email.md,FEISHU_BACKUP_MANIFEST.md}`。<br>**待确认**：法律主体、签约角色（主开发 vs 上海验证/分包）、功能与验收标准、车端接口与测试车、南非云与安全分工、CRM 测试锚点清洗。 |
| **美设国际物流 — 货代报价与比价自动化** | `acc_local-310847655db74e5526c8`（`reczz28ccC1SehKg`） / `opp_local-3acd9cc8b4166a490690`（`reczz28ccLPUv3Kj`） | `SS_Lead` / 类型未填 / 未报价 | 2026-11-22 首轮需求交流，未报价、未签约；拟准备「询价→试算→自动报价→自动调度」最小 Demo 范围说明并等待对接人内部向 CMO 汇报结果（节点 `2026-12-03`）。 | 所有者：ManDoNothing；委托方：美设国际物流（法定全称待确认，对接人市场/GEO 角色）；执行方：待确认；主负责人：Sonic | 隔离：仅保留售前沟通摘要，未接入任何客户系统或运费底价数据；IP：如做 Demo 须明确通用方法论归我方、客户运价规则归客户 | 来源：`state.ttl`。<br>**待确认**：工商全称、决策链（CMO/IT）、预算、真实痛点清单、接口开放条件、业务规则校验人。 |
| **王琦 Kevin（VC）— 融资与战略合作推进** | `acc_reczz28X3s773ocb` / `opp_reczz28X3sCd9cj6` | `SS_Contacted` / `OT_Financing` / `PS_NA` | 非销售单；2026-11-24 讨论转向海外开放服务方向，待我方自建推出后再出 1 页接入要点请其引荐（原节点 `2026-11-27`）。 | 所有者：ManDoNothing；对象方：个人投资人/VC（机构主体待确认）；执行方：ManDoNothing；主负责人：Sonic | 隔离：融资与生态引荐信息限于公司经营层/高管披露级别；IP：不适用（未涉技术交付） | 来源：`state.ttl`。<br>**待确认**：关联基金/机构全称、后续融资或海外垂直引荐明确议题。 |
| **Walter（港理工·金融）— 金融 FDE 合作** | `acc_reczz28X6wQAHYJJ` / `opp_reczz28X6wdrpMSj` | `SS_Lead` / `OT_Sales` / `PS_Unpriced` | 未报价、未签约；11-26 窗口无回应，已转长周期观察，计划 `2026-12-10` 复盘。 | 所有者：ManDoNothing；潜在合作/委托方：学术/金融方向团队（主体待确认）；执行方：待确认；主负责人：Sonic | 隔离：仅售前摘要，无客户数据接入；IP：待合作模式明确后约定 | 来源：`state.ttl`。<br>**待确认**：正式商业主体、是否有明确客户案例与预算、具体合作形式。 |
| **Manner（咖啡）合作（EIGOS 渠道）** | `acc_reczz28X70vYikOd` / `opp_reczz28X70z0ZhHE` | `SS_Lead` / `OT_Channel` / `PS_NA` | 面向自有产品 EIGOS 的渠道 API 接入线索（非客户销售单），目前无直接对接人，计划 `2026-12-08` 后再向引荐人跟进。 | 所有者：ManDoNothing（EIGOS 产品线）；目标合作方：Manner Coffee（签约主体待确认）；执行方：EIGOS 团队；主负责人：Sonic | 隔离：属 EIGOS 生态拓展，与客户交付项目数据隔离；IP：如接入遵循 EIGOS 连接器边界 | 来源：`state.ttl`。<br>**待确认**：对方公司法律主体、直接对接人与 API 决策人、接口开放政策。 |
| **滴滴出行 — 分销/生态接入（EIGOS）** | `acc_reczz28aaOaKk7pq` + `par_reczz28acbuvoC9e` / `opp_reczz28aaOj8cRDu` | `SS_Lead` / 类型未填 / `PS_Unpriced` | 面向 EIGOS 生态接入；11-19 会后至 11-26 零回应，To C API 政策/企业版准入与 A2A 口径均未书面确认，已转观察，拟 `2026-12-10` 复盘收口。 | 所有者：ManDoNothing（EIGOS 产品线）；生态方：滴滴出行；执行方：EIGOS 团队；主负责人：Sonic | 隔离：区别于 EIGOS 现有个人/开发者授权只读连接器，商业分销权限未获批准；IP：各自保留平台与连接器 IP | 来源：`state.ttl`、`eigo8/README.md`。<br>**待确认**：企业版/A2A 准入书面口径、Account 与 Partner 双记录归并。 |
| **去哪儿 — 机票/酒店供应链 API 接入（EIGOS）** | `acc_reczz28dLjVVX9ft` + `par_local-1c4f39d88a32799c783b` / `opp_reczz28dLjdWGGJT` | `SS_Lead` / 类型未填 / `PS_Unpriced` | 面向 EIGOS 供应链接入；已联系去哪儿开放平台，待回复企业资质、接口文档、测试环境、结算/保证金与 AI 代办预订合规口径（节点 `2026-12-01`）。 | 所有者：ManDoNothing（EIGOS 产品线）；生态方：去哪儿网（Qunar）；执行方：EIGOS 团队；主负责人：Sonic | 隔离：尚未获得测试或生产凭据，与公司其他业务完全隔离；IP：各自保留 | 来源：`state.ttl`。<br>**待确认**：开放平台准入资质、结算与合规条件、AI 代办授权政策、Account 与 Partner 双记录归并。 |
| **律保 — 招聘接触转商机观察** | `acc_reczz28YzY5G7FWE` / `opp_reczz28YzYCNq06g` | `SS_Lead` (`lead`) / 类型未填 / `PS_Unpriced` | BOSS 招聘接口接触，11-26 跟进后无回复，已降温暂停主动推进，等待对方主动再启。 | 所有者：ManDoNothing；目标方：律保（工商全称待确认）；执行方：不适用（未转化）；主负责人：Sonic | 隔离：仅保留公开岗位与接触状态摘要；IP：不适用 | 来源：`state.ttl`。<br>**待确认**：技术决策人身份、是否存在外部 FDE 采购需求（抑或纯自建岗位）。 |
| **TOC — 高尔夫与会议双域调度及 Protocol X 方案（售前 Lead）** | `org-toc-lead` / `opp-toc-lead`（暂未录入 CRM，2026-11-28 操作者确认重分类） | `lead` / 类型待确认 / `unpriced` | **2026-11-28 经营操作者（Sonic）明确确认 TOC 当前仅为一个 lead**，未签约、未报价、非已签约客户交付项目。本地 `/Users/proerror/Documents/toc/toc-foundry-solution`（`@toc/foundry-solution` `v1.0.0`）及 `protocol-x-rns-full` 仅作为**售前技术原型 / 方案参考资产**（`asset-toc-foundry-solution`）保留。 | 所有者：ManDoNothing；潜在委托方：主体待确认；执行方：ManDoNothing（仅签约后生效，当前未签约）；主负责人：Sonic | 隔离：售前原型与本地隔离环境（独立 PG17/Edge Bridge 原型）不挂接正式 `ProjectSummary`；IP：当前作为内部售前原型维护，如后续立项签约另行书面明确归属 | 来源：`operator-confirmation:2026-11-28:toc-lead`、`toc/toc-foundry-solution/{README.md,manifest.json,package.json}`、`toc/TOC-WORKTREE-AUDIT-AND-CLEANUP.md`。<br>**待确认**：潜在签约主体、试点范围、报价与商业模式；如后续立项再补齐合同与 `ProjectSummary` 挂接。 |

### 4.2 曾建本地工作区 / 已出报价但 CRM 已关闭（Lost / Cancelled）的客户

> 这 3 项曾有完整本地提案或二期 Deck，但 **CRM 已明确关闭 Lost**，必须与活跃机会及已签约项目清楚分开。

| 客户 / 机会 | 稳定 ID 与本地路径 | 曾有提案 / 报价记录 | CRM 最终状态与关闭事实 | 归属与责任 / 边界说明 | 缺失与同步待确认项 |
|---|---|---|---|---|---|
| **盈舟贸易** | `acc_recvk8Hl7gVcan` / `opp_recvk8HlVMbkWC` / `del_recvlIDgNiyWae`；`Forge/clients/yingzhou-trading/` | 2026-06-18 发出 3 个月试点报价 **RMB 68,000/月（总额 RMB 204,000）** + 第一个月 SOW 计划至飞书群（未签约） | **`CS_Churned` / `SS_Lost` / `PS_Cancelled`**（2026-08-04 确认丢失：需求与预算预期不匹配，服务范围与 SOW 边界无法收敛，停止跟进） | 所有者：ManDoNothing；委托方：未签约（法律主体未确认）；执行方：未启动；主负责人：Sonic（曾涉 Rose/Qi 协作）；隔离：飞书协作文档保留原位未移动；IP：提案模板归 ManDoNothing | 1. `Forge/DOCUMENT-INVENTORY.md` 与 `clients/yingzhou-trading/README.md` 仍写「报价提案阶段」，待同步为已归档关闭；<br>2. CRM `del_recvlIDgNiyWae` 仅作取消记录，不建 `Project`。 |
| **Pay It Forward（PIF） / 上海怀已付信息科技** | `acc_recvk8LZVdqrzQ` / `opp_recvk8M13aVibl` / `del_recvlIDkETHLZ9`；`Forge/clients/pay-it-forward/` | 2026-07-15 出具报价 `MDN-Q-2026-0715-PIF`：**USD 20,000** 固定范围 1 个月 Merchant App Stabilization Pilot（有效期 14 天，未签约） | **`CS_Churned` / `SS_Lost` / `PS_Cancelled`**（2026-09-06 用户确认关闭：报价后客户无回应、无下文） | 所有者：ManDoNothing；委托方：未签约（CRM 记 `上海怀已付信息科技`，报价记 `Pay It Forward`）；执行方：未启动；主负责人：Sonic；隔离：未获取任何客户代码或系统访问权限；IP：报价模板归 ManDoNothing | 1. `clients/pay-it-forward/` 缺少 `README.md` 及中英文主体映射说明；<br>2. 报价实际邮件发送/投递凭证本地未存档，仅 CRM 备注记载“已报价”。 |
| **NOVA Phase 2（Agentic System Foundation）** | `acc_recvk7RE13eb36` / `opp_recvqVfI2W0MwD`；`Forge/clients/nova/proposals/` | 2026-07-18、07-27 发送 Agent OS / Agentic System Foundation Deck（邮件投递状态 `4`，明确非 SOW） | **`SS_Lost`**（2026-09-06 用户确认关闭：多次跟进无回应，8/25 窗口已过） | 所有者：ManDoNothing；目标方：NOVA；主负责人：Sonic；隔离：仅概念架构方案，无新权限或数据接入；IP：概念框架与演示设计归 ManDoNothing | 无活跃跟进义务；保留为历史商机记录，与 Phase 1 交付严格解耦。 |

### 4.3 其余历史已关闭 CRM 商机与合作方生态概览

- **其余 22 条 CRM `SS_Lost` 商机**（含 1 条取消的占位 `Delivery` `del_recvlIDiKJD9wz` 上海维蔬鲜商贸）：涵盖早期冷却线索（纳纳科技、博远微加、上海流曜光年、乐言科技、上海遥点、上海维蔬鲜）、已排除/非硬线索（二三四五/STONEHILL、上海六信合投资、WAIC CONNECT）、合规过重放弃（长沙烟火工厂）及 8–10 月招聘/BOSS 接触批量归档（PEAK3.COM、安势信息、烈熊科技、润米传媒、致拓、蜀砻科技、华苏科技、上海畅写、上海威廉欧奈尔、上海棱镜思维、毛毛虫电商、Atomic 猎头）。全部完整稳定 ID 均已收入 `initial-ledger-seed.json` 的 `organizations` 与 `opportunities`，不混入活跃交付。
- **CRM 合作方名录（13 条 `Partner`）**：
  - `合作中`（1）：**OpenAI**（`par_local-d6740ac3e6db2b4e650b`，`PT_Channel`；官网结构化数据亦标注 `OpenAI Partner Network` / `OpenAI Select Partner`，正式合作协议编号与授权条款范围待内部归档确认）。
  - `对接中`（1）：**Shopify**（`par_local-d300f32aa3d13ab323e6`，`PT_Tech`）。
  - `洽谈中`（4）：**去哪儿**（`par_local-1c4f39d88a32799c783b`，`PT_Channel`，与 Account 重复）、**麦当劳中国**（`par_local-49552fa8092436b2c7e9`，`PT_Tech`）、**美团**（`par_local-66562fa70ddf49114280`，`PT_Channel`）、**TableCheck**（`par_local-8b7a6a81261bb337e56a`，`PT_Tech`）。
  - `暂停`（1）：**Uber**（`par_local-e32fc03302954e7b0132`，`PT_Channel`）。
  - `状态未填`（6）：**RollingGo**（`par_reczz28XB4HRdRP7`，`PT_Tech`）、**滴滴出行**（`par_reczz28acbuvoC9e`，`PT_Channel`，与 Account 重复）、**支付宝（蚂蚁集团）开放平台**（`par_reczz28X54m0JXWP`，`PT_Tech`）、**爱雅斯**（`par_reczz28X3acMnhF5`，`PT_Supplier`，与「科灵氪」的主体关系待确认）、**上海合毅盈教育科技有限公司**（`par_recvwcFyHBDtLO`，`PT_Delivery`，储备型外协交付方，暂不主动跟进）、**安势信息**（`par_recvw2tSIZJUmb`，`PT_Other`，与 Account 重复）。

---

## 5. 分类三：自有产品（及 TOC 重分类说明）

### 5.1 自有产品：EIGOS

| 核对维度 | 核对事实与边界 |
|---|---|
| **项目类别 / 稳定标识** | `owned_product`；`proj-eigos`（独立业务本体 `Eigos`，仓库 `/Users/proerror/Documents/eigo8`） |
| **当前技术基线** | `package.json` `0.2.0`；Git HEAD `cb6b7d78`（`feat/beta-onboarding-mcp-a2a`，`origin/main` `6a30b8a2`）；已通过 `vendor/mdn-foundry/manifest.json` 锁定上游 **MDN Foundry `v0.3.0`**（commit `5b8a42ce5a28d097adb798660b78544d32e8361e`）及 `.foundry-inventory.json` 文件摘要。 |
| **定位与能力范围** | 面向生活服务的 Foundry 消费应用（出行估价/叫车、餐厅查询与订位试点、活动报名、酒店/商品/本地闪购与 PA 日历排程），通过共享 PG17 本体暴露 MCP/A2A/HTTP 与 `/workbench/`。**文档明示**：`synthetic` 工程回归不等于真实生产履约或业务效果，真实供应商写入须按次获用户明确授权。 |
| **业务所有者** | ManDoNothing（具体运营/版权登记法律主体待确认） |
| **客户 / 委托方** | 内部自有产品立项（面向 C 端/PA 用户生态；当前无外部单一企业定制 SOW） |
| **执行方** | ManDoNothing / EIGOS 研发团队 |
| **主负责人** | Sonic（GitHub 所有者 `proerror77`；团队其他正式成员角色待确认） |
| **数据隔离边界** | **项目业务域独立隔离**：独立 PostgreSQL 17 schema、owner 级行隔离与多租户 RLS、供应商凭据/PA 日历/终端设备留在独立运行环境或 PA 侧；`MDNCompany` 公司经营本体**不得直接访问 EIGOS 实例表**，仅通过受控 `ProjectSummary` 接收获准披露的版本与里程碑摘要。 |
| **IP 复用说明** | 通用 Engine / SDK / Kernel / Function Host 归 MDN Foundry 统一维护与复用；EIGOS 专有领域定义（`packages/ontology/`、`packages/solutions/eigos/`）及生活服务连接器（`packages/capabilities/`）归 EIGOS 自有产品资产。 |
| **来源引用** | `eigo8/AGENTS.md`、`eigo8/README.md`、`eigo8/package.json`、`eigo8/.foundry-inventory.json`、`eigo8/vendor/mdn-foundry/manifest.json`、`eigo8/docs/architecture/ontology.md` |
| **缺失 / 待确认项** | 1. 商业化运营主体、收费模式与对外用户协议/隐私条款状态待确认；<br>2. 当前生产/Beta 真实活跃用户数、生产部署验收回执与外部供应商商业授权（滴滴/去哪儿/TableCheck/Manner 等）均待确认；<br>3. 向 `MDNCompany` 发布 `ProjectSummary` 的正式自动化发布者身份与频率待确认。 |

### 5.2 重分类说明：TOC 已移出正式项目，调整为 `lead` 商机 + 售前技术原型参考资产

> **2026-11-28 经营操作者（Sonic）确认**：TOC 现在只是一个 **`lead`**。因此本台账及 `initial-ledger-seed.json` 已完成以下结构修正：
> 1. **移出正式 `projects[]`**：不再将 TOC 作为正式客户交付项目或自有产品项目建档（正式 `projects[]` 现仅保留 `proj-nova-phase1` 与 `proj-eigos` 两项）。
> 2. **重分类为活跃商机 `opp-toc-lead`（`stage: "lead"`）**：已写入第 4.1 节与 `opportunities[]`，对应潜在客户占位组织 `org-toc-lead`（`orgRole: "prospect"`，`legalName: null`，`confirmationState: "unconfirmed"`），当前 `pricingStatus: "unpriced"`、`contractSigned: false`。
> 3. **保留 `/Users/proerror/Documents/toc/toc-foundry-solution` 为售前技术原型 / 方案参考资产**：保留在分类四 `assets[]`（`asset-toc-foundry-solution`，`assetKind: "ontology_pack"`，`reuseScope: "company_internal"`，`status: "beta"`），明确标注为售前技术原型与方案参考资产，不作为已签约客户交付项目。
> 4. **移出正式 `projectSummaries[]`**：原暂挂在 `proj-toc` 下的 `ps-toc-2026-11-28` 已从正式 `projectSummaries[]` 移除（记录于 `deferredProjectSummaries` 元数据中），避免回放脚本产生悬空项目引用；待 TOC 正式立项签约后再建 `Project` 并挂接 `ProjectSummary`。

| 原本地工程快照核对（保留作售前原型与仓库卫生追踪） | 核对事实 |
|---|---|
| **售前技术原型基线** | 1. **`@toc/foundry-solution` `v1.0.0`**（`/Users/proerror/Documents/toc/toc-foundry-solution/`）：高尔夫 + 会议双域售前原型 Ontology 包（11 ObjectType、4 Interface、Machinery 接待状态机、原生资源预定、`DispatchCopilot` + 5 个 HITL Scenario 审阅 Action）；面向 `@mdn-foundry/engine` **`v0.2.1`**，`definitionDigest` `fdf68bebe5a9912b1e7fec54baa2211a2fea56eaaa8a134777ca271247eb074a`。<br>2. **`protocol-x-rns-full`**（`main` `483b571`，已合并 PR #26 `feat/foundry-edge-bridge`）：Android 工作人员端、Web 指挥台、RNS/TAK/LiveKit PTT 边缘桥接原型。<br>3. **`golf-ops-starter`**（主 `.git` 宿主，`codex/email-passkey-enrollment` `3deaa03`）与 `protocol-x-p0-engine`（建议止损归档）；2026-11-28 已产出 `TOC-WORKTREE-AUDIT-AND-CLEANUP.md`，识别 11 个可安全清理的已合并 worktree（~12.1 GB，是否已执行 `--execute` 待确认）。 |
| **后续推进前待补项** | 1. 如 TOC 由 `lead` 推进至正式立项，须补齐潜在客户法律主体、合同/SOW、试点范围、报价及商业 IP 归属条款；<br>2. `golf-ops-starter` 未合入分支收尾、11 个冗余 worktree 清理及 `@toc/foundry-solution` 从 Foundry `v0.2.1` 升级至 `v0.3.0` 的排期待确认（见 `OQ-09`）。 |

---

## 6. 分类四：自有网站与可复用技术资产

| 资产名称与标识 | 资产类别与位置 | 当前版本与真实状态 | 业务所有者 / 委托方 / 执行方 / 主负责人 | 数据隔离边界 | IP 复用说明 | 来源引用与缺失待确认项 |
|---|---|---|---|---|---|---|
| **ManDoNothing 官网**（`asset-mdn-website`，即原 Forge Landing page 的实际网站身份） | 对外官网与获客基础设施；`/Users/proerror/Documents/mandonothingpage`；域名 `https://www.mandonothing.com/`（`/`、`/zh/`） | `0.1.0`；HEAD `da654d2`（`origin/main` `7ad58d0`）。Cloudflare Pages + 私有邮件 Worker（2026-09-12 实时入箱验收通过）+ 私有 CRM Worker（2026-09-26 幂等入库验收通过）+ SEO/GEO 巡检 + OpenAI Ads Pixel（默认 opt-out，10-12 仅完成模拟验证）。**明确声明**：行业配图与 Ontology 图示均为示意，非已落地客户结果。 | 所有者：ManDoNothing；委托方：公司内部；执行方：ManDoNothing；主负责人：Sonic | 公开网页不含客户私密数据；访客询盘通过独立私有 Workers 与最小权限应用进入公司公开询盘邮箱与飞书 CRM，归因对象剥离表单联系明细与原始搜索词 | 官网源码、设计 tokens、文案与生成视觉资产归 ManDoNothing；生成素材来源记录留存于 `docs/design/` | 来源：`mandonothingpage/{README.md,DESIGN.md,index.html,package.json}`。<br>**待确认**：分支 `codex/answer-first-seo-geo-2026-11-23` 是否已合并并部署至 Cloudflare 生产环境；官网使用 `MandoForge` 与 Forge 内部品牌规范 `Operation Front` 的对外命名统一口径待确认；`OpenAI Select Partner` 授权期限/范围归档待确认。 |
| **MDN Man Do Nothing Foundry**（`asset-mdn-foundry`） | 核心可复用技术平台（Engine + TypeScript SDK + Workbench + Rust Kernel & Function Host）；`/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry` | **`v0.3.0`**（HEAD `5b8a42c`，`tag: v0.3.0`）。Node 22.22.3 + PG17，支持 `ontology-installation-v1`、HTTP/MCP/A2A 统一授权路径、Machinery、Scenario、WASM 函数宿主与浏览器工作台。已被 EIGOS (`v0.3.0`)、MDNCompany (`0.3.0`) 及 TOC 售前原型包 (`v0.2.1`) 消费。 | 所有者：仓库所有者 `proerror77` / ManDoNothing（法律权属衔接待书面确认）；委托方：内部核心平台；执行方：ManDoNothing；主负责人：Sonic | 平台引擎源码与客户业务数据完全解耦；每个安装实例独立管理身份、数据库、队列、模型出口与 PA 授权 | **专有授权（Proprietary）**：`README.md` 明示未经仓库所有者（`proerror77`）事先书面同意禁止商业使用、收费产品、托管服务及客户交付。公司内部项目及未来客户部署须建立书面内部/商业许可条款 | 来源：`MDN-Man-Do-Nothing-Foundry/{README.md,package.json}`。<br>**待确认**：仓库个人所有者（`proerror77`）向公司法律主体的书面商业授权/IP 归属协议；TOC 原型包升级至 `v0.3.0` 的时间表。 |
| **Operation Forge CRM 引擎与业务包**（`asset-of-crm` / `asset-operation-forge-crm`） | 内部经营系统与可复用行业本体包框架；`/Users/proerror/Documents/operation-forge-ontology` | `packs/operation-forge` **`v1.0.0`** + 通用 Python/OWL DL/SHACL/MCP 引擎（`of_*.py`）；飞书 Base `XVInbfyvlaQpVRsp1A4cKI3vnXb`（8 核心映射表 / 飞书 13 表）。当前在跑 35 Account / 34 Opportunity / 13 Partner / 4 Delivery。 | 所有者：ManDoNothing；委托方：公司内部经营；执行方：ManDoNothing；主负责人：Sonic | 含真实客户联系人/沟通记录与飞书同步数据，属**公司内部高敏经营库**；对外或同步至 `MDNCompany` 必须经脱敏字段映射，严禁透出私人微信号、聊天原文或 OpenID | 通用引擎（`of_*.py`）与行业包契约（`pack.json`）归 ManDoNothing 可复用；客户实例数据严禁跨客户复用 | 来源：`operation-forge-ontology/{packs/operation-forge/pack.json,docs/ARCHITECTURE-ONEPAGER.md,data/state.ttl}`。<br>**待确认**：仓库未纳入 Git 版本控制的风险补救；与 `MDNCompany 0.3.0` 的写入权威切换点（详见 `CRM-INTEGRATION-ADR.md`）。 |
| **Forge 业务操作系统与法律/交付模板库**（`asset-forge-operating-system`） | 企业顾问方法论、客户工作区脚手架、交付闭环模板（D/E/A/P/H）与中国法/新加坡法合同模板包；`/Users/proerror/Documents/Forge`（`OPERATING-SYSTEM.md`、`templates/`、`contracts/`、`scripts/`） | 已具备 `main` 基线（`d833a66`）及未合并分支增量（`codex/nova-agentic-deck-release`、`codex/lucy-client-archive`、`codex/mdn-foundry-company-ontology`）。 | 所有者：ManDoNothing；委托方：公司内部；执行方：ManDoNothing；主负责人：Sonic | 模板目录（`templates/`）与各客户目录（`clients/<slug>/`）按目录硬隔离；`contracts/generated/payment-instruction-abundant-wins-limited.pdf` 含敏感银行资料，不纳入本体文本 | 抽象模板、方法论与脚手架归 ManDoNothing 跨客户复用；客户签署件与定制资料仅限对应客户使用 | 来源：`Forge/{DOCUMENT-INVENTORY.md,OPERATING-SYSTEM.md,AGENTS.md}`。<br>**待确认**：主工作区未提交改动与 4 条历史/并行分支的收敛计划；`DOCUMENT-INVENTORY.md` 漏列 `lucy` 与 `pay-it-forward` 且未更新盈舟关闭状态。 |
| **TOC Foundry Solution 售前技术原型与领域方案参考包**（`asset-toc-foundry-solution`） | 售前技术原型 / 方案参考资产（`ontology_pack`）；`/Users/proerror/Documents/toc/toc-foundry-solution` | **`1.0.0`**（`status: beta`，`definitionDigest: fdf68bebe5a9...`，面向 Foundry `v0.2.1`）。含高尔夫/会议双域 11 ObjectType / 4 Interface / Machinery / HITL Scenario。**2026-11-28 确认为 `lead` 商机 `opp-toc-lead` 的售前原型参考资产，非已签约客户交付项目**。 | 所有者：ManDoNothing（售前原型维护方）；委托方：公司内部售前原型（对应 `opp-toc-lead`，未签约）；执行方：ManDoNothing；主负责人：Sonic | 仅含售前原型本体定义与实现绑定，不含现场个人实时数据；未立项签约前不挂接正式 `Project` 或 `ProjectSummary` | `company_internal`（售前原型参考资产）；如 TOC 后续推进立项签约，再书面明确商业归属与对外 IP 许可 | 来源：`toc/toc-foundry-solution/{README.md,manifest.json,package.json}`、`operator-confirmation:2026-11-28:toc-lead`。<br>**待确认**：如后续立项签约时的商业 IP 条款及从 Foundry `v0.2.1` 升级至 `v0.3.0` 排期。 |

---

## 7. 分类五：早期研究与讨论（与正式项目严格分开）

以下材料仅为知识底稿、开源技术调研、未外发私有演示或已关闭早期接触，**不构成客户承诺、在办商机或正式交付项目**：

| 条目 | 本地路径 / 来源 | 性质与定位 | 归属与隔离说明 | 待确认 / 后续去向 |
|---|---|---|---|---|
| **YC AI-Native Company OS 笔记** | `Forge/research/2026-04-29-yc-ai-native-company-os.md` | 2026-04-29 方法论概念笔记（标明“未做外部原文核验”） | 所有者：ManDoNothing；主负责人：Sonic；仅内部方法论参考，不作外部引用事实 | 无正式立项义务 |
| **Palantir Ontology / OSDK 研究资料库** | `Forge/research/ontology/`、`Forge/research/2026-08-12-palantir-ontology-osdk-reference.md` | 2026-08-12 官方技术资料、代码样例与公开案例索引；README 明确声明**“暂不做 Forge 产品映射或服务方案设计”** | 所有者：ManDoNothing；主负责人：Sonic；公开研究底稿，已区分官方技术事实与官方案例叙述 | 供内部教材与引擎对标参考 |
| **四个 FDE 开源项目源码调研** | `Forge/research/2026-09-09-fde-{open-source-comparison,guide-source-review,fdeops-source-review,fdestack-source-review,openfde-source-review}.md` | 2026-09-09 对 Applied AI Field Guide / FDEOps / fdestack / OpenFDE 的静态源码分析（未安装运行，未替换 MandoForge） | 所有者：ManDoNothing；主负责人：Sonic；纯研究报告，部分流程思路已吸收进 Forge `OPERATING-SYSTEM.md` 的 D/E/A/P/H 模板 | 无独立产品化承诺 |
| **Baixyn 百型智能私有演示稿** | `Forge/for百行智能/` + CRM `acc_recvvV3tmWFScE` | 目录沿用旧拼写“百行”，对象为 Baixyn 百型智能；含 Agentic Growth System V6 私有飞书 PPT 与 HTML，**未添加外部读者、未发送**；CRM 标为招聘接触、非销售漏斗且 `CS_Churned` | 所有者：ManDoNothing；主负责人：Sonic；飞书 PPT 保持私有，严禁当作客户签约或正式提案 | 待确认是否长期归档至内部案例研究或彻底移除活跃目录 |
| **CRM 历史早期/招聘/活动非转化线索（22 商机 + 2 无商机账户）** | `operation-forge-ontology/data/state.ttl` | 含 WAIC CONNECT 非硬线索、2026-04/05 早期日历线索、8–10 月 BOSS 招聘接触批量归档及业基科技等，均已 `SS_Lost` / `CS_Churned` | 所有者：ManDoNothing；主负责人：Sonic；仅保留历史溯源，不进入在办台账 | 无需主动推进 |

---

## 8. 缺失待确认事项总表（Open Questions & Reconciliation Backlog）

按优先级汇总全部 10 项核对事项（截至 `2026-11-28` 经营操作者确认更新：**2 项已确认闭环 `resolved`**，**8 项仍待决 `pending`**，待决项将写入 `MDNCompany 0.3.0` 的 `Decision(status=pending)` 并经 `DecisionDeciderPerson` 关联 `person-sonic`）：

| 编号 | 优先级 | 状态 | 类别 | 关联对象 | 事项内容、确认结果与后续收口动作 |
|---|---|---|---|---|---|
| OQ-01 | **P0** | **已确认闭环 (`resolved`)** | 商业归属与合同 | `opp-toc-lead`、`org-toc-lead`、`asset-toc-foundry-solution` | **2026-11-28 经营操作者（Sonic）已确认 TOC 当前仅为 `lead` 商机**：已从正式 `projects[]` 与 `projectSummaries[]` 移出，重分类为 `opp-toc-lead`（`stage: "lead"`），本地 `toc-foundry-solution` 保留为售前技术原型/方案参考资产；后续如推进正式立项再补齐签约主体、合同范围与报价。 |
| OQ-02 | **P0** | **已确认闭环 (`resolved`，保留备查)** | 交付验收证据 | `proj-nova-phase1`、`nova-p1-final-closeout-pack` | **2026-11-28 经营操作者（Sonic）明确确认 NOVA 一期已结案**：已补录独立验收结论（`operator-confirmation:2026-11-28:nova-phase1-closeout`）并将 `nova-p1-final-closeout-pack` 更新为 `fulfilled`、`proj-nova-phase1.acceptanceStage` 更新为 `accepted`。**备查备注**：历史飞书发件会话原消息归档仍未自动查回客户侧书面回执，本次闭环系依据 2026-11-28 经营操作者确认记录，绝不编造客户书面原消息。 |
| OQ-03 | **P0** | 待决 (`pending`) | IP 与授权合规 | `asset-mdn-foundry` (`v0.3.0`)、`proj-eigos`、`asset-toc-foundry-solution` | MDN Foundry 为 `proerror77` 专有授权，明示禁止未经书面同意用于商业运营与客户交付；须补签/归档个人开发者到公司主体的内部商业使用与转授权文件。 |
| OQ-04 | **P1** | 待决 (`pending`) | 法律主体与收款对账 | `proj-nova-phase1`、`org-mandonothing` | 1) 核对服务方签约法律主体与收款主体 `Abundant Wins Limited` 的书面对应关系；2) 补齐 NOVA 第一笔 USD 5,000 发票及全部 USD 45,000 收款银行回单索引（当前本地仅见 002/003/004 共 $40k）。 |
| OQ-05 | **P1** | 待决 (`pending`) | 跨源状态同步 | `org-acc_recvk8Hl7gVcan`、`org-acc_recvk8LZVdqrzQ`、`asset-forge-operating-system` | 同步更新 Forge 文档，将盈舟贸易与 PIF 标明为 CRM 已关闭 Lost，并把 `lucy`、`pay-it-forward` 纳入 `DOCUMENT-INVENTORY.md` 索引。 |
| OQ-06 | **P1** | 待决 (`pending`) | CRM 数据清洗与实体归并 | `滴滴出行`、`去哪儿`、`安势信息`、`opp_reczz28SPLyp1uT7` | 1) 在导入 `MDNCompany 0.3.0` 时将 3 组 Account/Partner 双身份记录归并为单一 `Organization`；2) 剔除 `opp_reczz28SPLyp1uT7` 中的 `mail:proposal-test` 与 `wechat:L2-approval-test` 测试锚点；3) 统一 `local-*` 与 `feishuRecordId` 的稳定主键映射规则。 |
| OQ-07 | **P1** | 待决 (`pending`) | 产品商业化边界 | `proj-eigos`、`ps-eigos-2026-11-28` | 确认 EIGOS 的商业化运营主体、定价/合规边界、生产环境独立验收回执，以及向 `MDNCompany` 发布 `ProjectSummary` 的授权角色。 |
| OQ-08 | **P2** | 待决 (`pending`) | 品牌与部署核对 | `asset-mdn-website`、`OpenAI` | 1) 统一官网使用的 `MandoForge` 与 Forge 规范中的 `Operation Front` 对外品牌口径；2) 核对 `mandonothingpage` 分支 `da654d2` 是否已正式部署上线；3) 归档 `OpenAI Select Partner` 正式合作级别与有效期证明。 |
| OQ-09 | **P2** | 待决 (`pending`) | 工程与仓库卫生 | `asset-operation-forge-crm`、`asset-toc-foundry-solution`、`opp-toc-lead` | 1) 为 `operation-forge-ontology` 补建版本控制或明确快照哈希归档机制；2) 核实 TOC 售前原型仓 11 个已合入 worktree 是否已完成安全清理、`golf-ops-starter` Passkey 分支是否合入 `main`，以及 `@toc/foundry-solution` 升级 Foundry `v0.3.0` 的计划。 |
| OQ-10 | **P2** | 待决 (`pending`) | 活跃商机主体补全 | `Lucy`、`美设国际物流`、`Walter`、`Manner`、`律保`、`TOC (org-toc-lead)` | 6 个活跃商机（含 TOC lead）的目标组织工商法定全称或正式签约主体均待确认；进入报价/签约前必须完成主体尽调并写入 `Organization.legalName`。 |
