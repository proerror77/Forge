# 当前可发版本

本目录只放 `[客户名称]` 当前对外可发或可快速转发的稳定文件。

| 文件 | 用途 | 来源 |
|---|---|---|
| `[client]-proposal-current.pdf` | 当前客户可发报价 / 提案 | `../proposals/generated/` |
| `[client]-proposal-current.html` | 当前视觉源文件备份 | `../proposals/generated/` |
| `[client]-contract-package-current.pdf` | 当前签约包 | `../contracts/current/` |
| `[client]-payment-request-current.pdf` | 当前请款单 | `../invoices/generated/` |

## 维护规则

- 新版确认后，用新版文件覆盖本目录的 `current` 文件。
- 历史版本不要放在这里，保留在对应模块的 `generated/` 或 `archive/`。
- 每次更新后，同步更新上层 `README.md` 和 `FEISHU_BACKUP_MANIFEST.md`。
