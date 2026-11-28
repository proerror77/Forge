# MDNCompany 0.2.0 经营首页真实回放读回报告（Executive View Readback）

> 本文档记录基于 **Foundry `v0.3.0`** 真实引擎、临时隔离 **PostgreSQL 17** 与真实 **Gateway HTTP 路由**，将 `initial-ledger-seed.json`（含 2026-11-28 经营操作者确认后的 NOVA 一期结案与 TOC 重分类为 `lead` 商机）完整回放写入 `MDNCompany 0.2.0` 后，通过全部 **6 个经营首页只读查询函数**读回的真实经营视图与断言验证结果。

---

## 1. 回放执行元信息与真实回执

| 项目 | 实跑结果 |
| --- | --- |
| 目标本体与版本 | `MDNCompany` `0.2.0` |
| Foundry 引擎目录 | `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine`（`v0.3.0`） |
| 本体定义摘要（`definitionDigest`） | `7d81fc6a6cb547f0ec6afcac080a148af8a189af1c7669ec84f8b5836b589c12` |
| 本次发布标识（`release`） | `aac1b565e638b0f697c884ea6720f39596a83710284ef0083cbcf215212d54f9` |
| 回放种子来源 | `swarm/ledger-update` @ `143e77224f1a4e76a073c9ec2a65b031653396f2`（`mdn-foundry/data/initial-ledger-seed.json`） |
| 种子生成时间 / 查询基准时间 | `2026-11-28T11:45:00Z`（`withinDays = 14`） |
| 回放脚本 | `mdn-foundry/replay-initial-ledger.mjs` |
| 回放与查询通道 | 真实 Gateway HTTP：`POST /ontology/actions`、`POST /ontology/query`、`POST /ontology/functions`、`GET /health` |
| 只读主体写拦截验证 | `reader`（仅 `ontology:read`）调用 `POST /ontology/actions` 返回 `403` |
| 幂等重放验证 | 全部 **105** 个写动作以同 `requestId` 完整重放，100% 返回 `200` 且对象引用与首次完全一致，零重复对象 |
| 联邦摘要防重守卫 | `PublishProjectSummary` 使用新 `requestId` 重复提交同 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 返回 `409`（`CanPublishProjectSummary` 生效） |

### 1.1 全量写入对象计数核对

| 对象类型 | 实写并读回数量 | 说明 |
| --- | ---: | --- |
| `Organization` | 47 | 覆盖 CRM 35 Account + 13 Partner（归并滴滴/去哪儿/安势 3 组双身份）+ `org-mandonothing` + `org-toc-lead` |
| `Opportunity` | 35 | `qualified`: 1，`lead`: 8（含 `opp-toc-lead`），`won`: 1（NOVA Phase 1），`lost`: 25 |
| `Project` | 2 | `proj-nova-phase1`（`client_delivery`）、`proj-eigos`（`owned_product`）；TOC 已移出正式项目 |
| `Commitment` | 2 | 均归属 `proj-nova-phase1`，状态均为 `fulfilled` |
| `DeliverableVersion` | 2 | 对应 NOVA 两项承诺的真实提交版本 |
| `AcceptanceReview` | 2 | 均通过 `CanRecordAcceptance` Guard（内部验证与验收决定来源严格独立） |
| `Asset` | 5 | 官网、Foundry 引擎、CRM 本体包、Forge 操作系统模板包、TOC 售前原型参考包 |
| `ProjectSummary` | 2 | `ps-eigos-2026-11-28`、`ps-nova-p1-2026-11-28`（均 `active`，无悬空 TOC 摘要） |
| `Decision`（`pending`） | 8 | 对应未闭环 `OQ-03`–`OQ-10`；已闭环 `OQ-01`、`OQ-02` 未进入待决列表 |

---

## 2. 经营首页五大板块真实读回

以下五个板块数据全部来自只读主体 `reader` 调用 `GetExecutiveOverview` 及对应 5 个独立只读查询函数的实时返回结果，且已断言 `GetExecutiveOverview` 与 5 个独立函数返回深度一致。

### 板块一：今日待决定事项（`ListPendingDecisions`）

- **实时读回计数**：**8 项**（`pending`），与种子中未闭环的 `openQuestions`（`OQ-03`–`OQ-10`）100% 一致。
- **已闭环剔除核对**：`OQ-01`（TOC 确认当前为 `lead` 商机）与 `OQ-02`（NOVA 一期操作者确认结案，保留历史发件回执备查备注）在种子中已标为 `resolved`，未出现在 `ListPendingDecisions` 中。

