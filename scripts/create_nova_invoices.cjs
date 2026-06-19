#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "clients", "nova", "invoices");
const logoPath = path.join(root, "brand", "assets", "logo-primary.svg");
const nodeModules =
  process.env.WORKSPACE_NODE_MODULES ||
  "/Users/proerror/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules";
const requireFromRuntime = createRequire(path.join(nodeModules, "package.json"));
const { chromium } = requireFromRuntime("playwright");

const provider = {
  name: "Abundant Wins Limited (Samoa)",
  beneficiaryName: "Abundant Wins Limited",
  brand: "ManDoNothing / Operation Forge",
  address: "Vistra Corporate Services Centre, Ground Floor NPF Building, Beach Road, Apia, Samoa",
  email: "sonic.shih@mandonothing.com",
};

const client = {
  name: "Nova Technology International Limited / 暖哇科技國際有限公司",
  contact: "Attn: Ma Weigang <maweigang@nuanwa.net>",
};

const contract = {
  name: "Operation Forge Services Agreement and Attachment A / Statement of Work",
  effectiveDate: "May 25, 2026",
  project: "Operation Forge Stage One: 90-Day LLM-Assisted Engineering Workflow Pilot",
  totalCommitment: "USD 45,000 net to Provider",
};

const payment = {
  beneficiary: "Abundant Wins Limited",
  bank: "Bank of Panhsin",
  swift: "BBBKTWTP",
  bankCode: "118",
  branch: "Minzu Branch",
  accountType: "Foreign Currency Deposit / Account",
  accountNo: "0491-136-001181-7",
  accountNoPlain: "04911360011817",
};

const browserCandidates = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Users/proerror/Library/Caches/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-mac-arm64/chrome-headless-shell",
].filter(Boolean);

const invoices = [
  {
    number: "INV-NOVA-2026-002",
    title: "Second Payment Invoice",
    installment: "Second payment",
    amount: 20000,
    issueDate: "June 17, 2026",
    dueDate: "June 24, 2026",
    scheduleRef: "Due on or before Day 30 after the Effective Date",
    fileStem: "invoice-nova-stage-one-002",
  },
  {
    number: "INV-NOVA-2026-003",
    title: "Third Payment Invoice",
    installment: "Third payment",
    amount: 15000,
    issueDate: "June 17, 2026",
    dueDate: "July 24, 2026",
    scheduleRef: "Due on or before Day 60 after the Effective Date",
    fileStem: "invoice-nova-stage-one-003",
  },
];

