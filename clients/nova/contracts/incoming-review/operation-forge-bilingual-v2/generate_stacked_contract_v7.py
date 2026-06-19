import re
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Inches, Pt

import generate_bilingual_contract_v2 as base


OUT_DIR = Path(__file__).resolve().parent
LAWYER_ORIGINAL = Path("/Users/proerror/Downloads/agent-coding-pilot-services-agreement-bilingual.docx")
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v7.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v7.html"
OUT_PDF = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v7.pdf"

PROJECT_NAME = "Operation Forge"
PROVIDER_LEGAL_NAME = "Abundant Wins Limited (Samoa)"
PROVIDER_BRAND = "ManDoNothing / Operation Forge"
PROVIDER_DISPLAY = f'{PROVIDER_LEGAL_NAME}, operating under the brand "{PROVIDER_BRAND}"'
CLIENT_LEGAL_NAME = "Nuanwa International Technology Limited / 暖哇国际科技有限公司"

EXTRA_SIMPLIFIED_MAP = str.maketrans({
    "階": "阶", "裝": "装", "諾": "诺", "準": "准", "衝": "冲", "規": "规",
    "時": "时", "請": "请", "過": "过", "組": "组", "給": "给", "勝": "胜",
    "礙": "碍", "轄": "辖", "臨": "临", "執": "执", "濟": "济", "範": "范",
    "質": "质", "驗": "验", "員": "员", "運": "运", "訓": "训", "腳": "脚",
    "韌": "韧", "閉": "闭", "環": "环", "網": "网", "帳": "账", "暫": "暂",
    "滿": "满", "遲": "迟", "報": "报", "順": "顺", "調": "调", "淨": "净",
    "繳": "缴", "銀": "银", "匯": "汇", "擾": "扰", "濫": "滥", "刪": "删",
    "討": "讨", "潤": "润", "複": "复", "訂": "订", "編": "编", "輯": "辑",
    "檔": "档", "細": "细", "節": "节", "狀": "状", "視": "视", "電": "电",
    "腦": "脑", "賴": "赖", "題": "题", "風": "风", "險": "险", "遺": "遗",
    "獲": "获", "學": "学", "會": "会", "達": "达", "練": "练", "習": "习",
    "筆": "笔", "間": "间", "隨": "随", "懲": "惩", "罰": "罚", "譽": "誉",
    "礎": "础", "鑑": "鉴", "認": "认", "續": "续", "繼": "继", "憶": "忆",
    "併": "并", "頭": "头", "訊": "讯", "紀": "纪", "陳": "陈", "測": "测",
    "譯": "译", "買": "买", "賣": "卖", "場": "场", "詐": "诈", "竊": "窃",
    "監": "监", "詢": "询", "鍰": "锾", "嘗": "尝", "區": "区", "來": "来", "源": "源",
    "負": "负", "實": "实", "許": "许", "權": "权", "體": "体", "軟": "软",
    "將": "将", "圍": "围", "織": "织", "債": "债", "戰": "战", "長": "长",
    "響": "响", "兌": "兑", "張": "张", "錢": "钱", "製": "制", "敗": "败",
    "擴": "扩", "連": "连", "績": "绩", "語": "语", "論": "论", "試": "试",
    "現": "现", "滿": "满", "簡": "简",
    "紹": "绍", "帶": "带", "係": "系", "觀": "观", "墊": "垫", "夥": "伙",
    "錯": "错", "誤": "误", "見": "见", "態": "态",
})


