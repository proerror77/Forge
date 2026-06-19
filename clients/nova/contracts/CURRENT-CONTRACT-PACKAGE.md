# Current Contract Package

本目录目前应以 `current/` 内文件作为当前客户合约包。`incoming-review/` 仅保留历史来稿、审稿记录、生成脚本和旧版本。

## 当前建议使用

- `current/operation-forge-nuanwa-services-agreement-lawyer-final-vi.docx`
- `current/operation-forge-nuanwa-services-agreement-lawyer-final-vi.pdf`
- `current/operation-forge-nuanwa-attachment-a-sow-v1.docx`
- `current/operation-forge-nuanwa-attachment-a-sow-v1.pdf`

当前版本为单一合约、英文主文、中文参考译文紧随其后；英文正式版本，中文翻译仅供参考；如中英文不一致，以英文文本为准。当前结构为：

- 主约：抽象、可复用的 Operation Forge 服务条款
- 附件 A：90 天导入计划、交付物、付款、责任上限、有限支援与后续合作边界
- 客户主体：Nova Technology International Limited / 暖哇科技國際有限公司
- 准据法与争议解决：香港法律，香港法院专属管辖
- Palantir 风格补强：SOW/Order Form 结构、账号与工具访问责任、客户数据授权、第三方服务与合规风险、反馈授权、暂停服务权、法律请求费用补偿

为避免 USD 45,000 服务案显得过度工程化，当前正式客户版本不再附上 SOW 范本、变更单范本或独立治理附件；相关保护已收敛进主约及附件 A。

HTML 源稿及生成脚本用于版面检查与必要时再生成 DOCX / PDF，均保留在历史生成目录：

- `incoming-review/operation-forge-bilingual-v2/operation-forge-nuanwa-services-agreement-lawyer-final-vi.html`
- `incoming-review/operation-forge-bilingual-v2/apply_vi_to_lawyer_final.py`
- `incoming-review/operation-forge-bilingual-v2/render_lawyer_final_vi_pdf.py`

汇款指示另以全局 canonical 文件为准：

- `../../../contracts/generated/payment-instruction-abundant-wins-limited.pdf`

## 命名规则

客户可见文件统一使用 `Operation Forge`。

先前过渡版本命名不应出现在当前暖哇客户合约、附件或报价中。

## 目录规则

本目录保留当前正式合约包、历史来稿文字抽取、生成脚本与本索引文件。对外发送从 `current/` 取文件；需要追溯时再进入 `incoming-review/`。
