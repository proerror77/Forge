# ManDoNothing / Operation Forge CI 系统拆解与导入地图

> 用途：作为 Forge 工作区的品牌识别母版。后续所有销售材料、提案、报价、合同封面、培训材料、网站与社媒内容，都从这里取统一的命名、视觉、语气和版式规则。

---

## 1. 品牌层级

当前品牌架构应拆成两层：截图里的视觉品牌是 **ManDoNothing**，你的服务名称是 **Operation Forge**。`Forge` 同时是工作区名称；对外客户材料使用完整服务名 `Operation Forge`。

| 层级 | 名称 | 角色 | 出现位置 |
| --- | --- | --- | --- |
| 公司 / 顾问品牌 | **ManDoNothing** | 对外主体、视觉识别、名片、邮箱签名、网站页眉、报价单抬头 | 所有客户可见材料的封面、页脚、联系方式 |
| 产品化服务 | **Operation Forge** | 具体服务方法论和交付体系 | 销售页、deck、SOW、交付物矩阵、培训材料 |

推荐对外组合口径：

```text
ManDoNothing presents Operation Forge
AI Agent Infrastructure for Enterprise Operations
Human Thinks. Agents Execute.
```

中文口径：

```text
ManDoNothing 出品：Operation Forge
面向软件企业的 AI-native 研发作业系统导入服务
人为而治，让系统自动运行。
```

### 命名迁移说明

现有文件中仍有大量 `Operation Forge` 字样。后续导入 CI 时，应按文件类型逐步迁移：

| 旧称 | 新称 | 处理方式 |
| --- | --- | --- |
| Operation Forge | Operation Forge | 对外销售、报价、提案、网站优先替换 |
| Operation Forge Methodology | Operation Forge Methodology | 方法论与 SOW 中分批替换，保留法律边界一致性 |
| Forge | Forge 工作区 | 仅作为本地文件夹 / 内部工作区名称，不对客户展示 |

---

## 2. Brand Concept

### 核心概念

**ManDoNothing** 的品牌不是“什么都不做”，而是：

> 帮企业建立 AI Agent 基础设施、重新组织流程、整理数据底座，让人专注判断，让系统完成执行。

### 三个能力支柱

| 支柱 | 英文 | 中文解释 | 在 Forge 中的对应 |
| --- | --- | --- | --- |
| 人类判断 | Human Judgment | 人类判断与治理 | Intent、Spec、验收、风险审批、治理 |
| Agent 执行 | Agent Execution | Agent 执行与自动化闭环 | SDD/TDD、Review Pipeline、Agent Workflow |
| 数据底座 | Data Foundation | 数据底座与基础设施 | Context System、Company Queryability、Audit Log |

### 品牌短句

主 slogan：

```text
Human Thinks. Agents Execute.
```

中文主 slogan：

```text
人为而治，让系统自动运行。
```

辅助短句：

```text
Think. Govern. Let Agents Execute.
```

中文辅助短句：

```text
人做判断，系统执行，结果可审计。
```

---

## 3. 视觉识别元素

### Logo

当前主 logo 文件为：

- `brand/assets/logo-primary.svg`
- `brand/assets/logo-inverted.svg`
- `brand/assets/logo-icon.svg`

该 logo 由三层符号组成：

| 元素 | 含义 | 使用建议 |
| --- | --- | --- |
| 顶部圆点 | 人类判断、目标、owner | 不单独使用，除非做抽象 icon 动效 |
| 中部无限符号 | Agent 循环、持续执行、闭环反馈 | 可作为主 icon 或水印 |
| 底部椭圆 | 数据底座、操作系统、承载层 | 与中部符号组合使用，避免单独拆开 |

### Logo 版本

| 版本 | 用途 |
| --- | --- |
| Primary | 白底 / paper 背景上的标准黑色 logo；当前文件：`brand/assets/logo-primary.svg` |
| Inverted | 深色背景、deck 封面、社媒深色卡片；当前文件：`brand/assets/logo-inverted.svg` |
| Icon | favicon、app icon、页脚小标、UI 卡片；当前文件：`brand/assets/logo-icon.svg` |

### 最小尺寸

| 场景 | 建议尺寸 |
| --- | --- |
| Favicon | 16px / 32px / 48px |
| App icon | 192px / 512px |
| Deck 页眉 | 16-24px 高 |
| 报价 / 合同封面 | 48-72px 高 |
| 网站首页主视觉 | 120px 以上 |

---

## 4. Color Palette

