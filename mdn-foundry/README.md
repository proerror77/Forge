# MDN Foundry 公司经营与项目交付

以现有 MDN Foundry Engine、SDK 和 Workbench 承载独立的 `MDNCompany` Ontology。首位操作者用它查看已经作出的承诺、下一步、阻塞和验收依据。Forge 私有仓库持有业务定义及安装验证，Foundry 引擎沿用自己的发行和升级流程。[领域术语](CONTEXT.md)

## 系统边界

```mermaid
flowchart LR
    Operator["经营操作者 / Foundry Workbench"] --> Gateway["MDN Foundry Gateway"]
    PA["Dots / Grok / Hermes · 后续接入"] -.-> Gateway
    Gateway --> Company["MDNCompany · 公司经营本体"]
    Company --> Store[("公司安装专属 PostgreSQL")]
    Company --> Runtime["Action / Functions / Machinery"]
    CRM["Operation Forge CRM · 已有客户与商机"] -.-> Import["带版本的来源映射"]
    Files["Forge · 合同、交付索引和验收记录"] -.-> Import
    Eigos["EIGOS 独立业务本体"] -.-> Summary["获准发布的项目摘要"]
    Client["客户项目独立业务本体"] -.-> Summary
    Summary -.-> Import
    Import -.-> Company
```

| 边界 | 管理范围 |
| --- | --- |
| 公司经营 | 客户与联系人角色、商机、公司目标、项目、承诺、交付、商业节点、公司资产。公司负责人协调跨项目投入和优先级。 |
| 项目业务 | 各项目独立管理业务对象、规则、凭据、文件、索引和 Agent 记忆。公司侧以获准披露的项目摘要跟踪进展。 |
| 个人私域 | 独立保管私人事项。规划需要时由本人提供获准使用的可用时间等摘要。 |

首版公司安装采用独立数据库和发布。EIGOS 与客户环境各自保留发布、身份及运行时配置。公司项目分别记录业务所有者、委托方、执行方、主负责人、数据披露与 IP 复用约定；首版代码覆盖业务所有者、主负责人和项目类型。Forge Landing page 进入资产台账时使用其实际网站身份，Operation Forge CRM 以单独来源登记，EIGOS 以自有产品登记。

## 第一条可执行链路

`Project → Commitment → DeliverableVersion → AcceptanceReview`。范围确认、内部验证和验收结论分别关联证据。验收结论同时绑定当时的验收标准和具体提交版本。

| Action | 提交与读回 |
| --- | --- |
| `RegisterProject` | 登记项目类别、目标、业务所有者和主负责人。 |
| `RecordCommitment` | 在项目下登记已确认的承诺，同时创建单项验收标准和范围来源。 |
| `SubmitDeliverable` | 锁定操作者读取的承诺修订，登记唯一的制品版本和内部验证来源，承诺进入待验收。 |
| `RecordAcceptance` | 由操作者登记已取得的结论、实际确认人、确认权依据及独立来源。仅当前待验收版本可进入已兑现或需修改。 |

需要修改时保留原有版本及结论，后续提交必须使用新版本。Foundry 在提交内重验条件，原子写入对象、关系和 Action 回执，并从已提交的状态编辑生成 Machinery 日志。相同请求键与输入读回原结果，修订或请求键发生冲突时返回 409。首版采用一个合同标准、一次提交一个结论的粒度。确认人和来源由操作者提供并负责核对；引擎检查版本、一致性和来源区分。

## 经营数据接入顺序

| 来源 | 落点和核对规则 |
| --- | --- |
| Operation Forge CRM 的 `Account`、`Partner`、`Contact`、`Opportunity`、`Activity` | 保留已有稳定来源标识，映射到组织、人员、业务角色、商机和接触证据。归并依据使用原始标识或确认过的匹配决定。 |
| CRM 的 `Delivery` | 先登记为候选项目引用。以已确认范围和交付索引解析交付物、承诺及版本。 |
| Forge 当前合同和交付索引 | 用合同/SOW 和变更单确认范围。D 编号对应交付物及制品，E 对应内部验证，A 对应验收结论，P 和 H 作为相应的学习与交接记录。 |
| 飞书、GitHub、生产部署回执 | 飞书承载协作和投影，原始记录可作来源。合并和部署各自证明代码与环境事实。验收判断采用约定的确认依据。 |
| EIGOS 与客户项目 | 项目方按授权发布摘要，标明来源安装、Ontology、对象标识、版本、事实时间、披露级别和证据引用。重试按来源与版本去重，过期或撤销有可读状态。 |

先生成只读核对结果，逐项复查归属、版本、来源映射、缺失和冲突。正式接入时对每类对象明确生效的写入权与切换点。同一事实通过一个写入入口提交，其他界面读取经授权的投影。经营摘要保留来源与有效时间，关注到期、阻塞、待决和缺证据的记录。

## 后续落地顺序

1. **台账核对**。用一条已有明确范围和历史证据的客户闭环验证映射，再登记 Forge Landing page 和 EIGOS 自有资产或产品目标。核对早期商机、研究与正式项目的归属。
2. **经营查询**。补上商机角色、工作项、依赖、待决事项和资产复用条件。首页可按项目批量读到承诺、阻塞、证据与负责人的摘要。商务、实施、部署、验收和款项各从对应事实推导。
3. **PA 接入**。先让 Dots、Grok、Hermes 分别用获准的 MCP 或 SDK 身份读取在办承诺，核对各入口返回相同的版本和证据。写权限在服务端按 Action 和执行身份配置。客户验收登记只给获准的经营操作者，对外发送、商业条件变更、生产发布沿用各自授权。
4. **团队协作与经营扩展**。验证公司共享记录的项目级读写、撤权和不同身份审计，再接多成员、商业节点与资源安排。使用明确的摘要授权实现跨项目协调，按真实查询负载评估索引和投影。

首版部署对象是单一经营操作者的隔离试点。多成员共享、真实数据迁移、PA 授权、对外副作用和生产安装各自需要单独验证。

## 用 Foundry 验证

首版核对的引擎为 Foundry 0.2.1，源码提交 `f785af432a5e50a92dd0abb83ab495e3d583f7fe`。在该提交用 Node.js 22.22.3 执行 `npm ci`、`npm run check`、`npm run build`。[Foundry 引擎源码](https://github.com/proerror77/MDN-Man-Do-Nothing-Foundry/tree/f785af432a5e50a92dd0abb83ab495e3d583f7fe)

从 Forge 仓库根目录打包，输出目录使用临时目录。打包器调用引擎的定义模型和 Machinery 日志生成器生成 `installation.json`，清单固定业务定义摘要与实现文件哈希。

```sh
node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$MDN_PACKAGE_DIR"
EIGOS_SOLUTION_MANIFEST="$MDN_PACKAGE_DIR/installation.json" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check
```

`FOUNDRY_ENGINE_DIR` 指向 Foundry 的 `dist/engine`，`MDN_PACKAGE_DIR` 使用绝对路径。验证脚本使用同一个引擎、暂存安装清单和回环地址的临时 PostgreSQL 17，发布到随机测试 schema，从实际 Gateway HTTP 入口读写，并在退出时清理。

```sh
node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"
```

运行前将 `MDN_TEST_DATABASE_URL` 指向回环地址的临时测试库，测试库口令使用 `synthetic-only`。用例使用合成数据，覆盖登录与授权、不同 owner 隔离、内部证据冒充验收、旧版本验收、修订冲突、并发提交、请求重放和 Machinery 日志读回。
