from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Inches, Pt

import generate_bilingual_contract_v2 as base


OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v6.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v6.html"
OUT_PDF = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v6.pdf"


def add_para(doc, text="", size=9.4, bold=False, color="111827", before=0, after=3, indent=0):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = 1.08
    p.paragraph_format.left_indent = Cm(indent)
    base.add_text(p, text, size=size, bold=bold, color=color, latin=base.EN_FONT, east_asian=base.ZH_FONT)
    return p


def configure_doc(doc):
    base.configure_document(doc)
    section = doc.sections[0]
    section.top_margin = Cm(1.75)
    section.bottom_margin = Cm(1.65)
    section.left_margin = Cm(1.75)
    section.right_margin = Cm(1.75)


def add_cover(doc):
    top = doc.add_table(rows=1, cols=2)
    top.alignment = WD_TABLE_ALIGNMENT.CENTER
    base.set_table_width(top, 100)
    for cell in top.rows[0].cells:
        base.clear_cell(cell)
    left, right = top.rows[0].cells
    if base.LOGO.exists():
        p = left.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        r = p.add_run()
        r.add_picture(str(base.LOGO), width=Inches(0.62))
    p = right.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    base.add_text(p, "OPERATION FORGE", size=8.8, bold=True, color="111827", latin=base.SANS_FONT)
    p = right.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    base.add_text(p, "90-Day Implementation Plan", size=8.2, color="6B7280", latin=base.SANS_FONT)

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(116)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    base.add_text(p, "Services Agreement", size=30, bold=True, latin=base.SANS_FONT)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(18)
    base.add_text(p, "服务契约", size=30, bold=True, color="111827", latin=base.SANS_FONT)

    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(24)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    base.add_text(p, "Operation Forge", size=17.5, bold=True, color="4B5563", latin=base.SANS_FONT)

    rule = doc.add_table(rows=1, cols=1)
    rule.alignment = WD_TABLE_ALIGNMENT.CENTER
    base.set_table_width(rule, 100)
    cell = rule.rows[0].cells[0]
    base.set_cell_borders(cell, color="111827", size="10")
    base.set_cell_shading(cell, "111827")
    base.clear_cell(cell)
    rp = cell.add_paragraph()
    rp.paragraph_format.space_before = Pt(2)
    rp.paragraph_format.space_after = Pt(2)

    add_para(doc, "English Version Controls", size=9.1, color="4B5563", before=30, after=2)
    add_para(doc, "英文版本为准", size=9.1, color="4B5563", after=18)

    table = doc.add_table(rows=4, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    base.set_table_width(table, 100)
    rows = [
        ("Provider / 服务提供者", base.PROVIDER_DISPLAY_NAME),
        ("Client / 客户", f"{base.CLIENT_LEGAL_NAME} / 以签署页确认为准"),
        ("Effective Date / 生效日", "[●]"),
        ("Language / 语言", "English version controls / 英文版本为准"),
    ]
    for row, (label, value) in zip(table.rows, rows):
        for cell in row.cells:
            base.set_cell_borders(cell)
        base.set_cell_shading(row.cells[0], base.LIGHT)
        base.clear_cell(row.cells[0])
        base.clear_cell(row.cells[1])
        lp = row.cells[0].add_paragraph()
        base.add_text(lp, label, size=8.6, bold=True, latin=base.SANS_FONT)
        vp = row.cells[1].add_paragraph()
        base.add_text(vp, value, size=8.9, latin=base.EN_FONT)
    doc.add_page_break()


def add_heading(doc, text):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(11)
    p.paragraph_format.space_after = Pt(5)
    base.set_keep_with_next(p)
    base.add_text(p, text, size=11.0, bold=True, latin=base.SANS_FONT)


def render_text_block(doc, en, zh):
    en_parts = en if isinstance(en, list) else [en]
    zh_parts = zh if isinstance(zh, list) else [zh]
    for idx, part in enumerate(en_parts):
        add_para(doc, part, size=9.25, color="111827", before=2 if idx == 0 else 0, after=2)
    for part in zh_parts:
        add_para(doc, part, size=8.55, color="4B5563", before=0, after=5, indent=0.28)


def render_sections(doc, sections):
    for heading, rows in sections:
        add_heading(doc, heading)
        for en, zh in rows:
            render_text_block(doc, en, zh)


def add_table(doc, headers, rows):
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    base.set_table_width(table, 100)
    for i, h in enumerate(headers):
        cell = table.rows[0].cells[i]
        base.set_cell_borders(cell)
        base.set_cell_shading(cell, base.LIGHT)
        base.clear_cell(cell)
        p = cell.add_paragraph()
        base.add_text(p, h, size=8.3, bold=True, latin=base.SANS_FONT)
    for row_data in rows:
        row = table.add_row()
        for i, value in enumerate(row_data):
            cell = row.cells[i]
            base.set_cell_borders(cell)
            base.clear_cell(cell)
            p = cell.add_paragraph()
            base.add_text(p, value, size=8.25, latin=base.EN_FONT)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def add_signature(doc):
    add_heading(doc, "Signatures / 签署")
    table = doc.add_table(rows=6, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    base.set_table_width(table, 100)
    rows = [
        ("Provider / 服务提供者", "Client / 客户"),
        (f"Brand: ManDoNothing / Operation Forge\nLegal Entity: {base.PROVIDER_LEGAL_NAME}\nNotice Email: [●]", f"Legal Name: {base.CLIENT_SIGNATURE_NAME}\n{base.CLIENT_EXPECTED_NAME}\nNotice Email: [●]"),
        ("Signature:", "Signature:"),
        ("Name:", "Name:"),
        ("Title:", "Title:"),
        ("Date:", "Date:"),
    ]
    for row, values in zip(table.rows, rows):
        for idx, value in enumerate(values):
            cell = row.cells[idx]
            base.set_cell_borders(cell)
            if row is table.rows[0]:
                base.set_cell_shading(cell, base.LIGHT)
            base.clear_cell(cell)
            p = cell.add_paragraph()
            base.add_text(p, value, size=8.8, bold=(row is table.rows[0]), latin=base.EN_FONT)


SECTIONS = [
    (
        "Preamble / 前言",
        [
            (
                'This Operation Forge Services Agreement (this "Agreement") is entered into as of the Effective Date by and between ManDoNothing / Operation Forge, acting through its legal entity Abundant Wins Limited (Samoa) ("Provider"), and the Client identified on the signature page. Provider and Client are each a "Party" and together the "Parties." The Client is expected to be Nuanwa International Technology Limited / 暖哇国际科技有限公司 or another entity confirmed on execution, and the entity that signs this Agreement will be the Client bound by this Agreement.',
                "本 Operation Forge 服务契约（「本契约」）由 ManDoNothing / Operation Forge（其法律主体为 Abundant Wins Limited (Samoa)，「服务提供者」）与签署页所载客户于生效日签订。服务提供者与客户各称「一方」，合称「双方」。客户预计为 Nuanwa International Technology Limited / 暖哇国际科技有限公司，或签署时确认之其他主体；实际签署本契约之主体即为受本契约约束之客户。"
            )
        ],
    ),
    (
        "1. Definitions / 定义",
        [
            (
                '1.1 "Client Materials" means Client\'s data, code, repositories, documents, architecture, product requirements, tickets, prompts, tools, credentials, systems, personnel inputs, policies, workflows, and other materials provided by or on behalf of Client.',
                "1.1 「客户材料」指由客户或代表客户提供之数据、代码、repositories、文件、架构、产品需求、工单、prompts、工具、credentials、系统、人员输入、政策、工作流程及其他材料。"
            ),
            (
                '1.2 "Current Services" means only the Operation Forge implementation, LLM-assisted engineering workflow adoption, SDD/TDD engineering pilot, governance framework, workflow design, training, and capability transfer services expressly described in this Agreement and Exhibit A.',
                "1.2 「本阶段服务」仅指本契约及附件 A 明确描述之 Operation Forge 导入、LLM 辅助工程工作流程导入、SDD/TDD 工程 pilot、治理框架、工作流程设计、培训及能力转移服务。"
            ),
            (
                '1.3 "Deliverables" means the specific outputs expressly listed as deliverables in Exhibit A.',
                "1.3 「交付项目」指附件 A 明确列为交付项目之具体成果。"
            ),
            (
                '1.4 "Provider Materials" means Provider\'s pre-existing and independently developed technology, know-how, methods, frameworks, prompts, templates, training materials, documentation structures, code, scripts, workflows, system designs, software, configurations, implementation patterns, integration approaches, and other intellectual property.',
                "1.4 「服务提供者材料」指服务提供者既有或独立开发之技术、know-how、方法、框架、prompts、模板、训练材料、文件架构、代码、脚本、工作流程、系统设计、软件、配置、导入模式、整合方法及其他知识产权。"
            ),
            (
                '1.5 "Future Services" means any subsequent advanced LLM workflow implementation, production operation, commercialization, licensing, joint venture, source code delivery, repository access, production maintenance, or managed service work after or outside the Current Services.',
                "1.5 「后续服务」指本阶段服务之后或之外任何进阶 LLM 工作流程导入、生产运营、商业化、授权、合资、source code 交付、repository 访问、生产维护或代管服务。"
            ),
            (
                '1.6 "Third-Party Services" means third-party LLMs, AI models, IDEs, development tools, APIs, cloud services, SaaS products, repositories, computing resources, token plans, and other third-party products or services used in connection with the Current Services.',
                "1.6 「第三方服务」指与本阶段服务相关使用之第三方 LLM、AI 模型、IDE、研发工具、API、云端服务、SaaS 产品、repositories、运算资源、token 方案及其他第三方产品或服务。"
            ),
        ],
    ),
    (
        "2. Scope and Service Nature / 范围及服务性质",
        [
            (
                "2.1 Current Engagement Scope. The Parties acknowledge that the Current Services are limited to Operation Forge implementation, LLM-assisted engineering workflow adoption, SDD/TDD engineering pilot, governance framework, workflow design, training, and capability transfer. The Current Services do not include production deployment, operation, commercialization, or implementation of any closed-loop system for Client's internal management or for Client's customers, unless separately agreed in a written agreement signed by both Parties.",
                "2.1 本阶段服务范围。双方确认，本阶段服务限于 Operation Forge 导入、LLM 辅助工程工作流程导入、SDD/TDD 工程 pilot、治理框架、工作流程设计、培训及能力转移。本阶段服务不包括为客户内部管理或客户之客户进行任何闭环系统之正式部署、运营、商业化或导入，除非双方另行签署书面契约。"
            ),
            (
                "2.2 Included Services. Provider will provide the Current Services during the 90-day term as further described in Exhibit A. No service, deliverable, warranty, support, license, or transfer is included unless expressly stated in this Agreement or Exhibit A.",
                "2.2 包含服务。服务提供者将于 90 日期限内提供附件 A 进一步描述之本阶段服务。除本契约或附件 A 明确记载者外，不包含任何服务、交付项目、保证、支持、授权或移转。"
            ),
            (
                "2.3 Training and Capability Transfer. The central purpose of the Current Services is to train and enable Client's personnel to use LLM-assisted engineering practices, SDD/TDD workflows, governance controls, and Operation Forge methods. Provider is not responsible for replacing Client's engineering management, operating Client's engineering organization, or delivering production software on Client's behalf unless separately agreed.",
                "2.3 培训及能力转移。本阶段服务之核心目的，是训练并使客户人员能运用 LLM 辅助工程实务、SDD/TDD 工作流程、治理控管及 Operation Forge 方法。除另有约定外，服务提供者不负责取代客户工程管理、运营客户工程组织，或代表客户交付正式产品软件。"
            ),
            (
                "2.4 Designated Service Recipient; Affiliate Authorization; Client Responsibility. Client may request Provider to provide the Current Services to Client or to a specific Client affiliate or related entity designated in writing by Client. Client represents that it has authority to designate that recipient and will cause that recipient and its personnel to comply with this Agreement. Client remains the primary obligor and is responsible for all payment obligations, authorizations, access rights, Client Materials, Client responsibilities, restrictions, indemnities, and liabilities relating to any designated recipient.",
                "2.4 指定服务接收方；关系企业授权；客户责任。客户得请求服务提供者向客户或由客户书面指定之特定客户关系企业或关联实体提供本阶段服务。客户声明其有权指定该接收方，并应促使该接收方及其人员遵守本契约。客户仍为主要债务人，并对与任何指定接收方相关之一切付款义务、授权、访问权、客户材料、客户责任、限制、补偿及责任负责。"
            ),
        ],
    ),
    (
        "3. Term; 90-Day Package Commitment / 期间；90 天套装承诺",
        [
            (
                "3.1 Term; Early Conclusion. The service period is 90 days beginning on the Effective Date, unless extended by a written agreement signed by both Parties; provided, however, that the Parties may mutually agree to conclude this engagement before the expiration of the 90-day period if the agreed Services have been completed, Client has accepted the Deliverables, and the Parties have agreed on a subsequent phase of engagement or other follow-on arrangements. Any such early conclusion is not a termination of this Agreement and does not reduce, waive, or defer Client's payment obligations under Section 4.",
                "3.1 期间；提前结案。服务期间自生效日起 90 日，除非双方另以书面签署延长；但如约定服务已完成、客户已接受交付项目，且双方已就下一阶段合作或其他后续安排达成合意，双方得相互同意于 90 日期限届满前提前结束本阶段服务。该等提前结案并非终止本契约，亦不减少、免除或延后客户依第 4 条之付款义务。"
            ),
            (
                "3.2 Package Commitment. Client's payment obligation is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by partial completion. Early conclusion under Section 3.1 does not reduce, waive, defer, or otherwise affect Client's obligation to pay the full package commitment.",
                "3.2 套装承诺。客户付款义务为固定、不可取消、不可退款之 90 天套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依部分完成比例拆分。依第 3.1 条提前结案，不减少、免除、延后或以其他方式影响客户支付全部套装承诺费之义务。"
            ),
            (
                "3.3 No Early Termination for Convenience. Client may not terminate this Agreement for convenience during the 90-day term, refuse scheduled payments, or demand a partial refund, fee reduction, setoff, or pro rata adjustment based on dissatisfaction, internal delay, change in business priority, non-use, personnel unavailability, or partial completion.",
                "3.3 不得任意提前终止。客户不得于 90 天期间内任意终止本契约、拒绝支付到期款项，或基于不满意、内部延迟、商业优先顺序变更、未使用、人员无法配合或部分完成等理由，要求部分退款、减价、抵销或按比例调整。"
            ),
            (
                "3.4 Post-Term Services. After the 90-day term, Provider has no obligation to provide additional service, support, maintenance, training, production operation, handover, troubleshooting, source code access, repository access, or commercialization support unless the Parties sign a separate written agreement. Fees for any later work may be hourly, monthly, retainer-based, fixed-fee, license-based, revenue-sharing, or otherwise as further negotiated by the Parties.",
                "3.4 期满后服务。90 天期间届满后，除非双方另行签署书面契约，服务提供者无义务提供任何额外服务、支持、维护、培训、生产运营、交接、故障排除、source code 访问、repository 访问或商业化支持。后续工作费用得按时、按月、retainer、固定费、授权费、收益分成或由双方另行协商之其他方式计算。"
            ),
        ],
    ),
    (
        "4. Fees; Payment; Gross-Up; Payment Remedies / 费用；付款；Gross-Up；付款救济",
        [
            (
                "4.1 Total Fee. Client will pay Provider a total package commitment of USD 45,000 net to Provider for the Current Services.",
                "4.1 总费用。客户应就本阶段服务向服务提供者支付总套装承诺费 USD 45,000，且该金额为服务提供者实收金额。"
            ),
            (
                [
                    "4.2 Payment Schedule. Client will pay the total fee according to the following schedule:",
                    "(1) USD 5,000 net to Provider upon signing or no later than Day 5 after the Effective Date, as a non-refundable down payment.",
                    "(2) USD 20,000 net to Provider on or before Day 30 after the Effective Date.",
                    "(3) USD 15,000 net to Provider on or before Day 60 after the Effective Date.",
                    "(4) USD 5,000 net to Provider on or before Day 75 after the Effective Date; provided that if the conditions for early conclusion under Section 3.1 are satisfied before Day 75, Client will pay this final installment upon such early conclusion. Early conclusion does not reduce the total fee or the package commitment.",
                ],
                [
                    "4.2 付款时程。客户应依下列时程支付总费用：",
                    "(1) 签署时或生效日后第 5 日前支付 USD 5,000，由服务提供者实收，作为不可退款之 down payment。",
                    "(2) 生效日后第 30 日前支付 USD 20,000，由服务提供者实收。",
                    "(3) 生效日后第 60 日前支付 USD 15,000，由服务提供者实收。",
                    "(4) 生效日后第 75 日前支付 USD 5,000，由服务提供者实收；但如第 3.1 条之提前结案条件于第 75 日前成就，客户应于该提前结案时支付本期尾款。提前结案不减少总费用或套装承诺。",
                ],
            ),
            (
                "4.3 Gross-Up. All amounts are net amounts to be received by Provider. If any VAT, sales tax, withholding tax, income tax withholding, transfer tax, bank charge, payment processing fee, currency conversion fee, remittance fee, or other deduction is imposed, Client will gross up the payment so that Provider receives exactly USD 45,000 in aggregate net funds.",
                "4.3 Gross-Up。所有金额均为服务提供者应实收之净额。如有任何 VAT、销售税、扣缴税、所得税扣缴、转让税、银行费、付款处理费、汇兑费、汇款费或其他扣减，客户应提高付款金额，使服务提供者合计实收净额确为 USD 45,000。"
            ),
            (
                "4.4 Late Payment. Amounts not paid when due accrue interest at 1.5% per month or the maximum rate permitted by law, whichever is lower, plus reasonable collection costs.",
                "4.4 迟延付款。逾期未付款项应按每月 1.5% 或法律允许最高利率中较低者计息，并加计合理催收成本。"
            ),
            (
                "4.5 Suspension. If Client fails to pay any amount when due, Provider may suspend Services and withhold further Deliverables, materials, configurations, workflows, prompts, implementation components, Provider Materials, or access until full payment is received. This remedy is in addition to all other rights and remedies.",
                "4.5 暂停。如客户未于到期时付款，服务提供者得暂停服务，并暂缓进一步提供交付项目、材料、配置、工作流程、prompts、导入组件、服务提供者材料或访问，直至收受全部款项。本救济不影响服务提供者其他权利或救济。"
            ),
            (
                "4.6 Nonpayment; No Setoff; Efficient Recovery. Client's payment obligations are independent covenants. Client may not withhold, defer, reduce, set off, recoup, or condition payment based on dissatisfaction, alleged defects, internal delay, non-use, change in priorities, pending acceptance discussions, alleged counterclaims, or disputes regarding later cooperation. Any unpaid amount is an immediately due monetary debt.",
                "4.6 未付款；不得抵销；有效追偿。客户付款义务为独立承诺。客户不得以不满意、主张瑕疵、内部延迟、未使用、优先级变更、验收讨论未完成、主张反请求或后续合作争议为由，扣留、延后、减少、抵销、追回或附条件支付。任何未付款项均为立即到期之金钱债务。"
            ),
        ],
    ),
    (
        "5. Future Cooperation; Separate Agreements / 后续合作；另行契约",
        [
            (
                "5.1 Future Services Agreement. The Parties may discuss possible follow-on services before or after Day 75. Any Future Services are not included in the Current Services or the fees under this Agreement. Neither Party is obligated to proceed with any Future Services unless both Parties sign a separate written agreement.",
                "5.1 后续服务合约。双方可于第 75 日前后讨论可能之后续服务。任何后续服务均不包含于本阶段服务或本契约费用中；除非双方签署正式书面合约，任一方均无义务进行该等后续服务。"
            ),
            (
                "5.2 No Implied Commitment. Discussions, proposals, roadmap references, technical concepts, estimates, or draft terms relating to Future Services do not create a binding obligation, exclusivity, minimum purchase commitment, license, source code delivery obligation, revenue-sharing right, joint venture, partnership, or commercialization right.",
                "5.2 无默示承诺。与后续服务相关之讨论、提案、roadmap、技术概念、估算或草拟条款，均不构成具约束力之义务、排他、最低采购承诺、授权、source code 交付义务、收益分成权、合资、合伙或商业化权利。"
            ),
            (
                "5.3 Separate Fees. Any fees, royalties, revenue sharing, license fees, retainer fees, support fees, implementation fees, minimum guarantees, audit/reporting mechanics, or other commercial terms for any future agreement must be separately negotiated and documented in the applicable written agreement.",
                "5.3 另议费用。任何后续合约之权利金、收益分成、授权费、retainer、支持费、导入费、最低保证金、稽核及报告机制及其他商业条件，均须另行协商并记载于适用之正式书面合约中。"
            ),
            (
                "5.4 No Implied Rights. Nothing in this Agreement grants Client source code, repository access, resale rights, channel rights, downstream commercialization rights, service bureau rights, third-party implementation rights, sublicensing rights, exclusivity, ownership transfer, technology license, or commercialization rights.",
                "5.4 无默示权利。本契约任何内容均不授予客户取得 source code、repository 访问、转售权、通路权、下游商业化权、service bureau 权、第三方导入权、再授权权、独家权、所有权移转、技术授权或商业化权利。"
            ),
        ],
    ),
    (
        "6. Client Responsibilities / 客户责任",
        [
            (
                "6.1 Client Inputs. Client will timely provide personnel, decision-makers, appropriate repository access, example code, documents, product requirements, architecture information, tools, accounts, approvals, and feedback required for Provider to perform the Current Services. Provider is not responsible for delays or non-performance caused by Client's failure to provide such inputs.",
                "6.1 客户投入。客户应及时提供服务提供者履行本阶段服务所需之人员、决策者、适当之 repository 访问、范例代码、文件、产品需求、架构信息、工具、帐号、批准及反馈。因客户未提供该等投入所致之延迟或未履行，服务提供者不负责。"
            ),
            (
                "6.2 Third-Party Services and Accounts. Client is responsible for all third-party services, tools, model/API keys, tokens, cloud credits, compute resources, subscriptions, licenses, permissions, and accounts selected or provided by Client, including compliance with applicable terms, acceptable use policies, laws, export controls, and data restrictions.",
                "6.2 第三方服务及帐号。客户负责其选择或提供之一切第三方服务、工具、model/API keys、tokens、cloud credits、运算资源、订阅、授权、权限及帐号，包括遵守适用条款、可接受使用政策、法律、出口管制及数据限制。"
            ),
            (
                "6.3 Client or Third-Party Modifications. Provider is not responsible for issues, defects, security risks, data loss, workflow failures, inconsistencies, or performance degradation caused by Client, Client personnel, or any third party modifying, extending, connecting, deploying, operating, or relying on any workflow, material, code, configuration, or recommendation without Provider's written approval.",
                "6.3 客户或第三方修改。因客户、客户人员或任何第三方未经服务提供者书面同意而修改、扩充、连接、部署、操作或依赖任何工作流程、材料、代码、配置或建议所造成之问题、瑕疵、资安风险、数据遗失、工作流程失效、不一致或效能降低，服务提供者不负责。"
            ),
            (
                "6.4 Human Review. Client remains responsible for all engineering, product, security, legal, employment, compliance, business, and operational decisions and must maintain human review of all LLM outputs and LLM-assisted engineering results.",
                "6.4 人为审查。客户仍应对所有工程、产品、资安、法律、雇用、合规、商业及运营决策负责，并必须对所有 LLM 输出及 LLM 辅助工程结果维持人为审查。"
            ),
        ],
    ),
    (
        "7. No Outcome Warranty; Pilot Nature / 无成果保证；Pilot 性质",
        [
            (
                "7.1 No Business Outcome Warranty. Provider does not warrant that the Current Services will increase Client's engineering productivity, operational efficiency, revenue, profitability, valuation, adoption, customer satisfaction, software quality, release speed, employee performance, or cost savings.",
                "7.1 不保证商业成果。服务提供者不保证本阶段服务将增加客户之工程生产力、运营效率、收入、获利、估值、采用率、客户满意度、软件质量、发布速度、员工绩效或成本节省。"
            ),
            (
                "7.2 No Satisfaction Warranty. Client's subjective dissatisfaction, disagreement with Provider's methods, internal inability to absorb training, personnel non-participation, or decision not to use delivered materials does not excuse payment obligations and does not create any refund, fee reduction, rework, or termination right.",
                "7.2 不保证满意度。客户主观不满意、不同意服务提供者方法、内部无法吸收培训、人员未参与，或决定不使用已交付材料，均不免除付款义务，亦不产生退款、减价、重作或终止权。"
            ),
            (
                "7.3 Pilot Nature. The Current Services are pilot consulting, implementation support, training, and capability-transfer services and do not guarantee production readiness, autonomous operation, legal compliance, security certification, or commercial scalability.",
                "7.3 Pilot 性质。本阶段服务为 pilot 性质之顾问、导入支持、培训及能力转移服务，并不保证具备生产环境可用性、自主运营、法规合规、资安认证或商业扩展性。"
            ),
        ],
    ),
    (
        "8. Intellectual Property; Source Code / 知识产权；Source Code",
        [
            (
                "8.1 Provider Materials. Provider retains all right, title, and interest in and to Provider Materials. No Provider Materials are assigned or transferred to Client.",
                "8.1 服务提供者材料。服务提供者保留服务提供者材料之一切权利、所有权及利益。任何服务提供者材料均不让与或移转予客户。"
            ),
            (
                "8.2 Limited Internal Use. Subject to full payment, Provider grants Client a limited, non-exclusive, non-transferable right to use the Deliverables solely for Client's internal evaluation, training, and capability development in connection with the Current Services.",
                "8.2 有限内部使用。以客户付清全部款项为条件，服务提供者授予客户有限、非专属、不得转让之权利，仅得就本阶段服务为客户内部评估、培训及能力建设目的使用交付项目。"
            ),
            (
                "8.3 No Source Code or Repository Delivery. Unless separately agreed in a written agreement signed by Provider, Provider has no obligation to deliver source code, repository access, editable prompt libraries, system architecture, reusable frameworks, scripts, internal notes, working files, model configuration details, credentials, or deployment packages.",
                "8.3 不交付 Source Code 或 Repository。除非服务提供者另以书面签署同意，服务提供者无义务交付 source code、repository 访问、可编辑 prompt libraries、系统架构、可重用框架、脚本、内部笔记、工作档、模型设置细节、credentials 或部署套件。"
            ),
            (
                "8.4 Client Materials. Client retains ownership of Client Materials. Client grants Provider the right to use Client Materials as necessary to perform the Current Services.",
                "8.4 客户材料。客户保留客户材料所有权。客户授予服务提供者为履行本阶段服务所需使用客户材料之权利。"
            ),
        ],
    ),
    (
        "9. Confidentiality; Data; Privilege / 保密；数据；特权",
        [
            (
                "9.1 Confidentiality. Each Party will protect the other Party's non-public information using reasonable care and will use it only to perform or receive Services or exercise rights under this Agreement.",
                "9.1 保密。各方应以合理注意保护他方非公开信息，并仅得为履行或接受服务或行使本契约权利之目的使用。"
            ),
            (
                "9.2 Sensitive Data. Client must not provide highly sensitive, regulated, export-controlled, privileged, or third-party confidential information unless the Parties have separately agreed in writing on the applicable handling requirements.",
                "9.2 敏感数据。除非双方已就处理要求另以书面明确同意，客户不得提供高度敏感、受管制、受出口管制、具特权或第三方机密信息。"
            ),
            (
                "9.3 Legal Privilege. Client is responsible for determining whether use of any LLM tool, third-party platform, repository, or collaboration workflow may affect attorney-client privilege, confidentiality, work-product protection, regulatory duties, or third-party contractual restrictions.",
                "9.3 律师客户特权。客户应自行判断使用任何 LLM 工具、第三方平台、repository 或协作工作流程是否可能影响律师客户特权、保密、工作成果保护、法规义务或第三方合约限制。"
            ),
            (
                "9.4 LLM Data Use. Provider will not knowingly submit Client Confidential Information or Client Materials to any public or non-Client-approved LLM service, except to the extent Client has selected, configured, authorized, or instructed the use of such service for the Current Services.",
                "9.4 LLM 数据使用。除客户已为本阶段服务选择、配置、授权或指示使用相关服务之范围外，服务提供者不会明知而将客户机密信息或客户材料提交至任何公开或未经客户批准之 LLM 服务。"
            ),
        ],
    ),
    (
        "10. Warranties; Disclaimers / 保证；免责",
        [
            (
                "10.1 Mutual Authority. Each Party represents that it has authority to enter into this Agreement.",
                "10.1 相互授权。各方声明其有权签订本契约。"
            ),
            (
                '10.2 Disclaimer. Except as expressly stated in this Agreement, the Services and Deliverables are provided "as is" and "as available." Provider disclaims all implied warranties, including merchantability, fitness for a particular purpose, non-infringement, accuracy, uninterrupted operation, error-free performance, and compatibility.',
                "10.2 免责。除本契约明确记载者外，服务及交付项目均依「现状」及「可提供状态」提供。服务提供者排除所有默示保证，包括适销性、特定目的适用性、不侵权、正确性、不中断运营、无错误效能及相容性。"
            ),
            (
                "10.3 No Legal or Professional Advice. Provider is not a law firm and does not provide legal, regulatory, tax, employment, HR, security certification, audit, or compliance advice. Client remains responsible for obtaining qualified professional advice where needed.",
                "10.3 不提供法律或专业意见。服务提供者并非律师事务所，亦不提供法律、法规、税务、雇用、HR、资安认证、稽核或合规意见。客户仍应视需要自行取得合格专业顾问之意见。"
            ),
        ],
    ),
    (
        "11. Limitation of Liability / 责任限制",
        [
            (
                "11.1 Liability Cap. Provider's aggregate liability arising out of or relating to this Agreement, Exhibit A, the Current Services, the Deliverables, Provider Materials, Third-Party Services, or any related implementation will not exceed USD 45,000.",
                "11.1 责任上限。服务提供者因本契约、附件 A、本阶段服务、交付项目、服务提供者材料、第三方服务或任何相关导入所生或与其相关之累计总责任，不得超过 USD 45,000。"
            ),
            (
                "11.2 Exclusion of Damages. Provider will not be liable for lost profits, lost revenue, lost business opportunity, loss of goodwill, loss of data, business interruption, cost of replacement services, or any indirect, incidental, consequential, special, exemplary, or punitive damages.",
                "11.2 损害排除。服务提供者不就所失利益、收入损失、商业机会损失、商誉损失、数据遗失、营业中断、替代服务成本，或任何间接、附随、衍生、特殊、惩罚性或惩戒性损害负责。"
            ),
            (
                "11.3 Basis of Bargain. The Parties agree that the fees reflect the risk allocation in this Agreement, including the liability cap, disclaimers, exclusions, and fixed package commitment.",
                "11.3 交易基础。双方同意，本契约费用已反映本契约之风险分配，包括责任上限、免责、排除及固定套装承诺。"
            ),
        ],
    ),
    (
        "12. Indemnity / 补偿",
        [
            (
                "12.1 Client Indemnity. Client will indemnify, defend, and hold harmless Provider from third-party claims, losses, damages, costs, and expenses arising from Client Materials, Client instructions, any designated service recipient, Client's or any designated recipient's use or commercialization of outputs, Client or third-party modifications, violation of law or third-party rights, unlicensed or unauthorized use of technology or materials, or failure to maintain human review, permissions, licenses, token capacity, or security controls.",
                "12.1 客户补偿。客户应就因客户材料、客户指示、任何指定服务接收方、客户或任何指定接收方使用或商业化输出、客户或第三方修改、违反法律或第三方权利、未授权或未经许可使用技术或材料，或未维持人为审查、权限、授权、token 容量或资安控管所生第三方请求、损失、损害、成本及费用，补偿、抗辩并使服务提供者免受损害。"
            ),
            (
                "12.2 Unauthorized Tokens, Accounts, and Compute Resources. Without limiting Section 12.1, Client will indemnify, defend, and hold harmless Provider from claims, investigations, account suspensions, platform actions, penalties, losses, and expenses arising out of or relating to Client's procurement, possession, use, sharing, resale, transfer, or attempted use of any illegally obtained, unauthorized, stolen, misappropriated, gray-market, fraudulently obtained, account-shared, quota-circumventing, region-circumventing, sanction-restricted, export-restricted, or otherwise non-compliant tokens, API keys, accounts, credentials, model access, cloud credits, compute resources, LLM tool access, or Third-Party Services.",
                "12.2 未授权 Token、帐号及运算资源。在不限制第 12.1 条之前提下，客户应就因客户取得、持有、使用、分享、转售、移转或尝试使用任何非法取得、未授权、遭窃、挪用、灰色市场、欺诈取得、共用帐号、规避额度、规避地区限制、受制裁限制、受出口限制或其他不合规之 tokens、API keys、帐号、credentials、模型访问、云端点数、运算资源、LLM 工具访问或第三方服务所生或相关之请求、调查、帐号停权、平台处置、罚款、损失及费用，补偿、抗辩并使服务提供者免受损害。"
            ),
            (
                "12.3 Procedure. The indemnified Party must provide prompt notice, reasonable cooperation, and control of the defense and settlement to the indemnifying Party. The indemnifying Party may not settle a claim in a manner that admits fault by the indemnified Party or imposes non-monetary obligations without the indemnified Party's prior written consent.",
                "12.3 程序。受补偿方应及时通知、提供合理合作，并将抗辩及和解之控制权交予补偿方。补偿方不得未经受补偿方事前书面同意，以承认受补偿方过失或施加非金钱义务之方式和解。"
            ),
        ],
    ),
    (
        "13. Termination; Effect / 终止；效力",
        [
            (
                "13.1 Termination for Cause. Either Party may terminate for material breach if the breach remains uncured 10 days after written notice. Termination does not affect Client's obligation to pay all amounts accrued before termination. Because the fee is a fixed, non-cancellable, non-refundable 90-day package commitment, Client remains responsible for scheduled payments under Section 4 except to the limited extent a final, non-appealable determination finds that Provider's uncured material breach directly prevented performance of the corresponding portion of the Current Services.",
                "13.1 违约终止。任一方如有重大违约，且经书面通知后 10 日仍未补正，他方得终止本契约。终止不影响客户支付终止前已发生款项之义务。鉴于本费用为固定、不可取消、不可退款之 90 天套装承诺，除非有最终且不可上诉之认定确认服务提供者未补正之重大违约直接阻碍本阶段服务相对部分之履行，客户仍应依第 4 条支付排定款项。"
            ),
            (
                "13.2 Survival. Sections concerning fees, IP, confidentiality, disclaimers, limitation of liability, indemnity, future restrictions, governing law, disputes, notices, and miscellaneous provisions survive expiration or termination.",
                "13.2 存续。有关费用、知识产权、保密、免责、责任限制、补偿、后续限制、准据法、争议解决、通知及一般条款之规定，于期间届满或终止后仍继续有效。"
            ),
        ],
    ),
    (
        "14. Miscellaneous / 一般条款",
        [
            (
                "14.1 Independent Contractor. Provider is an independent contractor and not Client's employee, agent, partner, fiduciary, or joint venturer under this Agreement.",
                "14.1 独立承包商。服务提供者为独立承包商，非客户之员工、代理人、合伙人、受任人或本契约下之合资方。"
            ),
            (
                "14.2 No Exclusivity. Unless separately agreed in writing, Provider may provide similar services to others and may use general skills, ideas, know-how, and experience retained in unaided memory.",
                "14.2 非独家。除非另以书面约定，服务提供者得向他人提供类似服务，并得使用其未借助资料而记忆之一般技能、想法、know-how 及经验。"
            ),
            (
                "14.3 Assignment. Client may not assign this Agreement without Provider's prior written consent. Provider may assign this Agreement to an affiliate or in connection with a merger, reorganization, or sale of substantially all assets.",
                "14.3 转让。未经服务提供者事前书面同意，客户不得转让本契约。服务提供者得将本契约转让予关系企业，或因合并、重组或实质全部资产出售而转让。"
            ),
            (
                "14.4 Governing Law; SIAC Arbitration; Technical Expertise. This Agreement is governed by the laws of Singapore, without regard to conflict-of-law rules. Any dispute arising out of or relating to this Agreement, including any dispute regarding payment, scope, Deliverables, Provider Materials, Future Services, or technical performance, will be referred to and finally resolved by arbitration administered by the Singapore International Arbitration Centre (SIAC) in accordance with the SIAC Rules in force when the arbitration is commenced. The seat of arbitration will be Singapore, the tribunal will consist of one arbitrator, and the language of arbitration will be English. For payment disputes or disputes with an amount in controversy not exceeding USD 100,000, the Parties agree to request and support the most efficient procedure available under the SIAC Rules, including any streamlined, expedited, documents-only, preliminary determination, or summary procedure available to the tribunal. The Parties will request that the sole arbitrator have substantial experience with LLM-assisted software workflows, software implementation, or technology consulting disputes. The tribunal may award unpaid fees, interest, reasonable attorneys' fees, expert fees, SIAC fees, tribunal fees, and other reasonable collection and arbitration costs to the prevailing Party. Nothing prevents Provider from seeking interim, conservatory, injunctive, or enforcement relief from any court of competent jurisdiction where necessary to preserve rights, protect confidential information or Provider Materials, prevent unauthorized use, or enforce an arbitral award.",
                "14.4 准据法；SIAC 仲裁；技术专业。本契约以新加坡法律为准据法，不适用法律冲突规则。凡因本契约所生或与本契约相关之任何争议，包括付款、范围、交付项目、服务提供者材料、后续服务或技术履行相关争议，均应提交 Singapore International Arbitration Centre（SIAC），依仲裁开始时有效之 SIAC 规则进行仲裁并终局解决。仲裁地为新加坡，仲裁庭由一名仲裁人组成，仲裁语言为英文。就付款争议或争议金额不超过 USD 100,000 之争议，双方同意请求并支持依 SIAC 规则可适用之最有效率程序，包括 streamlined、expedited、文件审理、preliminary determination 或 summary procedure。双方应请求独任仲裁人具备 LLM 辅助软件工作流程、软件导入或技术顾问争议之实质经验。仲裁庭得判给胜诉方未付费用、利息、合理律师费、专家费、SIAC 费用、仲裁庭费用及其他合理催收与仲裁成本。本条不妨碍服务提供者于必要时向有管辖权法院声请临时、保全、禁制或执行救济，以保全权利、保护机密信息或服务提供者材料、防止未经授权使用，或执行仲裁判断。"
            ),
            (
                "14.5 Notices. Notices must be in writing and delivered by personal delivery, courier, or email to the addresses or notice emails designated by the Parties on the signature page.",
                "14.5 通知。通知应以书面为之，并以亲送、快递或电子邮件送达双方于签署页指定之地址或通知邮箱。"
            ),
            (
                "14.6 Amendment. Any amendment must be in writing and signed by both Parties.",
                "14.6 修正。任何修正均须以书面作成并经双方签署。"
            ),
            (
                "14.7 Agreement Documents; Entire Agreement; Superseding Effect; No Reliance. This Agreement consists of the body of this Agreement and Exhibit A. Exhibit A is incorporated into and forms part of this Agreement, and references to this Agreement include Exhibit A unless the context expressly requires otherwise. This Agreement is the entire agreement between the Parties relating to its purpose and subject matter and supersedes all prior and contemporaneous written and oral discussions, negotiations, proposals, drafts, term sheets, emails, messages, meeting notes, presentations, and understandings relating to such purpose and subject matter. Each Party acknowledges that it has not relied on any statement, representation, proposal, forecast, promise, assurance, or understanding not expressly set forth in this Agreement.",
                "14.7 契约文件；完整合意；取代效力；不依赖。本契约由本契约本文及附件 A 构成。附件 A 并入本契约并构成本契约之一部分；除非上下文明示另有要求，凡提及本契约均包括附件 A。本契约构成双方就其目的及标的之完整合意，并取代双方先前或同时就该目的及标的所为之一切书面及口头讨论、协商、提案、草稿、term sheet、电子邮件、讯息、会议记录、简报及理解。各方确认其并未依赖任何未于本契约明确记载之陈述、声明、提案、预测、承诺、保证或理解。"
            ),
            (
                "14.8 Order of Precedence. If there is a conflict between the body of this Agreement and Exhibit A, the body of this Agreement controls, unless a later written amendment signed by both Parties expressly states otherwise.",
                "14.8 优先顺序。如本契约本文与附件 A 有冲突，以本契约本文为准，除非双方嗣后签署之书面修正案明确另有约定。"
            ),
            (
                "14.9 Counterparts; Electronic Signature. This Agreement may be executed in counterparts and by electronic signature, each of which is deemed an original.",
                "14.9 份数；电子签章。本契约得以数份签署并得以电子签章签署，各份均视为正本。"
            ),
            (
                "14.10 Controlling Language. This Agreement is prepared in English with Chinese translation. If there is any discrepancy or inconsistency, the English version controls and prevails.",
                "14.10 准据语言。本契约以英文作成并附中文翻译。如有任何差异或不一致，以英文版本为准并优先适用。"
            ),
        ],
    ),
]


EXHIBIT = [
    (
        "Exhibit A: Current Services Scope / 附件 A：本阶段服务范围",
        [
            (
                "Current Services Scope: Operation Forge 90-Day LLM-Assisted Engineering Workflow Implementation Pilot.",
                "本阶段服务范围：Operation Forge 90 日 LLM 辅助工程工作流程导入 Pilot。"
            )
        ],
    ),
    (
        "A.1 Included Work / 包含工作",
        [
            (
                [
                    "(1) Discovery and assessment of Client's current R&D delivery workflow, LLM readiness, toolchain, and team practices.",
                    "(2) Design of an LLM-assisted R&D delivery operating model using SDD/TDD engineering pilot practices.",
                    "(3) Implementation support for selected workflows, including requirements decomposition, specification drafting, test-driven workflows, LLM-assisted implementation review loops, and human approval gates.",
                    "(4) Governance framework for LLM-assisted engineering use, including roles, approval points, risk controls, escalation paths, and usage boundaries.",
                    "(5) Training sessions and working sessions for Client personnel to learn LLM-assisted engineering, SDD/TDD workflows, prompt practices, review discipline, and operational adoption.",
                    "(6) Capability transfer through templates, examples, workflow notes, and practical exercises selected by Provider for the pilot.",
                ],
                [
                    "(1) 盘点及评估客户现行研发交付工作流程、LLM 准备程度、工具链及团队实务。",
                    "(2) 设计运用 SDD/TDD 工程 pilot 实务之 LLM 辅助研发交付作业模式。",
                    "(3) 就选定工作流程提供导入支持，包括需求拆解、规格撰写、test-driven 工作流程、LLM 辅助实施 review loops 及人为批准关卡。",
                    "(4) 建立 LLM 辅助工程使用治理框架，包括角色、批准点、风险控管、升级路径及使用边界。",
                    "(5) 为客户人员提供培训及工作会议，以学习 LLM 辅助工程、SDD/TDD 工作流程、prompt 实务、review discipline 及运营采用。",
                    "(6) 透过服务提供者为 pilot 选定之模板、范例、工作流程记录及实作演练进行能力转移。",
                ],
            )
        ],
    ),
    (
        "A.2 Express Exclusions / 明确排除",
        [
            (
                [
                    "(1) Production deployment of a closed-loop autonomous system.",
                    "(2) Development, delivery, or operation of systems that replace Client's internal management.",
                    "(3) Source code delivery, repository handover, ownership transfer, escrow, or broad technology license.",
                    "(4) Custom production software development beyond the pilot workflows expressly selected by Provider.",
                    "(5) Managed service, ongoing monitoring, maintenance, production support, security audit, penetration testing, legal advice, compliance certification, or employment/HR advice.",
                    "(6) Any guarantee of productivity improvement, revenue increase, cost reduction, software quality improvement, or Client satisfaction.",
                    "(7) Future Services, JV cooperation, commercialization rights, or licensing of Provider technology or know-how.",
                ],
                [
                    "(1) 闭环自主系统之正式环境部署。",
                    "(2) 开发、交付或运营取代客户内部管理之系统。",
                    "(3) source code 交付、repository 交接、所有权移转、escrow 或广泛技术授权。",
                    "(4) 超出服务提供者明确选定 pilot 工作流程之客制化正式产品软件开发。",
                    "(5) 代管服务、持续监控、维护、生产支持、资安稽核、渗透测试、法律意见、合规认证或雇用/HR 意见。",
                    "(6) 任何生产力提升、收入增加、成本降低、软件质量改善或客户满意度之保证。",
                    "(7) 后续服务、JV 合作、商业化权利，或服务提供者技术或 know-how 之授权。",
                ],
            )
        ],
    ),
    (
        "A.3 Deliverables / 交付项目",
        [
            (
                [
                    "(1) Pilot workflow map or implementation notes for selected R&D workflows.",
                    "(2) LLM-assisted engineering governance framework summary.",
                    "(3) Training materials, examples, or templates selected by Provider for Client's internal learning.",
                    "(4) Capability transfer sessions and working-session outputs.",
                ],
                [
                    "(1) 选定研发工作流程之 pilot workflow map 或导入记录。",
                    "(2) LLM 辅助工程治理框架摘要。",
                    "(3) 服务提供者为客户内部学习选定之培训材料、范例或模板。",
                    "(4) 能力转移会议及工作会议产出。",
                ],
            )
        ],
    ),
    (
        "A.4 Acceptance / 验收",
        [
            (
                "The Current Services will be deemed accepted when Provider has made the applicable Deliverables or training sessions reasonably available to Client. Acceptance is not dependent on Client's subjective satisfaction, adoption, business outcome, internal implementation success, or LLM output quality.",
                "服务提供者已合理提供适用交付项目或培训会议时，本阶段服务即视为验收。验收不以客户主观满意度、采用情形、商业成果、内部导入成功或 LLM 输出质量为条件。"
            )
        ],
    ),
]


def add_exhibit(doc):
    doc.add_section(WD_SECTION.NEW_PAGE)
    add_heading(doc, "Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW")
    render_sections(doc, base.EXHIBIT_ROWS)

    add_heading(doc, "A.3 Deliverables and Completion Evidence")
    add_table(doc, ["Deliverable", "Description", "Completion Evidence"], [r[:3] for r in base.DELIVERABLES])
    add_para(doc, "A.3 交付项目及完成依据", size=8.6, color="4B5563", before=2, after=3, indent=0.28)
    add_table(doc, ["交付项目", "描述", "完成依据"], [r[3:] for r in base.DELIVERABLES])

    add_heading(doc, "A.4 Client Responsibilities / 客户责任")
    render_text_block(
        doc,
        "Client will designate an executive sponsor, day-to-day owner, technical owner, pilot owner, and reviewers; provide timely access to agreed repositories, CI/CD systems, issue trackers, documents, architecture materials, staging or sandbox environments, tool accounts, model/API keys, token or credit budgets, and infrastructure; and provide legal, security, privacy, compliance, open-source, and engineering approvals where required by Client policies.",
        "客户应指定 executive sponsor、day-to-day owner、technical owner、pilot owner 及 reviewers；及时提供约定 repositories、CI/CD systems、issue trackers、文件、架构材料、staging 或 sandbox 环境、工具帐号、model/API keys、token 或 credit 预算及基础设施；并依客户政策提供法律、资安、隐私、合规、open-source 及工程批准。",
    )

    add_heading(doc, "A.5 Exclusions / 排除事项")
    for en, zh in base.EXCLUSIONS:
        render_text_block(doc, en, zh)

    add_heading(doc, "A.6 Timeline")
    add_table(doc, ["Phase", "Estimated Timing"], [r[:2] for r in base.TIMELINE])
    add_para(doc, "A.6 时程", size=8.6, color="4B5563", before=2, after=3, indent=0.28)
    add_table(doc, ["阶段", "预计时程"], [r[2:] for r in base.TIMELINE])
    render_text_block(doc, "Unless expressly stated as fixed, dates are estimates.", "除非明确标示为固定期限，所有日期均为预估。")

    add_heading(doc, "A.7 Fees and Payment / 费用及付款")
    render_text_block(doc, "Implementation fee: USD 45,000 net to Provider.", "导入费用：服务提供者实收净额 USD 45,000。")
    add_table(doc, ["Installment", "Amount", "Due Date"], [r[:3] for r in base.PAYMENTS])
    add_para(doc, "付款时程", size=8.6, color="4B5563", before=2, after=3, indent=0.28)
    add_table(doc, ["分期", "金额", "到期日"], [r[3:] for r in base.PAYMENTS])
    render_text_block(
        doc,
        "The implementation fee is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.",
        "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、交付项目、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。",
    )

    add_heading(doc, "A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作")
    render_text_block(
        doc,
        "Provider's aggregate liability for this SOW, this Agreement, the Services, Deliverables, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.",
        "服务提供者因本 SOW、本契约、服务、交付项目、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。",
    )
    render_text_block(
        doc,
        "Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Deliverables within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.",
        "服务提供者仅就本 SOW 所列服务或交付项目之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。",
    )


def build_docx():
    doc = Document()
    configure_doc(doc)
    add_cover(doc)
    render_sections(doc, SECTIONS)
    add_signature(doc)
    add_exhibit(doc)
    doc.save(OUT_DOCX)


def esc(text):
    return base.esc(text)


def html_block(en, zh):
    en_parts = en if isinstance(en, list) else [en]
    zh_parts = zh if isinstance(zh, list) else [zh]
    en_html = "".join(f"<p>{esc(part)}</p>" for part in en_parts)
    zh_html = "".join(f"<p class='zh'>{esc(part)}</p>" for part in zh_parts)
    return f"<div class='clause'>{en_html}{zh_html}</div>"


def html_sections(sections):
    out = []
    for heading, rows in sections:
        out.append(f"<h2>{esc(heading)}</h2>")
        for en, zh in rows:
            out.append(html_block(en, zh))
    return "\n".join(out)


def html_table(headers, rows):
    head = "".join(f"<th>{esc(h)}</th>" for h in headers)
    body = "".join("<tr>" + "".join(f"<td>{esc(v)}</td>" for v in row) + "</tr>" for row in rows)
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def html_exhibit():
    parts = [
        "<h2>Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW</h2>",
        html_sections(base.EXHIBIT_ROWS),
        "<h2>A.3 Deliverables and Completion Evidence</h2>",
        html_table(["Deliverable", "Description", "Completion Evidence"], [r[:3] for r in base.DELIVERABLES]),
        "<p class='zh'>A.3 交付项目及完成依据</p>",
        html_table(["交付项目", "描述", "完成依据"], [r[3:] for r in base.DELIVERABLES]),
        "<h2>A.4 Client Responsibilities / 客户责任</h2>",
        html_block("Client will designate an executive sponsor, day-to-day owner, technical owner, pilot owner, and reviewers; provide timely access to agreed repositories, CI/CD systems, issue trackers, documents, architecture materials, staging or sandbox environments, tool accounts, model/API keys, token or credit budgets, and infrastructure; and provide legal, security, privacy, compliance, open-source, and engineering approvals where required by Client policies.", "客户应指定 executive sponsor、day-to-day owner、technical owner、pilot owner 及 reviewers；及时提供约定 repositories、CI/CD systems、issue trackers、文件、架构材料、staging 或 sandbox 环境、工具帐号、model/API keys、token 或 credit 预算及基础设施；并依客户政策提供法律、资安、隐私、合规、open-source 及工程批准。"),
        "<h2>A.5 Exclusions / 排除事项</h2>",
        html_block(*base.EXCLUSIONS[0]),
        "<h2>A.6 Timeline</h2>",
        html_table(["Phase", "Estimated Timing"], [r[:2] for r in base.TIMELINE]),
        "<p class='zh'>A.6 时程</p>",
        html_table(["阶段", "预计时程"], [r[2:] for r in base.TIMELINE]),
        html_block("Unless expressly stated as fixed, dates are estimates.", "除非明确标示为固定期限，所有日期均为预估。"),
        "<h2>A.7 Fees and Payment / 费用及付款</h2>",
        html_block("Implementation fee: USD 45,000 net to Provider.", "导入费用：服务提供者实收净额 USD 45,000。"),
        html_table(["Installment", "Amount", "Due Date"], [r[:3] for r in base.PAYMENTS]),
        "<p class='zh'>付款时程</p>",
        html_table(["分期", "金额", "到期日"], [r[3:] for r in base.PAYMENTS]),
        html_block("The implementation fee is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.", "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、交付项目、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。"),
        "<h2>A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作</h2>",
        html_block("Provider's aggregate liability for this SOW, this Agreement, the Services, Deliverables, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.", "服务提供者因本 SOW、本契约、服务、交付项目、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。"),
        html_block("Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Deliverables within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.", "服务提供者仅就本 SOW 所列服务或交付项目之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。"),
    ]
    return "\n".join(parts)


def build_html():
    css = """
    @page { size:A4; margin:18mm 17mm 17mm; }
    body { margin:0; background:white; color:#111827; font-family: Arial, "Noto Sans SC", "Microsoft YaHei", SimSun, sans-serif; font-size:10.4px; line-height:1.42; }
    main { width:210mm; margin:0 auto; background:white; }
    section { padding:18mm 17mm; border-bottom:1px solid #e5e7eb; }
    .cover { min-height:260mm; position:relative; padding-top:20mm; }
    .cover:after { content:""; position:absolute; left:17mm; right:17mm; bottom:20mm; height:1px; background:#e5e7eb; }
    .cover-head { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:84mm; }
    .logo { width:58px; height:auto; display:block; }
    .project-kicker { text-align:right; text-transform:uppercase; letter-spacing:.10em; font-size:10px; color:#111827; font-weight:700; }
    .project-sub { text-align:right; font-size:10px; color:#6b7280; margin-top:4px; }
    h1 { font-size:40px; margin:0 0 8px; letter-spacing:0; color:#111827; text-align:center; }
    .cover h2 { margin:0 0 18px; font-size:40px; color:#111827; text-align:center; line-height:1.05; }
    .cover-service { font-size:22px; font-weight:700; margin:0 0 26px; text-align:center; color:#4b5563; letter-spacing:.02em; }
    .cover-rule { height:8px; background:#111827; margin:0 0 30px; }
    .language-note { color:#4b5563; margin-bottom:4px; }
    h2 { font-size:14px; margin:16px 0 6px; page-break-after:avoid; }
    p { margin:0 0 5px; }
    .zh { color:#4b5563; font-size:9.7px; margin-left:10mm; }
    .clause { margin:0 0 8px; page-break-inside:avoid; }
    table { width:100%; border-collapse:collapse; margin:6px 0 10px; page-break-inside:auto; }
    th, td { border:1px solid #d6d6d6; padding:5px 6px; vertical-align:top; }
    th { background:#f3f4f6; text-align:left; font-size:10px; }
    .meta th { width:32%; }
    """
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'><title>Operation Forge Services Agreement V6</title>",
        f"<style>{css}</style></head><body><main>",
        f"<section class='cover'><div class='cover-head'><img class='logo' src='{base.LOGO.as_uri()}' alt='ManDoNothing logo'><div><div class='project-kicker'>Operation Forge</div><div class='project-sub'>90-Day Implementation Plan</div></div></div><h1>Services Agreement</h1><h2>服务契约</h2><div class='cover-service'>Operation Forge</div><div class='cover-rule'></div><p class='language-note'>English Version Controls</p><p class='language-note'>英文版本为准</p>",
        f"<table class='meta'><tr><th>Provider / 服务提供者</th><td>{esc(base.PROVIDER_DISPLAY_NAME)}</td></tr><tr><th>Client / 客户</th><td>{esc(base.CLIENT_LEGAL_NAME)} / 以签署页确认为准</td></tr><tr><th>Effective Date / 生效日</th><td>[●]</td></tr><tr><th>Language / 语言</th><td>English version controls / 英文版本为准</td></tr></table></section><section>",
        html_sections(SECTIONS),
        "<h2>Signatures / 签署</h2>",
        f"<table><tr><th>Provider / 服务提供者</th><th>Client / 客户</th></tr><tr><td>Brand: ManDoNothing / Operation Forge<br>Legal Entity: {esc(base.PROVIDER_LEGAL_NAME)}<br>Notice Email: [●]</td><td>Legal Name: {esc(base.CLIENT_SIGNATURE_NAME)}<br>{esc(base.CLIENT_EXPECTED_NAME)}<br>Notice Email: [●]</td></tr><tr><td>Signature:</td><td>Signature:</td></tr><tr><td>Name:</td><td>Name:</td></tr><tr><td>Title:</td><td>Title:</td></tr><tr><td>Date:</td><td>Date:</td></tr></table></section><section>",
        html_exhibit(),
        "</section></main></body></html>",
    ]
    OUT_HTML.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
