# MDNCompany 字段权威设计（第二批）

- 状态：已批准（2026-12-11）；实施计划见 [FIELD-AUTHORITY-PLAN.md](FIELD-AUTHORITY-PLAN.md)
- 日期：2026-12-11
- 适用：MDNCompany 0.8.1，Forge `mdn-foundry/`，基线 `origin/main` `4ff7f1d`
- 关联：外部本体评审第二批“业务规范”；[ADR-001](CRM-INTEGRATION-ADR.md) §4.2、§5；MDN-Foundry PR #99

## 1. 目的

外部评审把第二批定为“为核心对象明确业务粒度、稳定身份、字段权威和来源优先级”，完成标准是能回答“一个对象代表什么、谁决定哪些值”。

ADR-001 已按对象规定了单一写入方，并禁止“最后写入静默覆盖”。到 0.8.1，有 9 类对象同时接收同步写入和 MDN 内部写入，但字段归属没有写下来，代码也偏离了 ADR-001。本设计把归属细化到字段，并让安装配置、编辑操作、采集脚本、关系链接和一项自动检查都按同一份规则执行。

负责人于 2026-12-11 选定规则 A：**每个字段只有一个负责方。**

## 2. 现状

以下结论都核对过源码和本机安装的 0.8.1 定义。

1. **策略只到对象级。** 10 个数据源写入 8 类对象。只有 Organization、Person（`user_wins`）和 WebPage（`latest_value`）设了策略，其余用引擎默认的 `user_wins`。没有任何字段级策略或来源优先级。
2. **人工值会永久压过数据源。** MDN 内部也能改数据源写的字段：
   - `UpdateOrganizationProfile` 可改 12 个，`UpdateAsset` 9 个，`UpdatePersonProfile` 5 个。
   - `UpdateScheduleEventStatus` 改时间、地点、议程和状态。
   - 日历外发回执改 `calendarSyncState` 和 `externalCalendarEventId`。
   - 分诊、会后跟进各改 2 个。

   在 `user_wins` 下人工值永远优先，引擎也没有撤销人工值的操作。所以一个字段只要被改过一次，就永久不再跟随数据源。
3. **编辑操作超出了 ADR-001 给的范围。** ADR-001 §4.2 规定 CRM 负责组织和人员的外部字段，MDN 只改 `legalName` 和 `confirmationState`。现在的编辑操作却能改全部 CRM 字段，连 `sourceVersion` 也能改。
4. **商机同步复用人工操作。** `sync/sync-crm-state.mjs` 同步商机时，调用的是 `RecordOpportunity`、`AdvanceOpportunityStage`、`UpdateOpportunityDetails` 这几个人工也在用的操作。它负责 8 个字段：`name`、`opportunityType`、`amount`、`currency`、`pricingStatus`、`winRate`、`nextAction`、`nextActionDue`，另外还推进阶段。MDN 的外联跟进和会后跟进也会改 `nextAction`、`nextActionDue` 和阶段。对引擎来说两边都是人工写入，结果是谁最后写谁赢。`salesFollowUpOwned` 只让同步跳过 `nextAction`。
5. **关系链接没有建立，或建立后不再更新。** 管道只写 `ownerPersonId`、`matchedOrganizationId`、`matchedOpportunityId` 这几个 ID 字段：
   - ScheduleEvent 的对应链接没有任何代码建立。
   - 会议纪要 Evidence 的链接要到会后跟进时才补建，只在缺失时补一次，之后不再更新。
   - CommunicationIntake 的链接在分诊时按 ID 建立。之后 AIP 会诊可以把它改到别的组织或商机，这时 ID 和链接表达的已经是两件事。
6. **数据源之间的裁决写在采集脚本里。** WebPage 的两个数据源共写 14 个字段，策略是 `latest_value`，与 ADR-001 §5 冲突。站点巡检脚本先读线上值再写回，以免覆盖 GSC 的 `indexStatus` 和 `lastCrawlAt`。ScheduleEvent 和会议纪要 Evidence 的 CSV 也先把线上值原样写回，再合并外部数据。
7. **一个字段混了两件事。** 会后跟进把提案摘要追加进会议纪要的 `notes`，来源纪要和 MDN 的提案混在同一个字段里。

