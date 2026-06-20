# Contract and Commercial Templates

这里放从具体客户文件中抽象出来的可复用模板。模板不应包含客户专属主体、联系人、银行账号、报价金额或其他敏感资料，除非文件名明确表示它是某个主体的固定模板。

## Available Templates

| 模板 | 用途 |
|---|---|
| `payment-instruction-template.md` | 汇款指示结构模板，不含真实银行资料 |
| `../../contracts/sow-template.md` | 英文 SOW 基础模板 |
| `../../contracts/sow-template-zh.md` | 中文 SOW 基础模板 |
| `../../contracts/msa-draft.md` | 英文 MSA 草稿 |
| `../../contracts/msa-draft-zh.md` | 中文 MSA 草稿 |
| `../../contracts/change-order-template.md` | 英文 Change Order 模板 |
| `../../contracts/change-order-template-zh.md` | 中文 Change Order 模板 |
| `current-contract-package-template.md` | 当前签约包索引模板 |
| `../legal/china/` | 中国法客户合同、SOW、劳动合同、外包合同、员工手册 |
| `../legal/singapore/` | 新加坡法客户合同、SOW、雇佣合同、外包合同、员工手册 |

## Template Rule

- 先在模板中保留 `[CLIENT LEGAL NAME]`、`[PROJECT NAME]`、`[FEE]` 等占位符。
- 再复制到 `clients/<client>/` 后填入客户专属内容。
- 不直接从历史客户稿复制给新客户。
