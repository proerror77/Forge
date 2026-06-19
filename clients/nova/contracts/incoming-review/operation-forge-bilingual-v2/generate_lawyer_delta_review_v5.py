from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

import generate_bilingual_contract_v2 as base


OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-lawyer-delta-review-v5.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-lawyer-delta-review-v5.html"


def add_text(paragraph, text, size=9.2, bold=False, color="111827", latin=base.SANS_FONT):
    run = paragraph.add_run(base.simplify_text(text))
    run.font.name = latin
    run._element.rPr.rFonts.set(qn("w:eastAsia"), base.ZH_FONT)
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    return run


def set_cell(cell, fill=None):
    base.set_cell_borders(cell, color="D1D5DB")
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
    if fill:
        base.set_cell_shading(cell, fill)
    base.clear_cell(cell)


def add_para(doc, text="", size=9.2, bold=False, color="111827", before=0, after=4):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = 1.12
    add_text(p, text, size=size, bold=bold, color=color)
    return p


def add_heading(doc, text):
    p = add_para(doc, text, size=12, bold=True, before=12, after=5)
    return p


def add_table(doc, headers, rows):
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    base.set_table_width(table, 100)
    for i, h in enumerate(headers):
        cell = table.rows[0].cells[i]
        set_cell(cell, fill="F3F4F6")
        p = cell.add_paragraph()
        add_text(p, h, size=8.4, bold=True)
    for row_data in rows:
        row = table.add_row()
        for i, value in enumerate(row_data):
            cell = row.cells[i]
            set_cell(cell)
            p = cell.add_paragraph()
            add_text(p, value, size=8.35, latin=base.EN_FONT)
    doc.add_paragraph().paragraph_format.space_after = Pt(3)
    return table


def configure(doc):
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.7)
    section.bottom_margin = Cm(1.6)
    section.left_margin = Cm(1.55)
    section.right_margin = Cm(1.55)
    normal = doc.styles["Normal"]
    normal.font.name = base.SANS_FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), base.ZH_FONT)
    normal.font.size = Pt(9.2)


CHANGES = [
    (
        "1. Naming and transaction structure",
        "Original draft used AI-Native R&D Delivery System Pilot and Operation Front framing, with Nuanwa references not aligned to the current Hong Kong signing path.",
        "Use Operation Forge as the project/service name. Provider is presented as ManDoNothing / Operation Forge, legal entity Abundant Wins Limited (Samoa). Client legal name is left blank on signature page, with expected entity noted as Nuanwa International Technology Limited / 暖哇国际科技有限公司 or another Hong Kong entity confirmed on execution.",
        "Revised",
        "Keeps the agreement reusable and avoids binding the wrong customer entity before execution.",
    ),
    (
        "2. Scope simplification",
        "Original draft included Future AI Agent Services, closed-loop agent implementation, JV/commercialization, designated recipient mechanics, and broader access-disablement mechanics.",
        "Removed future AI Agent / JV / commercialization complexity from the core structure. Future work is covered only through a new SOW, change order, or service agreement.",
        "Reduced",
        "Matches counsel's comment that this matter should be a service contract, not an over-engineered transaction structure.",
    ),
    (
        "3. Terminology: LLM-assisted engineering",
        "Original draft repeatedly used AI coding / AI Agent terminology.",
        "Changed current service description to LLM-assisted engineering workflow adoption, software delivery enablement, training, pilot workflow design, governance recommendations, and implementation support.",
        "Revised",
        "Avoids implying custom AI-agent product delivery or outsourced engineering implementation.",
    ),
    (
        "4. Section 6: service completion and acceptance",
        "Original acceptance concept depended on Deliverables and included subjective acceptance mechanics.",
        "Section 6 now follows the lawyer-oriented training/service logic: services are training, coaching, enablement, workflow design, implementation support, and capability transfer. Completion occurs when sessions/materials/activities are delivered or reasonably made available. No guarantee of learning, mastery, adoption, business outcome, LLM quality, or production use.",
        "Revised per instruction",
        "This directly addresses the concern that training quality and client learning are hard to measure objectively.",
    ),
    (
        "5. Section 7: LLM and third-party services",
        "Original version allocated AI/model/tool risk but was tied to broader AI coding / agent language.",
        "Section 7 is retained and written around LLM and third-party service risk: inaccurate/non-deterministic output, vendor terms, outages, pricing, token limits, human review, client compliance, and one added data-use restriction.",
        "Added/revised",
        "Provider will not knowingly submit Client Confidential Information or Client Materials to any public or non-Client-approved LLM service unless selected, configured, authorized, or instructed by Client.",
    ),
    (
        "6. Payment and net receipt",
        "Original lawyer version already had USD 45,000 net and staged payment schedule.",
        "Retained USD 45,000 net receipt and payment schedule: USD 5,000 within 5 days after signing, USD 20,000 on Day 30, USD 15,000 on Day 60, USD 5,000 on Day 75 or early conclusion if earlier.",
        "Retained",
        "Aligned with counsel's core requirement: ensure Provider receives USD 45,000 and liability cap is USD 45,000.",
    ),
    (
        "7. IP and Service Materials",
        "Original draft used Deliverables and broader provider material restrictions.",
        "Changed to Service Materials. Client receives only a limited, non-exclusive, non-transferable right to use final Service Materials for internal evaluation, training, and capability development, subject to full payment. No source code, repository access, internal tools, model configuration, or broader license unless expressly stated in SOW.",
        "Revised",
        "Better fits a training/advisory service and avoids accidental technology transfer.",
    ),
    (
        "8. Liability cap and client-side carveouts",
        "Original cap protected Provider but did not clearly preserve all client payment/gross-up/indemnity obligations from cap/exclusion arguments.",
        "Provider's aggregate liability is capped at USD 45,000. Liability cap and damages exclusions do not limit Client payment obligations, gross-up/reimbursement, restrictions on Provider Materials, or Client indemnity obligations for Client Materials, instructions, unauthorized third-party services, unlawful tokens/credentials, or law/platform/third-party-rights breaches.",
        "Added",
        "This is one of the main provider-protection improvements for the revised version.",
    ),
    (
        "9. Governing law and venue",
        "Original lawyer version used Singapore law and SIAC arbitration.",
        "Changed to Hong Kong law and exclusive Hong Kong courts, with executive-level discussion before litigation and preservation of interim/injunctive/enforcement relief.",
        "Changed",
        "Reflects current expectation that the customer signing entity is Hong Kong based.",
    ),
    (
        "10. Notices, survival, signatures",
        "Original version had shorter notice and miscellaneous provisions.",
        "Added notice emails on the signature page, notices by email/courier/personal delivery, survival language, and electronic signature/counterparts language.",
        "Added",
        "Makes the execution mechanics more complete without adding deal complexity.",
    ),
]


