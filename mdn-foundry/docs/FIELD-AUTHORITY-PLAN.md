# MDNCompany 字段权威（第二批）实施计划

> 给执行者：逐个任务执行，可用 superpowers:subagent-driven-development 或 superpowers:executing-plans。步骤用复选框（`- [ ]`）跟踪。

**目标：** 让 MDNCompany 9 类对象的每个字段只有一个负责方，并让编辑操作、同步与采集脚本、关系链接和引擎策略都按同一份规则执行。

**架构：** 规则写在 `implementation.mjs` 新增的“字段权威规则”区段（安装包只带这一个文件，见设计第 10 节）。一项测试把规则和本体定义、数据源投影逐项对照。所有编辑函数在注册时统一套一层守卫，按规则拒绝 MDN 对来源字段的修改；商机按“CRM 同步身份 + 同步操作”识别同步写入。引擎策略由同一份规则推导，只能通过新的上线脚本切换。本 PR 不动本机线上安装。

**技术栈：** Node 22 ESM、`node:test`、本机已安装的 MDN Foundry 引擎（早于 MDN-Foundry PR #99）、PostgreSQL 17（只用合成数据）。

**设计：** `mdn-foundry/docs/FIELD-AUTHORITY-DESIGN.md`（已批准；第 10 节记录计划阶段的补充）

## 全局约束

- 只在分支 `claude/mdn-field-authority`、工作区 `~/Documents/forge-worktrees/mdn-field-authority` 上改动。不碰 Forge 主工作区和其他工作区。
- 不改本机线上安装：不运行 `apply-field-authority.mjs --apply`、`setup-local-resident.mjs`、激活脚本或任何带 `--apply` 的同步，也不写 `~/.mdn-company/`。`~/.mdn-company/env` 只读，输出时只打印键名。
- 引擎用 `resolveDefaultFoundryEngineDir()` 解析到的本机安装版，下文记为 `$ENG`。不改 Foundry 引擎。
- 每次调用 `setConflictPolicy` 都要传完整的 `{ propertyPolicies, sourcePriorities }`：旧引擎在省略时会清空已存的映射。
- `implementation.mjs` 只能引入 `node:` 内置模块，因为安装包只带这一个文件。
- 拒绝信息使用以下固定格式：
  - 来源字段：`${type}.${field} 由${label}负责，MDN 内部不能修改。${changeVia}`
  - CRM 同步写 MDN 字段：`${type}.${field} 由 MDN 负责，CRM 同步不能修改。`
  - 创建来源对象：`${type} ${id} 属于${label}，MDN 内部不能创建。`
- CRM 同步写入的判定：`context.principal.clientId === 'crm-sync-ingest'`，并且当前操作属于 `RecordOpportunity`、`UpdateOpportunityDetails`、`AdvanceOpportunityStage`、`LinkCrmRelationships` 之一。
- 本体版本从 0.8.1 升到 0.8.2（任务 10）。发布证明包 `docs/V0.8.2-*.json` 在上线时生成，不在本 PR。
- 每个任务至少一次提交，提交信息用 `feat(mdn-foundry): …`、`fix(mdn-foundry): …` 或 `docs(mdn-foundry): …`。
- 合成库：`docker run -d --rm --name claude-field-authority-pg -e POSTGRES_PASSWORD=synthetic-only -p 127.0.0.1::5432 postgres:17`；端口用 `docker port` 查，用完执行 `docker stop`。
- 节点测试的完整命令（下文记为“全部节点测试”）：
  `node --test mdn-foundry/test/*.test.mjs mdn-foundry/*.test.mjs mdn-foundry/sync/*.test.mjs mdn-foundry/deploy/*.test.mjs mdn-foundry/ml/*.test.mjs scripts/workshop-solutions.test.mjs mdn-mcp/gateway.test.mjs`

## 审查重点

以下情况没有单独的任务专门处理，最可能在使用中出问题，已分别补进任务 7 的测试：

1. 自动化以 CRM 同步身份运行非同步操作，例如 `ApplyCrmSalesSignal` 写 `nextAction`：应按 MDN 写入处理并放行。
2. 表单带回的时间是同一时刻的另一种写法，例如 `+08:00` 与 `Z`：视为未改，放行。
3. 字符串数组只是顺序不同，例如重新排序的 `aliases`：视为未改，放行。
4. `undefined` 与 `null`：`undefined` 忽略；对有值的来源字段写 `null` 视为修改，拒绝。
5. 在 Scenario 评估中调用编辑操作：守卫同样生效，评估时钟照常工作。

---

### Task 0: 基线

- [ ] 在工作区运行“全部节点测试”，记下已有失败。这些失败写进 PR 说明，本批不修。
- [ ] 起合成库，运行以下验证并记下结果：
  - `MDN_TEST_DATABASE_URL=… node mdn-foundry/verify-installation.mjs "$ENG"`
  - `MDN_TEST_DATABASE_URL=… node mdn-foundry/verify-seo-geo-v081.mjs "$ENG"`
  - `node mdn-foundry/sync/verify-crm-sync.mjs "$ENG"`
  - `node mdn-foundry/sync/verify-schedule-sync.mjs "$ENG"`（使用桩 `lark-cli`，不会写真实日历）
  - `node mdn-foundry/pa/verify-pa-mcp.mjs "$ENG"`
