#!/usr/bin/env python3
from __future__ import annotations

import html
import zipfile
from datetime import date
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "contracts" / "generated" / "payment-instruction-abundant-wins-limited.docx"
LOGO = ROOT / "brand" / "assets" / "logo-primary-1024.png"

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
}


def esc(value: str) -> str:
    return html.escape(value, quote=False)


def tag(name: str, attrs: dict[str, str] | None = None, body: str = "") -> str:
    attrs = attrs or {}
    attr_s = "".join(f' {k}="{esc(v)}"' for k, v in attrs.items())
    return f"<{name}{attr_s}>{body}</{name}>"


def r(
    text: str = "",
    *,
    size: int = 22,
    color: str = "0D1117",
    bold: bool = False,
    font: str = "Aptos",
    preserve: bool = False,
    image: bool = False,
) -> str:
    if image:
        return image_run()
    props = [
        '<w:rFonts w:ascii="{0}" w:hAnsi="{0}" w:eastAsia="Noto Sans CJK SC"/>'.format(font),
        f'<w:sz w:val="{size}"/>',
        f'<w:szCs w:val="{size}"/>',
        f'<w:color w:val="{color}"/>',
    ]
    if bold:
        props.append("<w:b/><w:bCs/>")
    space = ' xml:space="preserve"' if preserve or text.startswith(" ") or text.endswith(" ") else ""
    return f"<w:r><w:rPr>{''.join(props)}</w:rPr><w:t{space}>{esc(text)}</w:t></w:r>"


def br() -> str:
    return "<w:r><w:br/></w:r>"


def p(
    runs: list[str] | str = "",
    *,
    align: str | None = None,
    before: int = 0,
    after: int = 120,
    line: int = 276,
    border_bottom: str | None = None,
    keep_next: bool = False,
) -> str:
    if isinstance(runs, str):
        runs = [r(runs)]
    pr = [f'<w:spacing w:before="{before}" w:after="{after}" w:line="{line}" w:lineRule="auto"/>']
    if align:
        pr.append(f'<w:jc w:val="{align}"/>')
    if keep_next:
        pr.append("<w:keepNext/>")
    if border_bottom:
        pr.append(
            '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="8" '
            f'w:color="{border_bottom}"/></w:pBdr>'
        )
    return f"<w:p><w:pPr>{''.join(pr)}</w:pPr>{''.join(runs)}</w:p>"


def tc(text: str | list[str], width: int, *, fill: str | None = None, valign: str = "center") -> str:
    body = text if isinstance(text, list) else [p(text, after=0, line=260)]
    shd = f'<w:shd w:fill="{fill}"/>' if fill else ""
    margins = (
        "<w:tcMar>"
        '<w:top w:w="120" w:type="dxa"/>'
        '<w:start w:w="160" w:type="dxa"/>'
        '<w:bottom w:w="120" w:type="dxa"/>'
        '<w:end w:w="160" w:type="dxa"/>'
        "</w:tcMar>"
    )
    props = f'<w:tcW w:w="{width}" w:type="dxa"/>{shd}<w:vAlign w:val="{valign}"/>{margins}'
    return f"<w:tc><w:tcPr>{props}</w:tcPr>{''.join(body)}</w:tc>"


def tr(cells: list[str]) -> str:
    return f"<w:tr>{''.join(cells)}</w:tr>"


def table(rows: list[str], widths: list[int]) -> str:
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    borders = "".join(
        f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="D9D7D2"/>'
        for side in ["top", "left", "bottom", "right", "insideH", "insideV"]
    )
    props = (
        '<w:tblW w:w="9360" w:type="dxa"/>'
        '<w:tblLayout w:type="fixed"/>'
        f"<w:tblBorders>{borders}</w:tblBorders>"
        '<w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/>'
        '<w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar>'
    )
    return f"<w:tbl><w:tblPr>{props}</w:tblPr><w:tblGrid>{grid}</w:tblGrid>{''.join(rows)}</w:tbl>"


def field_label(cn: str, en: str) -> list[str]:
    return [
        p(
            [
                r(cn, size=20, color="0D1117", bold=True),
                br(),
                r(en, size=17, color="6B7280"),
            ],
            after=0,
            line=250,
        )
    ]


def field_value(value: str, sub: str | None = None, mono: bool = False) -> list[str]:
    font = "IBM Plex Mono" if mono else "Aptos"
    runs = [r(value, size=22, color="0D1117", bold=mono, font=font)]
    if sub:
        runs += [br(), r(sub, size=17, color="6B7280")]
    return [p(runs, after=0, line=260)]


