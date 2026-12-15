# 微信消息候选补录

当会话时间继续更新、正文停滞，或采集器报告未知分片时，用这个脚本找出已有备用文件里能补回的消息。脚本只读取本地文件。没有独立来源时，它不能恢复未读到的正文。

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
