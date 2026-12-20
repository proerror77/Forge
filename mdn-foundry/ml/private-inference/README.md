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