## 3. 目标、非目标与不可接受的结果

**目标**

- 9 类对象的每个字段都有唯一负责方，写在仓库里一份程序可读的规则中。规则里同时说明每类对象代表什么、身份怎样确定。
- 安装时的编辑策略、编辑操作的拦截、采集脚本和关系链接，都由这份规则推导或受它约束。
- 有一项自动检查：数据源或操作新增字段却没有指定负责方，或者两个写入方争同一字段而规则没有写明时，测试失败。
- 数据源对象的关系链接始终与管道写入的 ID 一致。

**非目标**

- PersonalLife。之后按同一规则跟进。
- Value Types 与类型复用（第三批），生命周期规则（第四批）。
- Foundry 引擎改动。需要引擎能力时记为后续事项。
- 只由 MDN 写入的对象，例如交付、决定、商业节点。它们已由操作和状态机负责，本批只在规则中列出，不改代码。
- 应用到本机线上安装。这是单独一步，需要负责人另行批准。

**不可接受的结果**

- 悄悄丢掉一条正确的人工纠正。
- 在两个合法写入方之间引入“最后写入覆盖”。
- 破坏外发分级审批或 Scenario 审阅流程。
- 规则与代码漂移。检查必须从实际本体定义推导（数据源映射、操作参数），不能只核对一份手抄清单。

## 4. 约束

- **引擎版本。** 本机安装的引擎早于 PR #99。部署脚本在进程内直接调用 `setConflictPolicy`，旧版省略字段级映射时会清空已存值，所以每次调用都要传完整映射。
- **引擎能力有限。** 只有 `user_wins` 和 `latest_value` 两种策略，外加按字段的来源优先级。
- **数据源行必须完整。** 每行都是完整对象，必填字段即使不归该数据源负责也要给值。
- **函数看不到字段来源。** 函数读不到某字段当前值来自哪个数据源，只能按对象来源判断，例如 ID 前缀、来源字段或调用者身份。
- **工作区隔离。** Forge 主工作区属于其他写入方，本工作在独立分支 `claude/mdn-field-authority` 上进行。如有其他开放 PR 也改 `implementation.mjs`，需随其合入重新整合。
- **验证方式。** Forge 没有 CI，验证靠三项：用 `node --test` 跑 mdn-foundry 测试、`engine.js check` 打包检查、`verify-installation.mjs`。

## 5. 方案比较

| 方案 | 规则 | 取舍 |
|---|---|---|
| **A 每个字段一个负责方（已选）** | 同步字段只认来源，要改就到源头改；MDN 的判断和流程状态只由 MDN 写 | 每个值都能说清由谁决定，可以自动检查，也符合 ADR-001。代价是来源对象的同步字段不能在 MDN 里直接改 |
| B 谁新听谁 | 人工修改有效到下一次同步 | 只需改配置。但源头没改时，人工纠正会被悄悄冲掉，也违背 ADR-001 §5 |
| C 人工永远优先 | 维持现状，只补字段表和检查 | 行为不变，但改过的字段永久脱离来源 |

## 6. 设计

### 6.1 归属类别

每个字段属于且只属于下面一类：

| 类别 | 含义 | 引擎策略 |
|---|---|---|
| 来源负责 `source` | 只有指定来源写入；对来源对象，MDN 内部写入一律拒绝 | 类型默认 `latest_value`（见 6.7） |
| 多来源 `sources` | 多个数据源映射同一字段，按列出的顺序取第一个有值的 | 该字段的来源优先级 |
| MDN 负责 `mdn` | 只有 MDN 的操作、函数或外发回执写入，来源不提供 | 没有来源值，策略不起作用 |
| 起始值 `initial` | 第一次 MDN 写入之前显示来源的值，之后永远是 MDN 的值；通常因为字段必填，来源必须给值 | 该字段 `user_wins` |

没有“两边都能改”的类别。确实有两个合法写入方时，只有两种处理：拆成两个字段；或者让其中一方通过负责方去改，例如通过日历外发更新时间。

来源字段 `sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt` 在来源对象上归对象的主来源，MDN 内部写入不得修改。`recordedAt`、`updatedAt` 维持现状。