def normalize(text):
    text = base.simplify_text(text).translate(EXTRA_SIMPLIFIED_MAP)
    cleanup = [
        ("工作流程程", "工作流程"),
        ("程式库", "代码库"),
        ("系統", "系统"),
        ("网路", "网络"),
        ("硬体", "硬件"),
        ("韧体", "固件"),
        ("关係", "关系"),
        ("关聯", "关联"),
        ("連帶", "连带"),
        ("连帶", "连带"),
        ("簡式", "简式"),
        ("拒絕", "拒绝"),
        ("实質", "实质"),
        ("经驗", "经验"),
        ("律師", "律师"),
        ("介紹", "介绍"),
        ("狀态", "状态"),
        ("状態", "状态"),
        ("錯误", "错误"),
        ("意見", "意见"),
        ("代墊", "代垫"),
        ("合夥", "合伙"),
        ("主觀", "主观"),
        ("係作", "系作"),
        ("义务係", "义务系"),
        ("均係", "均系"),
        ("罚锾", "罚款"),
        ("管辖", "管辖"),
        ("临时", "临时"),
        ("执行救济", "执行救济"),
        ("现状", "现状"),
        ("错误", "错误"),
        ("智能财产", "知识产权"),
        ("中文翻译仅供参考", "中文翻译"),
        ("This Agreement is prepared in English with Chinese translation for reference only.", "This Agreement is prepared in English with Chinese translation."),
        ("本契约以英文作成，中文翻译仅供参考。", "本契约以英文作成并附中文翻译。"),
        ("本契约以英文作成，中文翻译。", "本契约以英文作成并附中文翻译。"),
        ("后续 advanced LLM workflow 服务合约", "后续服务合约"),
        ("后续 advanced LLM workflow 服务", "后续服务"),
        ("闭环 LLM-assisted workflow 系统", "进阶 LLM 工作流程系统"),
        ("LLM-assisted workflow 系统", "LLM 工作流程系统"),
        ("LLM-assisted workflow 技术专业", "LLM 工作流程技术专业"),
        ("a advanced LLM workflow", "an advanced LLM workflow"),
        ("可编辑prompt 库", "可编辑 prompt 库"),
        ("prompt库", "prompt 库"),
        ("prompt架构", "prompt 架构"),
        ("電子", "电子"),
        ("郵件", "邮件"),
        ("會议", "会议"),
        ("簡報", "简报"),
        ("滿意", "满意"),
        ("套装承诺", "套装承诺"),
    ]
    for old, new in cleanup:
        text = text.replace(old, new)
    return text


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
    base.add_text(p, PROJECT_NAME, size=18.5, bold=True, color="4B5563", latin=base.SANS_FONT)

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
        ("Provider / 服务提供者", PROVIDER_DISPLAY),
        ("Client / 客户", CLIENT_LEGAL_NAME),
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


def is_section_heading(line):
    return bool(re.match(r"^\d+\.\s+(?!\d)", line))


