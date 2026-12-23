# MDNCompany 多云环境隔离验收

## 职责

| 归属 | 这条路径中的职责 |
| --- | --- |
| Apollo Infrastructure | 根据受管目标的云账户、位置、资源类型和不可变 ID 核对云端资源及健康状态。在实际调用适配器前后复查绑定。 |
| Apollo Delivery | 同一制品跨阶段晋级、重复请求核验、中断恢复、发布事件与回执。 |
| Foundry | 发布 Company 本体、校验业务写权限、保存组织对象及版本、提供只读 MCP 查询。 |
| Agent Stack | 通过授权的工具接口消费业务数据。此次由独立只读 MCP 客户端执行接口验证，未启动 Agent Stack、调用模型或授予云权限。 |
| MDNCompany | 确定登记组织的业务动作和对象验收条件，核对恢复前后的版本、对象标识、名称及修订。 |

## 运行

在可信本地工作树准备包含 Infrastructure 的 Apollo、已构建的 Foundry 引擎、另一版本的 Company 源码、Node 22.22.3 与本地 Docker 的 postgres:17 镜像。两个 Company 目录都需要具备 package-installation.mjs。输出目录应位于仓库外且尚不存在。

```sh
bash mdn-foundry/test/cloud-infra/rehearse.sh \
  "$APOLLO_DIR" "$FOUNDRY_ENGINE" "$OTHER_COMPANY_SOURCE" "$NEW_OUTPUT"
```

本分支的 Company 作为已核验基线，另一版本作为故障注入候选。脚本使用本机 Unix socket 和随机回环端口创建一次性 PostgreSQL，退出时停止容器。Apollo 子进程使用全新 HOME 和 PATH，仅能按名找到 Node 及两个限定命令的云端模拟程序。输入目录会执行本地代码，仅限受信任的构建与源码。

## 如何判断

- 控制器通过两条独立的开发、预发布路径晋级同一份基线制品。虚拟机为 ECS 到 Compute Engine，集群为 ACK 到 GKE。四种云端 API 返回均为合成数据。目标使用演练适配器与独立的本地存储，不连接 SSH、Kubernetes 或云账户。
- 每个目标用真实 Foundry 引擎发布本体并执行 RegisterOrganization。只读身份通过 query_ontology 回读对象。资源 ID 变化必须在调用适配器前失败，复原后重复提交只执行核验。
- ECS 演练目标切到候选版后故意丢失回执。模拟身份漂移时禁止恢复。身份复原后恢复原制品和原数据库 schema，并从控制器状态入口再读一次。候选和基线使用隔离的 schema，此项只验证版本和数据指针恢复，不代表生产数据库迁移、业务数据回灌或真实跨云容灾已通过。
- 退出码为零且存在 result.json 才算成功。targets 记录四份发布回执，recovery 保存故障前后版本和事件。probes.jsonl 与 operations.jsonl 保存实际探测参数、演练适配器操作和回读结果。全部数据为合成样本，不能用作生产发布授权。
