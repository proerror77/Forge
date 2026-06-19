from pathlib import Path
import re

from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor


SOURCE = Path("/Users/proerror/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/sonic0923_aa22/temp/drag/BAD2F1ECD3FC5D6F319597F97C98DDE5AB38A1E7_May252026services-agreement-bilingual.docx")
OUT_DIR = Path(__file__).resolve().parent
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-lawyer-final-vi.docx"
LOGO = Path("/Users/proerror/Documents/Forge/brand/assets/logo-primary-1024.png")

EN_FONT = "Times New Roman"
ZH_FONT = "SimSun"
SANS_FONT = "Arial"
ACCENT = "111827"
MUTED = "4B5563"
LINE = "D6D6D6"
LIGHT = "F3F4F6"


def set_run_font(run, size=None, bold=None, color=None, latin=None, east_asian=None):
    if latin:
        run.font.name = latin
    if east_asian:
        run._element.rPr.rFonts.set(qn("w:eastAsia"), east_asian)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def set_para_font(paragraph, size=None, bold=None, color=None, latin=EN_FONT, east_asian=ZH_FONT):
    for run in paragraph.runs:
        set_run_font(run, size=size, bold=bold, color=color, latin=latin, east_asian=east_asian)


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_borders(cell, color=LINE, size="4"):
    tc_pr = cell._tc.get_or_add_tcPr()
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


def has_cjk(text):
    return bool(re.search(r"[\u4e00-\u9fff]", text))


def is_chinese_paragraph(text):
    lead = text.strip()
    while lead and (lead[0].isdigit() or lead[0] in ".()（） 、"):
        lead = lead[1:].lstrip()
    return bool(lead and re.match(r"[\u4e00-\u9fff]", lead[0]))


def is_section_heading(text):
    return bool(re.match(r"^\d+\.\s+(?!\d)", text.strip()))


def is_exhibit_heading(text):
    t = text.strip()
    return t in {"Exhibit A", "附件 A"} or bool(re.match(r"^A\.\d+\s+", t))


def configure_document(doc):
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.75)
    section.bottom_margin = Cm(1.65)
    section.left_margin = Cm(1.75)
    section.right_margin = Cm(1.75)
    section.different_first_page_header_footer = True
    section.start_type = WD_SECTION_START.NEW_PAGE

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = EN_FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), ZH_FONT)
    normal.font.size = Pt(9.2)

    for style_name in ("Title", "Subtitle", "Heading 1"):
        style = styles[style_name]
        style.font.name = SANS_FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), ZH_FONT)
        style.font.color.rgb = RGBColor.from_string(ACCENT)


def add_first_page_logo(doc):
    header = doc.sections[0].first_page_header
    p = header.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.LEFT
    if LOGO.exists():
        r = p.add_run()
        r.add_picture(str(LOGO), width=Inches(0.46))


def format_cover(doc):
    paragraphs = doc.paragraphs
    if len(paragraphs) < 4:
        return

    title, zh_title, en_note, zh_note = paragraphs[:4]
    for p in (title, zh_title, en_note, zh_note):
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    title.paragraph_format.space_before = Pt(185)
    title.paragraph_format.space_after = Pt(4)
    set_para_font(title, size=30, bold=True, color=ACCENT, latin=SANS_FONT, east_asian=ZH_FONT)

    zh_title.paragraph_format.space_after = Pt(18)
    set_para_font(zh_title, size=30, bold=True, color=ACCENT, latin=SANS_FONT, east_asian=ZH_FONT)

    en_note.paragraph_format.space_before = Pt(0)
    en_note.paragraph_format.space_after = Pt(3)
    set_para_font(en_note, size=9.2, bold=False, color=MUTED, latin=SANS_FONT, east_asian=ZH_FONT)

    zh_note.paragraph_format.space_after = Pt(0)
    set_para_font(zh_note, size=9.2, bold=False, color=MUTED, latin=SANS_FONT, east_asian=ZH_FONT)

    # Visual cover only: reuse existing text, then start the lawyer's body on page 2.
    if not any(child.tag == qn("w:br") for run in zh_note.runs for child in run._r):
        zh_note.add_run().add_break(WD_BREAK.PAGE)


def format_body_paragraphs(doc):
    for idx, p in enumerate(doc.paragraphs):
        text = p.text.strip()
        if idx < 4 or not text:
            continue
        pf = p.paragraph_format
        pf.line_spacing = 1.08
        pf.widow_control = True

        if is_section_heading(text) or is_exhibit_heading(text) or text in {"Signatures", "签署"}:
            pf.space_before = Pt(11)
            pf.space_after = Pt(5)
            pf.keep_with_next = True
            set_para_font(p, size=11.0, bold=True, color=ACCENT, latin=SANS_FONT, east_asian=ZH_FONT)
        elif is_chinese_paragraph(text):
            pf.left_indent = Cm(0.28)
            pf.space_before = Pt(0)
            pf.space_after = Pt(5)
            pf.keep_together = True
            set_para_font(p, size=8.65, bold=False, color=MUTED, latin=EN_FONT, east_asian=ZH_FONT)
        else:
            pf.left_indent = Cm(0)
            pf.space_before = Pt(2)
            pf.space_after = Pt(2)
            next_text = doc.paragraphs[idx + 1].text.strip() if idx + 1 < len(doc.paragraphs) else ""
            if is_chinese_paragraph(next_text):
                pf.keep_with_next = True
            set_para_font(p, size=9.25, bold=False, color=ACCENT, latin=EN_FONT, east_asian=ZH_FONT)


def format_tables(doc):
    for table in doc.tables:
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        try:
            table.style = "Table Grid"
        except Exception:
            pass
        for row_idx, row in enumerate(table.rows):
            for cell in row.cells:
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
                set_cell_borders(cell)
                if row_idx == 0:
                    set_cell_shading(cell, LIGHT)
                for p in cell.paragraphs:
                    p.paragraph_format.space_after = Pt(2)
                    p.paragraph_format.line_spacing = 1.0
                    set_para_font(
                        p,
                        size=8.45,
                        bold=(row_idx == 0),
                        color=ACCENT if row_idx == 0 else "111827",
                        latin=EN_FONT,
                        east_asian=ZH_FONT,
                    )


def main():
    doc = Document(str(SOURCE))
    configure_document(doc)
    add_first_page_logo(doc)
    format_cover(doc)
    format_body_paragraphs(doc)
    format_tables(doc)
    doc.save(OUT_DOCX)
    print(OUT_DOCX)


if __name__ == "__main__":
    main()