def transform(text):
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", text))
    common_replacements = [
        ("ManDoNothing presents Operation Front", PROVIDER_BRAND),
        ("Operation Front", PROJECT_NAME),
        ("Shanghai Nuanwa Technology Co., Ltd. / Nuanwa Technology / Nuanwa", CLIENT_LEGAL_NAME),
        ("formal signing entity subject to Client's confirmation on the signature page", f'legal entity "{CLIENT_LEGAL_NAME}"'),
        ("Formal signing entity to be confirmed on execution", CLIENT_LEGAL_NAME),
        ("上海暖哇科技有限公司／暖哇科技／Nuanwa", CLIENT_LEGAL_NAME),
        ("正式簽署主體以客戶於簽署頁確認者為準", CLIENT_LEGAL_NAME),
        ("正式签署主体以客户于签署页确认者为准", CLIENT_LEGAL_NAME),
    ]
    en_replacements = [
        ("AI-Native R&D Delivery System Pilot Services Agreement", "Operation Forge Services Agreement"),
        ("AI-Native R&D Delivery System Pilot", "Operation Forge"),
        ("AI-Native R&D Delivery System", "Operation Forge"),
        ("AI-native R&D delivery system implementation", "Operation Forge implementation"),
        ("AI-native R&D delivery system", "Operation Forge"),
        ("AI-native R&D delivery methods", "Operation Forge methods"),
        ("AI-native R&D delivery", "LLM-assisted R&D delivery"),
        ("SDD/TDD AI Engineering Pilot", "SDD/TDD engineering pilot"),
        ("AI coding capability transfer", "LLM-assisted engineering capability transfer"),
        ("AI coding readiness", "LLM readiness"),
        ("AI coding review loops", "LLM-assisted implementation review loops"),
        ("AI coding practices", "LLM-assisted engineering practices"),
        ("AI coding governance", "LLM-assisted engineering governance"),
        ("AI coding use", "LLM-assisted engineering use"),
        ("AI coding results", "LLM-assisted engineering results"),
        ("AI coding tool access", "LLM-assisted engineering tool access"),
        ("AI coding tool", "LLM-assisted engineering tool"),
        ("AI coding", "LLM-assisted engineering"),
        ("AI-generated outputs", "LLM outputs"),
        ("Future AI Agent Service Agreement", "Future Services Agreement"),
        ("Future AI Agent Services", "Future Services"),
        ("production AI agent system", "production advanced LLM workflow system"),
        ("closed-loop AI agent system", "advanced LLM workflow system"),
        ("closed-loop AI agent systems", "advanced LLM workflow systems"),
        ("AI Agents", "advanced LLM workflow systems"),
        ("AI Agent", "advanced LLM workflow"),
        ("AI agent systems", "LLM-assisted software workflows"),
        ("AI agent system", "LLM-assisted software workflow"),
        ("AI agent technical expertise", "LLM-assisted software workflow expertise"),
        ("AI agent", "LLM-assisted workflow"),
        ("agent architecture", "LLM workflow architecture"),
        ("AI software", "LLM-assisted software"),
        ("AI tokens", "LLM tokens"),
    ]
    zh_replacements = [
        ("AI-Native 研發交付系統 Pilot 服務契約", "Operation Forge 服务契约"),
        ("AI-native 研發交付系統導入", "Operation Forge 导入"),
        ("AI-native 研发交付系统导入", "Operation Forge 导入"),
        ("AI-native 研發交付方法", "Operation Forge 方法"),
        ("AI-native 研发交付方法", "Operation Forge 方法"),
        ("AI-native 研發交付", "LLM 辅助研发交付"),
        ("AI-native 研发交付", "LLM 辅助研发交付"),
        ("SDD/TDD AI Engineering Pilot", "SDD/TDD engineering pilot"),
        ("AI coding 能力轉移", "LLM 辅助工程能力转移"),
        ("AI coding 能力转移", "LLM 辅助工程能力转移"),
        ("AI coding 準備程度", "LLM 准备程度"),
        ("AI coding 準备程度", "LLM 准备程度"),
        ("AI coding review loops", "LLM 辅助实施 review loops"),
        ("AI coding 治理", "LLM 辅助工程治理"),
        ("AI coding 實務", "LLM 辅助工程实务"),
        ("AI coding 实务", "LLM 辅助工程实务"),
        ("AI coding 使用", "LLM 辅助工程使用"),
        ("AI coding 工具", "LLM 辅助工程工具"),
        ("AI coding 結果", "LLM 辅助工程结果"),
        ("AI coding 结果", "LLM 辅助工程结果"),
        ("AI coding", "LLM 辅助工程"),
        ("AI 產出", "LLM 输出"),
        ("AI 产出", "LLM 输出"),
        ("後續 AI Agent 服務合約", "后续服务合约"),
        ("后续 AI Agent 服务合约", "后续服务合约"),
        ("後續 AI Agent 服務", "后续服务"),
        ("后续 AI Agent 服务", "后续服务"),
        ("生產用 AI agent 系統", "生产用 LLM 工作流程系统"),
        ("生产用 AI agent 系统", "生产用 LLM 工作流程系统"),
        ("閉環 AI agent 系統", "进阶 LLM 工作流程系统"),
        ("闭环 AI agent 系统", "进阶 LLM 工作流程系统"),
        ("AI Agent 導入", "进阶 LLM 工作流程导入"),
        ("AI Agent 导入", "进阶 LLM 工作流程导入"),
        ("AI Agent", "LLM 工作流程"),
        ("AI agent", "LLM 工作流程"),
        ("agent 架構", "LLM 工作流程架构"),
        ("agent 架构", "LLM 工作流程架构"),
        ("AI 軟體", "LLM 辅助软件"),
        ("AI 软件", "LLM 辅助软件"),
        ("AI 模型", "LLM 或 AI 模型"),
        ("智慧財產", "知识产权"),
        ("智慧财产", "知识产权"),
        ("工作流", "工作流程"),
        ("存取", "访问"),
        ("資料", "数据"),
        ("資訊", "信息"),
        ("支援", "支持"),
        ("營運", "运营"),
        ("軟體", "软件"),
        ("程式碼", "代码"),
        ("範本", "模板"),
        ("提示詞", "prompt"),
        ("雲端", "云端"),
        ("核准", "批准"),
        ("回饋", "反馈"),
    ]
    active = zh_replacements if has_cjk else en_replacements
    for old, new in common_replacements + active:
        text = text.replace(old, new)
    text = text.replace(
        "the Parties may mutually agree to conclude this engagement prior to the expiration of the 90-day period if the agreed Services have been completed, Client has accepted the Deliverables, and the Parties have agreed on a subsequent phase of engagement or other follow-on arrangements",
        "the Parties may mutually agree to conclude this engagement prior to the expiration of the 90-day period if the agreed Services have been completed and the Parties have agreed on a subsequent phase of engagement or other follow-on arrangements",
    )
    text = text.replace(
        "如約定服務已完成、客戶已接受交付項目，且雙方已就下一階段合作或其他後續安排達成合意",
        "如约定服务已完成，且双方已就下一阶段合作或其他后续安排达成合意",
    )
    text = text.replace(
        "如约定服务已完成、客户已接受交付项目，且双方已就下一阶段合作或其他后续安排达成合意",
        "如约定服务已完成，且双方已就下一阶段合作或其他后续安排达成合意",
    )
    return normalize(text)

    replacements = [
        ("AI-Native R&D Delivery System Pilot Services Agreement", "Operation Forge Services Agreement"),
        ("AI-Native R&D Delivery System Pilot", "Operation Forge"),
        ("AI-Native R&D Delivery System", "Operation Forge"),
        ("AI-native R&D delivery system implementation", "Operation Forge implementation"),
        ("AI-native R&D delivery system", "Operation Forge"),
        ("AI-native R&D delivery methods", "Operation Forge methods"),
        ("AI-native R&D delivery", "LLM-assisted R&D delivery"),
        ("SDD/TDD AI Engineering Pilot", "SDD/TDD engineering pilot"),
        ("AI coding capability transfer", "LLM-assisted engineering capability transfer"),
        ("AI coding readiness", "LLM readiness"),
        ("AI coding review loops", "LLM-assisted implementation review loops"),
        ("AI coding practices", "LLM-assisted engineering practices"),
        ("AI coding governance", "LLM-assisted engineering governance"),
        ("AI coding use", "LLM-assisted engineering use"),
        ("AI coding results", "LLM-assisted engineering results"),
        ("AI coding tool access", "LLM tool access"),
        ("AI coding tool", "LLM-assisted engineering tool"),
        ("AI coding", "LLM-assisted engineering"),
        ("AI-generated outputs", "LLM outputs"),
        ("Future AI Agent Service Agreement", "Future Services Agreement"),
        ("Future AI Agent Services", "Future Services"),
        ("production AI agent system", "production advanced LLM workflow system"),
        ("closed-loop AI agent system", "advanced LLM workflow system"),
        ("closed-loop AI agent systems", "advanced LLM workflow systems"),
        ("AI Agents", "advanced LLM workflow systems"),
        ("AI Agent", "advanced LLM workflow"),
        ("AI agent systems", "LLM-assisted software workflows"),
        ("AI agent system", "LLM-assisted software workflow"),
        ("AI agent technical expertise", "LLM-assisted software workflow expertise"),
        ("AI agent", "LLM-assisted workflow"),
        ("agent architecture", "LLM workflow architecture"),
        ("AI software", "LLM-assisted software"),
        ("AI tokens", "LLM tokens"),
        ("ManDoNothing presents Operation Front", PROVIDER_BRAND),
        ("Operation Front", PROJECT_NAME),
        ("Shanghai Nuanwa Technology Co., Ltd. / Nuanwa Technology / Nuanwa", CLIENT_LEGAL_NAME),
        ("formal signing entity subject to Client's confirmation on the signature page", f'legal entity "{CLIENT_LEGAL_NAME}"'),
        ("Formal signing entity to be confirmed on execution", CLIENT_LEGAL_NAME),
        ("上海暖哇科技有限公司／暖哇科技／Nuanwa", CLIENT_LEGAL_NAME),
        ("正式簽署主體以客戶於簽署頁確認者為準", CLIENT_LEGAL_NAME),
        ("正式签署主体以客户于签署页确认者为准", CLIENT_LEGAL_NAME),
        ("智慧財產", "知识产权"),
        ("智慧财产", "知识产权"),
        ("工作流", "工作流程"),
        ("存取", "访问"),
        ("資料", "数据"),
        ("資訊", "信息"),
        ("支援", "支持"),
        ("營運", "运营"),
        ("軟體", "软件"),
        ("程式碼", "代码"),
        ("範本", "模板"),
        ("提示詞", "prompt"),
        ("雲端", "云端"),
        ("核准", "批准"),
        ("回饋", "反馈"),
        ("AI-native 研發交付系統導入", "Operation Forge 导入"),
        ("AI-native 研发交付系统导入", "Operation Forge 导入"),
        ("AI-native 研發交付方法", "Operation Forge 方法"),
        ("AI-native 研发交付方法", "Operation Forge 方法"),
        ("AI coding 能力轉移", "LLM 辅助工程能力转移"),
        ("AI coding 能力转移", "LLM 辅助工程能力转移"),
        ("AI coding 實務", "LLM 辅助工程实务"),
        ("AI coding 实务", "LLM 辅助工程实务"),
        ("AI coding 使用", "LLM 辅助工程使用"),
        ("AI coding 工具", "LLM 辅助工程工具"),
        ("AI coding 結果", "LLM 辅助工程结果"),
        ("AI coding 结果", "LLM 辅助工程结果"),
        ("AI 產出", "LLM 输出"),
        ("AI 产出", "LLM 输出"),
        ("後續 AI Agent 服務合約", "后续服务合约"),
        ("后续 AI Agent 服务合约", "后续服务合约"),
        ("後續 AI Agent 服務", "后续服务"),
        ("后续 AI Agent 服务", "后续服务"),
        ("閉環 AI agent 系統", "进阶 LLM 工作流程系统"),
        ("闭环 AI agent 系统", "进阶 LLM 工作流程系统"),
        ("AI Agent 導入", "进阶 LLM 工作流程导入"),
        ("AI Agent 导入", "进阶 LLM 工作流程导入"),
        ("AI Agent", "LLM 工作流程"),
        ("AI agent", "LLM 工作流程"),
        ("agent 架構", "LLM 工作流程架构"),
        ("agent 架构", "LLM 工作流程架构"),
        ("AI 軟體", "LLM 辅助软件"),
        ("AI 软件", "LLM 辅助软件"),
        ("AI 模型", "LLM 或 AI 模型"),
    ]
    for old, new in replacements:
        text = text.replace(old, new)

    text = text.replace(
        "the Parties may mutually agree to conclude this engagement prior to the expiration of the 90-day period if the agreed Services have been completed, Client has accepted the Deliverables, and the Parties have agreed on a subsequent phase of engagement or other follow-on arrangements",
        "the Parties may mutually agree to conclude this engagement prior to the expiration of the 90-day period if the agreed Services have been completed and the Parties have agreed on a subsequent phase of engagement or other follow-on arrangements",
    )
    text = text.replace(
        "如約定服務已完成、客戶已接受交付項目，且雙方已就下一階段合作或其他後續安排達成合意",
        "如约定服务已完成，且双方已就下一阶段合作或其他后续安排达成合意",
    )
    text = text.replace(
        "如约定服务已完成、客户已接受交付项目，且双方已就下一阶段合作或其他后续安排达成合意",
        "如约定服务已完成，且双方已就下一阶段合作或其他后续安排达成合意",
    )
    return normalize(text)


