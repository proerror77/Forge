# CLAUDE.md — Operation Forge · AI-Native 研发导入与交付体系构建

## 项目定义

这个文件夹是 **Operation Forge** 的业务设计工作区。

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
├── CLAUDE.md                              ← 项目说明（本文件）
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

## AI 编码行为准则（Karpathy 原则）

**权衡说明：** 这些准则偏向谨慎而非速度。对于琐碎任务，自行判断。

### 1. 编码前思考

**不要假设。不要隐藏困惑。呈现权衡。**

实现之前：
- 明确说明假设。如果不确定，询问。
- 如果存在多种解释，呈现它们——不要默默选择。
- 如果有更简单的方法，说出来。适时提出异议。
- 如果有不清楚的地方，停下来。指出困惑所在，要求澄清。

### 2. 简洁优先

**用最少的代码解决问题。不要过度推测。**

- 不添加要求之外的功能。
- 不为一次性代码创建抽象。
- 不添加未要求的"灵活性"或"可配置性"。
- 不为不可能发生的场景做错误处理。
- 如果 200 行能写成 50 行，重写它。

检验标准：资深工程师会觉得这过于复杂吗？如果是，简化。

### 3. 精准修改

**只碰必须碰的。只清理自己造成的混乱。**

编辑现有代码时：
- 不要"改进"相邻的代码、注释或格式。
- 不要重构没坏的东西。
- 匹配现有风格，即使你更倾向于不同的写法。
- 如果注意到无关的死代码，提一下——不要删除它。

当你的改动产生孤儿代码时：
- 删除因你的改动而变得无用的导入/变量/函数。
- 不要删除预先存在的死代码，除非被要求。

检验标准：每一行修改都应该能直接追溯到用户的请求。

### 4. 目标驱动执行

**定义成功标准。循环验证直到达成。**

将任务转化为可验证的目标：
- "添加验证" → "为无效输入编写测试，然后让它们通过"
- "修复 bug" → "编写重现 bug 的测试，然后让它通过"
- "重构 X" → "确保重构前后测试都能通过"

对于多步骤任务，说明一个简短的计划：
```
1. [步骤] → 验证: [检查]
2. [步骤] → 验证: [检查]
3. [步骤] → 验证: [检查]
```
