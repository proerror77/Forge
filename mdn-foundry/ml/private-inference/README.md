# MDNCompany 私有推理隔离演练

本目录独立使用手工编写的合成样本。不会连接常驻服务、读取客户数据、调用付费模型、写回商机或外发消息。不要把这里的适配器、授权、密钥或登记库导入生产。原有双轨评分训练仍只允许使用经授权的真实数据。

## 运行

使用 Node 22.22.3 和可信本地构建。Foundry 需编译包含 `packages/runtime/private-inference.js` 的引擎目录。Apollo 源码根目录需有 `private-inference.mjs`。Agent Stack 的 `cargo build --locked -p mdn-private-inference` 产出本机可执行程序。输出位置必须为工作树外尚不存在的目录。演练会复制和执行该程序。

```sh
node --test mdn-foundry/ml/private-inference/private-inference.test.mjs
node mdn-foundry/ml/private-inference/rehearse.mjs \
  "$FOUNDRY_ENGINE" "$APOLLO_DIR" "$AGENTS_BINARY" "$NEW_OUTPUT"
```

## 验收

- MDNCompany 使用合成裁定、理由和隔离的客户组，训练共享线性基座上的两个秩一适配器。每个任务以相同的四条留出样本比较基座与适配器。几条样本仅验证训练和路由。评分中的概率来自两类分数的归一化，未经真实业务校准。
- Foundry 在本地 SQLite 登记版本和合成授权，检查缺少授权、适配器错配、撤销后查询和回执拒绝。授权由本次演练生成，无法证明实际人工批准。此脚本不访问生产或 PostgreSQL 网关。
- Apollo 使用临时密钥为离线包签名，验证预热、切换、第二版注入延迟超限、恢复旧版和重新调用。记录实际测量与注入标记。门限仅适用于本地演练。
- Agent Stack 在单次进程内接收交错任务，逐请求核对标识、适配器、版本和分类。使用 CPU 与标准输入输出，耗时包含进程启动。MDNCompany 在合成对象图上调用已注册的两项业务评分处理器，由本地桥接器触发推理并复核回执。生产网络隔离、多机调度和 GPU 大模型性能均未在此验证。

成功时读取 `summary.json`。其中 `initial` 与 `afterRollback` 对应两次独立业务回读。授权、纠错和评测文件与版本目录并列。仅供隔离审计的 `release.sqlite` 保存撤销前快照，`revocation.sqlite` 为执行撤销后的原库。缺少最终报告或进程非零退出均表示未通过。

## 原生网关与 PostgreSQL 复核

先运行上面的隔离演练。准备本机 Docker Unix 套接字与已缓存的 postgres:17 镜像。新输出目录必须位于工作树外。Company 源码参数指向可信版本的 mdn-foundry，推理程序参数指向独立的可信构建，不能使用待核查的安装副本。

```sh
bash mdn-foundry/ml/private-inference/rehearse-native.sh \
  "$FOUNDRY_ENGINE" "$COMPANY_SOURCE" "$NEW_OUTPUT" "$AGENTS_BINARY" "$NEW_PG_OUTPUT"
```

脚本仅在本机创建临时 PostgreSQL 和回环网关，结束时停止并移除容器。独立重建合成 v1 包与授权，校验回退后的活动目录和可信程序摘要，使用全新的隔离登记库。它不复用已撤销的登记库，也不代表线上授权恢复。

CRM 同步身份导入合成商机，普通操作身份执行两项评分动作。检查业务对象、计算调用和推理回执中的 ID、标签及模型版本。随后执行咨询驳回、商机推进和模拟已回复记录，核对三条结果及再次对账零新增。脚本不向客户发送消息。

仅对本次合成驳回执行模拟裁定。adjudicated.json 保存带原调用和结果标识的训练输入，unpublished.json 保存重新训练的候选参数。result.json 记录回执及摘要。候选不会注册、授权或切换到服务，合成留出集表现不能证明实际客户效果。

验收还要求实际对账成功，待补写、失败和新增三项计数都为零，结果保存在 reconciliation。随后用同一可信推理程序离线重放原裁定文本和四条留出样本。candidate.correctionCheck 对比原标签、重训后标签及正类概率。当前文本仅命中“报价”，重训后仍被判为销售线索。即使四条留出样本全部正确，原误报未纠正也会返回 blocked_correction。演练成功表示该拦截生效，候选不具备晋级资格。
