# MDNCompany 0.3.0 经营首页真实回放读回报告（Executive View Readback）

> 本文档记录基于 **Foundry `v0.3.0`** 真实引擎（含进程内真实 `Indexing` 队列与 `edit_policy: user_wins`）、临时隔离 **PostgreSQL 17** 与真实 **Gateway HTTP 路由**，将 `initial-ledger-seed.json`（`schemaVersion: mdn-company-ledger-seed-v0.3.0`，单一事实规范链接版：含规范人员 `person-sonic` 与 `person-nova-client-engineer`、结构化 `ProjectSummary.evidence`、零冗余文本归属属性）完整回放写入 `MDNCompany 0.3.0` 后，通过全部 **7 个经营只读查询函数**与 **多态接口查询**读回的真实经营视图与断言验证结果。

---

## 1. 回放执行元信息与真实回执

| 项目 | 实跑结果 |
| --- | --- |
| 目标本体与版本 | `MDNCompany` `0.3.0`（20 ObjectTypes、5 Interfaces、10 Shared Properties、52 LinkTypes、2 Backing Data Sources、36 Actions、58 Functions、4 Machinery ProcessLogs） |
| Foundry 引擎目录 | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine`（`v0.3.0`） |
| 本体定义摘要（`definitionDigest`） | `16b3661a73f9d08a010ebf4e8b58b557be9d583010b340735ed702c5c637fda2` |
| 本次发布标识（`release`） | `fd351fa3bb7382818f268fa98cc635a21106bfe9faa7cdf574b720a63cb26286` |
| 回放种子来源 | `mdn-foundry/data/initial-ledger-seed.json`（`mdn-company-ledger-seed-v0.3.0`） |
| 种子生成时间 / 查询基准时间 | `2026-11-28T11:45:00Z`（`withinDays = 14`） |
| 回放脚本 | `mdn-foundry/replay-initial-ledger.mjs` |
| 入库与查询通道 | 真实 Gateway HTTP：`POST /ontology/services/edit_policy`、`POST /ontology/services/submit_index` + 进程内 `Indexing.runOne()` + `POST /ontology/services/index_status`、`POST /ontology/actions`、`POST /ontology/query`（含分页）、`POST /ontology/functions`、`GET /health` |
| 真实 Datasource 入库与 `user_wins` 验证 | 45 家 CRM 组织经 `CrmOrganizationSource` (`submit_index`, offset 1) 入库；2 家人工组织经 `RegisterOrganization` 登记；NOVA 经 `UpdateOrganizationProfile` 写入合同核实 `legalName` 与 `confirmationState='confirmed'` 后执行 offset 2 重入库（`sourceVersion='ttl:reingest-user-wins-check'`），**`legalName` 与 `confirmed` 完好保留，且 CRM `sourceVersion` 同步更新** |
| 前缀守卫与只读隔离 | `RegisterOrganization` 拒绝 `org-acc_*`（`409`）；`RegisterPerson` 拒绝 `person-con_*`（`409`）；只读 `reader` 调写 Action 返回 `403` |
| 幂等重放验证 | 全部 **65** 个写 Action 以同 `requestId` 完整重放，100% 返回 `200` 且对象引用与首次完全一致，零重复对象 |
| 联邦摘要幂等与防篡改守卫 | 同四元组同内容（含结构化 `evidence`、不同 `requestId`）幂等返回 **`200`**；同四元组篡改内容返回 **`409`** |
| 多态接口查询验证 | `ProvenanceTracked`: **111**，`Accountable`: **52**（声明覆盖全部 **7** 类：`Asset`, `Commitment`, `Decision`, `Dependency`, `Opportunity`, `Project`, `WorkItem`），`Blockable`: **4** |
| 已删除文本属性零残留检查 | 全部 15 个业务 ObjectType 定义及已入库对象均 **0** 个已删除文本属性残留 |

### 1.1 全量写入对象与规范链接计数核对

| 对象类型 | 实写并读回数量 | 入库路径与规范链接说明 |
| --- | ---: | --- |
| `Organization` | 47 | 45 家 CRM 组织经 **`submit_index` (`CrmOrganizationSource`)** 入库（归并滴滴/去哪儿/安势 3 组双身份）+ 2 家人工组织（`org-mandonothing`、`org-toc-lead`）经 `RegisterOrganization`；NOVA 经 `UpdateOrganizationProfile` 确认 `legalName` & `confirmed` 并验证 `user_wins` 抗重入库 |
| `Person` | 2 | 规范内部负责人 `person-sonic`（`Sonic` → `org-mandonothing`）与 `person-nova-client-engineer`（`NOVA 客户工程师（演练回传侧）`，`provisional` → `org-acc_recvk7RE13eb36`，0 PII），经 `RegisterPerson` + `LinkCrmRelationships` 建立 M:N `PersonOrganization` 链接（44 位外部 CRM 商务联系人由 `sync/sync-crm-state.mjs` 经 `CrmPersonSource` + `LinkCrmRelationships` 增量入库） |
| `Opportunity` | 35 | `qualified`: 1，`lead`: 8（含 `opp-toc-lead`），`won`: 1（NOVA Phase 1），`lost`: 25；统一使用 `amount` + ISO 4217 `currency`，必填 `OpportunityOwnerPerson(person-sonic)` 与 `OpportunityStageLog` |
| `Project` | 2 | `proj-nova-phase1`（`client_delivery`，`dataScope='client_confidential'`，链接 `businessOwnerOrg`/`executorOrg=org-mandonothing`、`commissionerOrg`/`clientOrganization=org-acc_recvk7RE13eb36`、`primaryOwnerPerson=person-sonic`）；`proj-eigos`（`owned_product`，`businessOwnerOrg`/`commissionerOrg`/`executorOrg=org-mandonothing`、`primaryOwnerPerson=person-sonic`） |
| `Commitment` | 2 | 均归属 `proj-nova-phase1`，状态均为 `fulfilled`，必填 `CommitmentOwnerPerson(person-sonic)` 与 `CommitmentRecipientOrg(org-acc_recvk7RE13eb36)`，关联 1:N `CriterionCommitment` 与 `CommitmentCurrentDelivery` |
| `DeliverableVersion` | 2 | 对应 NOVA 两项承诺的真实提交版本 |
| `AcceptanceReview` | 2 | 均通过 `CanRecordAcceptance` Guard（内部验证与验收决定来源严格独立）；承诺 1 绑定 `ReviewReviewerPerson(person-nova-client-engineer)`，承诺 2 绑定 `ReviewReviewerPerson(person-sonic)` |
| `Asset` | 5 | 官网、Foundry 引擎、CRM 本体包、Forge 操作系统模板包、TOC 售前原型参考包；**全部 5 项均绑定规范 `AssetOwnerOrg(org-mandonothing)` 与 `AssetMaintainerPerson(person-sonic)`** |
| `ProjectSummary` | 2 | `ps-eigos-2026-11-28`（`summaryKind: "release"`）、`ps-nova-p1-2026-11-28`（`summaryKind: "status_snapshot"`），均以结构化 `evidence` 对象自动建立 `ProjectSummaryEvidence` 链接 |
| `Decision`（`pending`） | 8 | 对应未闭环 `OQ-03`–`OQ-10`，均必填 `DecisionDeciderPerson(person-sonic)`；已闭环 `OQ-01`、`OQ-02` 未进入待决列表 |

---

## 2. 标准经营视图 vs 含受限经营视图函数拆分验证（Item 7）

`MDNCompany 0.3.0` 将披露隔离从业务逻辑中彻底移除，拆分为两个无鉴权分支的独立只读函数：

| 函数 | `disclosureContext` | `pendingDecisions.count` | `activeProjectSummariesCount` | `activeOpportunities.count` | `ownedProducts` / `assets` | 语义说明 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **`GetExecutiveOverview`**（标准视图，所有授权只读主体可用） | `standard` | **7**（自动排除关联 `client_confidential` 项目 `proj-nova-phase1` 的 `dec-oq-04`） | **1**（仅含 `ps-eigos-2026-11-28`，自动排除 `proj-nova-phase1` 的 `ps-nova-p1-2026-11-28`） | **9** | 1 / 5 | 永远排除 `executive_only` 摘要与 `client_confidential` 项目及其关联记录 |
| **`GetExecutiveOverviewIncludingRestricted`**（完整经营视图，仅限 `operator`/`operator_reviewer`） | `restricted_included` | **8**（含 `dec-oq-04`，与 `ListPendingDecisions` 深度一致） | **2**（含 `ps-eigos-2026-11-28` 与 `ps-nova-p1-2026-11-28`） | **9** | 1 / 5 | 与全部 5 个独立 `List*` 函数返回深度一致；Gateway 白名单对所有 PA 与 `crm_sync` 返回 403 |

---

## 3. 经营首页五大板块真实读回（基于 `GetExecutiveOverviewIncludingRestricted` 与 5 个独立查询函数）

以下五个板块数据均来自真实 Gateway HTTP 查询返回，全部展示名（`deciderName`、`primaryOwnerName`、`businessOwnerName`、`commissionerName`、`executorName`、`ownerName`、`maintainerName`）均由函数通过 `batchFollow` 从规范图谱链接实时派生，无任何文本副本字段。

### 板块一：今日待决定事项（`ListPendingDecisions`）

- **实时读回计数**：完整视图 **8 项**（`standard` 标准视图 **7 项**，排除涉 `client_confidential` 的 `dec-oq-04`），与种子未闭环 `openQuestions`（`OQ-03`–`OQ-10`）100% 一致，全部携带 `deciderPersonRef = { type: "Person", id: "person-sonic" }` 与派生 `deciderName = "Sonic"`。
- **已闭环剔除核对**：`OQ-01`（TOC 为 `lead`）与 `OQ-02`（NOVA 一期操作者确认结案）未出现在待决列表。

| 决定 ID | 名称与优先级 | 派生决策人（`deciderPersonRef`） | 关联项目 | 影响范围 | 待决问题摘要 |
| --- | --- | --- | --- | --- | --- |
| `dec-oq-03` | `[OQ-03/P0] ip_licensing` | Sonic (`person-sonic`) | `proj-eigos` | `asset-mdn-foundry, proj-eigos, asset-toc-foundry-solution` | MDN Foundry v0.3.0 为 proerror77 专有授权，未经事先书面同意禁止商业运营与客户交付。 |
| `dec-oq-04` | `[OQ-04/P1] legal_and_billing` | Sonic (`person-sonic`) | `proj-nova-phase1`（`client_confidential`） | `proj-nova-phase1, org-mandonothing` | NOVA 首笔 USD 5,000 发票与全额收款水单本地未编目归档；服务方签约法律主体与收款主体 Abundant Wins Limited 的对应关系未写入索引。 |
| `dec-oq-05` | `[OQ-05/P1] cross_source_drift` | Sonic (`person-sonic`) | `null` | `org-acc_recvk8Hl7gVcan, org-acc_recvk8LZVdqrzQ, asset-forge-operating-system` | Forge 文档（DOCUMENT-INVENTORY.md、盈舟 README）滞后于 CRM 关闭事实，且漏列 lucy 与 pay-it-forward 工作区。 |
| `dec-oq-06` | `[OQ-06/P1] crm_data_hygiene` | Sonic (`person-sonic`) | `null` | `org-acc_reczz28aaOaKk7pq, org-acc_reczz28dLjVVX9ft, org-acc_recvsTjDsJu0fh, opp-opp_reczz28SPLyp1uT7` | CRM 存在 3 组 Account/Partner 双身份重复记录（滴滴/去哪儿/安势）、local-* 前缀混用以及 Lucy 商机残留测试锚点（mail:proposal-test、wechat:L2-approval-test）。 |
| `dec-oq-07` | `[OQ-07/P1] product_governance` | Sonic (`person-sonic`) | `proj-eigos` | `proj-eigos, ps-eigos-2026-11-28` | EIGOS 商业化运营主体、定价模式、生产用户验收及自动发布 ProjectSummary 的授权身份待确认。 |
| `dec-oq-08` | `[OQ-08/P2] brand_and_deployment` | Sonic (`person-sonic`) | `null` | `asset-mdn-website, org-par_local-d6740ac3e6db2b4e650b` | 官网分支 da654d2 线上部署状态、MandoForge 与 Operation Front 品牌口径统一，以及 OpenAI Select Partner 授权证明归档均待确认。 |
| `dec-oq-09` | `[OQ-09/P2] repo_hygiene` | Sonic (`person-sonic`) | `null` | `asset-operation-forge-crm, asset-toc-foundry-solution, opp-toc-lead` | operation-forge-ontology 目录未纳入 Git 版本控制；TOC 售前原型仓 11 个已合入 worktree 清理与 Foundry v0.3.0 升级排期待确认。 |
| `dec-oq-10` | `[OQ-10/P2] prospect_legal_entity` | Sonic (`person-sonic`) | `null` | `org-acc_reczz28SPLoX9vsF, org-acc_local-310847655db74e5526c8, org-acc_reczz28X6wQAHYJJ, org-acc_reczz28X70vYikOd, org-acc_reczz28YzY5G7FWE, org-toc-lead` | 6 个活跃商机（含 TOC lead）的目标方工商法定全称或签约主体均未确认。 |

---

### 板块二：临近 / 受阻承诺（`ListAttentionCommitments`）

- **实时读回计数**：`count = 0`（`blockedCount = 0`，`dueSoonCount = 0`，`items = []`）。
- **核对说明**：NOVA 两项承诺均已进入终态 `fulfilled`，无活跃阻塞或临近到期未兑现承诺。

---

### 板块三：推进中商机（`ListActiveOpportunities`，含 TOC `lead` 与按币种汇总）

- **实时读回计数**：**9 项活跃商机**（`qualified` 1 项 + `lead` 8 项），`totalsByCurrency = [{ currency: "USD", totalAmount: 800000 }]`，全部携带 `ownerPersonRef = { type: "Person", id: "person-sonic" }` 与派生 `primaryOwnerName = "Sonic"`。
- **全量商机管线口径**：共写入 **35 项**商机（推进中 9 项 + 历史赢单 1 项 `NOVA Phase 1` USD 45,000 + 历史关闭 Lost 25 项），均关联 `OpportunityStageLog`。
- **TOC 分类核对**：`tocClassificationCheck = { inProjects: false, inLeadOpportunities: true, tocOpportunityId: "opp-toc-lead", tocProjectId: null }`。

| 商机 ID | 商机名称 | 阶段 | 类别 | 关联组织 | 金额与币种 | 报价状态 | 赢率 (%) | 下一步截止 |
| --- | --- | --- | --- | --- | ---: | --- | ---: | --- |
| `opp-opp_reczz28SPLyp1uT7` | 南非车机 TPS 平台 — 车辆监控 + 车主 APP + T-BOX 协议 | `qualified` | `sales` | 南非车机 TPS 平台（主体待确认） | `800,000 USD` | `quoted` | `40` | `2026-11-27T10:00:00+08:00` |
| `opp-opp_reczz28X3sCd9cj6` | 王琦 Kevin（VC）- 融资与战略合作推进 | `lead` | `financing` | 王琦 Kevin（VC / Angel Investor） | `0 USD` | `null` | `null` | `2026-11-27T18:00:00+08:00` |
| `opp-opp_local-3acd9cc8b4166a490690` | 美设国际物流｜货代报价与比价自动化 | `lead` | `null` | 美设国际物流 | `null` | `unpriced` | `10` | `2026-12-03T00:00:00` |
| `opp-opp_reczz28aaOj8cRDu` | 滴滴出行 - 分销/生态接入（戒。牵线） | `lead` | `null` | 滴滴出行 | `null` | `unpriced` | `null` | `2026-12-10T00:00:00` |
| `opp-opp_reczz28dLjdWGGJT` | 去哪儿 — 机票/酒店供应链 API 接入（EIGOS） | `lead` | `null` | 去哪儿网（Qunar） | `null` | `unpriced` | `null` | `2026-12-01T10:00:00+08:00` |
| `opp-opp_reczz28X6wdrpMSj` | Walter（港理工·金融）— 金融 FDE 合作 | `lead` | `sales` | Walter（港理工·金融 FDE） | `null` | `unpriced` | `10` | `2026-12-10T00:00:00` |
| `opp-opp_reczz28X70z0ZhHE` | Manner（咖啡）合作 — 戒。牵线 | `lead` | `channel` | Manner（咖啡）— 主体待确认 | `null` | `null` | `null` | `2026-12-08T10:00:00+08:00` |
| `opp-opp_reczz28YzYCNq06g` | 律保 - BOSS 面试机会（AI首席算法工程师·法律经验） | `lead` | `null` | 律保 | `null` | `unpriced` | `null` | `null` |
| `opp-toc-lead` | TOC — 高尔夫与会议双域调度及 Protocol X 方案（售前 Lead） | `lead` | `null` | TOC（潜在客户主体待确认） | `null` | `unpriced` | `null` | `null` |

---

### 板块四：待验收交付物（`ListPendingAcceptances`）及 NOVA 一期结案核对

- **实时读回计数**：`ListPendingAcceptances` 返回 **`count = 0`**，`ListPendingAcceptances({ projectId: "proj-nova-phase1" })` 返回 **`count = 0`**。
- **NOVA 一期（`proj-nova-phase1`）五维状态读回**：
  - `commercialStage = closed` | `deliveryStage = delivered` | `deploymentStage = not_applicable` | `acceptanceStage = accepted` | `billingStage = paid`
- **NOVA 两项承诺规范链接与证据独立性核对**：

| 承诺 ID | 承诺名称 | 承诺对象（`recipientOrg`） | 最终状态与流转日志 | 当前交付版本 | 内部验证来源 | 验收结论来源 | 规范验收人（`ReviewReviewerPerson`） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `nova-p1-fwa-benchmark-repo` | 提供 FWA 手动演练基准仓库 | `org-acc_recvk7RE13eb36` | `fulfilled` (`open → in_review → fulfilled`) | `nova-p1-fwa-benchmark-repo:2026-06-23-share` | `Forge/clients/nova/deliverables/evidence-index.md#E-03` | `feishu-chat:nova-project-group#pos=460,468; ...` | **`person-nova-client-engineer`**（`NOVA 客户工程师（演练回传侧）`） |
| `nova-p1-final-closeout-pack` | 整理并提供 NOVA 一期最终结案包 | `org-acc_recvk7RE13eb36` | `fulfilled` (`open → in_review → fulfilled`) | `nova-p1-final-closeout-pack:2026-08-18-closeout-zip` | `Forge/clients/nova/notes/actions/2026-08-18-phase1-final-closeout-email.md` | `operator-confirmation:2026-11-28:nova-phase1-closeout` | **`person-sonic`**（`Sonic`） |