| 决定 ID | 名称与优先级 | 决策人 | 关联项目 | 影响范围 | 待决问题摘要 |
| --- | --- | --- | --- | --- | --- |
| `dec-oq-03` | `[OQ-03/P0] ip_licensing` | Sonic (MDN Operator) | `proj-eigos` | `asset-mdn-foundry, proj-eigos, asset-toc-foundry-solution` | MDN Foundry v0.3.0 为 proerror77 专有授权，未经事先书面同意禁止商业运营与客户交付。 |
| `dec-oq-04` | `[OQ-04/P1] legal_and_billing` | Sonic (MDN Operator) | `proj-nova-phase1` | `proj-nova-phase1, org-mandonothing` | NOVA 首笔 USD 5,000 发票与全额收款水单本地未编目归档；服务方签约法律主体与收款主体 Abundant Wins Limited 的对应关系未写入索引。 |
| `dec-oq-05` | `[OQ-05/P1] cross_source_drift` | Sonic (MDN Operator) | `null` | `org-acc_recvk8Hl7gVcan, org-acc_recvk8LZVdqrzQ, asset-forge-operating-system` | Forge 文档（DOCUMENT-INVENTORY.md、盈舟 README）滞后于 CRM 关闭事实，且漏列 lucy 与 pay-it-forward 工作区。 |
| `dec-oq-06` | `[OQ-06/P1] crm_data_hygiene` | Sonic (MDN Operator) | `null` | `org-acc_reczz28aaOaKk7pq, org-acc_reczz28dLjVVX9ft, org-acc_recvsTjDsJu0fh, opp-opp_reczz28SPLyp1uT7` | CRM 存在 3 组 Account/Partner 双身份重复记录（滴滴/去哪儿/安势）、local-* 前缀混用以及 Lucy 商机残留测试锚点（mail:proposal-test、wechat:L2-approval-test）。 |
| `dec-oq-07` | `[OQ-07/P1] product_governance` | Sonic (MDN Operator) | `proj-eigos` | `proj-eigos, ps-eigos-2026-11-28` | EIGOS 商业化运营主体、定价模式、生产用户验收及自动发布 ProjectSummary 的授权身份待确认。 |
| `dec-oq-08` | `[OQ-08/P2] brand_and_deployment` | Sonic (MDN Operator) | `null` | `asset-mdn-website, org-par_local-d6740ac3e6db2b4e650b` | 官网分支 da654d2 线上部署状态、MandoForge 与 Operation Front 品牌口径统一，以及 OpenAI Select Partner 授权证明归档均待确认。 |
| `dec-oq-09` | `[OQ-09/P2] repo_hygiene` | Sonic (MDN Operator) | `null` | `asset-operation-forge-crm, asset-toc-foundry-solution, opp-toc-lead` | operation-forge-ontology 目录未纳入 Git 版本控制；TOC 售前原型仓 11 个已合入 worktree 清理与 Foundry v0.3.0 升级排期待确认。 |
| `dec-oq-10` | `[OQ-10/P2] prospect_legal_entity` | Sonic (MDN Operator) | `null` | `org-acc_reczz28SPLoX9vsF, org-acc_local-310847655db74e5526c8, org-acc_reczz28X6wQAHYJJ, org-acc_reczz28X70vYikOd, org-acc_reczz28YzY5G7FWE, org-toc-lead` | 6 个活跃商机（含 TOC lead）的目标方工商法定全称或签约主体均未确认。 |

---

### 板块二：临近 / 受阻承诺（`ListAttentionCommitments`）

- **实时读回计数**：`count = 0`（`blockedCount = 0`，`dueSoonCount = 0`，`items = []`）。
- **核对说明**：
  - 当前入库的两项真实承诺（`nova-p1-fwa-benchmark-repo` 与 `nova-p1-final-closeout-pack`）均已进入终态 `fulfilled`，因此无未兑现承诺、无活跃阻塞依赖（`Dependency`），亦无 14 天内到期风险项。

---

### 板块三：推进中商机（`ListActiveOpportunities`，含 TOC `lead`）

