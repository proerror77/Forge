# Forge Document Inventory

本文件是 Forge 工作区的当前入口。历史草稿可以保留，但对外发送和后续复用应优先从本页列出的 current / canonical 文件开始。

## Canonical Generated Documents

| 用途 | 主版本 | 说明 |
|---|---|---|
| 汇款指示 / Payment Instruction | `contracts/generated/payment-instruction-abundant-wins-limited.pdf` | 以后以此 PDF 为主版本；旧的 visual / preview 版本仅作历史参考。 |
| 汇款指示 DOCX | `contracts/generated/payment-instruction-abundant-wins-limited.docx` | 与主 PDF 对应的可编辑版本。 |
| Pilot Package Quotation | `sales/generated/operation-forge-pilot-package-quotation.pdf` | Operation Forge 四档 pilot 报价单正式版。 |
| Pilot Package Quotation DOCX | `sales/generated/operation-forge-pilot-package-quotation.docx` | 视觉保真 DOCX，主要用于查看/转发，不作为语义编辑母版。 |

## Reusable Templates

| 类别 | 位置 | 说明 |
|---|---|---|
| 合同模板 | `contracts/` | MSA、SOW、Change Order 等基础模板。 |
| 标准模板索引 | `templates/contracts/README.md` | 将可复用合同/商业文件抽象成模板入口。 |
| 汇款指示模板 | `templates/contracts/payment-instruction-template.md` | 不含真实银行资料，只保留字段结构和出件规则。 |
| Assessment 模板 | `templates/assessment/` | Discovery questionnaire 等售前诊断模板。 |

## Client Workspaces

| 客户 | 当前入口 | 当前状态 |
|---|---|---|
| NOVA / 暖哇 | `clients/nova/README.md` | 当前客户主体为 `Nova Technology International Limited / 暖哇科技國際有限公司`。 |
| 盈舟贸易 | `clients/yingzhou-trading/README.md` | 当前处于电商 AI 业务优化与内容生产自动化顾问报价提案阶段。 |

## NOVA Current Package

当前可对外发送的暖哇资料集中在：

`clients/nova/contracts/current/`

该目录目前包含：

- Operation Forge Services Agreement final VI: PDF + DOCX
- Attachment A / Statement of Work: PDF + DOCX

汇款指示仍使用全局 canonical 文件：

`contracts/generated/payment-instruction-abundant-wins-limited.pdf`

## Operating Rules

- 不从 `incoming-review/` 直接发客户，除非明确要看历史审稿版本。
- 不从 `rendered/` 直接发客户，那里只放截图/渲染检查结果。
- 需要发汇款资料时，使用 `contracts/generated/payment-instruction-abundant-wins-limited.pdf`。
- 需要制作新客户资料时，先从 `templates/` 或 `contracts/` 抽象模板开始，再落到 `clients/<client>/`。