- [ ] 打包检查：`node mdn-foundry/package-installation.mjs "$ENG" "$PKG"`，然后执行 `EIGOS_SOLUTION_MANIFEST="$PKG/installation.json" node "$ENG/apps/engine.js" check`。

### Task 1: 规则与静态检查

**文件**
- 改：`mdn-foundry/implementation.mjs`，在 `withScenarioEvaluation` 之前新增“字段权威规则”区段；`makeCrmSourceProjection` 和 `makeSeoGeoSourceProjection` 的返回值增加 `fields`。
- 建：`mdn-foundry/test/field-authority.test.mjs`

**接口（供后续任务使用，全部从 `implementation.mjs` 导出）**
- `CRM_SYNC_CLIENT_ID = 'crm-sync-ingest'`
- `CRM_SYNC_ACTIONS`：`Set`，内容为全局约束列出的 4 个操作。
- `CRM_OPPORTUNITY_SYNC = 'CrmOpportunitySync'`：商机 CRM 同步在规则中的写入方名。
- `FIELD_AUTHORITY_WRITERS: Record<writer, { label, changeVia }>`：10 个数据源加 `CrmOpportunitySync`，文字见下表。
- `FIELD_AUTHORITY: Record<type, TypeRule>`，其中：
  - `TypeRule = { represents, identity, sourceObject, fields, idLinks?, idSuggestions? }`
  - `sourceObject` 取 `{ always: true }`、`{ idPrefixes: string[] }` 或 `{ sourceSystem: string }` 之一。
  - `fields: Record<field, Owner>`
  - `idLinks: Record<idField, { link, end, target }>`
  - `Owner` 取 `{ kind: 'source', writer }`、`{ kind: 'sources', writers }`、`{ kind: 'initial', writer }` 或 `{ kind: 'mdn' }` 之一。
- `fieldOwner(type, field) -> Owner | undefined`
- `isSourceObject(type, id, properties) -> boolean`
- `deriveEditPolicies() -> Array<{ type, policy: 'latest_value', propertyPolicies, sourcePriorities }>`：覆盖 8 个有数据源的类型，不含 Opportunity。`initial` 字段设为 `'user_wins'`，`sources` 字段设来源优先级。
- 每个数据源投影对象带 `fields: string[]`，即它实际写入的字段。

**规则内容：** 先用一段临时脚本按下面的规则生成字段表，再把结果原样写进文件。运行时不推导，`id` 不列入。

- **机械规则**
  - 只有一个数据源映射的字段，归 `source(该数据源)`。
  - 被多个数据源映射的字段，归 `sources`，顺序按下面的例外表。
  - 没有数据源映射的字段，归 `mdn`。
- **来源对象的判定**
  - Organization：`idPrefixes ['org-acc_','org-par_']`
  - Person：`idPrefixes ['person-con_']`
  - Asset：`sourceSystem 'forge_sales_repo'`
  - Evidence：`idPrefixes ['ev-min-','ev-cal-','ev-funnel-']`
  - Opportunity：`sourceSystem 'operation_forge_crm'`
  - CommunicationIntake、ScheduleEvent、WebPage、FeishuTaskCompletionSignal：`always`
- **例外**
  - Asset：`confirmationState` 为 `initial(SalesAssetSource)`。
  - CommunicationIntake：`triageState`、`proposedNextAction`、`relationshipClass`、`sellerSide`、`actionableSales` 为 `initial(CommIntakeSource)`；`idSuggestions` 为 `ownerPersonId`、`matchedOrganizationId`、`matchedOpportunityId`。
  - Evidence：`meetingFollowThroughStatus` 为 `initial(MeetingMinutesSource)`；两个 Evidence 数据源共同映射的字段归 `sources([MeetingMinutesSource, GrowthFunnelAttributionSource])`；`idLinks`：
    - `matchedOrganizationId` → `{ link: 'EvidenceOrganization', end: 'organization', target: 'Organization' }`
    - `matchedOpportunityId` → `{ link: 'EvidenceOpportunity', end: 'opportunity', target: 'Opportunity' }`
  - ScheduleEvent：`status`、`calendarSyncState`、`externalCalendarEventId`、`externalCalendarProvider` 为 `initial(ScheduleEventSource)`；`idLinks`：
    - `ownerPersonId` → `ScheduleEventOwner/ownerPerson/Person`
    - `matchedOrganizationId` → `ScheduleEventOrganization/organization/Organization`
    - `matchedOpportunityId` → `ScheduleEventOpportunity/opportunity/Opportunity`
  - WebPage：
    - 两个数据源共同映射的字段归 `sources([WebPageSiteCrawlSource, WebPageGscSyncSource])`。
    - `indexStatus` 例外，归 `sources([WebPageGscSyncSource, WebPageSiteCrawlSource])`。
    - `lastCrawlAt` 归 `source(WebPageGscSyncSource)`。
  - Opportunity（没有数据源，全部显式列出）：
    - `source(CrmOpportunitySync)`：`name`、`opportunityType`、`amount`、`currency`、`pricingStatus`、`winRate`、`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`
    - `initial(CrmOpportunitySync)`：`stage`、`nextAction`、`nextActionDue`、`confirmationState`
    - 其余字段归 `mdn`。