def read_lawyer_lines():
    doc = Document(str(LAWYER_ORIGINAL))
    return [p.text.strip() for p in doc.paragraphs if p.text.strip()]


def build_sections_from_lawyer_original():
    lines = read_lawyer_lines()
    start = next(i for i, line in enumerate(lines) if line == "1. Definitions")
    end = next(i for i, line in enumerate(lines) if line == "Signatures")
    body = lines[start:end]
    sections = []
    i = 0
    while i < len(body):
        heading_en = body[i]
        heading_zh = body[i + 1]
        if not is_section_heading(heading_en):
            raise ValueError(f"Unexpected body line while parsing lawyer draft: {heading_en}")
        rows = []
        i += 2
        while i < len(body) and not is_section_heading(body[i]):
            if i + 1 >= len(body):
                raise ValueError(f"Unpaired contract line: {body[i]}")
            rows.append((transform(body[i]), transform(body[i + 1])))
            i += 2
        sections.append((f"{transform(heading_en)} / {transform(heading_zh)}", rows))
    return sections


def add_opening(doc):
    render_text_block(
        doc,
        f'This {PROJECT_NAME} Services Agreement (this "Agreement") is entered into as of [Effective Date] (the "Effective Date") by and between {PROVIDER_DISPLAY} ("Provider"), and {CLIENT_LEGAL_NAME} ("Client"). Provider and Client are each a "Party" and together the "Parties."',
        f"本 {PROJECT_NAME} 服务契约（「本契约」）由 {PROVIDER_LEGAL_NAME}（以「{PROVIDER_BRAND}」品牌提供服务，以下称「服务提供者」）与 {CLIENT_LEGAL_NAME}（以下称「客户」）于 [Effective Date]（「生效日」）签订。服务提供者与客户各称「一方」，合称「双方」。",
    )


