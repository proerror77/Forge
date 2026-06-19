from html import escape
from pathlib import Path

from docx import Document
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph


SOURCE = Path("/Users/proerror/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/sonic0923_aa22/temp/drag/BAD2F1ECD3FC5D6F319597F97C98DDE5AB38A1E7_May252026services-agreement-bilingual.docx")
OUT_DIR = Path(__file__).resolve().parent
OUT_HTML = OUT_DIR / "operation-forge-nuanwa-services-agreement-lawyer-final-vi.html"
LOGO = Path("/Users/proerror/Documents/Forge/brand/assets/logo-primary-1024.png")


def iter_blocks(doc):
    body = doc.element.body
    for child in body.iterchildren():
        if isinstance(child, CT_P):
            yield Paragraph(child, doc)
        elif isinstance(child, CT_Tbl):
            yield Table(child, doc)


def paragraph_class(text, idx):
    t = text.strip()
    if idx == 0:
        return "cover-title"
    if idx == 1:
        return "cover-title zh-title"
    if idx in (2, 3):
        return "cover-note"
    if t in {"Signatures", "签署", "Exhibit A", "附件 A"}:
        return "h1"
    if t.startswith("A."):
        return "h1"
    if len(t) > 2 and t[0].isdigit() and t[1] == "." and not (len(t) > 2 and t[2].isdigit()):
        return "h1"
    # Some English clauses contain Chinese entity names. Classify a paragraph as
    # Chinese only when the clause text itself starts in Chinese after numbering.
    lead = t
    while lead and (lead[0].isdigit() or lead[0] in ".()（） 、"):
        lead = lead[1:].lstrip()
    if lead and "\u4e00" <= lead[0] <= "\u9fff":
        return "zh"
    return "body"


def render_table(table):
    rows = []
    for r_idx, row in enumerate(table.rows):
        cells = []
        for cell in row.cells:
            text = "<br>".join(escape(p.text) for p in cell.paragraphs if p.text.strip())
            tag = "th" if r_idx == 0 else "td"
            cells.append(f"<{tag}>{text}</{tag}>")
        rows.append("<tr>" + "".join(cells) + "</tr>")
    return "<table>" + "".join(rows) + "</table>"


def render_body_parts(entries):
    parts = []
    i = 0
    while i < len(entries):
        kind, cls, html = entries[i]
        if kind == "table":
            parts.append(html)
            i += 1
            continue

        if cls == "h1":
            group = [html]
            i += 1
            while i < len(entries) and entries[i][0] == "p" and entries[i][1] == "h1":
                group.append(entries[i][2])
                i += 1

            # Keep bilingual section titles with the first clause pair so a new
            # section cannot begin as an orphan at the bottom of a page.
            first_clause = []
            if i < len(entries) and entries[i][0] == "p" and entries[i][1] in {"body", "zh"}:
                first_clause.append(entries[i][2])
                i += 1
                if i < len(entries) and entries[i][0] == "p" and entries[i][1] == "zh":
                    first_clause.append(entries[i][2])
                    i += 1

            parts.append("<div class='section-opening'>" + "".join(group + first_clause) + "</div>")
            continue

        if cls == "body" and i + 1 < len(entries) and entries[i + 1][0] == "p" and entries[i + 1][1] == "zh":
            parts.append("<div class='clause-pair'>" + html + entries[i + 1][2] + "</div>")
            i += 2
            continue

        parts.append(html)
        i += 1
    return parts


def build_html():
    doc = Document(str(SOURCE))
    blocks = list(iter_blocks(doc))
    para_idx = 0
    cover_parts = []
    body_entries = []
    for block in blocks:
        if isinstance(block, Paragraph):
            text = block.text
            if not text.strip():
                continue
            cls = paragraph_class(text, para_idx)
            html = f"<p class='{cls}'>{escape(text)}</p>"
            if para_idx < 4:
                cover_parts.append(html)
            else:
                body_entries.append(("p", cls, html))
            para_idx += 1
        else:
            body_entries.append(("table", "table", render_table(block)))

    body_parts = render_body_parts(body_entries)

    css = """
    @page { size:A4; margin:20mm 19mm 18mm; }
    body { margin:0; color:#111827; font-family:"Times New Roman", SimSun, serif; font-size:10.2px; line-height:1.32; background:white; }
    main { width:auto; margin:0 auto; background:white; }
    .cover { min-height:259mm; padding:18mm 14mm 15mm; box-sizing:border-box; position:relative; border-bottom:1px solid #e5e7eb; break-after:page; page-break-after:always; }
    .cover-head { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:94mm; }
    .logo { width:58px; height:auto; display:block; }
    .kicker { text-align:right; font-family:Arial, "Microsoft YaHei", sans-serif; font-size:10px; letter-spacing:.1em; font-weight:700; text-transform:uppercase; }
    .sub { text-align:right; color:#6b7280; font-family:Arial, "Microsoft YaHei", sans-serif; font-size:10px; margin-top:4px; }
    .cover-title { font-family:Arial, "Microsoft YaHei", sans-serif; font-size:39px; line-height:1.05; text-align:center; font-weight:700; margin:0 0 10px; }
    .zh-title { margin-bottom:22px; }
    .cover-note { font-family:Arial, "Microsoft YaHei", sans-serif; color:#4b5563; text-align:center; font-size:10.5px; margin:0 0 4px; }
    .cover-rule { height:8px; background:#111827; margin:26px 0 30px; }
    .body-section { padding:0; page-break-before:always; }
    p { margin:0 0 5px; }
    .h1 { font-family:Arial, "Microsoft YaHei", sans-serif; font-size:13.8px; line-height:1.25; font-weight:700; margin:14px 0 7px; page-break-after:avoid; }
    .body { font-size:10.1px; margin-bottom:3px; }
    .zh { color:#4b5563; font-size:9.5px; margin-left:10mm; margin-bottom:7px; }
    .section-opening { break-inside:avoid; page-break-inside:avoid; margin-top:13px; }
    .section-opening .h1:first-child { margin-top:0; }
    .clause-pair { break-inside:avoid; page-break-inside:avoid; }
    table { width:100%; border-collapse:collapse; margin:8px 0 10px; page-break-inside:avoid; font-size:9.5px; }
    th, td { border:1px solid #d6d6d6; padding:5px 6px; vertical-align:top; }
    th { background:#f3f4f6; font-weight:700; text-align:left; font-family:Arial, "Microsoft YaHei", sans-serif; }
    """
    logo = LOGO.as_uri() if LOGO.exists() else ""
    html = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>Operation Forge Services Agreement</title><style>{css}</style></head>
<body><main>
<section class="cover">
  <div class="cover-head"><img class="logo" src="{logo}" alt="logo"><div><div class="kicker">Operation Forge</div><div class="sub">Services Agreement</div></div></div>
  {''.join(cover_parts[:2])}
  <div class="cover-rule"></div>
  {''.join(cover_parts[2:4])}
</section>
<section class="body-section">
{''.join(body_parts)}
</section>
</main></body></html>"""
    OUT_HTML.write_text(html, encoding="utf-8")
    print(OUT_HTML)


if __name__ == "__main__":
    build_html()