- **写入方文字**

  | writer | label | changeVia |
  |---|---|---|
  | `CrmOrganizationSource`、`CrmPersonSource`、`CrmOpportunitySync` | CRM | 请在 CRM 中修改，下一次同步后生效。 |
  | `SalesAssetSource` | 销售资料库（Forge sales/ 目录） | 请修改 sales/ 目录中的资料，下一次同步后生效。 |
  | `CommIntakeSource` | 沟通采集 | 这是采集到的原始信息，不能在 MDN 中修改。 |
  | `MeetingMinutesSource` | 会议纪要 | 请在会议纪要中修改，下一次同步后生效。 |
  | `ScheduleEventSource` | 日历 | 请在日历中修改；改期可用 RequestScheduleEventReschedule 向日历发送更新。 |
  | `WebPageSiteCrawlSource` | 站点巡检 | 请修改并部署站点，下一次巡检后生效。 |
  | `WebPageGscSyncSource` | Google Search Console | 该值来自 Google Search Console，不能在 MDN 中修改。 |
  | `GrowthFunnelAttributionSource` | 增长归因采集 | 这是采集到的归因记录，不能在 MDN 中修改。 |
  | `FeishuTaskCompletionSource` | 飞书任务 | 请在飞书任务中修改。 |

  `sources` 字段的 label 用各写入方 label 以“、”连接，`changeVia` 用第一个写入方的。

- [ ] **步骤 1：写失败测试。** `field-authority.test.mjs` 从 `ontology.mjs` 读 `ontology`，从 `implementation.mjs` 读规则和 `register().sources`：
  - `每类对象的每个属性都有负责方`：9 类对象中，除 `id` 外的每个属性都满足 `fieldOwner(type, f) !== undefined`；规则里没有本体中不存在的字段。
  - `数据源映射的字段由该数据源负责`：对每个数据源 `ds` 的 `properties` 键，负责方属于 `source`、`sources` 或 `initial`，且写入方包含 `ds.apiName`。
  - `多个数据源映射的字段必须写明优先级`：被两个及以上数据源映射的字段，`kind === 'sources'`，且 `writers` 与映射它的数据源集合相同。
  - `数据源投影与本体映射一致`：`new Set(register().sources.get(ds).fields)` 与 `ds.properties` 的键集合相同。
  - `推导出的策略与规则一致`：
    - `deriveEditPolicies()` 恰好覆盖 8 个类型，每项 `policy === 'latest_value'`。
    - 包含 `Asset.propertyPolicies.confirmationState === 'user_wins'`。
    - 包含 `WebPage.sourcePriorities.indexStatus` 等于 `['WebPageGscSyncSource','WebPageSiteCrawlSource']`。
    - 不包含 Opportunity。
    - 每个映射键都是该类型的本体属性。
  - `来源对象判定`：
    - `isSourceObject('Organization','org-acc_1',{})` 为 true，`'org-acme'` 为 false。
    - `isSourceObject('Asset','a',{sourceSystem:'forge_sales_repo'})` 为 true。
    - `isSourceObject('Opportunity','o',{sourceSystem:'operation_forge_crm'})` 为 true。
    - `isSourceObject('ScheduleEvent','x',{})` 为 true。
- [ ] **步骤 2：** `node --test mdn-foundry/test/field-authority.test.mjs`，预期失败，报导出不存在。
- [ ] **步骤 3：** 按上面的接口与规则实现：生成字段表并写入规则区段，给两个投影函数加 `fields`。
- [ ] **步骤 4：** 重跑该测试和 `ontology-parity.test.mjs`，全部通过。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): add field authority rules and static checks`。

### Task 2: 会后跟进摘要独立成字段

**文件：** 改 `ontology/crm-and-outreach.mjs`（Evidence 新增 `followThroughSummary`）和 `implementation.mjs`（`proposePostMeetingFollowThrough` 以及规则中 Evidence 的 `followThroughSummary: mdn`）；建 `mdn-foundry/test/fake-graph.mjs` 与 `mdn-foundry/test/field-authority-writers.test.mjs`。

**接口**
- `followThroughSummary` 定义为 `{ type: 'string', maxLength: 2000 }`，说明为“会后跟进提案摘要（MDN 维护）”。分类标注照 `notes` 补齐。
- `fake-graph.mjs` 导出 `makeFakeContext({ objects, principal, scenarioEvaluation }) -> { context, graph, objects }`：
  - `graph` 提供 `read`、`edit`、`create`、`createBatch`、`follow`、`link`、`unlink`、`linkBatch`、`queryAll`。
  - `read` 读不到对象时抛出 `status: 404` 的错误。
  - `context.edit(ref, write)` 直接执行 `write(graph)`。
  - 后续所有写入测试共用它。

- [ ] **步骤 1：写失败测试** `会后跟进写入 followThroughSummary，不改 notes`：
  - 固定数据：`ev-min-abc`，`notes: '原始纪要'`。
  - 调用 `ProposePostMeetingFollowThrough` 处理函数，传 `followThroughSummary: '下周发方案'`。
  - 断言：`notes === '原始纪要'`，`followThroughSummary === '下周发方案'`，`meetingFollowThroughStatus === 'proposed'`。
- [ ] **步骤 2：** 运行测试，预期失败（`notes` 被追加）。
- [ ] **步骤 3：** 实现：摘要取 `String(x).trim().slice(0, 2000)`；不再读写 `notes`。
- [ ] **步骤 4：** 测试通过，`ontology-parity.test.mjs` 通过（属性数如有断言，同步更新）。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): keep meeting follow-up summaries out of minutes notes`。

