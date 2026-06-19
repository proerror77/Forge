# AGENTS.md — Enterprise AI-Native Advisory Business Design

## 项目定义

这个文件夹是 **AI-Native Software Delivery Transformation Service** 的业务设计工作区。

目标：建立一套产品化的顾问服务体系，参考 Palantir 的
"平台+导入+伴飞+扩张"模式，并吸收 AI-native company OS 观点，
帮助软件企业建立 AI-native 研发作业系统。

## 服务定位

不是"AI coding 培训"，不是"开发外包"，而是：
帮客户建立一套企业级 AI-native 研发管理系统，
让团队可以稳定、安全、可度量地使用 AI 交付软件。

## 服务结构（主项目 + 可选 Retainer）

SOW #001: 9-Month SDD/TDD AI Engineering & Agent OS Adoption Program（$15,000/月）
Phase 1: Month 1–3，Training + SDD/TDD Pilot，Month 1 高强度场景导入
Phase 2: Month 4–6，AI-Assisted Delivery System + Agent System Design
Phase 3: Month 6–9，Agent OS Pilot Implementation
Optional Phase 4: Month 10–15，Managed Agent OS Retainer（$10,000/月）
大型重构/微服务项目：单独 Assessment + Implementation SOW（P2-P4）

## 文件结构

```
Forge/
├── AGENTS.md                              ← 项目说明（本文件）
├── brand/                                 ← CI / 品牌系统
│   ├── ci-system.md                       ← ManDoNothing / Operation Front CI 母版
│   └── assets/                            ← logo、favicon、视觉资产源文件
├── methodology.md                         ← Operation Forge Methodology v3（方法论）
├── business-model.md                      ← 商业模式 + 防流失 + Palantir 分析
├── pricing-v6.md                          ← 定价体系（系统交付 + Retainer 主方案）
├── research/                              ← 外部观点、市场输入、概念归档
├── templates/                             ← 诊断、治理、培训模板
│
├── sales/                                 ← 商业材料包（给客户看）
│   ├── 01-capability-sheet.md             ← 一页式能力说明
│   ├── 02-proposal-deck-structure.md      ← 提案 Deck 结构（10 页）
│   ├── 03-deliverables-matrix.md          ← 交付物矩阵
│   ├── 04-governance-sample-outline.md    ← 治理框架目录展示
│   ├── 05-pilot-package-sheet.md          ← Pilot 范围说明
│   ├── 06-commercial-faq.md              ← 商业 FAQ（含方法论产品化回应）
│   ├── 07-six-systems-client-brief.md    ← 客户说明（六系统 + 行业数据）
│   └── 08-ai-native-rd-transformation.md ← AI 原生研发组织改造服务页
│
├── contracts/                             ← 合同文件包（给律师审）
│   ├── msa-draft.md                       ← MSA（19 条，香港法 + HKIAC）
│   ├── sow-template.md                   ← SOW（9 个月主项目 + 可选 Retainer）
│   ├── SOW-001-zh-v2.md                  ← 中文正式版 SOW v2
│   ├── deliverables-appendix-zh-v2.md    ← 中文交付物附件 v2
│   └── change-order-template.md          ← Change Order 模板
│
└── training/                             ← 教材
    └── six-systems-playbook.md           ← 六系统操作手册（含半自动流程）
```

## 工作原则

- 所有文件用中文撰写，合同条款用英文（香港法要求）
- 商业设计先于法律文本
- 不承诺商业结果，只承诺交付物和控制框架
- 对外品牌采用双层结构：`ManDoNothing` 是公司 / 顾问品牌，`Operation Front` 是产品化服务名
- CI / 品牌导入以 `brand/ci-system.md` 为源头；销售材料可完整视觉化，合同正文只做名称、封面与页脚一致性
- 现有文件中的 `Operation Forge` 属于旧服务命名，后续按客户入口材料优先、合同材料谨慎的顺序逐步迁移为 `Operation Front`
