from __future__ import annotations

from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path
import re

from docx import Document
from docx.document import Document as DocxDocument
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table, _Cell
from docx.text.paragraph import Paragraph
from docx.shared import Cm, Pt, RGBColor

import generate_bilingual_contract_v2 as base


OUT_DIR = Path(__file__).resolve().parent
LAWYER_ORIGINAL = Path("/Users/proerror/Downloads/agent-coding-pilot-services-agreement-bilingual.docx")
REVISED_CLEAN = OUT_DIR / "operation-forge-nuanwa-services-agreement-stacked-v4.docx"
OUT_DOCX = OUT_DIR / "operation-forge-nuanwa-services-agreement-redline-against-lawyer-draft-v5.docx"

AUTHOR = "ManDoNothing / Operation Forge"
REV_DATE = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def iter_block_items(parent):
    if isinstance(parent, DocxDocument):
        parent_elm = parent.element.body
    elif isinstance(parent, _Cell):
        parent_elm = parent._tc
    else:
        raise TypeError(type(parent))

    for child in parent_elm.iterchildren():
        if isinstance(child, CT_P):
            yield Paragraph(child, parent)
        elif isinstance(child, CT_Tbl):
            yield Table(child, parent)


def table_rows_as_text(table: Table) -> list[str]:
    rows = []
    for row in table.rows:
        cells = []
        for cell in row.cells:
            parts = []
            for block in iter_block_items(cell):
                if isinstance(block, Paragraph):
                    text = clean_text(block.text)
                    if text:
                        parts.append(text)
                else:
                    parts.extend(table_rows_as_text(block))
            cells.append(" / ".join(parts).strip())
        line = " | ".join(c for c in cells if c)
        if line:
            rows.append(line)
    return rows


def clean_text(text: str) -> str:
    text = text.replace("\u2028", "\n").replace("\x0c", "\n")
    text = re.sub(r"[ \t]+", " ", text)
    return text.strip()


def extract_blocks(path: Path) -> list[str]:
    doc = Document(path)
    blocks: list[str] = []
    for block in iter_block_items(doc):
        if isinstance(block, Paragraph):
            text = clean_text(block.text)
            if text:
                blocks.append(base.simplify_text(text))
        else:
            blocks.extend(base.simplify_text(row) for row in table_rows_as_text(block))
    return blocks


def configure(doc: Document):
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.7)
    section.bottom_margin = Cm(1.6)
    section.left_margin = Cm(1.7)
    section.right_margin = Cm(1.7)
    normal = doc.styles["Normal"]
    normal.font.name = base.EN_FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), base.ZH_FONT)
    normal.font.size = Pt(9.5)

    settings = doc.settings._element
    if settings.find(qn("w:trackRevisions")) is None:
        settings.append(OxmlElement("w:trackRevisions"))
    if settings.find(qn("w:revisionView")) is None:
        view = OxmlElement("w:revisionView")
        view.set(qn("w:markup"), "1")
        view.set(qn("w:comments"), "1")
        view.set(qn("w:insDel"), "1")
        view.set(qn("w:formatting"), "1")
        view.set(qn("w:inkAnnotations"), "1")
        settings.append(view)


def set_run_font(run, size=9.4, bold=False, color="111827", latin=base.EN_FONT):
    run.font.name = latin
    run._element.rPr.rFonts.set(qn("w:eastAsia"), base.ZH_FONT)
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)


def add_plain(paragraph, text, size=9.4, bold=False, color="111827", latin=base.EN_FONT):
    run = paragraph.add_run(base.simplify_text(text))
    set_run_font(run, size=size, bold=bold, color=color, latin=latin)
    return run


def revision_wrapper(kind: str, rev_id: int):
    element = OxmlElement(f"w:{kind}")
    element.set(qn("w:id"), str(rev_id))
    element.set(qn("w:author"), AUTHOR)
    element.set(qn("w:date"), REV_DATE)
    return element