### Task 3: WebPage 两个数据源与部署回读

**文件：** 改 `ontology/seo-geo-growth.mjs`、`implementation.mjs`、`sync/extract-seo-geo-inputs.mjs`、`deploy/activate-v080-seo-geo.mjs`；测试写在 `test/field-authority-writers.test.mjs`，并调整 `seo-geo-v081.test.mjs`、`verify-seo-geo-v081.mjs`。

**接口**
- 从 `WebPageSiteCrawlSource` 的本体映射和投影中移除 `lastCrawlAt`。
- `extract-seo-geo-inputs.mjs` 改动：
  - 导出 `siteCrawlIndexStatus(res) -> 'noindex_intended' | 'unknown'`。
  - 导出巡检 CSV 的列清单常量 `SITE_CRAWL_COLUMNS`，即第 71 行所在的数组，并从中去掉 `lastCrawlAt`。
  - 巡检行不再读取线上的 `indexStatus` 和 `lastCrawlAt`。
- `confirmWebPageDeployment` 不再编辑 WebPage，只写 GrowthHypothesis 和回读 Evidence。
- 激活脚本删掉第 0 步，即通过 HTTP 调用 `edit_policy`。

- [ ] **步骤 1：写失败测试**
  - `巡检只给 unknown 或 noindex_intended`：
    - `siteCrawlIndexStatus({ noindex: true }) === 'noindex_intended'`
    - `siteCrawlIndexStatus({ noindex: false }) === 'unknown'`
    - `!SITE_CRAWL_COLUMNS.includes('lastCrawlAt')`
  - `部署回读不改 WebPage.deployedSha`：用假图运行 `ConfirmWebPageDeployment`，断言页面的 `deployedSha` 保持原值，GrowthHypothesis 的 `deployedSha` 为新值。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现以上改动。`seo-geo-v081.test.mjs` 中依赖“回读后页面 SHA 立即变化”的断言改为读 GrowthHypothesis；`verify-seo-geo-v081.mjs` 同样修改。
- [ ] **步骤 4：** 本任务测试与 `seo-geo-v081.test.mjs` 通过；在合成库上运行 `verify-seo-geo-v081.mjs` 通过。
- [ ] **步骤 5：** 提交 `fix(mdn-foundry): let crawl and GSC own their WebPage fields`。

### Task 4: 组织合并与别名

**文件**
- 改 `ontology/crm-and-outreach.mjs`：Organization 新增 `mergedAliases`。
- 改 `implementation.mjs`：`mergeOrganizations`，以及规则中 `mergedAliases: mdn`。
- 改 `sync/sync-crm-state.mjs`：组织行不再写回 MDN 的值。
- 建 `sync/organization-names.mjs`。
- 改 7 个按名称匹配组织的脚本：`run-pre-meeting-brief.mjs:79`、`sync-schedules.mjs:823/1041`、`collect-social-job-leads.mjs:456`、`extract-aux-pipeline-inputs.mjs:299`、`collect-comm-intake.mjs:2095`、`bridge-personal-business-commitments.mjs:91`、`sales-lookup.mjs:53/64`。
- 测试：`test/field-authority-writers.test.mjs` 与新建的 `sync/sync-crm-state.field-authority.test.mjs`。

**接口**
- `mergedAliases` 定义为 `{ type: 'array', items: { type: 'string', minLength: 1, maxLength: 2000 }, maxItems: 200 }`，说明为“合并进本组织的其他组织名称（MDN 维护）”。
- `organizationNames(properties, { includeLegalName = false } = {}) -> string[]`：返回去重后的 `name`、可选的 `legalName`、`aliases`、`mergedAliases`。各脚本原有的长度过滤等条件保留。
- `mergeOrganizations` 改动：
  - 被合并方的 `name`、`aliases`、`mergedAliases` 并入目标的 `mergedAliases`。合并与回填都只排除目标主名称，保留与当前 `aliases` 重复的合并名称。
  - 目标的 `aliases` 不再改动。
  - 目标是 CRM 组织时，不再计算 `orgRole`、`partnerType`、`partnerStatus`、`cooperationMode`、`notes`。调用方显式传入的 `targetOrgRole` 和 `notes` 照原样放进补丁，由守卫判断是否拒绝。
  - 目标是 MDN 组织时，这几个字段的处理不变。