> **诚实边界说明**：历史飞书发件会话原消息归档仍未自动查回客户侧书面回执，本次 `nova-p1-final-closeout-pack` 达 `fulfilled` 及 `proj-nova-phase1.acceptanceStage = accepted` 系依据 **2026-11-28 经营操作者（Sonic）明确确认记录** 写入，未编造任何客户书面原消息；且内部验证来源与操作者验收确认来源严格分离。

---

### 板块五：自有产品与公司资产台账（`ListOwnedProductsAndAssets`）

#### 5.1 自有产品列表（`ownedProducts` — 共 1 项）

| 项目 ID | 名称 | 派生业务所有者（`businessOwnerOrgRef`） | 派生委托/执行方（`commissionerOrgRef`/`executorOrgRef`） | 派生主负责人（`primaryOwnerPersonRef`） | 交付 / 部署阶段 |
| --- | --- | --- | --- | --- | --- |
| `proj-eigos` | EIGOS 生活服务 Ontology 应用 | ManDoNothing (`org-mandonothing`) | ManDoNothing (`org-mandonothing`) / ManDoNothing (`org-mandonothing`) | Sonic (`person-sonic`) | `in_progress` / `pilot` |

#### 5.2 公司资产台账（`assets` — 共 5 项，全部规范链接 `org-mandonothing` 与 `person-sonic`）

