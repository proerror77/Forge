# 微信消息候选补录

当会话时间继续更新、正文停滞，或采集器报告未知分片时，用这个脚本找出已有备用文件里能补回的消息。脚本只读取本地文件。没有独立来源时，它不能恢复未读到的正文。

## 可选的守护进程补读

现有主机的适配器由运维手工管理。仅在当前账号已运行微信读取守护进程、已有
`~/.mdn-company/runtime/wx-reader-0.6.4` 和 `~/.wx-cli/daemon.sock` 时启用。
在 Forge 根目录核对现有文件并备份后，按主机发布流程安装或更新适配器。

```sh
install -m 700 mdn-foundry/deploy/wx-collector-daemon-only "$HOME/.mdn-company/runtime/wx-collector-daemon-only"
```

公司采集入口 `run-channel-extract.sh` 检测到可执行的适配器后，在同一轮采集中仅使用已有缓存和守护进程。
会话时间仍领先时，按会话最多补读 100 条索引文字或可读分享内容。触及上限的会话计入 `channelMeta.wechat.limitedChatCount`，按部分覆盖处理。无需增加定时任务。
从共享快照的 `channelMeta.wechat.daemonSearch` 核对补读、失败和发件人不明的计数。
群聊中与本人同名的发言跳过。无法读取的分片和未索引的媒体仍需独立来源核账。

## 操作

先运行检查。默认读取当前用户的公司采集快照。

```sh
cd ~/.mdn-company/runtime/sync
node wechat-backfill.mjs
```

快照超过 30 分钟未刷新、微信渠道失败、存在未知分片、滞后会话或补读失败都会触发检查。按输出里的 `status` 判断下一步。

| 状态 | 含义 |
| --- | --- |
| `healthy` | 未检测到缺口，未读取备用文件 |
| `waiting_snapshot` | 缺少可用的会话映射，可用 `--snapshot` 指定含缺口的快照 |
| `waiting_source` | 已检测到缺口，需要提供备用文件 |
| `preview` / `staged` | 分别表示预演找到候选、已将候选写入本机 |
| `no_change` | 没有新增候选。检查 `unknownChat`、`invalid`、`outsideWindow`、`ambiguous`、`conflicts` 等计数 |

优先选择故障时段保存过的完整渠道快照，其次选择同一账号的可读消息导出。每份文件传一次 `--source`。以下命令假设备用文件位于当前用户的私有目录，先预演，再暂存。

```sh
source_dir="$HOME/.mdn-company/backfill-input"
node wechat-backfill.mjs --source "$source_dir/export.jsonl"
node wechat-backfill.mjs --source "$source_dir/export.jsonl" --stage
```

默认检查最近 72 小时。补录更早的缺口时，用带时区的 `--since` 和 `--until` 指定区间。保留同一份候选文件以便重复运行时去重。每个账号须使用独立的快照、来源和输出路径。

## 输入和核对

支持统一渠道快照中的 `channels.wechat`，或每行一条消息的 JSONL。以下是虚构样例。

```json
{"rawKey":"wx:example","id":"wx-srv:10001","occurredAt":"2026-12-15T09:15:00+08:00","direction":"inbound","sender":"示例","senderId":"example","text":"已收到内部测试资料"}
```

`rawKey` 必须与当前快照的会话键一致。保留原始稳定消息 ID、时间和方向。不要用昵称拟合会话，不要把会话预览、摘要或截图识别结果作为消息正文。

默认候选文件位于 `~/.mdn-company/state/wechat-backfill/candidates.json`。它含私密原文，仅供本机核对。以下命令在本地用现有规则做预检，只打印计数。

```sh
node collect-comm-intake.mjs --dry-run --channels wechat --classifier rules \
  --fixture "$HOME/.mdn-company/state/wechat-backfill/candidates.json" |
  node -e 'const r=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log({collected:r.collectedCountsByChannel,planned:r.plannedCount,errors:r.ingestErrors.length})'
```

预检不推进正式水位，也不会自动写入个人或公司账本。候选只代表与当前快照和既有候选的差集。正式补录前须按原始来源和归属核对历史账本，避免窗口滚动后将旧消息再次计入。不要把混合候选直接批量写入公司库。候选为空也不能证明缺口已恢复。

## 自动巡检与补录

在 Forge 根目录运行 `node mdn-foundry/deploy/install-wechat-integrity.mjs` 预演。
安装时设置经本人核验的 `MDN_SELF_FEISHU_USER_ID`，加 `--apply` 启用独立 LaunchAgent。
加 `--stage-only` 仅安装文件。现有公司和个人 Gateway、采集模块及本人飞书授权须可用。
`node ~/.mdn-company/runtime/sync/wechat-integrity.mjs` 只读查看最近状态。
首次登记既有事故可从采集日志核实起点，启动定时任务前执行一次
`--apply --first-observed-at <ISO时间>`，该参数不用于后续轮次。

- 每 10 分钟检查统一快照，将微信正文快照按内容去重，最多保留 31 天、128 MiB、4464 份，先到上限者生效。归档只保护已读到的消息。巡检不推进主采集水位。
- 打开缺口后每 30 分钟尝试最近 3 天，上海时间每日首轮查 7 天、每周首轮查 30 天。范围最早从缺口开始前 30 分钟起算。当前会话最新消息回退时从归档找回，其他缺失依赖独立来源。
- 把同账号可信的 JSON 或 JSONL 放入私有目录 `~/.mdn-company/backfill-input/`。先写隐藏临时文件再原子改名。该目录的文件会触发自动核账和写入。只做预演时请放在目录外。缺口队列、状态和归档位于 `~/.mdn-company/state/wechat-integrity/`。原始导出和事故队列不参与归档轮转，需按数据留存要求单独管理。
- 归属冲突、未知会话、来源冲突和未确认写入保留待核。公司只允许 RecordEvidence，个人只允许 RecordInteraction，写入后按 ID 复查。运行事件在公司 Evidence 按 sourceSystem 前缀 `wechat-integrity.` 查询，分为 DataSourceHealth、DataGap、BackfillRun 和 DataReconciliation。健康事件仅在状态改变时写入。
- 缺口持续一小时向安装时绑定的本人发送飞书提醒。发送结果不确定时暂停重发，需核实原消息。已取得消息标识时只重试读取。恢复通知还要求关闭事件已从 Gateway 读回。

### 自动关单

普通导出可逐条补录。完整导出须由可信导出端独立确认覆盖范围，在同名 JSON 文件旁提供附加扩展名 `.coverage` 的 JSON 文件。字段包括 `format`（固定为 `wechat-complete-v1`）、`sha256`（原文件字节的小写十六进制摘要）、`from`、`through`（含时区的 ISO 时间）及 `messageCount`（正文总数）。摘要校验文件一致性，无法独立判断上游是否漏报。禁止根据残缺快照自行生成覆盖声明。

导出须含事故初始会话集合，无消息的会话也保留空数组。时间须从事故开始覆盖到最新健康快照。系统会对完整导出的全部消息核账，包括已出现在主快照的消息。没有有效初始范围、会话集合变化、超过回查窗口、存在冲突或无可核验消息时保留未决，交由本人核实。旧导出中超窗行也会阻止自动关单，按事故隔离导出文件。