“来源”既包括 DataSource，也包括通过操作写入的同步程序：商机的 CRM 同步，以它运行时的身份识别。商机没有 DataSource，同步写入和 MDN 写入在引擎里都是编辑记录，引擎策略对它不起作用，归属完全靠编辑函数按调用者身份拦截。

### 6.2 来源对象的判定

`source` 和 `sources` 只约束来源对象。MDN 内部登记的对象没有来源，所有字段都归 MDN。判定方式必须确定，而且 MDN 内部写入不能改动判定依据：

| 对象 | 来源对象 | MDN 登记的对象 |
|---|---|---|
| Organization | ID 前缀 `org-acc_`、`org-par_`（已有 `hasReservedCrmPrefix`） | `org-<slug>` |
| Person | ID 前缀 `person-con_` | `person-<slug>` |
| Asset | `sourceSystem = 'forge_sales_repo'`（`sales_assets.csv` 写入） | `RegisterAsset` 登记的资产 |
| Evidence | 会议纪要和归因数据源写入的 ID 前缀（已见 `ev-min-`、`ev-cal-`、`ev-funnel-`，实现时逐一确认） | 操作派生的证据 |
| Opportunity | 由 CRM 同步创建或匹配的商机（判定字段实现时确认，例如 `sourceSystem`） | MDN 登记的商机 |
| CommunicationIntake、ScheduleEvent、WebPage、FeishuTaskCompletionSignal | 只由数据源创建，全部是来源对象 | — |

### 6.3 逐类型归属

规则文件要列出全部字段。下表只列今天有两个写入方的字段。其余字段按机械规则归属：只由来源写、MDN 内部不写的，归该来源；来源不写的，归 MDN。

| 对象 | 字段 | 负责方 | MDN 内部写入的变化 |
|---|---|---|---|
| Organization | `name`、`orgRole`、`aliases`、`partnerType`、`customerStatus`、`partnerStatus`、`industry`、`sourceChannel`、`customerType`、`cooperationMode`、`notes`、来源字段 | `CrmOrganizationSource` | `UpdateOrganizationProfile` 对 CRM 组织拒绝修改这些字段。`legalName`、`confirmationState` 仍归 MDN |
| Organization | 合并后的别名 | — | `MergeOrganizations` 不得改写 CRM 目标组织的 `aliases`，但被合并组织的名称仍须能匹配到目标组织 |
| Person | `name`、`roleTitle`、`contactValidity`、`channelRef`、来源字段 | `CrmPersonSource` | `UpdatePersonProfile` 对 CRM 人员拒绝修改 |
| Asset | `name`、`assetKind`、`version`、`reuseScope`、`status`、`canonicalRef`、`description`、来源字段 | `SalesAssetSource` | `UpdateAsset` 对来源资产拒绝修改 |
| Asset | `confirmationState` | `initial` | 来源给起始值，之后由 MDN 核实 |
| Opportunity | `name`、`opportunityType`、`amount`、`currency`、`pricingStatus`、`winRate` | CRM 同步 | 对 CRM 商机，只有同步身份能改 |
| Opportunity | `stage`、`nextAction`、`nextActionDue` | MDN（负责人决定） | CRM 同步只在新建商机时给起始值，之后不再修改：`OPP_SYNC_SCALAR_FIELDS` 去掉 `nextAction`、`nextActionDue`，对已有商机不再调用 `AdvanceOpportunityStage`。`salesFollowUpOwned` 不再影响同步行为 |
| CommunicationIntake | `triageState`、`proposedNextAction` | `initial` | 分诊和咨询操作负责 |
| Evidence | `meetingFollowThroughStatus` | `initial` | 会后跟进负责 |
| Evidence | `notes` | 会议纪要数据源 | 会后跟进改写一个新的 MDN 字段（如 `followThroughSummary`），不再追加到 `notes`；读取该摘要的地方同步更新 |
| ScheduleEvent | `startAt`、`endAt`、`location`、`agendaSummary` | `ScheduleEventSource`，即日历（负责人决定） | `UpdateScheduleEventStatus` 不再写这些字段。改期改为向日历发送更新（`calendar_update`）：没有外部参会人时自动执行，有外部参会人时先审批。日历同步回来后，MDN 才显示新时间 |
| ScheduleEvent | `status` | `initial` | 生命周期由 `UpdateScheduleEventStatus` 负责 |
| ScheduleEvent | `calendarSyncState`、`externalCalendarEventId` | `initial` | 外发回执负责 |
| WebPage | `name`、`url`、`path`、`locale`、`pageRole`、`contentIdentity`、`dataScope`、来源字段 | `sources: [WebPageSiteCrawlSource, WebPageGscSyncSource]` | — |
| WebPage | `indexStatus` | `sources: [WebPageGscSyncSource, WebPageSiteCrawlSource]` | 巡检只给 `unmeasured` 或 `noindex_intended`，不再回写线上值 |
| WebPage | `lastCrawlAt` | `WebPageGscSyncSource` | 从巡检映射中移除，巡检脚本不再回写 |