| 资产 ID | 资产名称 | 类别 | 版本 | 派生所有者（`ownerOrgRef`） | 派生维护人（`maintainerPersonRef`） | 复用范围 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `asset-forge-operating-system` | Forge 客户业务文件系统、法律与交付模板包 | `methodology` | `2026.11.28-a770ab2` | ManDoNothing (`org-mandonothing`) | Sonic (`person-sonic`) | `client_reusable` | `active` |
| `asset-mdn-foundry` | MDN Man Do Nothing Foundry（Engine & TypeScript SDK） | `engine` | `0.3.0` | ManDoNothing (`org-mandonothing`，专有书面许可待补见 OQ-03) | Sonic (`person-sonic`) | `company_internal` | `active` |
| `asset-mdn-website` | ManDoNothing 官网（原 Forge Landing page 实际网站身份） | `website` | `0.1.0-da654d2` | ManDoNothing (`org-mandonothing`) | Sonic (`person-sonic`) | `company_internal` | `active` |
| `asset-operation-forge-crm` | Operation Forge CRM 引擎与行业本体包 | `ontology_pack` | `1.0.0` | ManDoNothing (`org-mandonothing`) | Sonic (`person-sonic`) | `company_internal` | `active` |
| `asset-toc-foundry-solution` | TOC Foundry Solution 售前技术原型与领域方案参考包 | `ontology_pack` | `1.0.0` | ManDoNothing (`org-mandonothing`) | Sonic (`person-sonic`) | `company_internal` | `beta` |

