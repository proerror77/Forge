# Legal Template Packages

本目录放不同适用法下的客户合同、员工合同、外包/顾问服务合同、员工手册和保密/IP/数据条款模板。

这些模板用于内部起草和律师审阅，不构成法律意见。正式签署前必须由当地律师或合规顾问确认。

## Jurisdictions

| 目录 | 适用法 | 语言 | 用途 |
|---|---|---|---|
| `china/` | 中国大陆法律 | 中文 | 中国境内客户、员工、外包人员和本地运营 |
| `singapore/` | 新加坡法律 | 英文为主 | 新加坡主体签约、雇佣、顾问/承包商和跨境服务 |

## Package Coverage

| 文件类型 | 客户侧 | 员工 / 内部侧 |
|---|---|---|
| Services Agreement / 服务协议 | 已覆盖 | - |
| SOW / 工作说明书 | 已覆盖 | - |
| Employment Agreement / 劳动或雇佣合同 | - | 已覆盖 |
| Contractor / Consultant Services Agreement | 可用于外部供应商 | 已覆盖 |
| Employee Handbook / 员工手册 | - | 已覆盖 |
| Confidentiality / IP / Data Addendum | 可作为附件 | 已覆盖 |
| Checklist | 已覆盖 | 已覆盖 |

## Use Rules

- 不要直接从客户历史合同复制给新客户。
- 先复制适用法版本到 `clients/<client>/contracts/` 或 `hr/<person>/` 后再填入具体信息。
- 中国劳动合同必须结合当地社保、公积金、工时、休假和地方仲裁实践。
- 新加坡雇佣合同必须对照 MOM Key Employment Terms、Employment Act 适用范围和工作准证状态。
- 对外签署前必须让律师确认争议解决、税务、数据跨境、IP 归属、竞业限制和终止条款。
