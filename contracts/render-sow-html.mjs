import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const isZh = process.argv.includes("--zh");
const sourceFile = isZh
  ? "SOW-001A-phase1-training-sdd-tdd-pilot-zh.md"
  : "SOW-001A-phase1-training-sdd-tdd-pilot.md";
const outputStem = isZh
  ? "SOW-001A-phase1-training-sdd-tdd-pilot-zh"
  : "SOW-001A-phase1-training-sdd-tdd-pilot";
const copy = isZh
  ? {
      lang: "zh-CN",
      title: "SOW #001A - 第一阶段导入与 SDD/TDD AI 工程 Pilot",
      brandLine: "ManDoNothing presents Operation Forge",
      slogan: "Humans Think. Agents Execute.",
      eyebrow: "工作说明书 #001A",
      headline: "第一阶段导入与 SDD/TDD AI 工程 Pilot",
      subtitle: "三个月导入期：培训、真实 Pilot 与 SDD/TDD 工作流落地。",
      consultant: "顾问方",
      client: "客户方",
      fee: "项目费用",
      term: "期限",
      feeValue: "USD 15,000 / 月 · USD 45,000 总额",
      termValue: "90 天 · [START DATE] 至 [START DATE + 89 DAYS]",
      footer:
        "保密客户文件 · Operation Forge · SOW #001A",
    }
  : {
      lang: "en",
      title: "SOW #001A - Phase 1 Training + SDD/TDD AI Engineering Pilot",
      brandLine: "ManDoNothing presents Operation Forge",
      slogan: "Humans Think. Agents Execute.",
      eyebrow: "Statement of Work #001A",
      headline: "Phase 1 Training + SDD/TDD AI Engineering Pilot",
      subtitle:
        "Phase 1 deployment: training, a real pilot, and SDD/TDD workflow adoption.",
      consultant: "Consultant",
      client: "Client",
      fee: "Program Fee",
      term: "Term",
      feeValue: "USD 15,000 / month · USD 45,000 total",
      termValue: "90 days · [START DATE] to [START DATE + 89 DAYS]",
      footer:
        "Confidential client document · Operation Forge · SOW #001A",
    };
const sourcePath = path.join(root, "contracts", sourceFile);
const outputDir = path.join(root, "contracts", "pdf");
const htmlPath = path.join(outputDir, `${outputStem}.html`);
const bodyPath = path.join(outputDir, `${outputStem}.body.html`);

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function inline(value) {
  let out = escapeHtml(value);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return out;
}

function table(lines) {
  const rows = lines
    .filter((line) => !/^\|\s*-+\s*(\|\s*-+\s*)+\|?$/.test(line.trim()))
    .map((line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => inline(cell.trim())));
  const [head, ...body] = rows;
  return [
    "<table>",
    "<thead><tr>",
    ...head.map((cell) => `<th>${cell}</th>`),
    "</tr></thead>",
    "<tbody>",
    ...body.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`),
    "</tbody>",
    "</table>",
  ].join("");
}

function renderMarkdown(markdown) {
  const lines = markdown.split(/\r?\n/);
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed === "---") {
      html.push("<hr>");
      i += 1;
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (trimmed.startsWith("|") && lines[i + 1]?.trim().startsWith("|")) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i]);
        i += 1;
      }
      html.push(table(tableLines));
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i += 1;
      }
      html.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      html.push(`<ol>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    const paragraph = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      lines[i].trim() !== "---" &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("|")
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    html.push(`<p>${inline(paragraph.join(" ").replaceAll("  ", " "))}</p>`);
  }

  return html.join("\n");
}

const markdown = fs.readFileSync(sourcePath, "utf8");
const body = renderMarkdown(markdown);
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(bodyPath, body);

