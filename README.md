# Forge 工作区

Forge 是 ManDoNothing / Operation Front 的企业 AI 顾问业务文件系统。

这里不只是放文件，而是管理从客户线索、报价、合同、请款、交付到飞书备份的完整业务链路。

## 入口文件

| 文件 | 用途 |
|---|---|
| `OPERATING-SYSTEM.md` | 业务文件系统总规则 |
| `DOCUMENT-INVENTORY.md` | 当前可用文件、模板和客户工作区索引 |
| [MDN Foundry 公司经营本体](mdn-foundry/README.md) | 内部经营与交付系统的架构、业务定义和安装验证 |
| `templates/` | 可复制的标准模板 |
| `clients/` | 客户专属工作区 |
| `contracts/` | 主合同、SOW、变更单和签署文件模板 |
| `sales/` | 对外销售材料和通用报价材料 |
| `templates/legal/` | 中国法 / 新加坡法合同、雇佣、员工手册和数据/IP 模板 |

## 当前客户工作区

| 客户 | 入口 |
|---|---|
| NOVA / 暖哇科技 | `clients/nova/README.md` |
| 盈舟贸易 | `clients/yingzhou-trading/README.md` |

## 使用原则

- 新客户先从 `templates/client-workspace/` 复制结构，不直接复制旧客户文件。
- 法律文件先选择 `templates/legal/china/` 或 `templates/legal/singapore/`，再复制到客户或 HR 目录填充。
- 对外发送只从客户目录里的 `current/` 或明确标记为 current 的签约包发送。
- `generated/` 放生成产物，`rendered/` 放截图检查，`archive/` 放历史版本。
- 飞书协作文档不随意移动，只在客户目录的 manifest 中记录链接。
- 合同和签署件不轻易删除；旧版报价和视觉检查图可以按归档规则处理。
