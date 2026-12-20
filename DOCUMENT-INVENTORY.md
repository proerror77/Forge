# Forge Document Inventory

本文件是 Forge 工作区的当前入口。历史草稿可以保留，但对外发送和后续复用应优先从本页列出的 current / canonical 文件开始。

## Canonical Generated Documents

| 用途 | 主版本 | 说明 |
|---|---|---|
| ManDoNothing 产品架构图 V6 | [中文 PDF](sales/product-architecture/current/MDN-Architecture-ZH.pdf) · [中文 PNG](sales/product-architecture/current/MDN-Architecture-ZH.png) · [英文 PDF](sales/product-architecture/current/MDN-Architecture-EN.pdf) · [英文 PNG](sales/product-architecture/current/MDN-Architecture-EN.png) · [双语 ZIP](sales/product-architecture/current/MDN-Architecture-v6.zip) | 正式对外版。中英文各一张，供客户介绍与商务提案使用。 |
| ManDoNothing 中文公司简介 | [PDF](sales/company-profile/ManDoNothing-公司简介.pdf) · [PowerPoint](sales/company-profile/ManDoNothing-公司简介.pptx) · [网页版](sales/company-profile/index.html) | 2026 年 12 月版，介绍工作流程重塑、以决策为中心的业务本体、Echo 与 Delta 分工、Principal FDE 的跨领域经验及五项项目实绩。 |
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
| 客户工作区模板 | `templates/client-workspace/` | 新客户目录、客户简报、联系人、需求、current 入口和 checklist。 |
| 商业文件模板 | `templates/commercial/` | 报价单、请款单、发票与收款追踪。 |
| 交付管理模板 | `templates/delivery/` | 周报、证据索引、验收单和交付物 README。 |
| 飞书备份模板 | `templates/feishu/backup-manifest-template.md` | 飞书文件夹、协作文档、备份文件 token 和同步规则。 |
| 法律模板包 | `templates/legal/` | 中国法和新加坡法版本的客户合同、员工合同、外包服务合同、员工手册、保密/IP/数据附件。 |

## Client Workspaces

| 客户 | 当前入口 | 当前状态 |
|---|---|---|
| NOVA / 暖哇 | `clients/nova/README.md` | 当前客户主体为 `Nova Technology International Limited / 暖哇科技國際有限公司`。 |
| 盈舟贸易 | `clients/yingzhou-trading/README.md` | 当前处于电商 AI 业务优化与内容生产自动化顾问报价提案阶段。 |

## Operating System

| 文件 | 说明 |
|---|---|
| `README.md` | Forge 工作区入口。 |
| `OPERATING-SYSTEM.md` | 从客户建档、报价、合同、请款、交付到归档的完整业务文件系统规则。 |
| `scripts/scaffold_client_workspace.py` | 新客户工作区脚手架。 |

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