REVIEW_POINTS = [
    "Confirm whether Hong Kong courts are preferable to arbitration for this customer/entity and fee size.",
    "Confirm whether the English-controls wording is sufficient and whether any Chinese-language legal-effect note should be added or removed.",
    "Confirm whether Section 6 completion/acceptance language is acceptable for a training and enablement service.",
    "Confirm whether the LLM data-use restriction is correctly scoped for the tools Client may authorize.",
    "Confirm whether the liability cap carveouts and Client indemnity language should be narrowed or kept as provider-friendly.",
    "Confirm whether the signature-page approach is acceptable: Client legal name blank, expected entity noted as Nuanwa International Technology Limited / 暖哇国际科技有限公司 or another Hong Kong entity confirmed on execution.",
    "Confirm whether the 5-business-day non-payment cure right and suspension rights are enforceable and proportionate under Hong Kong law.",
]


def build_docx():
    doc = Document()
    configure(doc)

    if base.LOGO.exists():
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        r = p.add_run()
        r.add_picture(str(base.LOGO), width=Inches(0.58))

    p = add_para(doc, "Operation Forge 服务契约", size=20, bold=True, before=22, after=2)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p = add_para(doc, "律师修订对照说明", size=17, bold=True, after=12)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p = add_para(doc, "Purpose: explain the revised contract architecture against the lawyer's prior draft so counsel can review the business/legal changes quickly.", size=9.2, color="4B5563", after=2)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p = add_para(doc, "用途：对照律师原稿说明本次修订方向，方便律师快速审阅条款变化。", size=9.2, color="4B5563", after=16)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    add_heading(doc, "Source Documents / 对照文件")
    add_table(
        doc,
        ["Document", "File"],
        [
            ("Lawyer original draft", "/Users/proerror/Downloads/agent-coding-pilot-services-agreement-bilingual.docx"),
            ("Current revised clean draft", "/Users/proerror/Downloads/operation-forge-nuanwa-services-agreement-stacked-v4.docx"),
        ],
    )

    add_heading(doc, "Executive Summary / 摘要")
    for item in [
        "The revised draft is intentionally simpler: one services agreement plus Exhibit A SOW for the 90-day Operation Forge implementation.",
        "The main business protections retained are USD 45,000 net receipt, USD 45,000 provider liability cap, no satisfaction/outcome guarantee, no source-code/tool/model transfer, and client responsibility for LLM/tool/security compliance.",
        "The main legal changes from the lawyer draft are Hong Kong law/courts, Operation Forge naming, LLM-assisted engineering terminology, Service Materials instead of Deliverables, and added notices/survival/e-signature mechanics.",
    ]:
        add_para(doc, "• " + item, size=9.1, after=3)

    add_heading(doc, "Revision Matrix / 修订对照")
    add_table(
        doc,
        ["Area", "Lawyer Original", "Current Revised Position", "Status", "Reason / Review Note"],
        CHANGES,
    )

    add_heading(doc, "Lawyer Review Checklist / 请律师重点确认")
    for item in REVIEW_POINTS:
        add_para(doc, "□ " + item, size=9.1, after=4)

    add_heading(doc, "Practical Note / 实务说明")
    add_para(
        doc,
        "This review memo is not a Word-native tracked-changes file. It is a counsel-facing delta memo prepared alongside the clean revised DOCX/PDF. If counsel prefers Microsoft Word Compare, the two source DOCX files above can be compared directly in Word to generate a native redline.",
        size=9.1,
    )
    add_para(
        doc,
        "本说明不是 Word 原生修订模式文件，而是配合 clean revised DOCX/PDF 使用的律师对照说明。如律师希望使用 Word 原生红线，可直接以 Word Compare 对照上述两个 DOCX 文件。",
        size=9.1,
        color="4B5563",
    )

    doc.save(OUT_DOCX)