- **实时读回计数**：**9 项活跃商机**（`qualified` 1 项 + `lead` 8 项），预计金额合计 **USD 800,000**（仅南非车机 TPS 平台有明确报价金额 USD 800,000；其余 8 项为 0 或未定价）。
- **全量商机管线口径**：共写入 **35 项**商机（推进中 9 项 + 历史赢单 1 项 `NOVA Phase 1` USD 45,000 + 历史关闭 Lost 25 项）。
- **TOC 分类核对**：`tocClassificationCheck = { inProjects: false, inLeadOpportunities: true, tocOpportunityId: "opp-toc-lead", tocProjectId: null }`；TOC 出现在 `ListActiveOpportunities({ stage: "lead" })` 中，未出现在正式客户交付项目或正式 `ProjectSummary` 中。

| 商机 ID | 商机名称 | 阶段 | 关联组织 | 预计金额 (USD) | 报价状态 | 下一步截止 | 下一步动作摘要 |
| --- | --- | --- | --- | ---: | --- | --- | --- |
| `opp-opp_reczz28SPLyp1uT7` | 南非车机 TPS 平台 — 车辆监控 + 车主 APP + T-BOX 协议 | `qualified` | 南非车机 TPS 平台（主体待确认） | 800,000 | `quoted` | `2026-11-27T10:00:00+08:00` | 跟进 Lucy 12 月圣诞节前访华窗口：确认到访日期、试车车辆与 App 验证范围；同场推进小费/支付反向合作议题（报价暂不发，按分包口径） |
| `opp-opp_reczz28X3sCd9cj6` | 王琦 Kevin（VC）- 融资与战略合作推进 | `lead` | 王琦 Kevin（VC / Angel Investor） | 0 | `null` | `2026-11-27T18:00:00+08:00` | 先做海外开放服务（Kevin 11-24 建议）：国内携程/美团 To C API 已收紧，分销接入暂缓；等我方自建推出后再定海外垂直并出 1 页接入要点发 Kevin、请其引荐 |
| `opp-opp_local-3acd9cc8b4166a490690` | 美设国际物流｜货代报价与比价自动化 | `lead` | 美设国际物流 | `null` | `null` | `2026-12-03T00:00:00` | 我方先出「询价→试算→自动报价→自动调度」最小 Demo 范围说明并演示；同时向 Franziska 索取内部痛点清单与沟通结果，并明确接口开放或规则校验人 |
| `opp-opp_reczz28aaOj8cRDu` | 滴滴出行 - 分销/生态接入（戒。牵线） | `lead` | 滴滴出行 | `null` | `unpriced` | `2026-12-10T00:00:00` | 转观察（11-26 到期零回应）：12-10 前后复盘，仍无回应即按 Lost 收口 |
| `opp-opp_reczz28dLjdWGGJT` | 去哪儿 — 机票/酒店供应链 API 接入（EIGOS） | `lead` | 去哪儿网（Qunar） | `null` | `unpriced` | `2026-12-01T10:00:00+08:00` | 等脱敏邮箱回复企业资质、接口文档、测试环境与 AI 代办预订准入，并寻机票/酒店供应链对口人 |
| `opp-opp_reczz28X6wdrpMSj` | Walter（港理工·金融）— 金融 FDE 合作 | `lead` | Walter（港理工·金融 FDE） | `null` | `unpriced` | `2026-12-10T00:00:00` | 长周期观察（11-26 计划窗口到期零回应）：不主动催，12-10 前后复盘一次 |
| `opp-opp_reczz28X70z0ZhHE` | Manner（咖啡）合作 — 戒。牵线 | `lead` | Manner（咖啡）— 主体待确认 | `null` | `null` | `2026-12-08T10:00:00+08:00` | 下下周再追（12-08 起）：向牵线人要 Manner 侧对接人与 API 决策人 |
| `opp-opp_reczz28YzYCNq06g` | 律保 - BOSS 面试机会（AI首席算法工程师·法律经验） | `lead` | 律保 | `null` | `unpriced` | `null` | 降温：11-26 已主动跟进未回复，暂停主动推进；等客户主动再启 |
| `opp-toc-lead` | TOC — 高尔夫与会议双域调度及 Protocol X 方案（售前 Lead） | `lead` | TOC（潜在客户主体待确认） | `null` | `unpriced` | `null` | 2026-11-28 经营操作者确认当前仅为 lead：待明确潜在客户签约主体、试点范围、报价及商业模式；本地 `toc-foundry-solution` 仅作售前技术原型与方案参考资产保留 |