def image_run() -> str:
    cx = 548640
    cy = 426720
    return f"""
<w:r>
  <w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="{cx}" cy="{cy}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:docPr id="1" name="ManDoNothing logo"/>
      <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic>
            <pic:nvPicPr><pic:cNvPr id="1" name="logo-primary-1024.png"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing>
</w:r>
"""


def document_xml() -> str:
    issued = date.today().isoformat()
    ns_attrs = " ".join(f'xmlns:{k}="{v}"' for k, v in NS.items())
    brand = p(
        [
            r(image=True),
            r("  ManDoNothing", size=24, bold=True, preserve=True),
            r(" · Operation Front", size=20, color="6B7280"),
            r("      Payment Instruction", size=18, color="6B7280", preserve=True),
        ],
        after=120,
        border_bottom="D9D7D2",
    )
    title = p(
        [
            r("汇款指示", size=44, bold=True),
            r(" / Payment Instruction", size=36, color="0D1117", bold=True),
        ],
        before=300,
        after=80,
        keep_next=True,
    )
    subtitle = p(
        [
            r("请使用以下银行资料汇款至受款人账户。", size=21, color="6B7280"),
            br(),
            r("Please use the following bank details for remittance to the beneficiary account.", size=20, color="6B7280"),
        ],
        after=260,
        line=276,
    )

    rows = []
    data = [
        ("受款人", "Beneficiary", "Abundant Wins Limited", None, False),
        ("受款银行", "Bank Name", "Bank of Panhsin", "板信商业银行", False),
        ("SWIFT / BIC", "Swift Code", "BBBKTWTP", None, True),
        ("银行代码", "Bank Code", "118", None, True),
        ("分行", "Branch", "Minzu Branch", "民族分行", False),
        ("账户类型", "Account Type", "Foreign Currency Account", "外汇账户", False),
        ("账号", "Account No.", "0491-136-001181-7", "If the bank form does not accept hyphens, enter 04911360011817.", True),
        ("付款币种", "Currency", "As stated in the invoice / quotation", "以发票或报价单所载币种为准", False),
        ("付款备注", "Payment Reference", "Invoice No. / Contract No. / Project Name", "请在汇款备注中填写对应编号或项目名称", False),
    ]
    for i, (cn, en, value, sub, mono) in enumerate(data):
        fill = "F7F4EF" if i % 2 == 0 else None
        rows.append(
            tr(
                [
                    tc(field_label(cn, en), 2800, fill=fill),
                    tc(field_value(value, sub, mono=mono), 6560, fill=fill),
                ]
            )
        )

    note_title = p([r("汇款注意事项 / Notes", size=24, bold=True)], before=280, after=80)
    notes = [
        "请确保受款人名称、银行名称、SWIFT 与账号完全一致。",
        "Please ensure the beneficiary name, bank name, SWIFT/BIC, and account number match exactly.",
        "银行手续费由汇款方承担，除非双方书面另有约定。",
        "Please send the remittance advice to your project contact after transfer.",
    ]
    note_rows = []
    for n in notes:
        note_rows.append(p([r("• ", size=20, color="2F6FED"), r(n, size=19, color="0D1117")], after=55, line=260))

    footer = p(
        [
            r("Issued by ManDoNothing · Operation Front", size=18, color="6B7280"),
            r(f"    Version: {issued}", size=18, color="6B7280", preserve=True),
        ],
        before=300,
        after=0,
        border_bottom=None,
    )

    body = (
        brand
        + title
        + subtitle
        + table(rows, [2800, 6560])
        + note_title
        + "".join(note_rows)
        + footer
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1276" w:bottom="1134" w:left="1276" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
    )
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {ns_attrs}><w:body>{body}</w:body></w:document>'


def write_docx() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    files = {
        "[Content_Types].xml": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>""",
        "_rels/.rels": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>""",
        "word/_rels/document.xml.rels": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo-primary-1024.png"/>
</Relationships>""",
        "word/styles.xml": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
    <w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:eastAsia="Noto Sans CJK SC"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="0D1117"/></w:rPr>
  </w:style>
</w:styles>""",
        "docProps/core.xml": f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>Payment Instruction - Abundant Wins Limited</dc:title>
  <dc:creator>ManDoNothing</dc:creator>
  <cp:lastModifiedBy>Codex</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">{date.today().isoformat()}T00:00:00Z</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">{date.today().isoformat()}T00:00:00Z</dcterms:modified>
</cp:coreProperties>""",
        "docProps/app.xml": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Codex</Application>
  <Company>ManDoNothing</Company>
</Properties>""",
        "word/document.xml": document_xml(),
    }
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in files.items():
            zf.writestr(name, content)
        zf.write(LOGO, "word/media/logo-primary-1024.png")


if __name__ == "__main__":
    write_docx()
    print(OUT)
