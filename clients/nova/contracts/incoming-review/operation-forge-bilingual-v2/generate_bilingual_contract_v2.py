from copy import deepcopy
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor


OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-bilingual-v3.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-services-agreement-bilingual-v3.html"
LOGO = Path("/Users/proerror/Documents/Forge/brand/assets/logo-primary-1024.png")

PROJECT_NAME = "Operation Forge"
CLIENT_LEGAL_NAME = "Nuanwa International Technology Limited / 暖哇国际科技有限公司"
CLIENT_SIGNATURE_NAME = "[●]"
CLIENT_EXPECTED_NAME = "Expected to be Nuanwa International Technology Limited / 暖哇国际科技有限公司 or another Hong Kong entity confirmed on execution"
CLIENT_EXPECTED_NAME_ZH = "预计为 Nuanwa International Technology Limited / 暖哇国际科技有限公司，或签署时确认之其他香港主体"
PROVIDER_LEGAL_NAME = "Abundant Wins Limited (Samoa)"
PROVIDER_DISPLAY_NAME = "ManDoNothing / Operation Forge; legal entity: Abundant Wins Limited (Samoa)"
PROVIDER_DISPLAY_NAME_ZH = "ManDoNothing / Operation Forge；法律主体：Abundant Wins Limited (Samoa)"

EN_FONT = "Times New Roman"
ZH_FONT = "SimSun"
SANS_FONT = "Arial"
ACCENT = "111827"
LINE = "D6D6D6"
LIGHT = "F3F4F6"

SIMPLIFIED_MAP = str.maketrans({
    "與": "与", "於": "于", "為": "为", "項": "项", "義": "义", "雙": "双",
    "國": "国", "際": "际",
    "應": "应", "費": "费", "稅": "税", "額": "额", "責": "责", "權": "权",
    "簽": "签", "實": "实", "確": "确", "載": "载", "體": "体", "軟": "软",
    "維": "维", "護": "护", "進": "进", "變": "变", "書": "书", "號": "号",
    "計": "计", "劃": "划", "練": "练", "關": "关", "戶": "户", "經": "经",
    "營": "营", "預": "预", "斷": "断", "對": "对", "條": "条", "協": "协",
    "議": "议", "構": "构", "設": "设", "評": "评", "審": "审", "閱": "阅",
    "產": "产", "業": "业", "線": "线", "當": "当", "資": "资", "據": "据",
    "標": "标", "稱": "称", "則": "则", "內": "内", "決": "决", "顧": "顾",
    "問": "问", "專": "专", "屬": "属", "屆": "届", "終": "终", "顯": "显",
    "獨": "独", "許": "许", "轉": "转", "讓": "让", "損": "损", "違": "违",
    "約": "约", "適": "适", "數": "数", "開": "开", "發": "发", "臺": "台",
    "僅": "仅", "參": "参", "較": "较", "錄": "录", "點": "点", "徑": "径",
    "後": "后", "無": "无", "廣": "广", "範": "范", "導": "导", "續": "续",
    "結": "结", "減": "减", "採": "采", "納": "纳", "輸": "输", "償": "偿",
    "辯": "辩", "類": "类", "機": "机", "須": "须", "歸": "归", "從": "从",
    "並": "并", "異": "异", "務": "务", "處": "处", "華": "华", "證": "证",
    "術": "术", "碼": "码", "庫": "库", "憑": "凭", "證": "证", "啟": "启",
    "備": "备", "註": "注", "優": "优", "購": "购", "單": "单", "頁": "页",
    "識": "识", "別": "别", "該": "该", "選": "选", "擇": "择", "體": "体",
    "簽": "签", "約": "约", "買": "买", "銷": "销", "換": "换", "價": "价",
    "廠": "厂", "補": "补", "總": "总", "勞": "劳", "動": "动", "團": "团",
    "隊": "队", "應": "应", "聲": "声", "明": "明", "記": "记", "紛": "纷",
    "爭": "争", "訴": "诉", "訟": "讼", "雖": "虽", "靈": "灵",
})


def simplify_text(text):
    return str(text).translate(SIMPLIFIED_MAP)


def set_run_font(run, size=9.5, bold=False, color="111827", east_asian=ZH_FONT, latin=EN_FONT):
    run.font.name = latin
    run._element.rPr.rFonts.set(qn("w:eastAsia"), east_asian)
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)


def add_text(paragraph, text, size=9.5, bold=False, color="111827", east_asian=ZH_FONT, latin=EN_FONT):
    run = paragraph.add_run(simplify_text(text))
    set_run_font(run, size=size, bold=bold, color=color, east_asian=east_asian, latin=latin)
    return run


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_borders(cell, color=LINE, size="4"):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in("w:tcBorders")
    if borders is None:
        borders = OxmlElement("w:tcBorders")
        tc_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = "w:{}".format(edge)
        element = borders.find(qn(tag))
        if element is None:
            element = OxmlElement(tag)
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def clear_cell(cell):
    for child in list(cell._tc):
        cell._tc.remove(child)
    cell._tc.append(OxmlElement("w:tcPr"))


def set_table_width(table, width_pct=100):
    tbl = table._tbl
    tbl_pr = tbl.tblPr
    tbl_w = tbl_pr.find(qn("w:tblW"))
    if tbl_w is None:
        tbl_w = OxmlElement("w:tblW")
        tbl_pr.append(tbl_w)
    tbl_w.set(qn("w:type"), "pct")
    tbl_w.set(qn("w:w"), str(width_pct * 50))


def set_cell_width(cell, width_twips):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.find(qn("w:tcW"))
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:type"), "dxa")
    tc_w.set(qn("w:w"), str(width_twips))


def set_keep_with_next(paragraph):
    p_pr = paragraph._p.get_or_add_pPr()
    keep = p_pr.find(qn("w:keepNext"))
    if keep is None:
        p_pr.append(OxmlElement("w:keepNext"))


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def add_field_page_number(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_text(paragraph, "Page ", size=8, color="6B7280", latin=SANS_FONT)
    run = paragraph.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = "PAGE"
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_end)
    set_run_font(run, size=8, color="6B7280", latin=SANS_FONT)


def configure_document(doc):
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.8)
    section.bottom_margin = Cm(1.65)
    section.left_margin = Cm(1.55)
    section.right_margin = Cm(1.55)

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = EN_FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), ZH_FONT)
    normal.font.size = Pt(9.5)

    for style_name in ("Header", "Footer"):
        style = styles[style_name]
        style.font.name = SANS_FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), ZH_FONT)
        style.font.size = Pt(8)
        style.font.color.rgb = RGBColor.from_string("6B7280")

    header = section.header.paragraphs[0]
    add_text(header, f"{PROJECT_NAME} | Services Agreement / 服务契约", size=8, color="6B7280", latin=SANS_FONT)
    footer = section.footer.paragraphs[0]
    add_field_page_number(footer)


def add_cover(doc):
    if LOGO.exists():
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        r = p.add_run()
        r.add_picture(str(LOGO), width=Inches(1.05))

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(78)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_text(p, "Operation Forge", size=24, bold=True, latin=SANS_FONT, east_asian=ZH_FONT)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_text(p, "Services Agreement", size=17, bold=True, latin=SANS_FONT, east_asian=ZH_FONT)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_text(p, "服务契约", size=17, bold=True, latin=SANS_FONT, east_asian=ZH_FONT)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(40)
    add_text(p, "English Version Controls / 英文版本为准", size=9.6, color="4B5563", latin=SANS_FONT)

    meta = doc.add_table(rows=5, cols=2)
    meta.alignment = WD_TABLE_ALIGNMENT.CENTER
    set_table_width(meta, 80)
    rows = [
        ("Service / 服务", "Operation Forge"),
        ("Project / 项目", PROJECT_NAME),
        ("Provider / 服务提供者", f"{PROVIDER_DISPLAY_NAME} / {PROVIDER_DISPLAY_NAME_ZH}"),
        ("Client / 客户", f"{CLIENT_LEGAL_NAME} / 以签署页确认为准"),
        ("Effective Date / 生效日", "[●]"),
    ]
    for row, (label, value) in zip(meta.rows, rows):
        for cell in row.cells:
            set_cell_borders(cell)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        set_cell_shading(row.cells[0], LIGHT)
        set_cell_width(row.cells[0], 3200)
        set_cell_width(row.cells[1], 6400)
        clear_cell(row.cells[0])
        clear_cell(row.cells[1])
        lp = row.cells[0].add_paragraph()
        add_text(lp, label, size=8.5, bold=True, latin=SANS_FONT)
        vp = row.cells[1].add_paragraph()
        add_text(vp, value, size=9.2, latin=EN_FONT)

    doc.add_page_break()