- `computeSyncPlan` 中组织部分的改动：
  - 数据源行的 `aliases` 只用 CRM 的别名，排序后写入。
  - 判断别名是否变化时，比较排序后的数组。
  - 删除“保留人工升级的 `orgRole`”逻辑。

- [ ] **步骤 1：写失败测试**
  - `合并到 CRM 组织只写 mergedAliases`：
    - 固定数据：目标 `org-acc_1`（`aliases: ['A']`、`orgRole: 'client'`），来源 `org-old`（`name: 'Old'`、`aliases: ['O2']`、`orgRole: 'partner'`）。
    - 断言：目标的 `mergedAliases` 等于 `['Old','O2']`；`aliases`、`orgRole` 不变；来源组织 `confirmationState === 'superseded'`。
  - `合并到 MDN 组织仍合并角色`：目标 `org-acme`（client）与来源（partner）合并后，`orgRole === 'mixed'`，名称写入 `mergedAliases`。
  - `organizationNames 包含 mergedAliases`。
  - `同步脚本只通过 organizationNames 读组织别名`：扫描 `mdn-foundry/sync/*.mjs`，除 `organization-names.mjs`、`sync-crm-state.mjs` 和测试文件外，不得出现 `.aliases`。
  - `CRM 组织行只带 CRM 别名`：`computeSyncPlan` 中，线上组织 `aliases: ['A','MDN别名']`、CRM 别名 `['A']` 时，行的 `aliases` 为 `['A']`，且 `changedFields` 含 `aliases`。
  - `CRM 组织行不保留 MDN 升级的 orgRole`：线上为 `client` 且 `confirmed`、CRM 为 `prospect` 时，行的 `orgRole === 'prospect'`。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现；同步更新 `sync/verify-crm-sync.mjs` 中与别名、`orgRole` 有关的预期。
- [ ] **步骤 4：** 测试通过，`verify-crm-sync.mjs` 通过。
- [ ] **步骤 5：** 提交 `fix(mdn-foundry): keep CRM organization fields CRM-owned through merges and sync`。

### Task 5: 商机同步只写 CRM 负责的字段

**文件：** 改 `sync/sync-crm-state.mjs`；测试写在 `sync/sync-crm-state.field-authority.test.mjs`。

**接口**
- `OPP_SYNC_SCALAR_FIELDS` 改为 `['name','opportunityType','amount','currency','pricingStatus','winRate']`，删除所有 `salesFollowUpOwned` 分支。
- 已有商机：
  - 只生成 `UpdateOpportunityDetails`，内容为上述字段、`sourceVersion`，以及缺失时补的 `ownerPerson`。
  - 不再生成 `AdvanceOpportunityStage`；`illegalTransitions` 保留为空数组。
  - 匹配到 `sourceSystem !== SOURCE_SYSTEM` 的商机时跳过，原因为 `'mdn_owned_opportunity'`。
- 新建商机不变，仍带 `stage`、`nextAction`、`nextActionDue` 作为起始值。

- [ ] **步骤 1：写失败测试**
  - `已有商机不再同步阶段和下一步`：CRM 的阶段、下一步与线上不同时，计划里没有 `advance_stage`，`UpdateOpportunityDetails` 的输入不含 `stage`、`nextAction`、`nextActionDue`。
  - `MDN 登记的商机不被同步覆盖`：线上商机 `sourceSystem: 'manual'`、`sourceId` 与 CRM 相同时，被跳过，原因为 `mdn_owned_opportunity`。
  - `新建商机仍带起始值`。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现；同步更新 `verify-crm-sync.mjs` 中关于阶段推进和非法跳转的预期。
- [ ] **步骤 4：** 测试和 `verify-crm-sync.mjs` 通过。
- [ ] **步骤 5：** 提交 `fix(mdn-foundry): stop CRM sync from overwriting MDN-owned opportunity progress`。

### Task 6: 行程改期经由日历

**文件**
- 改 `ontology/execution-and-commercial.mjs`：新增 Action 与 Function `RequestScheduleEventReschedule`；更新 `UpdateScheduleEventStatus` 的说明。
- 改 `implementation.mjs`、`sync/sync-schedules.mjs`、`pa/mcp-permissions-matrix.json`、`ontology-parity.test.mjs`（Action 82→83，Function 150→151）。
- 测试写在 `test/field-authority-writers.test.mjs`。

**接口**
- `requestScheduleEventReschedule({ scheduleEvent, startAt, endAt, reason, ownerPerson, calendarId?, summary?, description? }, context) -> ExternalDispatch ref`：
  - 状态为 `completed` 或 `cancelled` 时拒绝：“已完成或已取消的行程不能改期。”
  - 没有 `externalCalendarEventId` 时拒绝：“该行程还没有对应的日历事件，不能改期；请先在日历中创建，或等待日历同步。”
  - 连接器：`externalCalendarProvider === 'google_primary'` 用 `gws_calendar`，否则用 `feishu_calendar`。
  - 载荷为 `{ calendarId?, eventId, startAt, endAt, summary?, description? }`。
  - `dedupeKey` 为 `reschedule-${event.id}-${sha256(startAt+'|'+endAt).slice(0,12)}`。
  - `eventKind` 属于 `RESCHEDULE_AUTO_EVENT_KINDS = new Set(['internal_meeting','travel_business','milestone_deadline'])` 且没有 `matchedOrganizationId` 时，调用 `requestSelfExternalAction` 自动执行；否则调用 `stageExternalDispatch`，先审批。
  - 不修改行程本身，新时间等日历同步回来后才显示。