const logo = "../../brand/assets/logo-primary.svg";
const html = `<!doctype html>
<html lang="${copy.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${copy.title}</title>
<style>
@page {
  size: A4;
  margin: 16mm 14mm 18mm;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: #f7f4ef;
  color: #0d1117;
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", Arial, sans-serif;
  font-size: 11.6px;
  line-height: 1.68;
}
.cover {
  min-height: 257mm;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 13mm 0 4mm;
  break-after: page;
}
.brand {
  display: flex;
  align-items: center;
  gap: 18px;
}
.brand img {
  width: 76px;
  height: auto;
}
.brand-text {
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #4b5563;
}
.brand div div:last-child {
  margin-top: 3px;
  font-size: 13.5px;
  color: #0d1117;
}
.cover-main {
  max-width: 150mm;
}
.eyebrow {
  margin-bottom: 14px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: #6b7280;
}
.cover h1 {
  margin: 0;
  font-size: 34px;
  line-height: 1.05;
  letter-spacing: 0;
  color: #0d1117;
}
.cover-subtitle {
  margin-top: 18px;
  max-width: 122mm;
  font-size: 15px;
  line-height: 1.45;
  color: #161a20;
}
.cover-meta {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 26px;
  max-width: 150mm;
  padding-top: 18px;
  border-top: 1px solid #d9d7d2;
}
.cover-meta div {
  min-height: 24px;
}
.label {
  display: block;
  margin-bottom: 3px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: #6b7280;
  text-transform: uppercase;
}
.document {
  background: #ffffff;
  padding: 0;
}
.doc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 22px;
  padding-bottom: 10px;
  border-bottom: 1px solid #d9d7d2;
  color: #6b7280;
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.doc-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.doc-header img {
  width: 42px;
  height: auto;
}
.doc-brand-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.doc-brand-title {
  color: #0d1117;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.13em;
}
.doc-brand-subtitle {
  color: #6b7280;
  font-size: 9px;
  letter-spacing: 0.08em;
}
.doc-id {
  flex: 0 0 auto;
  color: #6b7280;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.18em;
}
h1, h2, h3, h4 {
  color: #0d1117;
  line-height: 1.22;
  page-break-after: avoid;
}
.document h1 {
  margin: 0 0 18px;
  font-size: 20px;
  border-bottom: 2px solid #0d1117;
  padding-bottom: 10px;
}
h2 {
  margin: 26px 0 12px;
  padding-bottom: 7px;
  border-bottom: 1px solid #d9d7d2;
  font-size: 15.5px;
}
h3 {
  margin: 18px 0 9px;
  font-size: 12.8px;
}
p { margin: 8px 0; }
ul, ol {
  margin: 8px 0 13px 20px;
  padding: 0;
}
li { margin: 4px 0; }
code {
  font-family: "IBM Plex Mono", "JetBrains Mono", SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  background: #f7f4ef;
  padding: 1px 4px;
  border-radius: 4px;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 12px 0 18px;
  font-size: 9.45px;
  line-height: 1.45;
  page-break-inside: auto;
}
thead { display: table-header-group; }
tr {
  page-break-inside: avoid;
  page-break-after: auto;
}
th, td {
  border: 1px solid #d9d7d2;
  padding: 6px 7px;
  vertical-align: top;
}
th {
  background: #f7f4ef;
  color: #0d1117;
  font-weight: 700;
}
hr {
  border: 0;
  border-top: 1px solid #d9d7d2;
  margin: 20px 0;
}
strong { font-weight: 700; }
.footer-note {
  margin-top: 24px;
  padding-top: 9px;
  border-top: 1px solid #d9d7d2;
  color: #6b7280;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  text-align: center;
}
@media screen {
  body { padding: 28px; }
  .cover, .document {
    max-width: 210mm;
    margin: 0 auto 28px;
    padding-left: 18mm;
    padding-right: 18mm;
    box-shadow: 0 18px 48px rgba(13, 17, 23, 0.12);
  }
  .document {
    padding-top: 17mm;
    padding-bottom: 18mm;
  }
}
@media print {
  body { background: #ffffff; }
  .cover, .document { box-shadow: none; }
  .document {
    padding-top: 0;
    padding-bottom: 0;
  }
}
</style>
</head>
<body>
<section class="cover">
  <div class="brand">
    <img src="${logo}" alt="ManDoNothing logo">
    <div>
      <div class="brand-text">${copy.brandLine}</div>
      <div>${copy.slogan}</div>
    </div>
  </div>
  <div class="cover-main">
    <div class="eyebrow">${copy.eyebrow}</div>
    <h1>${copy.headline}</h1>
    <div class="cover-subtitle">${copy.subtitle}</div>
  </div>
  <div class="cover-meta">
    <div><span class="label">${copy.consultant}</span>[CONSULTANT LEGAL NAME]</div>
    <div><span class="label">${copy.client}</span>[CLIENT LEGAL NAME]</div>
    <div><span class="label">${copy.fee}</span>${copy.feeValue}</div>
    <div><span class="label">${copy.term}</span>${copy.termValue}</div>
  </div>
</section>
<main class="document">
  <div class="doc-header">
    <div class="doc-brand">
      <img src="${logo}" alt="">
      <div class="doc-brand-text">
        <span class="doc-brand-title">ManDoNothing / Operation Forge</span>
        <span class="doc-brand-subtitle">Humans Think. Agents Execute.</span>
      </div>
    </div>
    <span class="doc-id">SOW #001A</span>
  </div>
  ${body}
  <div class="footer-note">${copy.footer}</div>
</main>
</body>
</html>
`;

fs.writeFileSync(htmlPath, html);
console.log(htmlPath);