def add_signature(doc):
    add_heading(doc, "Signatures / 签署")
    table = doc.add_table(rows=6, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    base.set_table_width(table, 100)
    rows = [
        ("Provider / 服务提供者", "Client / 客户"),
        (f"{PROVIDER_LEGAL_NAME}\nOperating under the brand: {PROVIDER_BRAND}\nNotice Email: [●]", f"{CLIENT_LEGAL_NAME}\nNotice Email: [●]"),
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
    add_opening(doc)
    render_sections(doc, build_sections_from_lawyer_original())
    add_signature(doc)
    add_exhibit(doc)
    doc.save(OUT_DOCX)


def esc(text):
    return base.esc(normalize(text))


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
    opening = html_block(
        f'This {PROJECT_NAME} Services Agreement (this "Agreement") is entered into as of [Effective Date] (the "Effective Date") by and between {PROVIDER_DISPLAY} ("Provider"), and {CLIENT_LEGAL_NAME} ("Client"). Provider and Client are each a "Party" and together the "Parties."',
        f"本 {PROJECT_NAME} 服务契约（「本契约」）由 {PROVIDER_LEGAL_NAME}（以「{PROVIDER_BRAND}」品牌提供服务，以下称「服务提供者」）与 {CLIENT_LEGAL_NAME}（以下称「客户」）于 [Effective Date]（「生效日」）签订。服务提供者与客户各称「一方」，合称「双方」。",
    )
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'><title>Operation Forge Services Agreement V7</title>",
        f"<style>{css}</style></head><body><main>",
        f"<section class='cover'><div class='cover-head'><img class='logo' src='{base.LOGO.as_uri()}' alt='ManDoNothing logo'><div><div class='project-kicker'>Operation Forge</div><div class='project-sub'>90-Day Implementation Plan</div></div></div><h1>Services Agreement</h1><h2>服务契约</h2><div class='cover-service'>Operation Forge</div><div class='cover-rule'></div><p class='language-note'>English Version Controls</p><p class='language-note'>英文版本为准</p>",
        f"<table class='meta'><tr><th>Provider / 服务提供者</th><td>{esc(PROVIDER_DISPLAY)}</td></tr><tr><th>Client / 客户</th><td>{esc(CLIENT_LEGAL_NAME)}</td></tr><tr><th>Effective Date / 生效日</th><td>[●]</td></tr><tr><th>Language / 语言</th><td>English version controls / 英文版本为准</td></tr></table></section><section>",
        opening,
        html_sections(build_sections_from_lawyer_original()),
        "<h2>Signatures / 签署</h2>",
        f"<table><tr><th>Provider / 服务提供者</th><th>Client / 客户</th></tr><tr><td>{esc(PROVIDER_LEGAL_NAME)}<br>Operating under the brand: {esc(PROVIDER_BRAND)}<br>Notice Email: [●]</td><td>{esc(CLIENT_LEGAL_NAME)}<br>Notice Email: [●]</td></tr><tr><td>Signature:</td><td>Signature:</td></tr><tr><td>Name:</td><td>Name:</td></tr><tr><td>Title:</td><td>Title:</td></tr><tr><td>Date:</td><td>Date:</td></tr></table></section><section>",
        html_exhibit(),
        "</section></main></body></html>",
    ]
    OUT_HTML.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
