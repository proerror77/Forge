# Forge 业务文件系统

## 目标

把 ManDoNothing / Operation Front 的顾问业务整理成一套可复用的文件系统：

1. 新客户进来时，可以快速建档。
2. 报价、合约、SOW、请款、交付物都有固定模板。
3. 当前可发版本、历史版本、内部草稿、飞书备份分得清楚。
4. 每次对外发送和每次生成新版本，都能回溯来源。

## 标准流程

| 阶段 | 目标 | 本地目录 | 核心文件 |
|---|---|---|---|
| 01 客户建档 | 建立客户背景和机会记录 | `clients/<client>/notes/` | `client-brief.md`, `contacts.md`, `requirements.md` |
| 02 报价方案 | 形成可发报价和方案 | `clients/<client>/proposals/` | quotation PDF / HTML / README |
| 03 合同签署 | 形成签约包 | `clients/<client>/contracts/` | MSA / SOW / Change Order / current package |
| 04 请款付款 | 发出请款、付款通知、汇款指示 | `clients/<client>/invoices/` 或 `contracts/generated/` | payment request, invoice, payment instruction |
| 05 交付执行 | 管理交付物和周报 | `clients/<client>/deliverables/` | delivery index, weekly log, evidence index |
| 06 归档备份 | 飞书和本地双侧备份 | `clients/<client>/current/`, manifest | `FEISHU_BACKUP_MANIFEST.md`, `CURRENT-PACKAGE.md` |
| 07 内部 HR | 管理员工和顾问合同 | `templates/legal/`, `hr/` | employment agreement, handbook, contractor agreement |

## 标准客户目录

```text
clients/<client-slug>/
├── README.md
├── CLIENT-SYSTEM-CHECKLIST.md
├── FEISHU_BACKUP_MANIFEST.md
├── current/
│   └── README.md
├── notes/
│   ├── client-brief.md
│   ├── contacts.md
│   └── requirements.md
├── proposals/
│   ├── README.md
│   ├── generated/
│   └── rendered/
├── contracts/
│   ├── CURRENT-CONTRACT-PACKAGE.md
│   ├── current/
│   ├── incoming-review/
│   └── archive/
├── invoices/
│   ├── README.md
│   ├── generated/
│   └── receipts/
└── deliverables/
    ├── README.md
    ├── evidence-index.md
    └── weekly-log.md
```

## 文件命名规则

| 类型 | 命名 |
|---|---|
| 当前可发版本 | `<client>-<document>-current.pdf` |
| 日期版本 | `<client>-<document>-YYYY-MM-DD-vN.pdf` |
| 合同签署版 | `<client>-services-agreement-signed-YYYY-MM-DD.pdf` |
| SOW | `<client>-sow-<phase>-YYYY-MM-DD-vN.pdf` |
| 请款单 | `<client>-payment-request-<milestone>-YYYY-MM-DD.pdf` |
| 汇款指示 | `<provider>-payment-instruction-current.pdf` |

## Current / Generated / Archive 规则

- `current/`：只放当前可发文件和入口说明。
- `generated/`：放 HTML、DOCX、PDF 等生成产物。
- `rendered/`：放截图、页面检查图、封面预览。
- `incoming-review/`：放客户或律师发来的审稿版本。
- `archive/`：放历史版本，不直接对外发送。

## 现在已经具备

| 模块 | 状态 |
|---|---|
| 客户工作区 | 已有 NOVA、盈舟贸易 |
| 合同模板 | 已有 MSA、SOW、Change Order |
| 汇款指示模板 | 已有 |
| 销售材料 | 已有 capability sheet、proposal deck、FAQ、服务页 |
| 飞书备份 manifest | 盈舟贸易已有，NOVA 有飞书链接但还可进一步标准化 |
| 法律模板包 | 已补中国法和新加坡法两套客户侧 + 员工侧模板 |

## 当前补齐重点

| 缺口 | 已补模板 |
|---|---|
| 新客户建档模板 | `templates/client-workspace/` |
| 报价单模板 | `templates/commercial/quotation-template.md` |
| 请款单 / 付款通知模板 | `templates/commercial/payment-request-template.md` |
| 发票 / 收款追踪模板 | `templates/commercial/invoice-tracker-template.md` |
| 当前签约包索引模板 | `templates/contracts/current-contract-package-template.md` |
| 交付验收模板 | `templates/delivery/acceptance-note-template.md` |
| 周报与证据索引模板 | `templates/delivery/weekly-log-template.md`, `templates/delivery/evidence-index-template.md` |
| 飞书备份 manifest 模板 | `templates/feishu/backup-manifest-template.md` |
| 中国法合同包 | `templates/legal/china/` |
| 新加坡法合同包 | `templates/legal/singapore/` |

## 不轻易删除的文件

- 签署版合同、客户回签扫描件。
- 已发送给客户的报价 PDF。
- 律师 redline、stacked、incoming review 文件。
- 已交付 ZIP、发票、付款凭证。

## 可以定期清理的文件

- `.DS_Store`
- `__pycache__/`
- `rendered/` 中非 current 的临时截图
- 浏览器 capture 缓存、缩略图、字体缓存
- 临时命名的 `.tmp-*` 截图