| Token | Hex | 名称 | 用途 |
| --- | --- | --- | --- |
| `--color-ink` | `#0D1117` | Ink | 主文字、logo、深色背景 |
| `--color-graphite` | `#161A20` | Graphite | 深色卡片、页脚、deck 封面 |
| `--color-paper` | `#F7F4EF` | Paper | 温和纸感背景、封面 |
| `--color-white` | `#FFFFFF` | White | 合同、报价、正文页面 |
| `--color-line` | `#D9D7D2` | Line | 分割线、表格边框、卡片描边 |
| `--color-muted` | `#6B7280` | Muted | 次级文字、注释、页码 |
| `--color-blue` | `#2F6FED` | Blue | 重点按钮、流程节点、状态强调 |

### 使用比例

| 颜色类型 | 比例 | 说明 |
| --- | ---: | --- |
| Paper / White | 70% | 保持咨询服务的清晰、克制、可信 |
| Ink / Graphite | 20% | 用于标题、封面、强对比区域 |
| Line / Muted | 8% | 用于结构和信息层级 |
| Blue | 2% | 只用于 CTA、状态点、关键流程节点 |

避免把蓝色变成主色。这个品牌的主气质是黑白、纸感、系统图，而不是 SaaS 蓝。

---

## 5. Typography

| 语言 / 场景 | 字体 | 权重 |
| --- | --- | --- |
| English | Inter | Light / Regular / Medium / SemiBold / Bold |
| 中文 | 思源黑体 / Noto Sans SC | Regular / Medium / Bold |
| Monospace | IBM Plex Mono / JetBrains Mono | Regular / Medium |

### 字体使用规则

| 场景 | 建议 |
| --- | --- |
| Deck 大标题 | Inter / Noto Sans SC Bold |
| 正文 | Inter / Noto Sans SC Regular |
| 表格与报价 | Medium 表头 + Regular 内容 |
| 代码、workflow、路径 | IBM Plex Mono / JetBrains Mono |
| 合同正文 | 以可读性优先，不强行做视觉化 |

---

## 6. 版式语言

### 核心版式特征

| 特征 | 说明 |
| --- | --- |
| 留白大 | 让材料显得像系统设计文件，而不是广告页 |
| 细线分割 | 用 line token 表示结构和边界 |
| 表格化表达 | 服务范围、交付物、报价都用矩阵呈现 |
| 系统图优先 | 用流程图、架构图、闭环图表达复杂度 |
| 黑白为主 | 让品牌显得克制、可信、工程化 |

### 禁止项

| 不建议 | 原因 |
| --- | --- |
| 大面积彩色渐变 | 会削弱企业顾问可信度 |
| 过度科技感背景 | 容易变成泛 AI 营销风格 |
| 花哨 icon 套件 | 与 logo 的极简系统感冲突 |
| 大段口号堆叠 | Forge 应该像可执行系统，不像励志品牌 |

---

## 7. 文件资产体系

### 配置文件

| 文件 | 用途 |
| --- | --- |
| `brand/ci-config.json` | 给脚本、HTML、报价单、网站生成器读取的结构化品牌配置 |
| `brand/ci-tokens.css` | 给 HTML deck、报价单、网站、PDF cover 复用的颜色、字体、logo token |
| `brand/assets/README.md` | 品牌资产目录说明 |

截图里的 CI 可以拆成 9 类资产：

| 资产 | 对应 Forge 文件 / 目录 | 当前状态 | 导入方式 |
| --- | --- | --- | --- |
| Brand Concept | `brand/ci-system.md` | 新增母版 | 作为所有材料的源头 |
| Logo Variations | `brand/assets/` | 待补 logo 文件 | 后续放 SVG / PNG / favicon |
| Business Card | 暂无 | 待建 | 建议放 `brand/business-card.md` |
| Email Signature | 暂无 | 待建 | 建议放 `brand/email-signature.md` |
| Sales Deck Template | `sales/00-pitch-deck-client.md`, `sales/02-proposal-deck-structure.md`, `sales/pitch-deck.html` | 已有内容，待套视觉 | 保留叙事，统一封面、页脚、色彩、术语 |
| Proposal PDF Cover | `contracts/pdf/SOW-001-client-package.md` | 已有内容，缺品牌封面 | 增加 ManDoNothing + Operation Forge 封面页 |
| Quotation PDF | `pricing-v6.md`, `contracts/` | 已有报价逻辑，缺报价单模板 | 建议新增 `sales/09-quotation-template.md` |
| Website Homepage | 暂无正式网站文案，已有服务页 | 待建 | 从 `sales/08-ai-native-rd-transformation.md` 抽 homepage |
| Social Media Assets | 暂无 | 待建 | 从能力模块和案例拆成 LinkedIn / X / XHS 卡片 |
| UI Components | `training/six-systems-playbook.md` 内有 Agent OS 概念 | 待视觉化 | 可后续做 dashboard mock / deck 图 |

---

## 8. 导入 Forge 文件的原则

### 原则 1：不要把所有文件都改成广告文案

