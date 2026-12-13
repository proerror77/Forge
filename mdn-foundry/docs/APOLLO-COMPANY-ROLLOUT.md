# MDNCompany Apollo 隔离发布入口

`deploy/mdn-company-apollo-rollout.mjs` 接受 `preflight`、`apply`、`verify` 和 `restore`。把 Apollo 提供的 `mdn-company-rollout-v1` JSON 写到标准输入，每次调用返回一行 JSON。入口需要 Node.js 22.22.3 以及 Foundry #108 的对齐、回补接口。隔离使用已有的 isolated 配置。生产使用经操作者批准的独立模式，并把归档摘要与原基线钉在私有配置中。

## 文件和配置

- 配置 `mdn-company-apollo-rollout.config.json` 与部署者安装的可执行文件同目录。提供 `protocol`、`target`、`identity`、`residentOrigin`、`omcpOrigin`、`previousMaintenanceOrigin`、`candidateMaintenanceOrigin`、`maintenanceOrigin`。OMCP 可使用同一个 resident 上游。维护 origin 必须为独立回环监听，候选和旧绑定各用一个宿主。独立读取可复用其中一个维护宿主。
- 隔离模式继续使用 `isolated:true`。生产设置 `mode:"production"`，不设置 `isolated`。生产目录、配置与凭据文件须由当前运行账户独占访问。主机审批文件不进入归档。
- 生产配置增加 `production:{archiveDigest,backup:{path,sha256,manifestPath,manifestSha256,dumpPath},baseline:{workshop,resident}}`。archiveDigest 是经 Apollo 验签的完整归档 SHA。backup 固定操作员可信清单、实际 dump 和隔离恢复回执。入口核对三份文件的摘要和实际恢复的数据库身份、schema、安装锚与原发布。baseline 是已批准的 Workshop 和 resident 实际读回，保留两个不同的发布指针。生产入口验证这些值，然后保留既有实际读回、对齐和恢复守卫。首次申请需匹配批准的原基线，已提交 rollout 按持久日志继续核验原审批。隔离日志不可接到生产模式。
- 通过 `residentTokenFile`、`omcpTokenFile` 和可选 `maintenanceTokenFile` 指向本地凭据文件。维护宿主以现有 owner 作用域执行，通过 Foundry 的 catalog 授权提交发布。先应用存储 expand。正式 resident 仍在重启前校验安装定义和运行时绑定。
- 配置绝对路径 `previousSlot`、`activeSlot`、`stateDirectory` 和 `restartCommand`。状态目录权限为 0700。部署者安装的重启命令接收已核对的版本目录，须按该目录加载 resident、OMCP 及同步副本并保留原有启动校验。运行器只写入每个 digest 的版本目录和本地日志，并切换 `activeSlot` 符号链接。实际进程读回仍需通过。归档内没有可供运行器执行的启动命令。
- Apollo 签名覆盖候选 Solution、实现文件、运行时归档及 `alignmentProof:{file,sha256,packageDigest,rollbackRuntimeId,implementationSha256}`。运行器收到的 ABI 把 `file` 转成绝对 `path`，把 `implementationSha256` 传作 `implementationDigest`。原证明是只含 resident 定义和客户参数的 sealed Solution。原 overlay 的字节摘要进入运行时文件，后续对照原 Workshop 收据的 overlay digest。
- `runtimePath` 指向签名的 `mdn-company-runtime-files-v1` JSON。顶层包含 `format`、`overlaySha256`、`files`。 `files` 是角色固定的相对路径到 Base64 字节的映射，须与配置 `runtimeFiles` 一致，至少包括权限矩阵、OMCP gateway 与 app scopes。网关的 OAuth 模块和所需同步脚本一起列入。安装定义与实现从已校验的 Solution 和实现文件构造。

## 调用与回执

```sh
/path/to/mdn-company-apollo-rollout.mjs preflight < request.json
/path/to/mdn-company-apollo-rollout.mjs apply < request.json
/path/to/mdn-company-apollo-rollout.mjs verify < request.json
/path/to/mdn-company-apollo-rollout.mjs restore < request.json
```

每份请求包含 `protocol`、`target`、`digest`、`identity`、`expected`、`packagePath`、`implementationPath`、`runtimePath`、`overlayPath`、`baseline`、`alignmentProof`、`maintenance:{origin}` 和 `rollback`。identity 固定原 Workshop `installationId` 与客户、owner、Ontology、Solution。baseline 保留 Workshop、resident、OMCP、effective 和原生 alignment。expected 包含候选版本、packageDigest、definitionDigest、实现文件 implementationDigest、Foundry runtimeId 和 runtimeSha256。