def revision_run(text: str, kind: str):
    run = OxmlElement("w:r")
    rpr = OxmlElement("w:rPr")
    if kind == "del":
        color = OxmlElement("w:color")
        color.set(qn("w:val"), "C2410C")
        strike = OxmlElement("w:strike")
        rpr.append(color)
        rpr.append(strike)
        node = OxmlElement("w:delText")
    else:
        color = OxmlElement("w:color")
        color.set(qn("w:val"), "1D4ED8")
        underline = OxmlElement("w:u")
        underline.set(qn("w:val"), "single")
        rpr.append(color)
        rpr.append(underline)
        node = OxmlElement("w:t")
    font = OxmlElement("w:rFonts")
    font.set(qn("w:ascii"), base.EN_FONT)
    font.set(qn("w:hAnsi"), base.EN_FONT)
    font.set(qn("w:eastAsia"), base.ZH_FONT)
    rpr.append(font)
    size = OxmlElement("w:sz")
    size.set(qn("w:val"), "19")
    rpr.append(size)
    node.set(qn("xml:space"), "preserve")
    node.text = text
    run.append(rpr)
    run.append(node)
    return run


def add_revision(paragraph, text: str, kind: str, rev_id: int):
    wrapper = revision_wrapper(kind, rev_id)
    wrapper.append(revision_run(base.simplify_text(text), kind))
    paragraph._p.append(wrapper)


def add_deleted_paragraph(doc, text: str, rev_id: int):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    add_revision(p, text, "del", rev_id)


def add_inserted_paragraph(doc, text: str, rev_id: int):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    add_revision(p, text, "ins", rev_id)


def tokenise(text: str) -> list[str]:
    return re.findall(r"\S+\s*", text)


def add_word_level_replace(doc, old: str, new: str, rev_start: int) -> int:
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    old_tokens = tokenise(old)
    new_tokens = tokenise(new)
    matcher = SequenceMatcher(None, old_tokens, new_tokens, autojunk=False)
    rev_id = rev_start
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            add_plain(p, "".join(new_tokens[j1:j2]))
        elif tag == "delete":
            add_revision(p, "".join(old_tokens[i1:i2]), "del", rev_id)
            rev_id += 1
        elif tag == "insert":
            add_revision(p, "".join(new_tokens[j1:j2]), "ins", rev_id)
            rev_id += 1
        else:
            add_revision(p, "".join(old_tokens[i1:i2]), "del", rev_id)
            rev_id += 1
            add_revision(p, "".join(new_tokens[j1:j2]), "ins", rev_id)
            rev_id += 1
    return rev_id


def similarity(a: str, b: str) -> float:
    return SequenceMatcher(None, a, b, autojunk=False).ratio()


def add_comparison_heading(doc, text: str):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    add_plain(p, text, size=11, bold=True, color="111827", latin=base.SANS_FONT)


def add_redline_for_blocks(doc, old_blocks: list[str], new_blocks: list[str], rev_start: int) -> int:
    matcher = SequenceMatcher(None, old_blocks, new_blocks, autojunk=False)
    rev_id = rev_start
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for text in new_blocks[j1:j2]:
                p = doc.add_paragraph()
                p.paragraph_format.space_after = Pt(3)
                add_plain(p, text)
        elif tag == "delete":
            for text in old_blocks[i1:i2]:
                add_deleted_paragraph(doc, text, rev_id)
                rev_id += 1
        elif tag == "insert":
            for text in new_blocks[j1:j2]:
                add_inserted_paragraph(doc, text, rev_id)
                rev_id += 1
        else:
            old_repl = old_blocks[i1:i2]
            new_repl = new_blocks[j1:j2]
            pair_count = min(len(old_repl), len(new_repl))
            used_old = used_new = 0
            for idx in range(pair_count):
                old = old_repl[idx]
                new = new_repl[idx]
                if similarity(old, new) >= 0.42 and max(len(old), len(new)) < 1800:
                    rev_id = add_word_level_replace(doc, old, new, rev_id)
                    used_old += 1
                    used_new += 1
                else:
                    add_deleted_paragraph(doc, old, rev_id)
                    rev_id += 1
                    add_inserted_paragraph(doc, new, rev_id)
                    rev_id += 1
                    used_old += 1
                    used_new += 1
            for text in old_repl[used_old:]:
                add_deleted_paragraph(doc, text, rev_id)
                rev_id += 1
            for text in new_repl[used_new:]:
                add_inserted_paragraph(doc, text, rev_id)
                rev_id += 1
    return rev_id