两个 Evidence 数据源写的是不同前缀的对象，不共享对象，实现时要确认这一点。

**拦截规则：**

- 只拦截真正改变了值的写入。表单原样带回的未改字段，忽略即可，不报错。
- 拒绝时说明这个字段由哪个系统负责、应该到哪里修改。

### 6.4 关系链接

管道写的 `ownerPersonId`、`matchedOrganizationId`、`matchedOpportunityId` 都由管道负责，对应的链接按对象分两种处理。

**ScheduleEvent 和来源 Evidence：链接由 ID 派生，必须与 ID 一致。**

- **新增对账函数。** 按现有自动化规则的写法（`onModified.watch` 加 `includeAdded: true`），在对象新增或这些 ID 变化时触发：
  - 链接指向与 ID 不一致，就替换。
  - ID 为空或目标不存在，就移除链接，并记下未解析的 ID。
- **会后跟进不再承担同步责任。** 它里面“缺失才补”的逻辑保留，但同步交给对账函数。
- **目标晚到。** 人员、组织或商机进入对象集合时调用 `ReconcileTargetLinks`。它在同一引擎编辑事务中用规范 ID 等值查找当前引用该目标的来源行，仅对账匹配字段对应的关系。Foundry 对具体类型的存储字段等值查询可用属性索引。来源字段若已指向另一个 ID，旧目标晚到时不会命中。人工证据的来源身份也在事务中检查。
- **上线时补全存量。** 对存量对象跑一次对账。

**CommunicationIntake：ID 和链接是两件事，各有负责方。**

- ID 是管道给出的匹配建议，归管道。
- 链接是业务上采用的关联，归 MDN：分诊时按建议建立，AIP 会诊可以改判。
- 这类对象不做对账；在规则和 `CONTEXT.md` 里写明两者的含义。

**不在本批范围。** ScheduleEvent 的 `project`、`commitment`、`sourceIntake` 链接没有对应的 ID 字段。

### 6.5 采集脚本

为了让对象继续存在，采集脚本把线上对象原样写回 CSV，这种做法可以保留。按本设计：

- **不得写回其他来源负责的字段。** 目前只有 WebPage 巡检写回 GSC 的 `indexStatus` 和 `lastCrawlAt`，要去掉。
- **写回 MDN 负责的字段不会造成覆盖。** 字段级 `user_wins` 保证这些写回的值不会压过 MDN 的值。

### 6.6 规则放在哪里，怎样执行

- **规则位置。** 规则写在 `implementation.mjs` 的“字段权威规则”区段（原定 `mdn-foundry/ontology/field-authority.mjs`，原因见第 10 节）。规则按对象列出：代表什么、身份规则（ID 格式）、来源对象判定、各字段负责方。
- **安装配置。** 所有设置策略的部署脚本（目前是 `setup-local-resident.mjs` 和 `activate-v080-seo-geo.mjs`）改为调用同一个函数。这个函数从规则推导每类对象的完整策略（默认策略、字段策略、来源优先级），每次都传完整映射。
- **编辑操作。** 受影响的编辑函数读取规则，对来源对象拒绝修改来源字段。商机按调用者身份区分 CRM 同步和其他写入。
- **自动检查** `mdn-foundry/test/field-authority.test.mjs`：
  1. 每个数据源映射的字段，在规则中都有负责方，且负责方包含该数据源。
  2. 每个编辑操作能改、且属于来源对象类型的字段，要么归 MDN，要么该操作会拒绝来源对象。这一条用来源对象的测试数据实际调用验证。
  3. 除 `initial` 和来源优先级外，没有字段被两个写入方声明。
  4. 推导出的策略与规则一致。
  5. 每个“ID 字段到链接”的对应，都有对账规则。