- `sync-schedules.mjs` 导出 `planScheduleMutationActions(mut, linkedRow, opts) -> Array<{ action, requestId, input }>`，供改期和取消使用：
  - 已关联行程的取消：`UpdateScheduleEventStatus` 只写 `status: 'cancelled'`，不再追加议程；然后照旧发送 `calendar_delete`。
  - 已关联行程的改期：调用 `RequestScheduleEventReschedule`，传递 `--calendar-id`。请求 ID 包含行程版本与操作参数，同一版本的相同请求可重放。
  - 未关联行程：保持原样。
- 权限矩阵：`RequestScheduleEventReschedule` 放入 `operator.exclusiveActions`，并放入 `crm_sync`、`operator_reviewer`、`pa_curator` 的 `deniedActions`。

- [ ] **步骤 1：写失败测试**
  - `内部行程改期自动发送日历更新`：外发单 `operation === 'calendar_update'`、走 Tier 1，载荷带 `eventId`；行程的 `startAt` 不变。
  - `客户会议改期先审批`：外发单走 Tier 2，状态为待审批。
  - `没有日历事件的行程不能改期`。
  - `同步脚本改期只发日历更新`：`planScheduleMutationActions` 的结果只含 `RequestScheduleEventReschedule`。
  - `同步脚本取消只改状态`：结果中 `UpdateScheduleEventStatus` 的输入没有 `agendaSummary`。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现；按需更新 `sync/verify-schedule-sync.mjs` 中已下线操作的预期。
- [ ] **步骤 4：** 测试、`ontology-parity.test.mjs` 和 `verify-schedule-sync.mjs` 通过。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): reschedule company events through the calendar`。

### Task 7: 统一守卫

**文件：** 改 `implementation.mjs`（新增 `FieldAuthorityError`、`withFieldAuthority`，在 `register()` 中把 `evalEntries` 改为 `[name, guarded(name, fn)]`）；建 `test/field-authority-guard.test.mjs`。

**接口**
- `export class FieldAuthorityError extends Error`：`name` 为 `'FieldAuthorityError'`，带 `type`、`field`、`writer` 属性。
- `guarded(name, fn)` 返回 `withScenarioEvaluation(withFieldAuthority(name, fn))`，并设置标记 `fieldAuthority = true`。
- 守卫包装 `context.edit` 交给回调的 graph，只拦截 9 类对象：
  - **`edit(ref, rev, patch)`**：先读取当前对象。
    - 非来源对象：不拦截。唯一例外是不能写入让它变成来源对象的值，即判定依据的 `sourceSystem`；CRM 同步写入也只允许写 CRM 商机。
    - 来源对象：逐个检查值确实变化的字段。
      - `updatedAt` 一律放行。
      - `kind` 为 `source` 或 `sources` 时，商机只有 CRM 同步写入可以改，其他对象一律拒绝。
      - `mdn` 和 `initial` 字段放行。商机例外：CRM 同步写入不能改 MDN 字段，但在 `RecordOpportunity` 中创建时可以写。
  - **`create(ref, props)`、`createBatch(items)`**：来源对象一律拒绝，以下两种除外：
    - WebPage，允许 MDN 登记。
    - CRM 同步写入创建的 CRM 商机。
- “值确实变化”的比较规则：
  - `undefined` 跳过。
  - 两边都是 ISO 时间字符串时，比较 `Date.parse`。
  - 两边都是字符串数组时，比较排序后的结果。
  - 其他情况比较键排序后的 JSON。

- [ ] **步骤 1：写失败测试**（全部通过 `register().handlers.get(name)` 调用，使用任务 2 的假图）
  - `CRM 组织的 CRM 字段被拒绝`：`UpdateOrganizationProfile` 把 `org-acc_1` 的 `name` 从 A 改为 B，拒绝，信息匹配 `/Organization\.name 由CRM负责/`。
  - `原样带回的字段放行，legalName 可改`。
  - `MDN 组织的任何字段可改`。
  - `来源资产拒绝修改，判定依据受保护`：`UpdateAsset` 改来源资产的 `name` 被拒绝；把 MDN 资产的 `sourceSystem` 改为 `forge_sales_repo` 也被拒绝。
  - `行程时间不能直接改`：`UpdateScheduleEventStatus` 改 `startAt` 被拒绝，信息含 `RequestScheduleEventReschedule`；只改 `status` 放行。
  - `商机的 CRM 字段只归同步`：以 `crm-sync-ingest` 调 `UpdateOpportunityDetails` 改 `amount` 放行；以 operator 调用被拒绝；以 `crm-sync-ingest` 改 `nextAction` 被拒绝（`/由 MDN 负责，CRM 同步不能修改/`）；以 operator 改 `nextAction` 放行。
  - `只有同步身份能创建 CRM 商机`：operator 调 `RecordOpportunity` 并传 `sourceSystem: 'operation_forge_crm'`，被拒绝。
  - `所有操作都经过守卫`：`register().handlers` 中除 `Read*Snapshot` 外，每个处理函数都有 `fieldAuthority === true`。
  - `从本体推导的编辑操作都会拒绝来源字段`（设计检查 2）：
    - 推导方法：从 `ontology.actionTypes` 中找出同时满足三个条件的操作：
      - 有修订号参数，即 `expectedRevision` 或 `*ExpectedRevision`；
      - `objectParameters` 指向来源对象类型；
      - 有参数与该类型 `source` 或 `sources` 字段重名（不含 `CrmOpportunitySync` 的字段）。
    - 测试文件中维护豁免表 `DERIVED_EDIT_EXEMPTIONS = { SubmitCrmSalesSignal: '新建 Evidence，同名参数描述的是新对象' }`。
    - 断言推导结果去掉豁免后，恰好是 `['MergeOrganizations','UpdateAsset','UpdateOrganizationProfile','UpdatePersonProfile','UpdateScheduleEventStatus']`。2026-12-11 按 0.8.1 推导核对过。新出现的操作必须二选一：要么被守卫拒绝，要么写进豁免表并说明理由。
    - 对每个操作，用来源对象和变化后的值调用，都抛出 `FieldAuthorityError`。
  - 审查重点 1：`ApplyCrmSalesSignal` 以 `crm-sync-ingest` 身份写 `nextAction`，放行。
  - 审查重点 2：`startAt` 用 `+08:00` 写法带回同一时刻，放行。
  - 审查重点 3：`aliases` 顺序不同，放行。
  - 审查重点 4：对有值的 `name` 写 `null` 被拒绝；传 `undefined` 放行。
  - 审查重点 5：`scenarioEvaluation: true` 时同样被拒绝。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现守卫。
- [ ] **步骤 4：** 本任务测试和“全部节点测试”通过，任务 0 已有的失败除外。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): enforce field authority on every edit function`。

