from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENTATION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Inches, Pt

import generate_bilingual_contract_v2 as base
import generate_stacked_contract_v7 as v7


OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-sow-fact-sheet-v1.docx"
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-sow-fact-sheet-v1.html"
OUT_PDF = OUT_DIR / "operation-forge-nuanwa-sow-fact-sheet-v1.pdf"


def add_text(paragraph, text, size=7.6, bold=False, color="111827", latin=base.SANS_FONT):
    return base.add_text(paragraph, v7.normalize(text), size=size, bold=bold, color=color, latin=latin)


def add_para(cell, text, size=7.6, bold=False, color="111827", after=1.2):
    p = cell.add_paragraph()
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = 1.0
    add_text(p, text, size=size, bold=bold, color=color)
    return p


def clear_and_style(cell, fill=None):
    base.clear_cell(cell)
    base.set_cell_borders(cell, color="D6D6D6", size="3")
    if fill:
        base.set_cell_shading(cell, fill)


def section_title(cell, title):
    p = add_para(cell, title, size=8.2, bold=True, color="111827", after=2)
    p.paragraph_format.keep_with_next = True


def bullet(cell, text):
    add_para(cell, f"• {text}", size=7.15, color="111827", after=1.1)


def build_docx():
    doc = Document()
    section = doc.sections[0]
    section.orientation = WD_ORIENTATION.LANDSCAPE
    section.page_width = Cm(29.7)
    section.page_height = Cm(21.0)
    section.top_margin = Cm(0.95)
    section.bottom_margin = Cm(0.8)
    section.left_margin = Cm(1.0)
    section.right_margin = Cm(1.0)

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
        r.add_picture(str(base.LOGO), width=Inches(0.42))
    p = right.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_text(p, "OPERATION FORGE / SOW FACT SHEET", size=7.8, bold=True)
    p = right.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_text(p, "律师审阅用摘要；非签署页", size=7.0, color="6B7280")

    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.space_before = Pt(3)
    title.paragraph_format.space_after = Pt(5)
    add_text(title, "Operation Forge SOW Fact Sheet / 工作说明书重点摘要", size=18, bold=True)

    meta = doc.add_table(rows=2, cols=4)
    meta.alignment = WD_TABLE_ALIGNMENT.CENTER
    base.set_table_width(meta, 100)
    meta_rows = [
        ("Provider", v7.PROVIDER_DISPLAY, "Client", v7.CLIENT_LEGAL_NAME),
        ("Project / Fee", "Operation Forge; USD 45,000 net", "Term / Law", "90 days; Services Agreement uses Singapore law + SIAC"),
    ]
    for row, values in zip(meta.rows, meta_rows):
        for idx, value in enumerate(values):
            cell = row.cells[idx]
            clear_and_style(cell, fill=base.LIGHT if idx in (0, 2) else None)
            add_para(cell, value, size=7.25, bold=idx in (0, 2), after=0.6)

    grid = doc.add_table(rows=2, cols=3)
    grid.alignment = WD_TABLE_ALIGNMENT.CENTER
    base.set_table_width(grid, 100)
    cells = [cell for row in grid.rows for cell in row.cells]
    for cell in cells:
        clear_and_style(cell)

    section_title(cells[0], "1. Project Summary / 项目摘要")
    bullet(cells[0], "90-day Operation Forge implementation to help Client adopt LLM-assisted engineering workflows in a controlled pilot.")
    bullet(cells[0], "Provider trains the pilot team, designs a practical workflow, supports one controlled pilot path, and delivers governance recommendations and a final pilot report.")
    bullet(cells[0], "Client remains responsible for review, approval, supervision, production decisions, and production deployment.")

    section_title(cells[1], "2. Included Work / 服务范围")
    for item in [
        "Discovery and readiness sessions with sponsor, product owner, technical owner, reviewers, and pilot engineers.",
        "Review of Client workflow docs, repository context, issue tracking, CI/CD, testing, and review practices.",
        "Pilot workflow design covering issue intake, spec, test planning, LLM-assisted implementation practice, PR review, acceptance, and workflow update.",
        "Training on LLM tools, prompt discipline, repository context, SDD/TDD workflow, review discipline, and risk control.",
        "Support for one designated engineering team and one to two Client-selected repositories.",
    ]:
        bullet(cells[1], item)

    section_title(cells[2], "3. Deliverables / 交付物")
    for name, desc, evidence, *_ in base.DELIVERABLES:
        bullet(cells[2], f"{name}: {desc} Completion evidence: {evidence}")

    section_title(cells[3], "4. Timeline and Payment / 时程与付款")
    bullet(cells[3], "Timeline: Week 1 kickoff/readiness; Weeks 2-3 workflow and pilot scope; Weeks 2-5 training; Weeks 4-10 pilot support; Weeks 10-12 governance/final report.")
    bullet(cells[3], "Payment: USD 5,000 within 5 days after signing; USD 20,000 at Day 30; USD 15,000 at Day 60; USD 5,000 at Day 75 or early conclusion if earlier.")
    bullet(cells[3], "Fee is fixed, non-cancellable, non-refundable, and net to Provider; Client grosses up deductions so Provider receives USD 45,000 net.")

    section_title(cells[4], "5. Express Exclusions / 明确排除")
    for item in [
        "No full-time engineering labor, staff augmentation, outsourced development team, or production operations team.",
        "No production incident response, 24/7 support, SLA, emergency maintenance, or managed operations.",
        "No large microservice refactoring, database migration, architecture rewrite, enterprise-wide rollout, or rollout beyond pilot scope.",
        "No legal, tax, regulatory, formal security audit, penetration testing, or compliance certification advice.",
        "No third-party licenses, cloud costs, model/API/token costs, infrastructure costs, source code transfer, repository ownership transfer, escrow, or broad technology license.",
    ]:
        bullet(cells[4], item)

    section_title(cells[5], "6. Lawyer Review Focus / 请律师重点确认")
    for item in [
        "Whether the standalone SOW should expressly incorporate the Services Agreement and its priority order.",
        "Whether completion evidence is strong enough for training/coaching services where quality is hard to evaluate objectively.",
        "Whether payment, non-refund, gross-up, and liability cap language is enforceable and proportionate.",
        "Whether exclusions are sufficient to avoid accidental inclusion of production development, microservice refactoring, managed services, or source-code delivery.",
        "Whether any Client-side dependency, access, token, security, or third-party tool responsibility should be tightened.",
    ]:
        bullet(cells[5], item)

    footer = doc.add_paragraph()
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.paragraph_format.space_before = Pt(4)
    add_text(
        footer,
        "Prepared as a lawyer-review fact sheet for the SOW; not intended to replace the Services Agreement or the full Attachment A.",
        size=6.8,
        color="6B7280",
    )
    doc.save(OUT_DOCX)