- **本体版本。** 新增 Evidence 的跟进摘要字段、从巡检映射中移除 `lastCrawlAt` 都是本体定义变更，按现有发布流程升级版本号。历史 `notes` 里已经追加的跟进摘要保持原样。
- **文档。** 在 `CONTEXT.md` 增加“字段权威”一节，并在 ADR-001 §4.2、§5 注明已由本设计细化到字段，同时说明 WebPage 不再用 `latest_value` 裁决两个数据源。

### 6.7 上线（需单独批准）

1. 只读导出：哪些将变为来源负责的字段上存有人工值，按对象、字段列出条数和样例。
2. 负责人逐条决定：值得保留的，先在源头（CRM 或日历）改好；其余的，切换后让位于来源。
3. 部署新策略和对账规则，对存量对象跑链接对账，然后核对结果。

Foundry v0.20.2 发布模式要求每个规则绑定唯一触发类型对应的已发布 Workflow。安装器先检查所有同名定义和既有绑定，再保存并发布匹配修订，读回后才提交绑定。重复安装复用已验证的发布和绑定。旧两条来源规则保留规则 ID，重新绑定前核对旧工作流和监控字段。发现同名人工定义、草稿与发布指针冲突或目录返回截断时，先处理冲突再重跑。每次存量回填使用独立请求号，允许重复检查当前状态。

目标触发使用 Foundry 原生对象集合规则，常态从变更日志处理候选对象。首次建立与引擎周期性重核对受 v0.20.2 的规则匹配上限约束。有字段监控的来源规则上限为 100 个匹配对象，目标入集规则上限为 10,000 个。晚到分支按 §6.4 的规范 ID 匹配，历史带多余空格的来源 ID 需在来源修正，或在目标已存在后经存量回填处理。

隔离验收可在只监听回环的合成 PostgreSQL 17 库执行，覆盖发布、规则、索引和 OMCP HTTP 路径。

```sh
MDN_TEST_DATABASE_URL=postgres://postgres:synthetic-only@127.0.0.1:PORT/postgres \
  node mdn-foundry/verify-field-authority-links.mjs /path/to/foundry/dist/engine
```

切换后，来源负责的字段用 `latest_value`。MDN 内部已不能再写这些字段，所以这个策略只决定历史人工值何时让位于来源的新观测，不是两个写入方之间的裁决。实现时要确认：来源值没有变化时，观测时间是否也会更新。如果不会，历史人工值的清理要在上线步骤里单独处理，并取得批准。

## 7. 留给实现者

- 文件拆分、函数命名、拦截放在函数内还是提交条件里、测试怎样组织。
- 以第 2 节列出的冲突为起点，重新扫描全部写入路径（操作参数，以及函数体内的 `graph.edit` 和 `graph.create`）。新发现的冲突按 6.1 归类，无法归类的提交负责人。
- 确认 6.2 中待确认的判定依据、CRM 同步运行时的身份，并确认 GSC 的 noindex 判定会映射为 `noindex_intended`。
- 找出全部调用 `setConflictPolicy` 的脚本，统一改为调用推导函数。
- 检查 PA 和 Agent 对受影响操作的调用路径（`pa/mcp-permissions-matrix.json` 授权了这些操作），被拒绝时返回明确原因。
- 合并别名的具体做法。
- 没有对应日历事件（没有 `externalCalendarEventId`）的行程怎样改期：要么先在日历创建事件，要么拒绝改期并说明原因。

## 8. 负责人决定（2026-12-11）

1. 商机的 `stage`、`nextAction`、`nextActionDue` 一律归 MDN。CRM 同步不再修改它们，只在新建商机时给起始值。
2. 行程的时间、地点和议程以日历为准。在 MDN 里改期，通过向日历发送更新完成。