生产维护宿主需用自己的实际数据库池挂载 `mountCompanyCatalogProbe`（`mdn-company-catalog-probe.mjs`），使用相同维护 Bearer 和实际 catalog role。探针在只读事务检查角色切换、catalog 权限（含 `tasks`、`index_transactions`、`workflow_runs`、`action_effects`）、RLS、实际数据库身份，并返回与 `restart-runtime.mjs` 同口径的 `runtimeQueue` 阻塞计数。runner 还在两个绑定上分别读取 `workbench_access`，要求同时具备 edit/manage 和写 scope。缺探针、缺队列可见性、任一权限未验证或存在未排空队列阻塞项（`RUNTIME_QUEUE_NOT_EMPTY`）时，`preflight`、`apply` 与 `restore` 在调用 Foundry 准备与激活之前即失败关闭，绝不取消任何未执行 `workflow_runs`。

> **存量生产库上线前置条件**：若现网数据库的 `FOUNDRY_CATALOG_ROLE` 是在引入 `action_effects` 队列检查之前（Forge #51 之前）预置的，部署新版探针与运行器前必须先对该角色执行 `GRANT SELECT ON <schema>.action_effects TO <FOUNDRY_CATALOG_ROLE>;`（例如 `eigos_v030.action_effects`）；否则 `preflight`、`apply` 与 `restore`（回滚）均会安全失败关闭并返回 `MAINTENANCE_CATALOG_PERMISSION_DENIED`。

可选在私有配置中设置 `auditLogPath`（须位于 `stateDirectory` 之外的绝对路径，生产模式下目录与文件均为当前账户 `0700`/`0600` 独占），每次阶段执行与拒绝（含 `STALE_CASE_EVIDENCE`、`RECOVERY_EVALUATION_GUARD_MISMATCH`、`SOLUTION_EVALUATION_STALE`、`RUNTIME_QUEUE_NOT_EMPTY` 等机器原因及 `foundryStatus`）会以 `O_APPEND | O_NOFOLLOW` 写入脱敏 NDJSON 审计记录，原日志与失败收据字节不变。若审计文件写入失败（如 `EACCES`、`ENOSPC`、`ELOOP` 或权限中途变化），运行器不会吞掉已提交回执或真实阻断原因，仍按原退出码（`0`/`2`）完整输出主 JSON 回执并附加脱敏的 `auditWriteFailed:true` 与 `auditErrorCode`，同时向 `stderr` 输出不含路径与密钥的脱敏告警。

### 发布评估

当 MDNCompany 使用 `mdn-company-release-gate-v1` 和 `mdn-company-scenario-eval-suite-v1` 时，两套维护宿主各调用 `bindCompanyReleaseEvaluation`，并把返回的 capabilities 交给自己的 Foundry `createHostApp`。传入该宿主已加载的 installation、同份密封 manifest 的绝对路径、实际 db、引擎 `implementationDigest()` 和 `computeOntologyRuntimeId`。随后调用同一模块的 `mountCompanyReleaseEvaluation`，传入 host、返回的绑定证据、现有维护 Bearer 和验证器、该 installation 的 runtimeId，以及该引擎导出的 Access、CandidateBundles、Objects 和 ObjectSets。只在已授权的公司回环维护宿主挂载。

部署者从私有审批配置传入评估计划 `{owner,customerId,organizationId?,dataBasis:"current-projection",suites:[{name,id,revision,trialDigest,setId,setRevision,setDigest}]}`。两项必须分别固定经营计划和 SEO/GEO 的已审查保存套件。trialDigest 是数据库中保存的 body 的 `evaluationDigest`，setDigest 是该 Object Set 的 expression 摘要。批准前检查套件时钟、预期断言、数据范围和候选/回补行为。把两宿主共同使用的计划摘要写入运行器私有配置的 `production.evaluationPlanDigest`，初次执行和后续恢复都须匹配该摘要。签名归档不能修改这个计划或提供维护宿主代码。

生产批准必须显式选择评估计划摘要，或在没有 release 和 bundle 策略的目标上选择 `evaluationPlanDigest:null`。存在已批准摘要时，预检、apply 与 restore 都要求现网保留上述 release 策略和两条 bundle 策略，以及本部署审查过的空 bundle policy config。

维护宿主使用原生事务证据接口。用同一维护 Bearer 和组织作用域提供 `nativeService(name, body)`，由宿主转调本身的 Foundry 服务。runner 对两宿主分别调用 `workbench_access` 的 `{solutionEvaluation:true}`，核对原生合同、owner、actor、runtimeId 和当前发布。带组织作用域时，生产批准需另固定 `production.evaluationActor`。缺事务证据能力、权限或支持的引擎时，受控请求在预备前拒绝。