#### 5.3 联邦摘要与商业节点聚合指标

- **`activeProjectSummariesCount`**：完整视图 **`2`**（标准视图 **`1`**，自动排除关联 `client_confidential` 项目的 `ps-nova-p1-2026-11-28`）
  1. `ps-eigos-2026-11-28` → `proj-eigos`（`summaryKind = "release"`，携带结构化 `evidence` 建立 `ProjectSummaryEvidence`）
  2. `ps-nova-p1-2026-11-28` → `proj-nova-phase1`（`summaryKind = "status_snapshot"`，携带结构化 `evidence` 建立 `ProjectSummaryEvidence`）
- **`pendingCommercialMilestonesCount`**：**0**。

---

## 4. 断言通过清单（18/18 PASS）

1. `gateway-health-and-digest`：`/health` 返回的 `ontologyRelease` 与 `definitionDigest`（`16b3661a...`）与已发布的 `MDNCompany 0.3.0` 一致。
2. `zero-removed-text-properties-in-model-and-store`：全部 15 个业务 ObjectType 定义及入库存储对象中 0 个已删除文本属性残留。
3. `edit-policy-user-wins-and-prefix-guards`：`Organization`/`Person` 均配置 `edit_policy: 'user_wins'`，`CanRegisterOrganization`/`CanRegisterPerson` 拒绝 CRM 保留前缀（`409`）。
4. `crm-orgs-ingested-via-submit-index-and-nova-user-wins-survived-reingest`：45 家 CRM 组织通过 `submit_index` (`CrmOrganizationSource`) 入库并经进程内 `Indexing.runOne()` 落地；NOVA 通过 `UpdateOrganizationProfile` 写入 `legalName` & `confirmed` 后经 offset 2 重新入库，人工字段完好保留而 CRM `sourceVersion` 同步更新。
5. `manual-orgs-and-canonical-persons-with-link-crm-relationships`：2 家人工组织与 2 位规范人员（`person-sonic`、`person-nova-client-engineer`）写入并经 `LinkCrmRelationships` 对账 M:N 组织链接。
6. `readonly-write-denied-403`：只读 `reader` 令牌写入 `POST /ontology/actions` 被拒绝（`403`）。
7. `all-opportunities-replayed-iso-currency-and-stage-log`：35 个商机全量写入，必填 `ownerPerson(person-sonic)` 与 `OpportunityStageLog`。
8. `all-projects-replayed-with-canonical-org-and-person-links`：2 个真实项目全量写入并绑定规范 `businessOwnerOrg`、`primaryOwnerPerson`、`commissionerOrg`、`executorOrg`。
9. `commitments-deliverables-acceptances-canonical-reviewer-and-evidence-separation`：2 项承诺绑定 `recipientOrg`、`ownerPerson`、`CommitmentCurrentDelivery`、`CriterionCommitment`；验收 1 绑定 `person-nova-client-engineer`，验收 2 绑定 `person-sonic`，证据严格分离。
10. `all-assets-replayed-with-owner-org-and-maintainer-person-links`：5 项资产全部绑定 `org-mandonothing` 与 `person-sonic`。
11. `project-summaries-structured-evidence-idempotent-200-and-tamper-409`：2 条摘要均带结构化 `evidence` 并建立 `ProjectSummaryEvidence`；同内容幂等返回 `200`，篡改返回 `409`。
12. `pending-open-questions-to-decisions-with-decider-link`：8 条未决 `openQuestions` 写入为 `pending` 决定并绑定 `deciderPerson(person-sonic)`。
13. `full-idempotent-replay-zero-duplicates`：全部 65 个写 Action 以原 `requestId` 重放均返回 `200` 且引用一致，0 重复对象。
14. `polymorphic-interface-queries-provenance-accountable-blockable-verified`：`ProvenanceTracked = 111`、`Accountable = 52`（覆盖声明的全部 7 类）、`Blockable = 4`。
15. `standard-vs-restricted-executive-overview-split-verified`：`GetExecutiveOverview`（`standard`，7 决定 / 1 摘要）与 `GetExecutiveOverviewIncludingRestricted`（`restricted_included`，8 决定 / 2 摘要，与 5 个独立函数一致）均验证通过。
16. `nova-closeout-state-verified`：`proj-nova-phase1` 为 `accepted`、`nova-p1-final-closeout-pack` 为 `fulfilled`、`ListPendingAcceptances({ projectId: "proj-nova-phase1" })` 为 `0`。
17. `toc-classification-verified`：`opp-toc-lead` 出现在 `lead` 商机列表且不在正式 `Project` 列表中。
18. `eigos-owned-product-and-assets-verified`：`proj-eigos` 与全部 5 项资产读回完整且派生归属名称准确。

---

## 5. 复现命令

```bash
# 全量回放初始经营台账至 MDNCompany 0.3.0（自动启停临时回环 PG17 + 进程内 Indexing）
node mdn-foundry/replay-initial-ledger.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine

# 全链路 CRM Datasource submit_index + user_wins + LinkCrmRelationships + 非法跃迁拦截回归验证
node mdn-foundry/sync/verify-crm-sync.mjs
```