### Task 8: 关系链接对账

**文件**
- 改 `ontology/execution-and-commercial.mjs`：新增 Action 与 Function `ReconcileSourceLinks`（Action 83→84，Function 151→152）。
- 改 `implementation.mjs`、`pa/mcp-permissions-matrix.json`（放在与 `HandleSeoIndexRegression` 相同的位置）。
- 建 `deploy/field-authority-automation.mjs`。
- 测试写在 `test/field-authority.test.mjs` 与 `test/field-authority-writers.test.mjs`。

**接口**
- `reconcileSourceLinks({ object }, context) -> { object, changed: string[], unresolved: Array<{ field, id }>, skipped?: 'not_source_object' }`：
  - 只处理 ScheduleEvent 和来源 Evidence。
  - 按 `FIELD_AUTHORITY[type].idLinks` 逐个核对：
    - 链接与 ID 不一致，就替换。
    - ID 为空，就移除链接。
    - 目标对象不存在，就移除链接并记入 `unresolved`。
- `FIELD_AUTHORITY_WORKFLOWS`：一个工作流 `ReconcileSourceLinksWorkflow`，包含一步 `action: 'ReconcileSourceLinks'`，输入为 `{ object: { object: true } }`。
- `FIELD_AUTHORITY_AUTOMATE_RULES`：两条规则，均为 `includeAdded: true`：
  - `rule-reconcile-schedule-event-links`：类型 `ScheduleEvent`，`watch` 3 个 ID 字段。
  - `rule-reconcile-evidence-links`：类型 `Evidence`，`watch` `matchedOrganizationId`、`matchedOpportunityId`。

- [ ] **步骤 1：写失败测试**
  - `对账替换过期链接`。
  - `ID 为空时移除链接`。
  - `目标不存在时记为未解析`。
  - `MDN 证据不对账`。
  - `每个 ID 字段都有对账规则`（设计检查 5）：
    - 数据源映射的 `ownerPersonId` 和 `matched*Id` 字段，必须出现在该类型的 `idLinks` 或 `idSuggestions` 中。
    - 每个 `idLinks` 项都要与本体链接定义一致：`from.type === type`、`from.name === end`、`to.type === target`。
    - 有 `idLinks` 的类型，必须有一条自动化规则，其 `watch` 字段集合等于 `idLinks` 的键集合。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现。会后跟进里“缺失才补”的链接逻辑保持不变。