## 9. 设计者判断

以下几点由设计者定，负责人可以修改：

1. 范围扩到商机。商机的 CRM 同步通过操作写入，按调用者身份识别。
2. 增设起始值类别 `initial`。来源必须给值、之后由 MDN 决定的字段都归这一类。
3. 来源对象的判定依据见 6.2，按 ID 前缀、`sourceSystem` 或调用者身份。
4. 会后跟进摘要改写到新的 Evidence 字段，`notes` 只保留会议纪要的内容。
5. WebPage 的页面身份字段以站点巡检优先，`indexStatus` 以 GSC 优先，`lastCrawlAt` 只归 GSC。
6. 关系链接：
   - 行程和来源 Evidence 的链接跟随 ID。
   - 线索的 ID 是管道给的建议，链接是 MDN 采用的关联，两者不做对账。
7. 只拦截真正改变了值的写入，拒绝时说明该到哪里修改。
8. `MergeOrganizations` 不改写 CRM 目标组织的别名。
9. 切换后来源字段用 `latest_value`，只用来让历史人工值让位于来源的新值。上线前先导出这些人工值，由负责人逐条决定保留还是放弃。
10. 采集脚本保留把线上对象写回 CSV 的做法，只去掉写回其他来源负责的字段。

## 10. 计划阶段的补充（2026-12-11）

写实施计划时又核对了一遍全部写入路径，下面是新发现和处理办法。标 ★ 的几条会改变行为，交负责人复核。

**新发现的写入冲突，按 6.1 归类**

| 位置 | 情况 | 处理 |
|---|---|---|
| `DismissCommunicationIntake` | 驳回线索时，会改写采集给出的 `relationshipClass`、`sellerSide`、`actionableSales` | 归 `initial`：采集给起始值，MDN 驳回后以 MDN 为准 |
| 日历外发回执 | 还会写 `externalCalendarProvider` | 归 `initial`，与 `externalCalendarEventId` 相同 |
| ★ `ConfirmWebPageDeployment` | 回读确认时写 WebPage 的 `deployedSha`，站点巡检也写这个字段 | 归站点巡检，页面上显示线上实际部署的 SHA。该操作只写 GrowthHypothesis 和回读证据。确认后到下一次巡检之前，页面仍显示旧 SHA |
| `RegisterWebPage` | MDN 也能登记 WebPage | 允许登记，之后由两个数据源接管 |
| `MergeOrganizations` | 除了别名，还会改目标组织的 `orgRole`、`partnerType`、`partnerStatus`、`cooperationMode`、`notes` | 目标是 CRM 组织时，不改这些字段 |
| ★ CRM 组织同步 | 同步时把 MDN 人工升级的 `orgRole` 和 MDN 添加的别名写进 CRM 数据行 | 去掉这两项，CRM 数据行只反映 CRM 本身。上线前的核对清单要包括这类差异，可从 `sync-crm-state.mjs` 的预演结果看到 |
| `sync-schedules.mjs` | 改期时先调用已在 v0.7.0 下线的 `RecordCompanyScheduleEvent` 修改 MDN 中的时间；取消时把原因追加到议程 | 改期只发送日历更新，由新的改期操作决定是否需要审批；取消只改状态 |

**实现方式的调整**

