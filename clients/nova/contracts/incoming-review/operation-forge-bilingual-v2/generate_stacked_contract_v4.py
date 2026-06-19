from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Inches, Pt, RGBColor

import generate_bilingual_contract_v2 as base


OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v4.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v4.html"


def add_para(doc, text="", size=9.4, bold=False, color="111827", before=0, after=3, indent=0):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = 1.08
    p.paragraph_format.left_indent = Cm(indent)
    run = base.add_text(p, text, size=size, bold=bold, color=color, latin=base.EN_FONT, east_asian=base.ZH_FONT)
    return p, run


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
    p.paragraph_format.space_before = Pt(0)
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

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(30)
    p.paragraph_format.space_after = Pt(10)
    base.add_text(p, "English Version Controls", size=9.1, color="4B5563", latin=base.SANS_FONT)
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(18)
    base.add_text(p, "英文版本为准", size=9.1, color="4B5563", latin=base.SANS_FONT)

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
    for idx, part in enumerate(zh_parts):
        add_para(doc, part, size=8.55, color="4B5563", before=0, after=5, indent=0.28)


def render_sections(doc, sections):
    for heading, rows in sections:
        add_heading(doc, heading)
        for en, zh in rows:
            render_text_block(doc, en, zh)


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


def add_table(doc, headers, rows, widths=None):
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


def add_exhibit(doc):
    doc.add_section(WD_SECTION.NEW_PAGE)
    add_heading(doc, "Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW")
    render_sections(doc, base.EXHIBIT_ROWS)

    add_heading(doc, "A.3 Service Materials and Completion Evidence")
    add_table(doc, ["Service Material", "Description", "Completion Evidence"], [r[:3] for r in base.DELIVERABLES])
    add_para(doc, "A.3 服务材料及完成依据", size=8.6, color="4B5563", before=2, after=3, indent=0.28)
    add_table(doc, ["服务材料", "描述", "完成依据"], [r[3:] for r in base.DELIVERABLES])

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
        "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、服务材料、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。",
    )

    add_heading(doc, "A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作")
    render_text_block(
        doc,
        "Provider's aggregate liability for this SOW, this Agreement, the Services, Service Materials, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.",
        "服务提供者因本 SOW、本契约、服务、服务材料、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。",
    )
    render_text_block(
        doc,
        "Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Materials within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.",
        "服务提供者仅就本 SOW 所列服务或材料之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。",
    )


def build_docx():
    doc = Document()
    configure_doc(doc)
    add_cover(doc)
    render_sections(doc, base.CLAUSES)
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
        "<!doctype html><html><head><meta charset='utf-8'><title>Operation Forge Services Agreement</title>",
        f"<style>{css}</style></head><body><main>",
        f"<section class='cover'><div class='cover-head'><img class='logo' src='{base.LOGO.as_uri()}' alt='ManDoNothing logo'><div><div class='project-kicker'>Operation Forge</div><div class='project-sub'>90-Day Implementation Plan</div></div></div><h1>Services Agreement</h1><h2>服务契约</h2><div class='cover-service'>Operation Forge</div><div class='cover-rule'></div><p class='language-note'>English Version Controls</p><p class='language-note'>英文版本为准</p>",
        f"<table class='meta'><tr><th>Provider / 服务提供者</th><td>{esc(base.PROVIDER_DISPLAY_NAME)}</td></tr><tr><th>Client / 客户</th><td>{esc(base.CLIENT_LEGAL_NAME)} / 以签署页确认为准</td></tr><tr><th>Effective Date / 生效日</th><td>[●]</td></tr><tr><th>Language / 语言</th><td>English version controls / 英文版本为准</td></tr></table></section><section>",
        html_sections(base.CLAUSES),
        "<h2>Signatures / 签署</h2>",
        f"<table><tr><th>Provider / 服务提供者</th><th>Client / 客户</th></tr><tr><td>Brand: ManDoNothing / Operation Forge<br>Legal Entity: {esc(base.PROVIDER_LEGAL_NAME)}<br>Notice Email: [●]</td><td>Legal Name: {esc(base.CLIENT_SIGNATURE_NAME)}<br>{esc(base.CLIENT_EXPECTED_NAME)}<br>Notice Email: [●]</td></tr><tr><td>Signature:</td><td>Signature:</td></tr><tr><td>Name:</td><td>Name:</td></tr><tr><td>Title:</td><td>Title:</td></tr><tr><td>Date:</td><td>Date:</td></tr></table></section><section>",
        "<h2>Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW / 附件 A：初始 90 日 Operation Forge 导入计划及 SOW</h2>",
        html_sections(base.EXHIBIT_ROWS),
        "<h2>A.3 Service Materials and Completion Evidence</h2>",
        html_table(["Service Material", "Description", "Completion Evidence"], [r[:3] for r in base.DELIVERABLES]),
        "<p class='zh'>A.3 服务材料及完成依据</p>",
        html_table(["服务材料", "描述", "完成依据"], [r[3:] for r in base.DELIVERABLES]),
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
        html_block("The implementation fee is a fixed, non-cancellable, non-refundable 90-day package commitment and not a time-and-materials fee, success fee, satisfaction-based fee, or fee divisible by milestone, deliverable, usage, or partial completion. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.", "导入费用为固定、不可取消、不可退款之 90 日套装承诺，并非按时计费、成功报酬、满意度计费，亦不得依里程碑、服务材料、使用情形或部分完成比例拆分。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。"),
        "<h2>A.8 Liability Cap, Limited Support, and Follow-On Work / 责任上限、有限支持及后续工作</h2>",
        html_block("Provider's aggregate liability for this SOW, this Agreement, the Services, Service Materials, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.", "服务提供者因本 SOW、本契约、服务、服务材料、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。"),
        html_block("Provider will provide fourteen (14) days of limited post-delivery support only for material omissions in the listed Services or Materials within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.", "服务提供者仅就本 SOW 所列服务或材料之重大遗漏事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。"),
        "</section></main></body></html>",
    ]
    OUT_HTML.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