def add_section_heading(doc, title):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(9)
    p.paragraph_format.space_after = Pt(3)
    set_keep_with_next(p)
    add_text(p, title, size=10.2, bold=True, latin=SANS_FONT, east_asian=ZH_FONT)


def add_clause_table(doc, rows):
    table = doc.add_table(rows=1, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    set_table_width(table, 100)
    table.style = "Table Grid"
    hdr = table.rows[0]
    set_repeat_table_header(hdr)
    for idx, text in enumerate(("English", "中文")):
        cell = hdr.cells[idx]
        set_cell_shading(cell, LIGHT)
        set_cell_borders(cell)
        clear_cell(cell)
        p = cell.add_paragraph()
        add_text(p, text, size=8.5, bold=True, latin=SANS_FONT)
    for en, zh in rows:
        row = table.add_row()
        cells = row.cells
        for idx, text in enumerate((en, zh)):
            cell = cells[idx]
            set_cell_borders(cell)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
            set_cell_width(cell, 4700)
            clear_cell(cell)
            parts = text if isinstance(text, list) else [text]
            for part_i, part in enumerate(parts):
                p = cell.add_paragraph()
                p.paragraph_format.space_after = Pt(2)
                p.paragraph_format.line_spacing = 1.05
                add_text(p, part, size=8.9, latin=EN_FONT, east_asian=ZH_FONT)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return table


def add_small_table(doc, headers, rows):
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    set_table_width(table, 100)
    for i, header in enumerate(headers):
        cell = table.rows[0].cells[i]
        set_cell_shading(cell, LIGHT)
        set_cell_borders(cell)
        clear_cell(cell)
        p = cell.add_paragraph()
        add_text(p, header, size=8.3, bold=True, latin=SANS_FONT)
    for row_data in rows:
        row = table.add_row()
        for i, value in enumerate(row_data):
            cell = row.cells[i]
            set_cell_borders(cell)
            clear_cell(cell)
            p = cell.add_paragraph()
            add_text(p, value, size=8.4, latin=EN_FONT, east_asian=ZH_FONT)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


CLAUSES = [
    (
        "Preamble / 前言",
        [
            (
                'This Services Agreement (this "Agreement") is entered into as of the Effective Date by and between ManDoNothing / Operation Forge, acting through its legal entity Abundant Wins Limited (Samoa) ("Provider"), and the Client identified on the signature page. This Agreement governs Provider\'s Operation Forge services for Client. Provider and Client are each a "Party" and together the "Parties." The Client is expected to be Nuanwa International Technology Limited / 暖哇国际科技有限公司 or another Hong Kong entity confirmed on execution, and the entity that signs this Agreement will be the Client bound by this Agreement. This Agreement is prepared in English with Chinese translation; if there is any discrepancy or inconsistency, the English version controls and prevails.',
                "本服务契约（「本契约」）由 ManDoNothing / Operation Forge（其法律主体为 Abundant Wins Limited (Samoa)，「服务提供者」）与签署页所载客户于生效日签订。本契约规范服务提供者为客户提供之 Operation Forge 服务。服务提供者与客户各称「一方」，合称「双方」。客户预计为 Nuanwa International Technology Limited / 暖哇国际科技有限公司，或签署时确认之其他香港主体；实际签署本契约之主体即为受本契约约束之客户。本契约以英文作成并附中文翻译；如有任何差异或不一致，以英文版本为准并优先适用。"
            )
        ],
    ),
    (
        "1. Agreement Documents / 契约文件",
        [
            (
                'This Agreement sets the general legal terms for Provider\'s Operation Forge professional services. Exhibit A is the initial 90-day statement of work ("SOW"). Future work may be performed under additional SOWs or change orders signed by both Parties.',
                "本契约约定服务提供者提供 Operation Forge 专业服务之一般法律条款。附件 A 为初始 90 日工作说明书（「SOW」）。日后工作可由双方另行签署新的 SOW 或变更单进行。"
            ),
            (
                "If a signed SOW conflicts with the body of this Agreement, the SOW controls only for the specific scope, schedule, Service Materials, fees, and operational details of that SOW. The body of this Agreement controls all general legal terms. Purchase orders, procurement portal terms, emails, meeting notes, proposals, or slide decks do not modify this Agreement unless signed by both Parties as an amendment, SOW, or change order.",
                "如已签署 SOW 与本契约本文冲突，SOW 仅就该 SOW 之具体范围、时程、服务材料、费用及执行细节优先；一般法律条款仍以本契约本文为准。采购单、采购系统条款、电子邮件、会议记录、提案或简报均不得修改本契约，除非双方以修正案、SOW 或变更单形式签署同意。"
            ),
        ],
    ),
    (
        "2. Definitions / 定义",
        [
            (
                '"Client Materials" means data, code, repositories, documents, architecture, product requirements, tickets, prompts, tools, credentials, systems, personnel input, policies, workflows, and other materials provided by or on behalf of Client.',
                "「客户材料」指由客户或代表客户提供之数据、代码、repositories、文件、架构、产品需求、工单、prompts、工具、credentials、系统、人员输入、政策、工作流程及其他材料。"
            ),
            (
                '"Service Materials" means the materials, templates, examples, workflow notes, governance recommendations, reports, session outputs, and other supporting materials expressly listed in the applicable SOW. "Services" means the professional services expressly described in the applicable SOW.',
                "「服务材料」指适用 SOW 明确列载之材料、模板、范例、工作流程记录、治理建议、报告、会议产出及其他辅助材料。「服务」指适用 SOW 明确描述之专业服务。"
            ),
            (
                '"Provider Materials" means Operation Forge, Provider\'s pre-existing or independently developed methods, templates, prompts, workflows, tools, code, scripts, training materials, governance models, review checklists, know-how, improvements, and reusable materials.',
                "「服务提供者材料」指 Operation Forge、服务提供者既有或独立开发之方法、模板、prompts、workflows、工具、代码、脚本、训练材料、治理模型、review checklists、know-how、改良及可复用材料。"
            ),
            (
                '"Third-Party Services" means third-party LLMs, AI models, development tools, IDEs, APIs, cloud services, SaaS products, repositories, compute resources, token plans, and similar products or services used in connection with the Services.',
                "「第三方服务」指与服务相关使用之第三方 LLM、AI 模型、研发工具、IDE、API、云端服务、SaaS 产品、repositories、运算资源、token 方案及类似产品或服务。"
            ),
            (
                '"Authorized Users" means Client personnel, contractors, affiliates, or other users authorized by Client to participate in the Services or use any Client-provided tools, accounts, repositories, or environments in connection with the Services.',
                "「授权使用者」指客户授权参与服务或就服务使用任何客户提供工具、帐号、repositories 或环境之客户人员、承包商、关系企业或其他使用者。"
            ),
        ],
    ),
    (
        "3. Services; Scope Control / 服务及范围控管",
        [
            (
                "Provider will provide only the Services and Service Materials expressly stated in the applicable SOW. The initial engagement is limited to LLM-assisted engineering workflow adoption, software delivery enablement, training, pilot workflow design, governance recommendations, and implementation support described in Exhibit A.",
                "服务提供者仅提供适用 SOW 明确列载之服务及服务材料。初始委托限于附件 A 所述之 LLM 辅助工程工作流程导入、软件交付能力建设、训练、pilot 工作流程设计、治理建议及导入支持。"
            ),
            (
                "Unless expressly stated in a SOW, the Services do not include production operations, full-time engineering labor, outsourced development, broad refactoring, managed services, security audits, legal or compliance advice, ongoing monitoring, maintenance, additional repositories, additional teams, new integrations, source code delivery, escrow, or handover packages.",
                "除非 SOW 明确约定，服务不包括 production operations、全职工程人力、外包开发、大型重构、代管服务、资安审计、法律或合规建议、持续监控、维护、额外 repositories、额外团队、新整合、source code 交付、escrow 或 handover package。"
            ),
            (
                "Any change to scope, Service Materials, completion evidence, systems, permissions, support, schedule, assumptions, fees, or Client responsibilities requires a written change order or new SOW approved by both Parties.",
                "任何范围、服务材料、完成依据、系统、权限、支持、时程、假设、费用或客户责任之变更，均须由双方以书面变更单或新 SOW 确认。"
            ),
        ],
    ),
    (
        "4. Client Responsibilities / 客户责任",
        [
            (
                "Client will provide timely access to personnel, repositories, systems, documents, technical context, approvals, sandbox or staging environments, third-party accounts, LLM-assisted development tool seats, model/API keys, token or credit budgets, and infrastructure required for the Services.",
                "客户应及时提供服务所需之人员、repositories、系统、文件、技术脉络、批准、sandbox 或 staging 环境、第三方帐号、LLM 辅助研发工具席次、model/API keys、token 或 credit 预算及基础设施。"
            ),
            (
                "Client remains responsible for business decisions, personnel management, production systems, security posture, internal policies, legal and compliance review, open-source review, deployment decisions, and human review of all LLM outputs, code, recommendations, and workflow changes.",
                "客户仍负责商业决策、人员管理、production systems、安全态势、内部政策、法律与合规审阅、open-source 审阅、部署决策，以及所有 LLM 输出、代码、建议及工作流程变更之人为审查。"
            ),
            (
                "Client is responsible for obtaining all rights, consents, licenses, and approvals needed for Provider to receive Client Materials, access agreed systems, use Client-selected tools, and provide Services to any Client affiliate or designated team. If Services are provided to a Client affiliate or designated service recipient, Client remains responsible for that recipient's cooperation, materials, access, instructions, and payment-related obligations.",
                "客户负责取得服务提供者接收客户材料、访问约定系统、使用客户指定工具，并向客户关系企业或指定团队提供服务所需之一切权利、同意、授权及批准。如服务提供予客户关系企业或指定服务接收方，客户仍对该接收方之配合、材料、访问、指示及付款相关义务负责。"
            ),
            (
                "Client is responsible for administering and protecting all accounts, credentials, repositories, LLM tool seats, model/API keys, token budgets, cloud resources, and environments made available for the Services, including using commercially reasonable security measures such as multi-factor authentication where available. Client is responsible for all activity by Authorized Users and must promptly disable compromised or unauthorized accounts.",
                "客户负责管理并保护为服务提供之所有帐号、credentials、repositories、LLM 工具席次、model/API keys、token 预算、云端资源及环境，包括在可用时使用多因素认证等商业上合理之安全措施。客户对授权使用者之一切活动负责，并应及时停用遭入侵或未经授权之帐号。"
            ),
            (
                "Client represents that all tools, accounts, credentials, model/API keys, tokens, cloud credits, compute resources, repositories, datasets, and software made available for the Services are lawfully obtained, properly licensed, and authorized for the intended use. Provider may rely on Client's representation and has no duty to investigate their source or legal status.",
                "客户声明其为服务提供之所有工具、帐号、credentials、model/API keys、tokens、cloud credits、运算资源、repositories、数据集及软件均为合法取得、已适当授权并获准用于预定用途。服务提供者得信赖客户该等声明，且无义务调查其来源或法律状态。"
            ),
        ],
    ),
    (
        "5. Fees; Taxes; Payment / 费用、税费及付款",
        [
            (
                "Client will pay the fees stated in the applicable SOW. For Exhibit A, Provider must receive USD 45,000 net as the fixed implementation fee. Fees are not contingent on satisfaction, adoption, revenue increase, cost reduction, engineering velocity, code quality, or LLM output quality.",
                "客户应支付适用 SOW 所载费用。就附件 A 而言，服务提供者应实收 USD 45,000 净额固定导入费用。费用不以客户满意度、采纳率、营收增加、成本降低、工程速度、代码质量或 LLM 输出质量为条件。"
            ),
            (
                "For Exhibit A, Client's payment obligation is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion.",
                "就附件 A 而言，客户付款义务为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、服务材料、使用情形或部分完成比例拆分。"
            ),
            (
                "Fees exclude taxes, duties, VAT, GST, withholding tax, bank charges, wire transfer fees, foreign exchange fees, payment processing fees, Third-Party Services, cloud costs, model/API costs, token or credit usage, and similar amounts. Client will gross up or reimburse such amounts so Provider receives the net fees stated in the applicable SOW.",
                "费用不含税费、关税、VAT、GST、预提税、银行费用、银行转账费用、汇率兑换费用、付款处理费、第三方服务、云端成本、model/API 成本、token 或 credit 使用费及类似费用。客户应补足或偿还该等金额，使服务提供者实收适用 SOW 所载净额费用。"
            ),
            (
                "Amounts not paid when due accrue interest at 1.5% per month or the maximum rate permitted by law, whichever is lower, plus reasonable collection costs. Client may not withhold, reduce, defer, set off, or condition payment based on dissatisfaction, internal delay, non-use, change in priorities, pending acceptance discussions, or alleged counterclaims.",
                "逾期未付款项应按每月 1.5% 或法律允许最高利率中较低者计息，并加计合理催收成本。客户不得以不满意、内部延迟、未使用、优先级变更、验收讨论未完成或主张反请求等理由，扣留、减少、延后、抵销或附条件支付款项。"
            ),
            (
                "If Client fails to pay any amount when due, Provider may suspend Services, withhold further Service Materials, and restrict or disable Provider-controlled workflows, templates, configurations, prompts, implementation materials, or access until all overdue amounts are paid. This remedy is in addition to all other rights and remedies.",
                "如客户未于到期时付款，服务提供者得暂停服务、暂缓进一步提供服务材料，并限制或停用由服务提供者控制之 workflows、templates、configurations、prompts、导入材料或访问，直至所有逾期款项付清。本救济不影响服务提供者其他权利或救济。"
            ),
        ],
    ),
    (
        "6. Services Completion; Training Materials / 服务完成及培训材料",
        [
            (
                "The Services are primarily training, coaching, enablement, workflow-design, implementation-support, and capability-transfer services. Materials, templates, examples, workflow notes, governance recommendations, reports, and other outputs are supporting materials for the Services and are not custom software deliverables, production-ready systems, or outcome-based work product unless expressly stated in the applicable SOW.",
                "本服务主要为训练、coaching、赋能、工作流程设计、导入支持及能力转移服务。材料、模板、范例、工作流程记录、治理建议、报告及其他产出均为服务之辅助材料；除非适用 SOW 明确约定，并非客制化软件交付、可用于正式生产之系统，亦非以成果为条件之工作成果。"
            ),
            (
                "The Services and applicable materials will be deemed completed and accepted when Provider has delivered or made reasonably available the applicable training sessions, working sessions, materials, templates, examples, workflow notes, governance recommendations, reports, or other activities described in the applicable SOW. Acceptance is not dependent on Client's subjective satisfaction, personnel attendance, learning, mastery, adoption, business outcome, internal implementation success, LLM output quality, or production use.",
                "服务提供者已交付或合理提供适用 SOW 所述之培训会议、工作会议、材料、模板、范例、工作流程记录、治理建议、报告或其他活动时，相关服务及材料即视为完成并验收。验收不以客户主观满意度、人员出席、学习、熟练、采用、商业成果、内部导入成功、LLM 输出质量或 production use 为条件。"
            ),
            (
                "Provider's role is to coach, train, guide, and assist Client personnel in understanding and applying LLM-assisted engineering practices, SDD/TDD workflows, governance controls, and Operation Forge methods. Provider does not guarantee that Client or Client personnel will learn, master, retain, adopt, operationalize, or successfully apply such methods. Client may not claim breach, non-performance, refund, fee reduction, setoff, free extension, additional unpaid training, or nonpayment based on Client personnel not learning, not understanding, not attending, not practicing, not adopting, or not achieving internal proficiency.",
                "服务提供者之角色系作为 coach、培训者、指导者及协助者，协助客户人员理解并运用 LLM 辅助工程实务、SDD/TDD 工作流程、治理控管及 Operation Forge 方法。服务提供者不保证客户或客户人员能学会、熟练、记住、采用、营运化或成功运用该等方法。客户不得以客户人员未学会、未理解、未出席、未练习、未采用或未达成内部熟练度为由，主张违约、未履行、退款、减价、抵销、免费延长、额外无偿培训或拒绝付款。"
            ),
            (
                "Client must notify Provider within ten (10) business days only if a scheduled session was not made reasonably available or a listed material was not delivered in any material respect. Provider's sole obligation for a valid notice is to make the applicable session or material reasonably available or correct the material omission.",
                "客户仅可于排定会议未被合理提供，或列明材料存在重大遗漏时，于十 (10) 个营业日内通知服务提供者。对于有效通知，服务提供者之唯一义务为合理提供相关会议或材料，或补正该重大遗漏。"
            ),
        ],
    ),
    (
        "7. LLM and Third-Party Services / LLM 及第三方服务",
        [
            (
                "Client acknowledges that LLM-assisted development tools, AI models, and Third-Party Services may produce inaccurate, incomplete, insecure, non-deterministic, unsuitable, infringing, or non-compliant outputs, and may change because of model updates, vendor terms, API changes, pricing changes, outages, or platform limitations.",
                "客户确认 LLM 辅助研发工具、AI 模型及第三方服务可能产生不正确、不完整、不安全、非确定性、不适当、侵权或不合规之输出，且可能因模型更新、供应商条款、API 变更、价格变更、中断或平台限制而变动。"
            ),
            (
                "Client must apply appropriate human review before relying on, merging, deploying, shipping, or acting on any LLM output. Provider is not responsible for Third-Party Services, vendor terms, outages, pricing, security incidents, model behavior, token limits, account restrictions, or Client-selected configurations.",
                "客户在依赖、merge、deploy、ship 或采取任何 LLM 输出行动前，必须进行适当人为审查。服务提供者不对第三方服务、供应商条款、中断、定价、资安事件、模型行为、token 限制、帐号限制或客户选择之设置负责。"
            ),
            (
                "Client will not use the Services, Service Materials, Provider Materials, LLM tools, or Third-Party Services for unauthorized, unlawful, infringing, harmful, fraudulent, security-compromising, privacy-violating, sanctions-restricted, export-restricted, or third-party-contract-violating purposes. Client is responsible for complying with all applicable laws, platform terms, acceptable use policies, export controls, data restrictions, and internal policies applicable to Client's use.",
                "客户不得将服务、服务材料、服务提供者材料、LLM 工具或第三方服务用于未经授权、违法、侵权、有害、欺诈、损害资安、违反隐私、受制裁限制、受出口限制或违反第三方合约之目的。客户负责遵守适用于客户使用行为之一切法律、平台条款、可接受使用政策、出口管制、数据限制及内部政策。"
            ),
            (
                "Provider will not knowingly submit Client Confidential Information or Client Materials to any public or non-Client-approved LLM service, except to the extent Client has selected, configured, authorized, or instructed the use of such service for the Services.",
                "除客户已为服务目的选择、配置、授权或指示使用相关服务之范围外，服务提供者不会明知而将客户机密信息或客户材料提交至任何公开或未经客户批准之 LLM 服务。"
            ),
        ],
    ),
    (
        "8. Confidentiality, Data, and Security / 保密、数据及安全",
        [
            (
                "Each Party will protect the other Party's non-public business, technical, financial, product, source code, workflow, prompt, configuration, and contract information using at least reasonable care and will use it only to perform or receive Services or exercise rights under this Agreement. These confidentiality obligations continue for three (3) years after disclosure, and for trade secrets for so long as they remain trade secrets under applicable law.",
                "双方均应以至少合理注意义务保护他方非公开之商业、技术、财务、产品、source code、workflow、prompt、configuration 及契约信息，并仅得为履行或接受服务或行使本契约权利而使用。该等保密义务于披露后三 (3) 年内持续有效；对于商业秘密，则在其依适用法律仍构成商业秘密期间持续有效。"
            ),
            (
                "Client will not provide privileged legal materials, regulated personal data, production secrets, production credentials, or other highly sensitive information unless identified in writing and approved by Provider in advance. Client remains responsible for Client-controlled systems, permissions, credentials, backups, audit logs, and user activity.",
                "客户不得提供法律特权数据、受管制个人数据、production secrets、production credentials 或其他高度敏感信息，除非已事前书面识别并经服务提供者同意。客户仍负责客户控制之系统、权限、credentials、备份、审计记录及使用者活动。"
            ),
            (
                "If applicable law requires a separate data processing agreement, security addendum, or regulated-data addendum, the Parties will sign a separate document before such data is provided.",
                "如适用法律要求另行签署数据处理协议、资安附加协议或受管制数据附加协议，双方应于该等数据提供前另行签署文件。"
            ),
            (
                "Client grants Provider a non-exclusive right to use, copy, process, transmit, retrieve, display, and otherwise access Client Materials solely as necessary to provide the Services, protect Provider's rights, comply with law, and exercise rights under this Agreement. If Provider receives a subpoena, court order, regulatory request, or similar legal process relating to Client Materials, Client accounts, or the Services, Provider may provide notice where legally permitted, and Client will reimburse Provider for reasonable costs, attorneys' fees, and time spent responding if the request is not caused solely by Provider's misconduct.",
                "客户授予服务提供者非专属权利，仅在提供服务、保护服务提供者权利、遵守法律及行使本契约权利所必要范围内，使用、复制、处理、传输、取回、显示及以其他方式访问客户材料。如服务提供者收到与客户材料、客户帐号或服务相关之传票、法院命令、监管请求或类似法律程序，服务提供者得在法律允许范围内通知客户；如该请求非完全因服务提供者不当行为所致，客户应补偿服务提供者因此发生之合理成本、律师费及响应时间费用。"
            ),
        ],
    ),
    (
        "9. Intellectual Property / 智慧财产权",
        [
            (
                "Client retains all rights in Client Materials. Provider retains all rights in Provider Materials. Provider Materials are not assigned or transferred to Client.",
                "客户保留客户材料之一切权利。服务提供者保留服务提供者材料之一切权利。服务提供者材料不让与或移转予客户。"
            ),
            (
                "Subject to full payment, Provider grants Client a limited, non-exclusive, non-transferable right to use final Service Materials solely for Client's internal evaluation, training, and capability development in connection with the Services. No ownership transfer, source code delivery, repository access, internal tool delivery, model configuration delivery, or broader license is granted unless expressly stated in an SOW.",
                "以客户付清全部款项为条件，服务提供者授予客户有限、非专属、不得转让之权利，仅得就本服务为客户内部评估、培训及能力建设目的使用最终服务材料。除非 SOW 明确约定，不移转所有权，亦不授予 source code 交付、repository 访问、内部工具交付、模型设置交付或更广泛授权。"
            ),
            (
                "Provider may use general skills, ideas, know-how, experience, and non-client-specific learnings retained in unaided memory, provided that Provider does not disclose Client Confidential Information.",
                "服务提供者得使用未借助客户资料而记忆之一般技能、想法、know-how、经验及非客户专属之学习成果，但不得披露客户机密信息。"
            ),
            (
                "Client may provide suggestions, enhancement requests, recommendations, or feedback relating to Operation Forge or Provider Materials. Provider may use such feedback without restriction or compensation, provided that Provider does not disclose Client Confidential Information.",
                "客户可能就 Operation Forge 或服务提供者材料提供建议、改进请求、推荐或反馈。服务提供者得不受限制且无需补偿地使用该等反馈，但不得披露客户机密信息。"
            ),
            (
                "Client will not reverse engineer, decompile, disassemble, scrape, extract, copy, publish, resell, sublicense, service-bureau, or use Provider Materials to create or improve a competing service, except to the limited extent expressly permitted by an applicable SOW or mandatory law.",
                "除适用 SOW 或强制法律明确允许之有限范围外，客户不得对服务提供者材料进行 reverse engineering、decompile、disassemble、scrape、extract、copy、publish、resell、sublicense、service-bureau，亦不得用以创建或改进竞争性服务。"
            ),
        ],
    ),
    (
        "10. Warranties and Disclaimers / 声明及免责",
        [
            (
                "Provider will perform the Services in a professional and workmanlike manner. Except as expressly stated in this Agreement, Provider disclaims all warranties, including warranties of merchantability, fitness for a particular purpose, non-infringement, accuracy, uninterrupted operation, error-free operation, security, compliance with Client policies, or achievement of any business result.",
                "服务提供者将以专业且符合业界惯例之方式提供服务。除本契约明确约定外，服务提供者不作任何明示、默示、法定或其他保证，包括适销性、特定目的适用性、不侵权、正确性、不中断、无错误、安全、符合客户政策或达成任何商业结果之保证。"
            ),
            (
                "Provider does not provide legal, tax, regulatory, employment, medical, insurance, financial, security certification, audit, or compliance advice. Client should obtain advice from qualified professionals where needed.",
                "服务提供者不提供法律、税务、法规、雇用、医疗、保险、财务、资安认证、审计或合规意见。客户应视需要自行取得合格专业顾问之意见。"
            ),
        ],
    ),
    (
        "11. Limitation of Liability / 责任限制",
        [
            (
                "To the maximum extent permitted by law, neither Party is liable for indirect, incidental, special, consequential, punitive, exemplary, or enhanced damages, or lost profits, lost revenue, lost savings, loss of goodwill, business interruption, data loss, source code loss, repository access loss, or replacement service costs.",
                "于法律允许最大范围内，任何一方均不对间接、附随、特殊、衍生、惩罚性、惩戒性或加重损害，或所失利益、营收损失、节省损失、商誉损失、营业中断、数据遗失、source code 遗失、repository access 遗失或替代服务成本负责。"
            ),
            (
                "Provider's aggregate liability arising out of or relating to this Agreement, any SOW, the Services, Service Materials, LLM-assisted development tools, or related implementation will not exceed the liability cap stated in the applicable SOW. For Exhibit A, Provider's aggregate liability cap is USD 45,000.",
                "服务提供者因本契约、任何 SOW、服务、服务材料、LLM 辅助研发工具或相关导入所生或与其相关之累计总责任，不得超过适用 SOW 所载责任上限。就附件 A 而言，服务提供者之累计总责任上限为 USD 45,000。"
            ),
            (
                "The liability cap and damages exclusions do not limit Client's payment obligations, gross-up or reimbursement obligations, restrictions on Provider Materials, or Client's indemnity obligations arising from Client Materials, Client instructions, unauthorized or non-compliant Third-Party Services, unlawful tokens or credentials, or Client's breach of law, platform terms, or third-party rights.",
                "责任上限及损害排除不限制客户之付款义务、补足或偿还义务、对服务提供者材料之限制，亦不限制客户因客户材料、客户指示、未经授权或不合规之第三方服务、违法 token 或 credentials，或客户违反法律、平台条款或第三方权利所生之补偿义务。"
            ),
        ],
    ),
    (
        "12. Indemnity / 补偿",
        [
            (
                "Client will indemnify, defend, and hold harmless Provider from third-party claims, losses, damages, costs, and expenses arising from Client Materials, Client instructions, Client's use or commercialization of outputs, Client or third-party modifications, Client's violation of law or third-party rights, unauthorized or non-compliant use of Third-Party Services, or Client's failure to maintain human review, permissions, licenses, token capacity, or security controls.",
                "客户应就因客户材料、客户指示、客户使用或商业化输出、客户或第三方修改、客户违反法律或第三方权利、未授权或不合规使用第三方服务，或客户未维持人为审查、权限、授权、token 容量或资安控管所生第三方请求、损失、损害、成本及费用，补偿、抗辩并使服务提供者免受损害。"
            ),
            (
                "Without limiting the foregoing, Client will indemnify Provider from claims, investigations, account suspensions, platform actions, penalties, losses, and expenses arising from illegally obtained, unauthorized, stolen, misappropriated, gray-market, fraudulently obtained, account-shared, quota-circumventing, region-circumventing, sanctions-restricted, export-restricted, or otherwise non-compliant tokens, API keys, accounts, credentials, model access, cloud credits, compute resources, LLM tool access, or Third-Party Services made available by or on behalf of Client.",
                "在不限制前述约定之前提下，客户应就因客户或代表客户提供之任何非法取得、未经授权、遭窃、挪用、灰色市场、欺诈取得、共用帐号、规避额度、规避地区限制、受制裁限制、受出口限制或其他不合规之 tokens、API keys、帐号、credentials、模型访问、云端点数、运算资源、LLM 工具访问或第三方服务所生之请求、调查、帐号停权、平台处置、罚款、损失及费用，补偿服务提供者。"
            ),
        ],
    ),
    (
        "13. Termination; Support / 终止及支持",
        [
            (
                "Either Party may terminate this Agreement or a SOW for material breach if the breach is not cured within thirty (30) days after written notice. For non-payment, Provider may terminate the applicable SOW or suspend Services if Client fails to cure within five (5) business days after notice. Client may not terminate the initial 90-day SOW for convenience unless Exhibit A expressly states otherwise. Termination does not relieve Client of payment obligations accrued or committed before termination, including fixed, non-cancellable, or non-refundable fees.",
                "如违约方于收到书面通知后三十 (30) 日内未补救重大违约，任一方得终止本契约或 SOW。就未付款事项，如客户于通知后五 (5) 个营业日内仍未补救，服务提供者得终止适用 SOW 或暂停服务。除非附件 A 明确另有约定，客户不得无故终止初始 90 日 SOW。终止不免除客户于终止前已发生或已承诺之付款义务，包括任何固定、不可取消或不可退还费用。"
            ),
            (
                "Unless expressly stated in a SOW, Provider does not provide uptime, response time, SLA, production incident response, ongoing monitoring, maintenance, managed services, or post-delivery operational support.",
                "除非 SOW 明确约定，服务提供者不提供 uptime、response time、SLA、production incident response、持续监控、维护、代管服务或交付后运营支持。"
            ),
            (
                "Provider may suspend Services or access immediately if necessary to prevent harm, address a security risk, comply with law or a governmental request, respond to Client's material breach, or prevent unauthorized use of Provider Materials.",
                "如为防止损害、处理资安风险、遵守法律或政府请求、回应客户重大违约，或防止未经授权使用服务提供者材料，服务提供者得立即暂停服务或访问。"
            ),
        ],
    ),
    (
        "14. Follow-On Cooperation / 后续合作",
        [
            (
                "This Agreement may serve as the legal framework for future cooperation. After the initial engagement, any extension, additional training, additional repository or team rollout, ongoing advisory work, managed support, maintenance, monitoring, optimization, integration, refactoring, implementation, or other service requires a new SOW, change order, or service agreement signed by both Parties.",
                "本契约可作为双方后续合作之法律基础。初始委托完成后，如客户希望服务提供者提供延伸导入、额外训练、更多 repository 或团队 rollout、持续顾问、代管支持、维护、监控、优化、整合、重构、实施或其他服务，双方应另行签署新的 SOW、变更单或服务契约。"
            ),
            (
                "Unless separately agreed in writing, this Agreement and the initial SOW do not create any renewal obligation, minimum purchase commitment, exclusivity, retainer, managed service commitment, joint venture, commercialization right, or future service commitment.",
                "除非双方另有书面约定，本契约及初始 SOW 不构成续约义务、最低采购承诺、排他合作、retainer、代管服务承诺、合资、商业化权利或后续服务承诺。"
            ),
        ],
    ),
    (
        "15. Governing Law; Disputes / 准据法及争议解决",
        [
            (
                "This Agreement is governed by the laws of Hong Kong, without regard to conflict-of-law rules. The Parties will first attempt in good faith to resolve disputes through executive-level discussion. If not resolved within thirty (30) days, each Party irrevocably submits to the exclusive jurisdiction of the courts of Hong Kong for any dispute arising out of or relating to this Agreement, any SOW, the Services, Service Materials, fees, or payment obligations. Nothing prevents Provider from seeking interim, conservatory, injunctive, or enforcement relief from any court of competent jurisdiction where necessary to preserve rights, protect confidential information or Provider Materials, prevent unauthorized use, or enforce a judgment.",
                "本契约受香港法律管辖，不适用冲突法原则。双方应先以善意透过高阶主管协商解决争议。如三十 (30) 日内未解决，双方均不可撤销地同意，凡因本契约、任何 SOW、服务、服务材料、费用或付款义务所生或与其相关之争议，均由香港法院专属管辖。本条不妨碍服务提供者于必要时向任何有管辖权法院申请临时、保全、禁制或执行救济，以保全权利、保护机密信息或服务提供者材料、防止未经授权使用，或执行判决。"
            ),
        ],
    ),
    (
        "16. Notices / 通知",
        [
            (
                "Notices under this Agreement must be in writing and delivered by email, courier, or personal delivery to the notice contact stated on the signature page or to any updated contact designated by written notice. Email notices are deemed received on the next business day after transmission unless the sender receives an automated delivery failure notice. Notices of legal proceedings must also be delivered by courier or personal delivery where required by applicable law.",
                "本契约项下通知应以书面作成，并以电子邮件、快递或亲自送达方式发送至签署页所载通知联系人，或任何一方以书面通知更新之联系人。电子邮件通知于发送后次一营业日视为送达，除非发送方收到自动发送失败通知。法律程序相关通知如适用法律要求，亦应以快递或亲自送达方式送达。"
            ),
        ],
    ),
    (
        "17. General / 一般条款",
        [
            (
                "This Agreement may be amended only by a written document signed by both Parties. Neither Party may assign this Agreement without the other Party's prior written consent, except to an affiliate or in connection with a merger, reorganization, or sale of substantially all assets. Neither Party will be liable for delay or failure caused by events beyond its reasonable control.",
                "本契约仅得由双方签署书面文件修改。除让与予关系企业或因合并、重组或出售实质全部资产外，任一方未经他方事前书面同意不得让与本契约。任何一方均不对超出其合理控制事件造成之迟延或未履行负责。"
            ),
            (
                "Sections concerning fees, payment, confidentiality, data and security, intellectual property, warranties and disclaimers, limitation of liability, indemnity, termination effects, follow-on cooperation restrictions, governing law, disputes, notices, and general provisions survive expiration or termination of this Agreement or any SOW.",
                "有关费用、付款、保密、数据与安全、智慧财产权、声明及免责、责任限制、补偿、终止效果、后续合作限制、准据法、争议解决、通知及一般条款之规定，于本契约或任何 SOW 期满或终止后仍继续有效。"
            ),
            (
                "This Agreement and any SOW may be executed in counterparts and by electronic signature, each of which is deemed an original and together constitute one instrument.",
                "本契约及任何 SOW 得以多份副本签署，并得以电子签名方式签署；每一份均视为正本，合并构成同一文件。"
            ),
            (
                "If any provision is held invalid, the remaining provisions remain in effect. This Agreement, together with its signed SOWs and change orders, is the entire agreement between the Parties regarding its subject matter. This Agreement is prepared in English with Chinese translation for reference only. If there is any inconsistency between the English and Chinese text, the English text controls and prevails.",
                "如任何条款被认定无效，其余条款仍有效。本契约连同已签署 SOW 及变更单，构成双方就其标的事项之完整协议。本契约以英文作成，中文翻译仅供参考。如英文与中文文本有任何不一致，以英文文本为准并优先适用。"
            ),
        ],
    ),
]


EXHIBIT_ROWS = [
    (
        "A.1 Project Summary / 项目摘要",
        [
            (
                "Provider will provide a 90-day Operation Forge implementation engagement to help Client adopt LLM-assisted engineering workflows within a controlled pilot. Provider will train the pilot team, design a practical workflow, support one controlled pilot path, and deliver governance recommendations and a final pilot report. Client remains responsible for review, approval, supervision, production decisions, and production deployment.",
                "服务提供者将提供 90 日 Operation Forge 导入服务，协助客户在受控 pilot 中导入 LLM 辅助工程工作流程。服务提供者将训练 pilot 团队、设计实用工作流程、支持一条受控 pilot path，并交付治理建议及最终 pilot 报告。客户仍负责审阅、批准、监督、production 决策及 production deployment。"
            )
        ],
    ),
    (
        "A.2 Included Services / 包含服务",
        [
            (
                [
                    "1. Remote discovery and readiness sessions with Client sponsor, product owner, technical owner, reviewers, and pilot engineers.",
                    "2. Review of Client-provided engineering workflow documents, repository context, issue tracking flow, CI/CD flow, testing practices, and review practices.",
                    "3. Design of an Operation Forge pilot workflow covering issue intake, specification, test planning, LLM-assisted implementation practice, pull request preparation, review, acceptance, and workflow update.",
                    "4. Training and enablement on LLM-assisted development tool use, prompt discipline, repository context, SDD/TDD workflow, review discipline, and risk control.",
                    "5. Support for one controlled pilot across one designated engineering team and one to two Client-selected repositories.",
                    "6. Delivery of implementation notes, workflow documents, governance recommendations, and final pilot report.",
                ],
                [
                    "1. 与客户 sponsor、产品负责人、技术负责人、reviewers 及 pilot 工程师进行远端 discovery 与 readiness 会议。",
                    "2. 审阅客户提供之工程流程文件、repository context、issue tracking flow、CI/CD flow、测试实务及 review 实务。",
                    "3. 设计 Operation Forge pilot 工作流程，涵盖 issue intake、规格、测试规划、LLM 辅助实施实务、pull request 准备、review、验收及作业程序更新。",
                    "4. 就 LLM 辅助研发工具使用、prompt 纪律、repository context、SDD/TDD 工作流程、review 纪律及风险控制提供训练与 enablement。",
                    "5. 支持一个指定工程团队及客户选定之一至两个 repositories 进行受控 pilot。",
                    "6. 提供导入记录、工作流程文件、治理建议及最终 pilot 报告。",
                ],
            )
        ],
    ),
]

DELIVERABLES = [
    ("Readiness and Scope Pack", "Readiness notes, stakeholder interview summary, pilot scope definition.", "Made reasonably available to Client.", "Readiness 与范围包", "Readiness notes、stakeholder interview summary、pilot scope definition。", "已向客户合理提供。"),
    ("Training and Enablement Pack", "Training materials and remote enablement sessions.", "Materials delivered or made reasonably available; agreed sessions completed or made reasonably available as recordings.", "训练与赋能包", "训练材料与远端 enablement sessions。", "材料已交付或合理提供；约定 sessions 已完成或以录影方式合理提供。"),
    ("Workflow Pack", "Pilot workflow, SDD/TDD process notes, repository context guidance, specification template, review checklist.", "Made reasonably available to Client.", "工作流程包", "Pilot workflow、SDD/TDD process notes、repository context guidance、specification template、review checklist。", "已向客户合理提供。"),
    ("Pilot Execution Pack", "Approved pilot specification, test planning notes, LLM-assisted implementation notes, pull request/review traceability notes.", "Made reasonably available for the controlled pilot path, subject to Client cooperation and available access.", "Pilot 执行包", "已批准 pilot specification、test planning notes、LLM 辅助实施 notes、pull request/review traceability notes。", "已就受控 pilot path 合理提供，但以客户配合及可用访问权限为前提。"),
    ("Governance and Final Pack", "LLM governance recommendations, permission principles, usage restrictions, risk controls, pilot result report, Phase 2 readiness memo.", "Made reasonably available to Client.", "治理与最终报告包", "LLM 治理建议、permission principles、usage restrictions、risk controls、pilot result report、Phase 2 readiness memo。", "已向客户合理提供。"),
]

TIMELINE = [
    ("Kickoff and readiness review", "Week 1", "Kickoff 与 readiness review", "第 1 周"),
    ("Workflow and pilot scope approved", "Weeks 2-3", "工作流程与 pilot 范围确认", "第 2-3 周"),
    ("Training and enablement sessions", "Weeks 2-5", "训练与 enablement sessions", "第 2-5 周"),
    ("Pilot execution support", "Weeks 4-10", "Pilot 执行支持", "第 4-10 周"),
    ("Governance and final report", "Weeks 10-12", "治理建议与最终报告", "第 10-12 周"),
]

PAYMENTS = [
    ("Initial payment", "USD 5,000 net to Provider", "Within 5 days after signing", "头期款", "USD 5,000 服务提供者实收净额", "本契约签署日起 5 日内"),
    ("Second payment", "USD 20,000 net to Provider", "30 days after signing", "第二期", "USD 20,000 服务提供者实收净额", "本契约签署日起第 30 日"),
    ("Third payment", "USD 15,000 net to Provider", "60 days after signing", "第三期", "USD 15,000 服务提供者实收净额", "本契约签署日起第 60 日"),
    ("Final payment", "USD 5,000 net to Provider", "75 days after signing, or upon early conclusion if earlier", "尾款", "USD 5,000 服务提供者实收净额", "本契约签署日起第 75 日，或提前结案时（如较早）"),
]

EXCLUSIONS = [
    (
        [
            "1. Full-time engineering labor, staff augmentation, outsourced development team, or production operations team.",
            "2. Production incident response, 24/7 support, SLA, production deployment ownership, emergency maintenance, or managed operations.",
            "3. Large microservice refactoring, database migration, architecture rewrite, enterprise-wide rollout, or rollout beyond the pilot scope.",
            "4. Legal, tax, regulatory, medical, insurance, financial, formal security audit, penetration testing, or compliance certification advice.",
            "5. Third-party licenses, cloud costs, LLM tool subscriptions, model/API/token costs, or Client infrastructure costs.",
            "6. Source code delivery, repository ownership transfer, source code license, technical escrow, or handover package beyond the listed Service Materials.",
        ],
        [
            "1. 全职工程人力、staff augmentation、外包开发团队或 production operations team。",
            "2. Production incident response、24/7 支持、SLA、production deployment ownership、紧急维护或代管运营。",
            "3. 大型 microservice 重构、数据库迁移、架构重写、企业全面 rollout 或超出 pilot 范围之 rollout。",
            "4. 法律、税务、法规、医疗、保险、财务、正式资安审计、渗透测试或合规认证建议。",
            "5. 第三方授权、云端成本、LLM 工具订阅、model/API/token 成本或客户端基础设施成本。",
            "6. 超出列载服务材料之 source code 交付、repository ownership transfer、source code license、technical escrow 或 handover package。",
        ],
    )
]


def build_docx():
    doc = Document()
    configure_document(doc)
    add_cover(doc)

    for heading, rows in CLAUSES:
        add_section_heading(doc, heading)
        add_clause_table(doc, rows)

    add_section_heading(doc, "Signatures / 签署")
    sig = doc.add_table(rows=6, cols=2)
    sig.style = "Table Grid"
    sig.alignment = WD_TABLE_ALIGNMENT.CENTER
    set_table_width(sig, 100)
    sig_rows = [
        ("Provider / 服务提供者", "Client / 客户"),
        (f"Brand: ManDoNothing / Operation Forge\nLegal Entity: {PROVIDER_LEGAL_NAME}\nNotice Email: [●]", f"Legal Name: {CLIENT_SIGNATURE_NAME}\n{CLIENT_EXPECTED_NAME}\nNotice Email: [●]"),
        ("Signature:", "Signature:"),
        ("Name:", "Name:"),
        ("Title:", "Title:"),
        ("Date:", "Date:"),
    ]
    for row, values in zip(sig.rows, sig_rows):
        for idx, value in enumerate(values):
            cell = row.cells[idx]
            set_cell_borders(cell)
            if row is sig.rows[0]:
                set_cell_shading(cell, LIGHT)
            clear_cell(cell)
            p = cell.add_paragraph()
            add_text(p, value, size=8.8, bold=(row is sig.rows[0]), latin=EN_FONT)
            if row is not sig.rows[0]:
                cell.height = Cm(1.1)

    doc.add_section(WD_SECTION.NEW_PAGE)
    add_section_heading(doc, "Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW")
    for heading, rows in EXHIBIT_ROWS:
        add_section_heading(doc, heading)
        add_clause_table(doc, rows)

    add_section_heading(doc, "A.3 Service Materials and Completion Evidence / 服务材料及完成依据")
    add_small_table(
        doc,
        ["Service Material", "Description", "Completion Evidence", "服务材料", "描述", "完成依据"],
        DELIVERABLES,
    )

    add_section_heading(doc, "A.4 Client Responsibilities / 客户责任")
    add_clause_table(
        doc,
        [
            (
                "Client will designate an executive sponsor, day-to-day owner, technical owner, pilot owner, and reviewers; provide timely access to agreed repositories, CI/CD systems, issue trackers, documents, architecture materials, staging or sandbox environments, tool accounts, model/API keys, token or credit budgets, and infrastructure; and provide legal, security, privacy, compliance, open-source, and engineering approvals where required by Client policies.",
                "客户应指定 executive sponsor、day-to-day owner、technical owner、pilot owner 及 reviewers；及时提供约定 repositories、CI/CD systems、issue trackers、文件、架构材料、staging 或 sandbox 环境、工具帐号、model/API keys、token 或 credit 预算及基础设施；并依客户政策提供法律、资安、隐私、合规、open-source 及工程批准。",
            )
        ],
    )

    add_section_heading(doc, "A.5 Exclusions / 排除事项")
    add_clause_table(doc, EXCLUSIONS)

    add_section_heading(doc, "A.6 Timeline / 时程")
    add_small_table(doc, ["Phase", "Estimated Timing", "阶段", "预计时程"], TIMELINE)
    add_clause_table(doc, [("Unless expressly stated as fixed, dates are estimates.", "除非明确标示为固定期限，所有日期均为预估。")])

    add_section_heading(doc, "A.7 Fees and Payment / 费用及付款")
    add_clause_table(doc, [("Implementation fee: USD 45,000 net to Provider.", "导入费用：服务提供者实收净额 USD 45,000。")])
    add_small_table(doc, ["Installment", "Amount", "Due Date", "分期", "金额", "到期日"], PAYMENTS)
    add_clause_table(
        doc,
        [
            (
                "The implementation fee is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.",
                "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、服务材料、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。",
            )
        ],
    )

    add_section_heading(doc, "A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作")
    add_clause_table(
        doc,
        [
            (
                "Provider's aggregate liability for this SOW, this Agreement, the Services, Service Materials, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.",
                "服务提供者因本 SOW、本契约、服务、服务材料、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。",
            ),
            (
                "Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Materials within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.",
                "服务提供者仅就本 SOW 所列服务或材料之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。",
            ),
        ],
    )

    doc.save(OUT_DOCX)


def esc(text):
    text = simplify_text(text)
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def render_cell_content(value):
    parts = value if isinstance(value, list) else [value]
    return "".join(f"<p>{esc(part)}</p>" for part in parts)


def render_clause_rows(rows):
    body = ""
    for en, zh in rows:
        body += f"<tr><td>{render_cell_content(en)}</td><td>{render_cell_content(zh)}</td></tr>\n"
    return f'<table class="bilingual"><thead><tr><th>English</th><th>中文</th></tr></thead><tbody>{body}</tbody></table>'


def build_html():
    css = """
    @page { size: A4; margin: 18mm 16mm 17mm; }
    body { margin:0; background:#f3f4f6; color:#111827; font-family: Arial, "Noto Sans SC", "Microsoft YaHei", SimSun, sans-serif; font-size: 10px; line-height: 1.35; }
    main { width: 210mm; margin: 0 auto; background: white; }
    section { padding: 18mm 16mm; border-bottom: 1px solid #e5e7eb; }
    .cover { min-height: 260mm; display: flex; flex-direction: column; justify-content: center; }
    .brand { font-size: 11px; letter-spacing:.08em; text-transform: uppercase; color:#4b5563; }
    h1 { font-size: 36px; margin: 70px 0 10px; letter-spacing:0; }
    h2 { font-size: 13px; margin: 15px 0 6px; page-break-after: avoid; }
    table { width:100%; border-collapse: collapse; margin: 5px 0 10px; page-break-inside:auto; }
    th, td { border: 1px solid #d6d6d6; padding: 5px 6px; vertical-align: top; }
    th { background:#f3f4f6; text-align:left; font-size: 10px; }
    td p { margin: 0 0 4px; }
    .meta th { width: 32%; }
    .bilingual td { width:50%; }
    """
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'><title>Operation Forge Services Agreement</title>",
        f"<style>{css}</style></head><body><main>",
        f"<section class='cover'><div class='brand'>ManDoNothing / Operation Forge</div><h1>Operation Forge</h1><h2>Services Agreement</h2><h2>服务契约</h2><p>English Version Controls / 英文版本为准</p>",
        f"<table class='meta'><tr><th>Service / 服务</th><td>Operation Forge</td></tr><tr><th>Project / 项目</th><td>{esc(PROJECT_NAME)}</td></tr><tr><th>Provider / 服务提供者</th><td>{esc(PROVIDER_DISPLAY_NAME)}</td></tr><tr><th>Client / 客户</th><td>{esc(CLIENT_LEGAL_NAME)} / 以签署页确认为准</td></tr><tr><th>Effective Date / 生效日</th><td>[●]</td></tr></table></section><section>",
    ]
    for heading, rows in CLAUSES:
        parts.append(f"<h2>{esc(heading)}</h2>")
        parts.append(render_clause_rows(rows))
    parts.append(f"<h2>Signatures / 签署</h2><table><tr><th>Provider / 服务提供者</th><th>Client / 客户</th></tr><tr><td>Brand: ManDoNothing / Operation Forge<br>Legal Entity: {esc(PROVIDER_LEGAL_NAME)}<br>Notice Email: [●]</td><td>Legal Name: {esc(CLIENT_SIGNATURE_NAME)}<br>{esc(CLIENT_EXPECTED_NAME)}<br>Notice Email: [●]</td></tr><tr><td>Signature:</td><td>Signature:</td></tr><tr><td>Name:</td><td>Name:</td></tr><tr><td>Title:</td><td>Title:</td></tr><tr><td>Date:</td><td>Date:</td></tr></table></section><section>")
    parts.append("<h2>Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW</h2>")
    for heading, rows in EXHIBIT_ROWS:
        parts.append(f"<h2>{esc(heading)}</h2>")
        parts.append(render_clause_rows(rows))
    parts.append("<h2>A.3 Service Materials and Completion Evidence / 服务材料及完成依据</h2>")
    parts.append("<table><tr><th>Service Material</th><th>Description</th><th>Completion Evidence</th><th>服务材料</th><th>描述</th><th>完成依据</th></tr>")
    for row in DELIVERABLES:
        parts.append("<tr>" + "".join(f"<td>{esc(v)}</td>" for v in row) + "</tr>")
    parts.append("</table>")
    parts.append("<h2>A.4 Client Responsibilities / 客户责任</h2>")
    parts.append(render_clause_rows([("Client will designate an executive sponsor, day-to-day owner, technical owner, pilot owner, and reviewers; provide timely access to agreed repositories, CI/CD systems, issue trackers, documents, architecture materials, staging or sandbox environments, tool accounts, model/API keys, token or credit budgets, and infrastructure; and provide legal, security, privacy, compliance, open-source, and engineering approvals where required by Client policies.", "客户应指定 executive sponsor、day-to-day owner、technical owner、pilot owner 及 reviewers；及时提供约定 repositories、CI/CD systems、issue trackers、文件、架构材料、staging 或 sandbox 环境、工具帐号、model/API keys、token 或 credit 预算及基础设施；并依客户政策提供法律、资安、隐私、合规、open-source 及工程批准。")]))
    parts.append("<h2>A.5 Exclusions / 排除事项</h2>")
    parts.append(render_clause_rows(EXCLUSIONS))
    parts.append("<h2>A.6 Timeline / 时程</h2><table><tr><th>Phase</th><th>Estimated Timing</th><th>阶段</th><th>预计时程</th></tr>")
    for row in TIMELINE:
        parts.append("<tr>" + "".join(f"<td>{esc(v)}</td>" for v in row) + "</tr>")
    parts.append("</table>")
    parts.append(render_clause_rows([("Unless expressly stated as fixed, dates are estimates.", "除非明确标示为固定期限，所有日期均为预估。")]))
    parts.append("<h2>A.7 Fees and Payment / 费用及付款</h2>")
    parts.append(render_clause_rows([("Implementation fee: USD 45,000 net to Provider.", "导入费用：服务提供者实收净额 USD 45,000。")]))
    parts.append("<table><tr><th>Installment</th><th>Amount</th><th>Due Date</th><th>分期</th><th>金额</th><th>到期日</th></tr>")
    for row in PAYMENTS:
        parts.append("<tr>" + "".join(f"<td>{esc(v)}</td>" for v in row) + "</tr>")
    parts.append("</table>")
    parts.append(render_clause_rows([("The implementation fee is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.", "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、服务材料、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。")]))
    parts.append("<h2>A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作</h2>")
    parts.append(render_clause_rows([
        ("Provider's aggregate liability for this SOW, this Agreement, the Services, Service Materials, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.", "服务提供者因本 SOW、本契约、服务、服务材料、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。"),
        ("Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Materials within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.", "服务提供者仅就本 SOW 所列服务或材料之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。"),
    ]))
    parts.append("</section></main></body></html>")
    OUT_HTML.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