runner 根据两宿主读回的计划，向准备动作提交 `evaluationPlanDigest`、实际 bundle policy 完整读回的 canonical SHA-256 `evaluationPolicyDigest` 及两套 `evaluationSuites`。评估入口核对实际准备发布与 bundle、密封实现、套件原始内容、动态集合成员和证据修订，再把 `{release,installationId,suite:{id,revision}}` 交给原生离线 Scenario trial。它核对每个分支的 Action、业务断言的期望值和实际值、完整指标与冲突状态，记录原生 evidenceId、输入和试验摘要。runner 验证两套回执、写入两类 bundle attestation 并重读原生 gate，正式激活提交该安装的原生 `evaluationEvidenceIds`。回补独立使用旧宿主和回补 bundle。原生 `SOLUTION_EVALUATION_STALE` 保留可重评状态，只有实际回补数据冲突经独立候选读回后才进入受保护暂停。

保存套件的 `evaluatedAt` 只控制离线分支的时钟。原生 prepared trial 会读取候选当前投影，无法载入原时点的完整授权图。保存套件仍固定旧时点时，入口阻断。集合按 Foundry 同快照模式解析，包括嵌套保存集合。需要独立事务的 Machinery analysis 表达式在预检拒绝。成功的离线 trial 不产生有名套件的运行号。生产套件更新需要已批准的新证据定义与业务断言，保全原套件及回执。

备份清单形式为 `{format:"mdn-company-schema-backup-v1",schema:"eigos_v030",target,installationId,storageId,dumpSha256,baseline:{workshop,resident}}`。用已验证 dump 的实际 SHA 和发布前读回生成该私有清单，再运行以下签发命令。验收器关闭网络，在临时 PostgreSQL 中恢复 dump。只有 pg_restore 成功且数据库自己的只读查询与清单完全相符，才创建新回执文件。

```sh
node mdn-foundry/deploy/verify-mdn-company-backup.mjs manifest.json eigos_v030.pgdump restore-receipt.json
```

- `preflight` 零写。迁移 API 和独立活跃 release 核对通过才返回 `status: ready` 与 `maintenance:{origin,storageMigrationApplied:true}`。
- `apply` 保存原安装锚与实际 baseline。发现错位时通过原 sealed proof 对齐，独立读取对齐回执，再按原锚和 alignment bundle 准备、核对门禁并激活。提交收据后按有权的指针同步运行时。响应 `applied` 带安装 ID、release、bundleDigest、活跃文件 SHA 和原生 alignment。
- `verify` 通过真实 resident/OMCP 读取版本、release 和 runtime ID，核对激活收据及实际文件，响应 `verified`。
- `restore` 用本 digest 日志中确切的候选安装、release 和 bundle 调用 `prepare_solution_rollback`，经门禁后激活并验证同家谱后继收据。响应 `restored` 带后继安装、release、bundleDigest、实现 SHA、targetRelease、alignment 和 Foundry 原生 rollback。
- 回补受到 Foundry 409 保护时，从独立维护宿主确认候选仍活跃，保持候选和数据，返回 exit 2、`status:blocked`、`reason:FOUNDRY_ROLLBACK_CONFLICT`、`foundryStatus:409`、`source:{installationId,release,bundleDigest}`。再次调用同 digest 只读回该状态。未知漂移走失败回执。

### 准备响应丢失后的受权恢复

Apollo 的受权恢复请求可在原 `mdn-company-rollout-v1` 请求中增加 `recovery:{installationId,release,bundleDigest}`。三个值来自独立读回的唯一原生 `upgrade_prepared` 收据。仅在采用已批准评估计划的生产模式下接受。原签名归档、目标、摘要、身份、已批准原基线和评估计划沿用首次发布，`baseline` 带最新独立读回的 `alignment` 与 `effective`。部署者更新受信的主机运行器，归档和签名保持原样。

恢复 `preflight` 零写核对旧活跃槽、原安装锚、维护宿主权限、原生准备收据及 bundle、评估 guard 与已有日志。返回 `ready` 时原样回显 `recovery`。恢复 `apply` 持同一日志锁完成复核并保存读回的准备收据，然后对这份收据运行原生评估、门禁和激活。成功返回 `applied` 并原样回显 `recovery`。无唯一可信准备收据、曾激活、槽位发生变化或受保护冲突时阻断。Apollo 在回显后独立验证实际状态。

部署者在两个维护宿主上加载 Foundry 单独校验的 `prepared-solution-recovery.mjs` 扩展，并在运行器私有配置固定 `production.recoveryEngineCoreDigest`。两宿主都须通过原生 `prepared_solution_recovery_capability` 回读合同、作用域、操作者、原活跃发布、各自 runtime ID 和同一份 Engine 摘要，缺扩展或绑定不符时拒绝。获批恢复只调用 `activate_prepared_solution_recovery`，由 Foundry 在原生发布事务锁内再次校验准备收据唯一性并执行原生评估与门禁验证。原生 `SOLUTION_PREPARED_RECOVERY_CONFLICT` 原样作为 409 阻断回执。