def esc(text):
    return base.esc(v7.normalize(text))


def li(items):
    return "".join(f"<li>{esc(item)}</li>" for item in items)


def build_html():
    css = """
    @page { size: A4 landscape; margin: 9mm 10mm 8mm; }
    body { margin:0; color:#111827; font-family: Arial, "Microsoft YaHei", sans-serif; font-size:8.1px; line-height:1.25; }
    main { width:277mm; margin:0 auto; }
    header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:4mm; }
    .logo { width:34px; height:auto; }
    .kicker { text-align:right; font-size:8px; letter-spacing:.08em; font-weight:700; text-transform:uppercase; }
    .sub { text-align:right; color:#6b7280; font-size:7.3px; margin-top:2px; }
    h1 { text-align:center; font-size:20px; margin:0 0 5mm; }
    table { width:100%; border-collapse:collapse; }
    th, td { border:1px solid #d6d6d6; vertical-align:top; padding:3px 5px; }
    th { width:12%; background:#f3f4f6; text-align:left; font-weight:700; }
    .meta td { width:38%; }
    .grid { margin-top:4mm; table-layout:fixed; }
    .grid td { width:33.33%; height:48mm; padding:5px 6px; }
    h2 { font-size:9.4px; margin:0 0 3px; }
    ul { margin:0; padding-left:12px; }
    li { margin:0 0 1.4px; }
    footer { margin-top:3mm; text-align:center; color:#6b7280; font-size:7.1px; }
    """
    meta = [
        ("Provider", v7.PROVIDER_DISPLAY, "Client", v7.CLIENT_LEGAL_NAME),
        ("Project / Fee", "Operation Forge; USD 45,000 net", "Term / Law", "90 days; Services Agreement uses Singapore law + SIAC"),
    ]
    meta_html = "".join(
        f"<tr><th>{esc(a)}</th><td>{esc(b)}</td><th>{esc(c)}</th><td>{esc(d)}</td></tr>"
        for a, b, c, d in meta
    )
    sections = [
        ("1. Project Summary / 项目摘要", [
            "90-day Operation Forge implementation to help Client adopt LLM-assisted engineering workflows in a controlled pilot.",
            "Provider trains the pilot team, designs a practical workflow, supports one controlled pilot path, and delivers governance recommendations and a final pilot report.",
            "Client remains responsible for review, approval, supervision, production decisions, and production deployment.",
        ]),
        ("2. Included Work / 服务范围", [
            "Discovery/readiness sessions with sponsor, product owner, technical owner, reviewers, and pilot engineers.",
            "Review of workflow docs, repository context, issue tracking, CI/CD, testing, and review practices.",
            "Pilot workflow design covering issue intake, spec, test planning, LLM-assisted implementation practice, PR review, acceptance, and workflow update.",
            "Training on LLM tools, prompt discipline, repository context, SDD/TDD workflow, review discipline, and risk control.",
            "Support for one designated engineering team and one to two Client-selected repositories.",
        ]),
        ("3. Deliverables / 交付物", [
            f"{name}: {desc} Evidence: {evidence}" for name, desc, evidence, *_ in base.DELIVERABLES
        ]),
        ("4. Timeline and Payment / 时程与付款", [
            "Timeline: Week 1 kickoff/readiness; Weeks 2-3 workflow and pilot scope; Weeks 2-5 training; Weeks 4-10 pilot support; Weeks 10-12 governance/final report.",
            "Payment: USD 5,000 within 5 days after signing; USD 20,000 at Day 30; USD 15,000 at Day 60; USD 5,000 at Day 75 or early conclusion if earlier.",
            "Fee is fixed, non-cancellable, non-refundable, and net to Provider; Client grosses up deductions so Provider receives USD 45,000 net.",
        ]),
        ("5. Express Exclusions / 明确排除", [
            "No full-time engineering labor, staff augmentation, outsourced development team, or production operations team.",
            "No production incident response, 24/7 support, SLA, emergency maintenance, or managed operations.",
            "No large microservice refactoring, database migration, architecture rewrite, enterprise-wide rollout, or rollout beyond pilot scope.",
            "No legal, tax, regulatory, formal security audit, penetration testing, or compliance certification advice.",
            "No third-party licenses, cloud costs, model/API/token costs, infrastructure costs, source code transfer, repository ownership transfer, escrow, or broad technology license.",
        ]),
        ("6. Lawyer Review Focus / 请律师重点确认", [
            "Whether the standalone SOW should expressly incorporate the Services Agreement and its priority order.",
            "Whether completion evidence is strong enough for training/coaching services where quality is hard to evaluate objectively.",
            "Whether payment, non-refund, gross-up, and liability cap language is enforceable and proportionate.",
            "Whether exclusions are sufficient to avoid accidental inclusion of production development, microservice refactoring, managed services, or source-code delivery.",
            "Whether any Client-side dependency, access, token, security, or third-party tool responsibility should be tightened.",
        ]),
    ]
    cell_html = "".join(f"<td><h2>{esc(title)}</h2><ul>{li(items)}</ul></td>" for title, items in sections)
    rows = f"<tr>{cell_html[:0]}</tr>"
    grid_html = "<tr>" + "".join(f"<td><h2>{esc(title)}</h2><ul>{li(items)}</ul></td>" for title, items in sections[:3]) + "</tr>"
    grid_html += "<tr>" + "".join(f"<td><h2>{esc(title)}</h2><ul>{li(items)}</ul></td>" for title, items in sections[3:]) + "</tr>"
    html = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>Operation Forge SOW Fact Sheet</title><style>{css}</style></head>
<body><main>
<header><img class="logo" src="{base.LOGO.as_uri()}" alt="logo"><div><div class="kicker">Operation Forge / SOW Fact Sheet</div><div class="sub">律师审阅用摘要；非签署页</div></div></header>
<h1>Operation Forge SOW Fact Sheet / 工作说明书重点摘要</h1>
<table class="meta">{meta_html}</table>
<table class="grid">{grid_html}</table>
<footer>Prepared as a lawyer-review fact sheet for the SOW; not intended to replace the Services Agreement or the full Attachment A.</footer>
</main></body></html>"""
    OUT_HTML.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    build_docx()
    build_html()
    print(OUT_DOCX)
    print(OUT_HTML)