CI 导入不是让合同、方法论、培训都变得像 brochure。不同文件应保留不同职责：

| 文件类型 | CI 介入程度 |
| --- | --- |
| 销售页 / deck / 报价 | 高：完整品牌、封面、口号、视觉版式 |
| 方法论 / 商业模式 | 中：统一命名、核心概念、术语 |
| 合同 / SOW | 低：只加主体、封面、页脚、服务名称一致性 |
| 培训 / playbook | 中：统一系统图、术语、模板样式 |
| 内部 AGENTS / TODOS | 低：只记录工作区结构和维护规则 |

### 原则 2：ManDoNothing 是抬头，Operation Forge 是产品

在客户面前的标准写法：

```text
ManDoNothing
Operation Forge — AI-Native R&D Delivery System
```

不要把 `ManDoNothing` 替代所有 `Operation Forge`，否则服务产品会失去清晰名称。

### 原则 3：英文用于品牌，中文用于成交解释

推荐组合：

| 场景 | 写法 |
| --- | --- |
| 封面 | `ManDoNothing` + `Operation Forge` + English slogan |
| 正文标题 | 中文解释为主 |
| 表格字段 | 中英混合可接受 |
| 合同 | 英文法律版本保持英文，中文版本保持中文 |

---

## 9. 文件导入优先级

### 第一批：客户最先看到的文件

| 优先级 | 文件 | 动作 |
| ---: | --- | --- |
| 1 | `sales/00-pitch-deck-client.md` | 加 ManDoNothing 封面、页脚、品牌短句 |
| 2 | `sales/01-capability-sheet.md` | 把能力说明改成 ManDoNothing 出品的 Operation Forge |
| 3 | `sales/02-proposal-deck-structure.md` | 把 deck 页面结构套入 CI 版式 |
| 4 | `sales/08-ai-native-rd-transformation.md` | 统一服务页开头、品牌层级、CTA |
| 5 | `pricing-v6.md` | 形成 Quotation 口径 |

### 第二批：成交与交付文件

| 优先级 | 文件 | 动作 |
| ---: | --- | --- |
| 6 | `contracts/pdf/SOW-001-client-package.md` | 增加 proposal cover 与 confidential 页脚口径 |
| 7 | `contracts/SOW-001-zh-v2.md` | 统一服务名与顾问品牌，不改法律边界 |
| 8 | `contracts/deliverables-appendix-zh-v2.md` | 统一交付物命名 |
| 9 | `training/six-systems-playbook.md` | 将六系统改成 CI 风格的模块化教材 |

### 第三批：内部一致性

| 优先级 | 文件 | 动作 |
| ---: | --- | --- |
| 10 | `methodology.md` | 增加品牌架构说明 |
| 11 | `business-model.md` | 把 ManDoNothing / Operation Forge 双层定位纳入商业模型 |
| 12 | `AGENTS.md` | 更新文件结构和写作规则 |

---

## 10. 建议新增文件

| 文件 | 用途 |
| --- | --- |
| `brand/ci-system.md` | CI 母版，本文件 |
| `brand/assets/README.md` | logo、favicon、字体、颜色 token 的存放说明 |
| `brand/business-card.md` | 名片文字与版式规范 |
| `brand/email-signature.md` | 邮件签名模板 |
| `sales/09-quotation-template.md` | 报价单模板 |
| `sales/10-website-homepage.md` | 网站首页文案 |
| `sales/social-card-templates.md` | 社媒卡片文案模板 |

---

## 11. 导入节奏

建议分三步，不要一次性硬改所有文件：

### Step 1：先建立 CI 源头

完成：

- CI 系统母版
- logo / 色彩 / 字体 token
- 品牌层级
- 标准 slogan
- 文件导入地图

### Step 2：先改客户入口文件

优先同步：

- pitch deck
- capability sheet
- service page
- proposal cover
- quotation template

原因：这些是客户最先看到、最能影响信任感的材料。

### Step 3：再改交付与合同文件

谨慎同步：

- SOW
- deliverables appendix
- MSA
- training playbook

原则：合同不做视觉化重写，只做名称、封面和术语一致。

---

## 12. 待确认决策

| 问题 | 推荐答案 |
| --- | --- |
| 公司品牌是否正式叫 ManDoNothing？ | 建议是；作为顾问主体和视觉识别 |
| 服务品牌是否改为 Operation Forge？ | 已确认；它是产品化服务名 |
| 中文名是否需要？ | 暂不强行翻译 ManDoNothing；中文只解释含义 |
| 邮箱 / 域名是否统一？ | 建议后续统一成 `mandonothing.com` 域名邮箱 |
| 是否需要完整 logo 源文件？ | 需要；后续应补 SVG、PNG、favicon |
| 报价文件是否单独做？ | 建议做；报价单不应该混在方法论或合同正文里 |