两类原生 prepare 调用各有 30 秒 HTTP 预算。常规读回仍为 5 秒，评估及重启仍为 45 秒。prepare 请求失败回执带 `failedStage`，并使用去敏的原生机器原因或请求错误分类。操作员根据独立读回的收据和原暂停记录决定是否走受权恢复。

### 失效准备收据的受控替代（`supersede-prepared`）

当唯一 `upgrade_prepared` 收据因正常业务写入导致已钉死的评估套件证据陈旧（`409 STALE_CASE_EVIDENCE` / `RECOVERY_EVALUATION_GUARD_MISMATCH` / `409 SOLUTION_EVALUATION_STALE`）而永久无法合法激活时，不可修改原失败收据或绕过评估守卫。操作员经独立审批后，可调用 `supersede-prepared` 阶段并传入 `supersedePrepared:{installationId,release,bundleDigest,expectedEvaluationPlanDigest,reason,approvedBy?}`：

- 要求生产模式、未激活原日志与双维护宿主 `prepared_solution_recovery_capability` 同时返回 `supportsSupersedePrepared:true`（否则阻断返回 `NATIVE_PREPARED_SUPERSEDE_UNAVAILABLE`）。
- 持同一 `rollout-lock.sqlite` 锁复核原基线、未激活状态、唯一 `upgrade_prepared` 收据及精确 `expectedEvaluationPlanDigest`，调用 Foundry 原生 `supersede_prepared_solution_upgrade`，随后独立回读确认原收据与绑定 bundle 均进入 `superseded`（原 ID、release、bundleDigest 与 `evaluationGuard` 完整保留并附带 `supersededPrepared` 审计信息，且 `upgrade_prepared` 数量归零、活跃发布未变）。
- 将原预激活日志按字节原子归档至 `<stateDirectory>/<digest>.superseded-<installationId>.json`（零删除、支持幂等重试），释放 `<digest>.json` 槽位；操作员随后保存新评估套件修订、更新私有 `evaluationPlanDigest`，即可使用**同一份签名归档**重新执行正常 `preflight` / `apply` / `verify`。

## 隔离重现

`test/verify-mdn-company-apollo-rollout.mjs` 需要 0.20.2 与 #108 的编译产物、旧 0.7.2 Workshop 包、0.8.1 resident 文件、已验 0.8.3 候选以及原 overlay。使用临时 PostgreSQL 和回环端口。运行时角色 NOBYPASSRLS，catalog 通过独立角色授权。入口由测试作为子进程调用，找到真实新版本文件后，通过保留启动校验的进程加载实际 resident 和 OMCP 代码。

准备响应丢失的回归使用支持原生评估的 Engine 和配套维护扩展。为隔离测试设置 `MDN_TEST_RELEASE_POLICY=1`、`MDN_TEST_PREACTIVATION_RECOVERY=socket` 或 `timeout`，以及指向已校验扩展的 `MDN_TEST_PREPARED_RECOVERY_EXTENSION`。测试验证任一宿主缺扩展时拒绝，并从实际原生回执确认恢复只复用一次准备收据及提交的评估证据。

演练覆盖旧存储 expand、缺 API 阻断、零写预检、签名证明校验、真实错位对齐、激活后重启故障、同 digest 修复、双 Link 名读取、受控后继回补以及回补冲突后的独立数据读回。规则与字段权威保持独立，历史资产日期继续受保护。

## 同进程托管的运行时绑定

Gateway 和异步角色分别打开数据库连接。Worker/Indexer 在实际引擎连接组装能力前注册每个 Ontology 的运行时 ID，并发出 resident_runtime_bindings 日志。启动预检连接上的映射不能替代常驻连接。共享切换时仍需先使 MondayV2 的发布与目标引擎匹配，并保留其 legacy 规则路径。

真实进程回归使用 Node、临时 PostgreSQL 和已打包的定义。运行时需要以下软件制品。

```sh
MDN_TEST_DATABASE_URL=postgres://postgres:synthetic-only@127.0.0.1:<test-port>/postgres \
  node mdn-foundry/test/verify-resident-process-bindings.mjs \
  <target-engine> <previous-engine> <company-manifest> <monday-manifest>
```

回归从实际 Gateway、Worker、Indexer 的连接读取两个本体的运行时 ID，验证 Monday 旧草稿规则生成可回读的合成结果，并检查历史模型及跨租户请求仍被拒绝。