function money(amount) {
  return `USD ${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function htmlFor(inv) {
  const logoUrl = pathToFileURL(logoPath).href;
  const total = money(inv.amount);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(inv.number)} - ${esc(inv.title)}</title>
<style>
@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
body {
  margin: 0;
  background: #f7f4ef;
  color: #0d1117;
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "Noto Sans SC", Arial, sans-serif;
  font-size: 11.6px;
  line-height: 1.55;
}
.page {
  min-height: 269mm;
  display: flex;
  flex-direction: column;
}
header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid #d9d7d2;
}
.brand {
  display: flex;
  align-items: center;
  gap: 14px;
}
.brand img {
  width: 66px;
  height: auto;
}
.brand-name {
  font-size: 15px;
  font-weight: 750;
}
.brand-sub {
  margin-top: 3px;
  color: #59616d;
  font-size: 11px;
}
.invoice-word {
  text-align: right;
}
.invoice-word h1 {
  margin: 0;
  font-size: 32px;
  line-height: 1;
  letter-spacing: 0;
}
.invoice-word div {
  margin-top: 7px;
  color: #59616d;
  font-weight: 650;
}
.meta {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 12px;
  margin: 22px 0;
}
.box {
  min-height: 70px;
  padding: 12px 13px;
  border: 1px solid #d9d7d2;
  background: #fffdf9;
}
.label {
  display: block;
  margin-bottom: 5px;
  color: #68717d;
  font-size: 9px;
  font-weight: 750;
  letter-spacing: .12em;
  text-transform: uppercase;
}
.value {
  font-size: 13px;
  font-weight: 700;
}
.muted {
  color: #59616d;
}
.parties {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-bottom: 22px;
}
h2 {
  margin: 0 0 8px;
  font-size: 12px;
  letter-spacing: .11em;
  text-transform: uppercase;
  color: #46505d;
}
p {
  margin: 0 0 4px;
}
table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  background: #fffdf9;
  border: 1px solid #d9d7d2;
}
th {
  padding: 10px 12px;
  border-bottom: 1px solid #d9d7d2;
  color: #46505d;
  font-size: 9px;
  letter-spacing: .12em;
  text-align: left;
  text-transform: uppercase;
}
td {
  padding: 13px 12px;
  border-bottom: 1px solid #ebe7df;
  vertical-align: top;
}
th:last-child,
td:last-child {
  text-align: right;
}
.description {
  width: 59%;
}
.amount {
  font-weight: 750;
  white-space: nowrap;
}
.total-row td {
  border-bottom: 0;
  background: #f1ece4;
  font-size: 13px;
  font-weight: 800;
}
.notes-grid {
  display: grid;
  grid-template-columns: 1.05fr .95fr;
  gap: 18px;
  margin-top: 22px;
}
.note {
  padding: 13px 14px;
  background: #fffdf9;
  border: 1px solid #d9d7d2;
}
.bank-grid {
  display: grid;
  grid-template-columns: 29mm 1fr;
  gap: 5px 10px;
}
.bank-grid span:nth-child(odd) {
  color: #68717d;
}
.payment-ref {
  margin-top: 9px;
  padding-top: 9px;
  border-top: 1px solid #ebe7df;
}
.terms {
  margin-top: auto;
  padding-top: 16px;
  color: #59616d;
  border-top: 1px solid #d9d7d2;
  font-size: 10px;
}
.terms strong {
  color: #0d1117;
}
</style>
</head>
<body>
<main class="page">
  <header>
    <div class="brand">
      <img src="${logoUrl}" alt="ManDoNothing logo">
      <div>
        <div class="brand-name">${esc(provider.brand)}</div>
        <div class="brand-sub">${esc(provider.beneficiaryName)}</div>
      </div>
    </div>
    <div class="invoice-word">
      <h1>Invoice</h1>
      <div>${esc(inv.title)}</div>
    </div>
  </header>

  <section class="meta">
    <div class="box">
      <span class="label">Invoice No.</span>
      <div class="value">${esc(inv.number)}</div>
    </div>
    <div class="box">
      <span class="label">Issue Date</span>
      <div class="value">${esc(inv.issueDate)}</div>
    </div>
    <div class="box">
      <span class="label">Due Date</span>
      <div class="value">${esc(inv.dueDate)}</div>
    </div>
  </section>

  <section class="parties">
    <div>
      <h2>From</h2>
      <p><strong>${esc(provider.name)}</strong></p>
      <p>${esc(provider.brand)}</p>
      <p class="muted">${esc(provider.address)}</p>
      <p class="muted">${esc(provider.email)}</p>
    </div>
    <div>
      <h2>Bill To</h2>
      <p><strong>${esc(client.name)}</strong></p>
      <p class="muted">${esc(client.contact)}</p>
    </div>
  </section>

  <table>
    <thead>
      <tr>
        <th class="description">Description</th>
        <th>Installment</th>
        <th>Amount</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>
          <strong>${esc(contract.project)}</strong><br>
          <span class="muted">${esc(contract.name)}</span><br>
          <span class="muted">Effective Date: ${esc(contract.effectiveDate)}. ${esc(inv.scheduleRef)}.</span>
        </td>
        <td>${esc(inv.installment)}</td>
        <td class="amount">${total}</td>
      </tr>
      <tr class="total-row">
        <td colspan="2">Amount Due</td>
        <td>${total}</td>
      </tr>
    </tbody>
  </table>

  <section class="notes-grid">
    <div class="note">
      <h2>Payment Terms</h2>
      <p>All amounts are net amounts to be received by Provider. Client will gross up any tax, bank charge, remittance fee, payment processing fee, currency conversion fee, withholding, or other deduction so that Provider receives the invoice amount in full.</p>
      <p>Please send remittance confirmation once payment has been completed.</p>
      <p class="payment-ref"><strong>Payment reference:</strong> ${esc(inv.number)} / Operation Forge Stage One</p>
    </div>
    <div class="note">
      <h2>Bank Details</h2>
      <div class="bank-grid">
        <span>Beneficiary</span><strong>${esc(payment.beneficiary)}</strong>
        <span>Bank</span><strong>${esc(payment.bank)}</strong>
        <span>SWIFT / BIC</span><strong>${esc(payment.swift)}</strong>
        <span>Bank Code</span><strong>${esc(payment.bankCode)}</strong>
        <span>Branch</span><strong>${esc(payment.branch)}</strong>
        <span>Account Type</span><strong>${esc(payment.accountType)}</strong>
        <span>Account No.</span><strong>${esc(payment.accountNo)}</strong>
      </div>
      <p class="muted payment-ref">Use ${esc(payment.swift)}XXX if 11 characters are required. If the bank form does not accept hyphens, enter ${esc(payment.accountNoPlain)}.</p>
    </div>
  </section>

  <section class="terms">
    <p><strong>Reference:</strong> ${esc(contract.totalCommitment)} under the Operation Forge Services Agreement and Attachment A / SOW. This invoice covers only the installment identified above and does not amend the Agreement or SOW.</p>
  </section>
</main>
</body>
</html>`;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const executablePath = browserCandidates.find((candidate) => fs.existsSync(candidate));
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1240, height: 1754 }, deviceScaleFactor: 1 });

  for (const inv of invoices) {
    const html = htmlFor(inv);
    const htmlPath = path.join(outDir, `${inv.fileStem}.html`);
    const pdfPath = path.join(outDir, `${inv.fileStem}.pdf`);
    const pngPath = path.join(outDir, "rendered", `${inv.fileStem}.png`);
    fs.mkdirSync(path.dirname(pngPath), { recursive: true });
    fs.writeFileSync(htmlPath, html);
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "networkidle" });
    await page.pdf({
      path: pdfPath,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
    });
    await page.screenshot({ path: pngPath, fullPage: true });
    console.log(`${inv.number}: ${pdfPath}`);
  }

  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