1. **规则位置。** 安装包只带 `implementation.mjs` 一个文件，它不能引用仓库里的其他模块。所以规则写在 `implementation.mjs` 的“字段权威规则”区段，不另建 `ontology/field-authority.mjs`。
2. **拦截位置。** 拦截放在注册处：所有编辑函数统一经过一层守卫，以后新写的函数也自动受约束，Scenario 评估中同样生效。
3. **CRM 同步的识别。** 运行身份是 `crm-sync-ingest`，并且调用的是 `RecordOpportunity`、`UpdateOpportunityDetails`、`AdvanceOpportunityStage`、`LinkCrmRelationships` 之一。同一身份触发的其他自动化（例如商务信号写下一步）按 MDN 写入处理。同步匹配到 MDN 登记的商机时跳过，不覆盖。
4. ★ **巡检给的 `indexStatus`。** 原定巡检给 `unmeasured`，但 `unmeasured` 已被“GSC 授权失效”告警规则用作筛选条件，所以改为 `unknown`。
5. ★ **地点和议程。** 飞书日历的更新命令不支持修改地点。MDN 的改期只发送新的时间，可附带标题和说明；地点和议程请直接在日历中修改，在 MDN 中修改会被拒绝，并提示到日历中修改。
6. **是否有外部参会人。** 行程数据里没有参会人名单，所以按保守规则判断：只有行程类型是内部会议、差旅或里程碑截止，并且没有关联组织时，才自动执行；其余情况一律先审批。没有对应日历事件的行程，拒绝改期并说明原因。
7. **合并后的名称。** 新增 MDN 字段 `mergedAliases`，记录合并进来的名称。按名称匹配组织的 7 处脚本统一改用同一个读取函数，同时读取 `aliases` 和 `mergedAliases`。
8. **会后跟进摘要。** 新字段名为 `followThroughSummary`。
9. **策略切换。** 新增上线脚本 `deploy/apply-field-authority.mjs`。默认只读，导出存有人工值的字段清单；加 `--apply` 才切换策略、安装对账规则并补全存量链接。现有部署脚本继续设置原来的策略，但每次都传完整映射。激活脚本不再通过 HTTP 设置 WebPage 的策略：本机引擎的 HTTP 接口不接受字段级映射，调用一次就会把它们清空。
10. **未解析的 ID。** 记在对账操作的返回结果里，随操作记录保存，不新增字段。

**已确认的事实**

- 管道每次运行都以运行时间作为观测时间，来源值没有变化时观测时间也会刷新。所以切换策略后，历史人工值会在下一次同步时让位于来源值，不需要另外清理。
- 引擎按数据源的 apiName 记录来源，所以来源优先级直接写数据源名。
- GSC 在 `NEUTRAL` 判定下检测到 noindex 时，会映射为 `noindex_intended`。

## 11. 实现记录（2026-12-11，MDNCompany 0.8.2）

实现时偏离或补充第 6、10 节的地方。标 ★ 的会改变行为，交负责人复核。