def take(blocks: list[str], *ranges: tuple[int, int]) -> list[str]:
    out: list[str] = []
    for start, end in ranges:
        out.extend(blocks[start:end])
    return out


def build_redline():
    original = extract_blocks(LAWYER_ORIGINAL)
    revised = extract_blocks(REVISED_CLEAN)

    doc = Document()
    configure(doc)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_plain(p, "Operation Forge Services Agreement", size=18, bold=True, latin=base.SANS_FONT)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_plain(p, "Tracked Redline Against Lawyer Draft", size=14, bold=True, latin=base.SANS_FONT)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_plain(p, "修订模式对照稿：以律师原稿为基础，对照当前 V4 clean 版", size=10, color="4B5563", latin=base.SANS_FONT)
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(12)
    add_plain(
        p,
        "Note: this file uses native DOCX insertion/deletion revision markup generated from the lawyer original draft and the current clean V4 draft. Sections are aligned by topic first, then redlined, so counsel can review the substantive changes more easily than a raw whole-document compare.",
        size=8.8,
        color="4B5563",
        latin=base.SANS_FONT,
    )

    sections = [
        ("Cover, Preamble, and Agreement Documents / 封面、前言及契约文件", take(original, (0, 5)), take(revised, (0, 18))),
        ("Definitions / 定义", take(original, (5, 19)), take(revised, (18, 29))),
        ("Services Scope and Client Responsibilities / 服务范围及客户责任", take(original, (19, 29), (73, 83)), take(revised, (29, 47))),
        ("Fees, Payment, and 90-Day Commitment / 费用、付款及 90 日承诺", take(original, (29, 61)), take(revised, (47, 58), (210, 226))),
        ("Services Completion and No Outcome Warranty / 服务完成及无成果保证", take(original, (83, 93), (214, 218)), take(revised, (58, 67))),
        ("LLM and Third-Party Services / LLM 及第三方服务", take(original, (17, 19)), take(revised, (67, 76))),
        ("Confidentiality, Data, and Security / 保密、数据及安全", take(original, (105, 113)), take(revised, (76, 85))),
        ("Intellectual Property / 知识产权", take(original, (93, 105)), take(revised, (85, 96))),
        ("Warranties and Disclaimers / 声明及免责", take(original, (113, 121)), take(revised, (96, 101))),
        ("Liability and Indemnity / 责任限制及补偿", take(original, (121, 137)), take(revised, (101, 113), (226, 231))),
        ("Termination and Follow-On Cooperation / 终止及后续合作", take(original, (61, 73), (137, 143)), take(revised, (113, 125))),
        ("Governing Law, Notices, and General / 准据法、通知及一般条款", take(original, (143, 165)), take(revised, (125, 140))),
        ("Signatures / 签署", take(original, (165, 170)), take(revised, (140, 147))),
        ("Exhibit A SOW / 附件 A 工作说明书", take(original, (170, 214)), take(revised, (147, 210))),
    ]

    rev_id = 1
    for name, old_blocks, new_blocks in sections:
        add_comparison_heading(doc, name)
        rev_id = add_redline_for_blocks(doc, old_blocks, new_blocks, rev_id)

    doc.save(OUT_DOCX)
    print(OUT_DOCX)
    print(f"Original blocks: {len(original)}")
    print(f"Revised blocks: {len(revised)}")
    print(f"Revision ids: {rev_id - 1}")


if __name__ == "__main__":
    build_redline()
