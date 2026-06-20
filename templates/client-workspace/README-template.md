# [客户名称] 客户工作区

本工作区用于管理与 `[客户名称]` 相关的客户资料、报价、合同、请款、交付物和飞书备份。

## 客户信息

| 项目 | 内容 |
|---|---|
| 客户展示名 | `[CLIENT DISPLAY NAME]` |
| 英文显示名 | `[CLIENT ENGLISH NAME]` |
| 法律主体 | `[CLIENT LEGAL NAME]` |
| 当前机会 | `[OPPORTUNITY]` |
| 服务定位 | `[SERVICE POSITIONING]` |
| 当前阶段 | `[STAGE]` |
| 客户负责人 | `[CLIENT OWNER]` |
| 内部负责人 | `[INTERNAL OWNER]` |

## 当前可发版本

| 文件 | 用途 | 状态 |
|---|---|---|
| `current/[client]-proposal-current.pdf` | 当前客户可发报价 / 提案 | 待生成 |
| `contracts/current/` | 当前签约包 | 待生成 |
| `invoices/generated/` | 请款 / 发票文件 | 待生成 |

## 目录规则

| 目录 | 用途 |
|---|---|
| `current/` | 当前对外可发的稳定文件 |
| `notes/` | 客户背景、联系人、需求、会议记录 |
| `proposals/` | 报价、方案、提案、视觉源文件 |
| `contracts/` | 合同、SOW、变更单、签署版 |
| `invoices/` | 请款、发票、付款追踪 |
| `deliverables/` | 交付物、周报、验收和证据 |

## 飞书位置

| 项目 | 链接 |
|---|---|
| 客户飞书文件夹 | `[FEISHU_FOLDER_URL]` |
| 客户主页 / Wiki | `[FEISHU_HOME_URL]` |
| CRM / Base | `[CRM_URL]` |
| 群组 | `[GROUP_NAME / CHAT_ID]` |

## 工作原则

- 对外发送只从 `current/` 或 `contracts/current/` 取文件。
- 历史版本保留在 `archive/` 或 `generated/`，不直接发送。
- 飞书协作文档不移动，只在 manifest 中记录链接。
- 每次新版报价、合同或请款发出后，更新本 README 和 `FEISHU_BACKUP_MANIFEST.md`。