1. ★ **`WebPage.deployedSha` 归 MDN。** 第 10 节原定归站点巡检。但巡检看不到线上部署的 SHA：站点不发布构建 SHA，巡检只是把已有的值写回去。如果归巡检，页面上的 SHA 会停在旧值，增长发布的漂移检查会把每次新部署都判为漂移。所以 `ConfirmWebPageDeployment` 继续写这个字段，巡检不再输出它。以后要由巡检负责，需要站点先发布构建 SHA。
2. **拒绝原因的显示。** 守卫拒绝时抛出 `FieldAuthorityError`，消息写明负责方和修改位置。但引擎只把自己的错误类型转成 4xx，其他错误经 HTTP 和 MCP 一律返回 500 “Internal server error”，消息只出现在网关日志里。第 7 节“被拒绝时返回明确原因”要等引擎支持；本批不改引擎。
3. **对账结果。** 引擎把操作的结果固定解析为对象引用，所以 `ReconcileSourceLinks` 不能在结果里带回未解析的 ID（第 10 节第 10 条）。存量对账时，`apply-field-authority.mjs --apply` 在输出里列出未解析的 ID；规则触发的对账不记录。
4. **上线顺序。** 先安装 0.8.2，同时更新运行时权限矩阵和 `runtime/sync/` 下的脚本副本（新增的 `organization-names.mjs` 也要复制）；再运行 `--report`，由负责人逐条决定；然后运行 `--apply`；最后重新安装站点巡检抽取器。`indexStatus` 的来源优先级（GSC 先于巡检）必须先写进策略，否则巡检的 `unknown` 可能盖过 GSC 的 `indexed`，触发收录回退规则。
5. **合并名称的回填。** 旧的合并把名称写进了目标组织的 `aliases`。`--apply` 在切换 `Organization` 策略之前，把这些名称补进 `mergedAliases`。回填只与目标的 `name` 去重，所以与 CRM 别名重复的名称会冗余保留。回填失败时不切换策略。
6. **报告与策略的范围。** 报告和引擎策略只覆盖 `deriveEditPolicies()` 给出的 8 个类型。`Opportunity` 没有数据源，它的值（包括 CRM 同步写入的）都经操作写入，不受引擎策略影响，由守卫约束。
7. **观测时间（回答 6.7）。** 引擎每次收到数据行都会更新这一行的观测时间，值没变也一样。合成库用例验证了这一点：切换后 CRM 重新提交同一行，旧的人工名称让位于 CRM 的值。来源不再提交的行、或数据行里没有的字段，人工值会一直保留。第 10 节“不需要另外清理”只对来源会再次提交的行成立；其余人工值要清除的话，另行处理并取得批准。
8. **运行时副本。** `setup-local-resident.mjs` 的复制清单补上了 `organization-names.mjs`。这份清单在基线上就缺 `pii-sanitizer.mjs`、`personal-intake-action.mjs` 和 `../implementation.mjs`，本批没有补，相应测试里列明了这三项。
9. ★ **D1 回写只导出 CRM 对象。** `sync/extract-pipeline-inputs.mjs` 每 10 分钟把组织和人员导出为 `crm_organizations.csv`、`crm_persons.csv`，D1 管道每小时把它们写回 `CrmOrganizationSource`、`CrmPersonSource`。原来导出全部对象，包括 MDN 登记的。引擎策略按类型和字段设置，分不清来源对象和 MDN 登记的对象：切换到 `latest_value` 后，抽取之后、管道运行之前对 MDN 登记对象的修改，会被回写的旧值盖掉，而且不报错。第 6.5 节“写回 MDN 负责的字段不会造成覆盖”没有考虑到这一点。现在这两个文件只含 CRM 对象（ID 前缀与第 6.2 节的判定一致）。`--report` 列出回写文件里的 MDN 登记对象，还有的时候 `--apply` 拒绝执行。引擎只在来源提交新数据时重新解析对象，所以停止回写后，MDN 登记对象上的值不再被来源改动。
10. ★ **已保存的自动化。** 商机推进手册工作流的第二步原来给 CRM 商机写 `sourceVersion`；Q4 经营方案评估的三个方案原来改 CRM 商机的金额、币种、报价状态和赢率。装上 0.8.2 后，这些写入都会被守卫拒绝，评估套件失败，发布证明也不通过（第 3 节：不能破坏 Scenario 审阅流程）。现在手册只把商机标为待确认，版本记在它生成的 Evidence 上；三个方案只改 MDN 负责的阶段、下一步和到期日，金额以 CRM 为准，方案之间的金额差异体现在商业里程碑上。上线时要重新运行 `capabilities/provision-advanced-capabilities.mjs`，更新本机已保存的定义。
11. **改期的去重。** 同一行程改到同一时间时，只有外发单还没有结果（草稿、待审批、已批准、排队中）才沿用它；已发送、失败、被驳回或取消之后，再次申请会另开一张。原来一律沿用旧单：被驳回后重新申请、改回原时间后再改过去，都会静默返回旧单，日历不变。

PR #44 的回归验证覆盖以下入口：

- 关联行程改期把 `--calendar-id` 传入外发单。同步请求 ID 包含行程版本，网关可重放同一版本的请求，也能处理 A→B→A→B。运行 `node mdn-foundry/sync/verify-schedule-sync.mjs "$ENG" --linked-reschedule-only` 在临时库和桩日历上验证。
- 组织合并和历史回填共用名称去重规则。与目标 `aliases` 重复的名称继续留在 `mergedAliases`，供 CRM 别名移除后的沟通匹配使用。
- 会前简报、会后跟进上下文和物料需求读取 `followThroughSummary`，仍可读到旧纪要中的内嵌提案摘要。两处保存了同一提案时，简报与物料预览只展示一次。
- CRM CLI 直写与 D1 回写使用相同的来源身份规则。遇到同 `sourceId` 的 MDN 自建对象，直写使用匹配到的 CRM 身份或创建规范 CRM ID。运行 `node mdn-foundry/sync/verify-crm-sync.mjs "$ENG" --source-identity-only` 在临时库里验证入库、关系、已有 MDN 对象和重复同步。