- [ ] **步骤 4：** 测试和 `ontology-parity.test.mjs` 通过。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): reconcile source object links from pipeline IDs`。

### Task 9: 策略函数与上线脚本

**文件**
- 建 `deploy/edit-policies.mjs`、`deploy/apply-field-authority.mjs`、`deploy/edit-policies.test.mjs`。
- 改 `deploy/setup-local-resident.mjs:1615-1616`、`deploy/migrate-resident-0.2-to-0.3.mjs:1514-1515`、`pa/verify-pa-mcp.mjs:167-168`。
- 在 `verify-installation.mjs` 新增用例。如果任务 0 显示它在基线上就已失败，改为加在 `verify-seo-geo-v081.mjs`。

**接口**
- `LEGACY_EDIT_POLICIES = [{ type: 'Organization', policy: 'user_wins' }, { type: 'Person', policy: 'user_wins' }]`
- `applyEditPolicies(db, access, model, setConflictPolicy, { fieldAuthority }) -> Promise<object[]>`：
  - `fieldAuthority: false` 时，应用 `LEGACY_EDIT_POLICIES`，映射传空对象。
  - `fieldAuthority: true` 时，应用 `deriveEditPolicies()`。规则中的类型若在 `model` 中不存在，直接报错。
  - 每次调用都传完整的 `{ propertyPolicies, sourcePriorities }`。
- 三处现有调用改为 `applyEditPolicies(…, { fieldAuthority: false })`，行为与现在相同。
- `apply-field-authority.mjs`：
  - 默认 `--report`，只读：
    - 按 `setup-local-resident.mjs` 第 1524–1536 行的方式在进程内打开引擎。
    - 读取这 9 类对象的 `object_edits`，连同对象当前属性。
    - 列出“来源对象上、负责方为 `source` 或 `sources` 的字段”里存有的人工值。
    - 用导出的 `buildOverrideReport(rows) -> { items: [{ type, field, writer, count, sampleIds }] }` 输出 JSON，`sampleIds` 最多 3 个。
  - `--apply` 依次执行：
    1. `applyEditPolicies(…, { fieldAuthority: true })`
    2. 经网关保存 `FIELD_AUTHORITY_WORKFLOWS` 和 `FIELD_AUTHORITY_AUTOMATE_RULES`，写法同激活脚本的 `svc()`。
    3. 对全部 ScheduleEvent 和来源 Evidence 调用 `ReconcileSourceLinks`，`requestId` 为 `reconcile-backfill-${type}-${id}`。
    4. 输出摘要。
  - 本 PR 不在本机线上运行这个脚本。

- [ ] **步骤 1：写失败测试**
  - `旧策略只设两个类型且传空映射`：用记录调用的假 `setConflictPolicy` 验证。
  - `字段权威策略逐类型下发完整映射`：调用 8 次，参数等于 `deriveEditPolicies()`。
  - `模型缺类型时报错`。
  - `报告只列来源对象上的来源字段`：`org-acc_1` 的 `name` 覆盖计入；`org-acme` 的 `name` 和 `org-acc_1` 的 `legalName` 不计入。
  - 合成库用例 `field-authority-policies-accepted`：
    - 引擎接受 8 个类型的推导策略。
    - 某 CRM 组织的 `name` 存有旧人工值时，提交一条更新的 CRM 行后，`name` 跟随 CRM，而 `legalName` 的人工值保留。
- [ ] **步骤 2：** 运行测试，预期失败。
- [ ] **步骤 3：** 实现。
- [ ] **步骤 4：** 单元测试、合成库用例和 `verify-pa-mcp.mjs` 通过。
- [ ] **步骤 5：** 提交 `feat(mdn-foundry): derive edit policies and add a gated field authority rollout`。

### Task 10: 版本、文档与交付

**文件**
- 按提交 `a20cb1c` 的范围把 0.8.1 升到 0.8.2：
  - `ontology/foundation.mjs`、`ontology.mjs` 文件头
  - `ontology-parity.test.mjs`
  - `workshop/solution-package.mjs`
  - `scripts/workshop-solutions.test.mjs`
  - `pa/mcp-permissions-matrix.json`：版本列表加 `0.8.2`；`definitionDigest` 取打包输出
  - `mdn-mcp/app-scopes.json`、`mdn-mcp/gateway.test.mjs`
- 历史文档和 `V0.8.1-*.json` 不动。
- 文档：
  - `CONTEXT.md` 新增“字段权威”一节：规则所在位置、来源字段该到哪里修改、上线步骤。
  - `CRM-INTEGRATION-ADR.md` 的 §4.2 和 §5 各加一条说明，指向设计文档。

- [ ] **步骤 1：** 升级版本号。打包后把新的 `definitionDigest` 写进权限矩阵。
- [ ] **步骤 2：** 运行“全部节点测试”、打包检查、任务 0 列出的全部合成验证。除任务 0 已有的失败外，必须全部通过。
- [ ] **步骤 3：** 更新文档并提交 `docs(mdn-foundry): document field authority rules and rollout`；删除任务中临时生成的脚本和打包目录。
- [ ] **步骤 4：** 推送分支 `claude/mdn-field-authority`，在 `proerror77/Forge` 开 PR，标题为 `MDNCompany field authority (batch 2)`。正文用 `pr` 模板，包括：
  - 各任务的改动与验证证据，以及任务 0 的基线差异。
  - 合并后的上线步骤：先运行 `--report`，负责人逐条决定，再运行 `--apply`。
  - 写明本 PR 不改线上安装。
- [ ] **步骤 5：** 等 PR 检查结束。不合并，由负责人决定是否合并。