def esc(text):
    return base.esc(text)


def row_html(row):
    return "<tr>" + "".join(f"<td>{esc(cell)}</td>" for cell in row) + "</tr>"


def table_html(headers, rows):
    return "<table><thead><tr>" + "".join(f"<th>{esc(h)}</th>" for h in headers) + "</tr></thead><tbody>" + "".join(row_html(r) for r in rows) + "</tbody></table>"


def build_html():
    css = """
    @page { size:A4; margin:17mm 15mm 16mm; }
    body { margin:0; color:#111827; font-family: Arial, "Noto Sans SC", "Microsoft YaHei", SimSun, sans-serif; font-size:10px; line-height:1.42; }
    main { width:210mm; margin:0 auto; padding:17mm 15mm; box-sizing:border-box; }
    .logo { width:54px; }
    h1 { text-align:center; font-size:26px; margin:32px 0 2px; }
    .subtitle { text-align:center; font-size:20px; font-weight:700; margin:0 0 12px; }
    .intro { text-align:center; color:#4b5563; margin:0 0 4px; }
    h2 { font-size:14px; margin:18px 0 6px; page-break-after:avoid; }
    p { margin:0 0 5px; }
    table { width:100%; border-collapse:collapse; margin:7px 0 12px; page-break-inside:auto; }
    th, td { border:1px solid #d1d5db; padding:5px 6px; vertical-align:top; }
    th { background:#f3f4f6; text-align:left; font-size:9.5px; }
    td { font-size:9px; }
    .note { color:#4b5563; }
    """
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'><title>Operation Forge Lawyer Delta Review</title>",
        f"<style>{css}</style></head><body><main>",
        f"<img class='logo' src='{base.LOGO.as_uri()}' alt='ManDoNothing logo'>",
        "<h1>Operation Forge 服务契约</h1><div class='subtitle'>律师修订对照说明</div>",
        "<p class='intro'>Purpose: explain the revised contract architecture against the lawyer's prior draft so counsel can review the business/legal changes quickly.</p>",
        "<p class='intro'>用途：对照律师原稿说明本次修订方向，方便律师快速审阅条款变化。</p>",
        "<h2>Source Documents / 对照文件</h2>",
        table_html(["Document", "File"], [
            ("Lawyer original draft", "/Users/proerror/Downloads/agent-coding-pilot-services-agreement-bilingual.docx"),
            ("Current revised clean draft", "/Users/proerror/Downloads/operation-forge-nuanwa-services-agreement-stacked-v4.docx"),
        ]),
        "<h2>Executive Summary / 摘要</h2>",
        "<p>• The revised draft is intentionally simpler: one services agreement plus Exhibit A SOW for the 90-day Operation Forge implementation.</p>",
        "<p>• The main business protections retained are USD 45,000 net receipt, USD 45,000 provider liability cap, no satisfaction/outcome guarantee, no source-code/tool/model transfer, and client responsibility for LLM/tool/security compliance.</p>",
        "<p>• The main legal changes from the lawyer draft are Hong Kong law/courts, Operation Forge naming, LLM-assisted engineering terminology, Service Materials instead of Deliverables, and added notices/survival/e-signature mechanics.</p>",
        "<h2>Revision Matrix / 修订对照</h2>",
        table_html(["Area", "Lawyer Original", "Current Revised Position", "Status", "Reason / Review Note"], CHANGES),
        "<h2>Lawyer Review Checklist / 请律师重点确认</h2>",
    ]
    parts.extend(f"<p>□ {esc(item)}</p>" for item in REVIEW_POINTS)
    parts.extend([
        "<h2>Practical Note / 实务说明</h2>",
        "<p>This review memo is not a Word-native tracked-changes file. It is a counsel-facing delta memo prepared alongside the clean revised DOCX/PDF. If counsel prefers Microsoft Word Compare, the two source DOCX files above can be compared directly in Word to generate a native redline.</p>",
        "<p class='note'>本说明不是 Word 原生修订模式文件，而是配合 clean revised DOCX/PDF 使用的律师对照说明。如律师希望使用 Word 原生红线，可直接以 Word Compare 对照上述两个 DOCX 文件。</p>",
        "</main></body></html>",
    ])
    OUT_HTML.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
