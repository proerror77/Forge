# 已登记页面 HTTP 观测升级

## 变更范围

旧版 `pipe-mdn-site-crawl@1.0.0` 先后隔离 canonical 和 hreflang 失败行，随后只允许 200。404 没有可核验的 HTML，旧行进入隔离区，页面仍可能展示上次成功的 200。保留这些原始行和全部历史。不得把网页 404 改成 200，不得据此推断 GSC 已取消收录。

候选 `registeredCrawlPipeline()` 生成独立的 1.1.0 定义，沿用原数据源、连接和业务主键。常规采集只对已登记的页面、未跳转且 URL 完全匹配的 GET 记录 `httpObservedAt`。首次升级须重新采集，不可给旧 CSV 人工补时间。相同语义复读保留时间，网络失败、跳转、没有 HTML 的 200 或未观测时不能证明恢复。404 不要求响应正文。200 仍须同时通过 canonical 和 hreflang。采集信任边界是受控的只写入该 CSV 的本机采集器及其原生快照，单独的 CSV 不能证明请求确实发出。不要允许第三方提交或改写输入。

本体函数先核对当前可见的 URL 主记录、ID、页面属性和来源，再验证时序。仅在具备完整 WebPage 读取权限的原排程身份下使用。404 不修改搜索索引结果。标签观测由 `htmlSignalsMeasured` 标明。手动登记时旧标签值可能保留于底层编辑记录，测量标记为 false 时不能使用。此时 `ListWebPages` 隐藏旧标签，`GetSeoGeoOpsOverview.bottlenecks.httpNotFound` 按 URL 主记录显示本地告警。重复观测不会产生新告警或消息。仅新一次通过完整校验的 200 可以解除该 HTTP 告警。独立采集校验仍拒绝为异常站点签发健康证明。

200 页面直接声明 robots noindex 时，巡检源记录 `noindex_intended`。未取得 GSC 结果时可见该值，之后移除标签只恢复为 `unknown`。若同时存在 GSC 观测，保留两条来源记录，最终搜索状态仍以 GSC 为先。

`rule-seo-index-regression` 增加对 `httpStatus` 和 `htmlSignalsMeasured` 的监听。在 404 期间，即使 GSC 先更新为 indexed，旧的 canonical 值也不能解除依赖。页面恢复 200 且标签重新通过校验时，规则重新判断依赖。

## 受控安装顺序

1. 核对同一已签名安装及其 WebPage 字段策略。先停止本条排程和定时采集，排空该源的所有构建与索引。留存本体、策略、排程、连接、健康检查、输入摘要、发布和草稿的原始读回。发现重名、并发变更、未处理事务或缺少完整读取权限则停止。
2. 在隔离库发布候选本体与实现，按 `deriveEditPolicies()` 只比较 WebPage 完整策略。确保保持 `latest_value` 与 `WebPageGscSyncSource` 对 `indexStatus` 的第一优先级。若已有自定义优先级，不允许以默认替换。引擎按完整策略写回，禁止局部覆盖。不得重跑原 SEO 安装器。冻结上述规则后使用 `inspect-frozen-rule-plan.mjs` 预检，原监听必须严格为 `indexStatus, canonicalOk` 或再加 `pageRole`。仅通过受控迁移切换到含这三项和两个新增字段的监听，保留游标、历史和冻结状态。回退必须匹配同一前像及相邻版本。
3. 先验证新采集器和本体，再经原生 `register_pipeline` 登记候选并比较定义摘要。触发器会选择最高版本，移交前须保持采集暂停。以新快照执行 `preview_pipeline`，逐个核对两条 404 的路径、ID、原时间、状态和归属，其余页面不得被意外重分类。歧义保留隔离，禁止重放旧隔离记录。
4. 仅经已授权发布流程进行切换。以 `run_pipeline` 提交同一快照，独立确认每笔索引均 applied、WebPage 字段及本地告警、原 GSC 状态、原审批和业务版本不漂移。旧排程保持停用，新排程沿用原间隔、模式、身份及跳过未变输入策略。新健康检查保持原阈值，重新固定新版本的采集核验绑定。不得同时启动新旧排程。未通过时保持暂停。
5. 回退时先冻结采集和新排程、排空并核对期间写入。用原生回退流程恢复原版本、原字段策略和旧排程。采集触发器按名称取最高版本，因此旧采集仅在已核实其触发目标为原管道 ID 时才可恢复，否则保持暂停。不可删除新流水、覆盖业务对象、恢复整库或用旧状态消除告警。

## 隔离核验

在 mdn-foundry 下运行以下命令。PG17 脚本要求预先存在本地 PostgreSQL 17 和 Node 22 镜像。它新建断网测试库，挂载只读源码与独立引擎包，使用合成页面和临时输入。它不读取真实凭证，不更改官网。

```sh
node --test deploy/registered-crawl.test.mjs
MDN_FOUNDRY_ROOT=/path/to/standalone-foundry bash deploy/test-registered-crawl-pg17.sh
```