---

### 板块四：待验收交付物（`ListPendingAcceptances`）及 NOVA 一期结案核对

- **实时读回计数**：`ListPendingAcceptances` 返回 **`count = 0`**，`ListPendingAcceptances({ projectId: "proj-nova-phase1" })` 返回 **`count = 0`**。
- **NOVA 一期（`proj-nova-phase1`）五维状态读回**：
  - `commercialStage = closed` | `deliveryStage = delivered` | `deploymentStage = not_applicable` | `acceptanceStage = accepted` | `billingStage = paid`
- **NOVA 两项承诺回放与证据独立性核对**（均完整走通 `RecordCommitment → SubmitDeliverable → RecordAcceptance` 并通过 `CanRecordAcceptance` Guard）：

| 承诺 ID | 承诺名称 | 最终状态与流转日志 | 交付版本 | 内部验证来源（`internal_verification`） | 验收结论来源（`acceptance_decision`） | 验收人与确认依据 |
| --- | --- | --- | --- | --- | --- | --- |
| `nova-p1-fwa-benchmark-repo` | 提供 FWA 手动演练基准仓库 | `fulfilled` (`open → in_review → fulfilled`) | `2026-06-23-share` | `Forge/clients/nova/deliverables/evidence-index.md#E-03` | `feishu-chat:nova-project-group#pos=460,468; Forge/clients/nova/deliverables/evidence-index.md#E-03..E-07; forge-validation/2026-11-28-mdn-foundry-nova/REPORT.md` | 客户工程师（演练回传侧独立证据）；Exhibit A A.3(2) & A.7 合同完成条件 |
| `nova-p1-final-closeout-pack` | 整理并提供 NOVA 一期最终结案包 | `fulfilled` (`open → in_review → fulfilled`) | `2026-08-18-closeout-zip` | `Forge/clients/nova/notes/actions/2026-08-18-phase1-final-closeout-email.md` | `operator-confirmation:2026-11-28:nova-phase1-closeout` | `Sonic (MDN Operator)`；`2026-11-28 经营操作者确认 NOVA 一期已结案；合同 Exhibit A 采用合理提供条件` |

> **诚实边界说明**：历史飞书发件会话原消息归档仍未自动查回客户侧书面回执，本次 `nova-p1-final-closeout-pack` 达 `fulfilled` 及 `proj-nova-phase1.acceptanceStage = accepted` 系依据 **2026-11-28 经营操作者（Sonic）明确确认记录** 写入，未编造任何客户书面原消息；且内部验证来源与操作者验收确认来源在本体中保持严格分离。

---

### 板块五：自有产品与公司资产台账（`ListOwnedProductsAndAssets`）

#### 5.1 自有产品列表（`ownedProducts` — 共 1 项）

| 项目 ID | 名称 | 目标 | 业务所有者 | 主负责人 | 交付阶段 | 部署阶段 |
| --- | --- | --- | --- | --- | --- | --- |
| `proj-eigos` | EIGOS 生活服务 Ontology 应用 | 基于 MDN Man Do Nothing Foundry（v0.3.0）构建个人与生活服务 Ontology 应用，覆盖出行、餐饮、活动、酒店、商品、本地配送与 PA 日历排程 | ManDoNothing（具体商业运营法律主体待确认） | Sonic | `in_progress` | `pilot` |

#### 5.2 公司资产台账（`assets` — 共 5 项）

| 资产 ID | 资产名称 | 类别（`assetKind`） | 版本 | 所有者 | 维护人 | 复用范围 | 状态 | 规范引用（`canonicalRef`） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `asset-forge-operating-system` | Forge 客户业务文件系统、法律与交付模板包 | `methodology` | `2026.11.28-a770ab2` | ManDoNothing | Sonic | `client_reusable` | `active` | `Forge/OPERATING-SYSTEM.md` |
| `asset-mdn-foundry` | MDN Man Do Nothing Foundry（Engine & TypeScript SDK） | `engine` | `0.3.0` | proerror77 / ManDoNothing（书面公司许可待确认） | Sonic | `company_internal` | `active` | `github:proerror77/MDN-Man-Do-Nothing-Foundry@v0.3.0` |
| `asset-mdn-website` | ManDoNothing 官网（原 Forge Landing page 实际网站身份） | `website` | `0.1.0-da654d2` | ManDoNothing | Sonic | `company_internal` | `active` | `https://www.mandonothing.com/` |
| `asset-operation-forge-crm` | Operation Forge CRM 引擎与行业本体包 | `ontology_pack` | `1.0.0` | ManDoNothing | Sonic | `company_internal` | `active` | `feishu-base:XVInbfyvlaQpVRsp1A4cKI3vnXb#packs/operation-forge@1.0.0` |
| `asset-toc-foundry-solution` | TOC Foundry Solution 售前技术原型与领域方案参考包 | `ontology_pack` | `1.0.0` | ManDoNothing（售前原型维护方） | Sonic | `company_internal` | `beta` | `/Users/proerror/Documents/toc/toc-foundry-solution/manifest.json#fdf68bebe5a9` |

#### 5.3 联邦摘要与商业节点聚合指标（`GetExecutiveOverview`）

- **`activeProjectSummariesCount`**：**2**
  1. `ps-eigos-2026-11-28` → `proj-eigos`（`dedupeKey`: `eigos-primary::Eigos::eigos:release:v0.2.0::2026-11-28-audit-v1`）
  2. `ps-nova-p1-2026-11-28` → `proj-nova-phase1`（`dedupeKey`: `forge-validation-replay::MDNCompany::del_recvlIDdQQPRak::2026-11-28-audit-v2`）
  - 原 `ps-toc-2026-11-28` 已移入种子 `deferredProjectSummaries`，待 TOC 正式立项后再挂接，确保 0 悬空引用。
- **`pendingCommercialMilestonesCount`**：**0**（NOVA Phase 1 尾款已结清，当前无未结算商业节点）。

---

## 3. 断言通过清单（14/14 PASS）

1. `gateway-health-and-digest`：`/health` 返回的 `ontologyRelease` 与 `definitionDigest` 与已发布的 `MDNCompany 0.2.0` 一致。
2. `readonly-write-denied-403`：只读 `reader` 令牌写入 `POST /ontology/actions` 被 Gateway 拒绝（`403`）。
3. `all-organizations-replayed`：47 家组织全量写入并读回核对一致。
4. `all-opportunities-replayed`：35 个商机全量写入，各阶段分布（`1 qualified / 8 lead / 1 won / 25 lost`）核对一致。
5. `all-projects-replayed`：2 个真实项目（`proj-nova-phase1`、`proj-eigos`）全量写入并关联组织/源商机。
6. `commitments-deliverables-acceptances-and-evidence-separation`：2 项承诺、2 个交付版本、2 条验收结论全部通过 Guard，内部验证证据与验收决定来源严格区分且状态迁移日志完整。
7. `all-assets-replayed`：5 项公司资产全量写入并读回核对一致。
8. `project-summaries-and-dedupe-guard-409`：2 条有效联邦摘要全量写入，双冒号 `dedupeKey` 一致且同源同版本新 `requestId` 重发被 `CanPublishProjectSummary` 拒绝（`409`）。
9. `pending-open-questions-to-decisions`：8 条未决 `openQuestions`（`OQ-03`–`OQ-10`）写入为 `pending` 决定，已闭环 `OQ-01`、`OQ-02` 未混入。
10. `full-idempotent-replay-zero-duplicates`：全部 105 个写动作使用原 `requestId` 完整重放均返回 `200` 且返回体与首次深度一致，全表复查 0 重复记录。
11. `executive-overview-matches-5-query-functions`：`GetExecutiveOverview` 与 5 个独立只读查询函数返回结果深度一致。
12. `nova-closeout-state-verified`：`proj-nova-phase1` 为 `accepted`、`nova-p1-final-closeout-pack` 为 `fulfilled`、`ListPendingAcceptances({ projectId: "proj-nova-phase1" })` 为 `0`。
13. `toc-classification-verified`：`opp-toc-lead` 出现在 `lead` 商机列表且不在正式 `Project` 列表中。
14. `eigos-owned-product-and-assets-verified`：`proj-eigos` 出现在自有产品列表，全部 5 项资产读回完整。

---

## 4. 复现命令

```bash
# 合入 swarm/ledger-update 与 swarm/replay-builder 后，直接针对仓库内最新种子一键复跑：
node mdn-foundry/replay-initial-ledger.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine

# 或通过 --seed 指定任意脱敏种子文件：
node mdn-foundry/replay-initial-ledger.mjs /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine \
  --seed /path/to/initial-ledger-seed.json
```
