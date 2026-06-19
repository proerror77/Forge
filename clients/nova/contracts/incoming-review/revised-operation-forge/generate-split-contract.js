const fs = require("fs");
const path = require("path");

const outDir = __dirname;
const logo = "file:///Users/proerror/Documents/Forge/brand/assets/logo-primary-1024.png";

const styles = `
  :root { --ink:#0D1117; --paper:#F7F4EF; --white:#FFFFFF; --line:#D9D7D2; --muted:#6B7280; --blue:#2F6FED; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--paper); color:var(--ink); font-family:Inter, Arial, "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Noto Sans TC", "PingFang TC", sans-serif; font-size:10.2pt; line-height:1.42; }
  main { max-width:960px; margin:0 auto; padding:28px 0 64px; }
  section.page { background:var(--white); border:1px solid var(--line); margin:0 auto 22px; padding:44px 58px 50px; box-shadow:0 10px 26px rgba(13,17,23,.06); }
  .cover { min-height:860px; display:flex; flex-direction:column; justify-content:space-between; background:var(--paper); }
  .brand { display:flex; justify-content:space-between; align-items:flex-start; gap:24px; border-bottom:1.5px solid var(--ink); padding-bottom:18px; margin-bottom:44px; }
  .lockup { display:flex; align-items:center; gap:14px; }
  .logo { width:48px; height:48px; object-fit:contain; }
  .brand-name { font-weight:700; letter-spacing:.13em; text-transform:uppercase; font-size:9.5pt; }
  .brand-service { color:var(--muted); margin-top:3px; font-size:9.8pt; }
  .doc-label { color:var(--muted); text-align:right; letter-spacing:.1em; text-transform:uppercase; font-size:8.8pt; }
  .cover-title { margin-top:96px; max-width:760px; }
  .cover-title h1 { font-size:30pt; line-height:1.1; margin:0 0 14px; letter-spacing:0; }
  .subtitle { font-size:13pt; color:var(--muted); margin-top:0; }
  .note { background:#FBFAF7; border-left:3px solid var(--blue); padding:9px 12px; color:#34383d; margin:12px 0; }
  .cover-meta { display:grid; grid-template-columns:1fr 1fr; gap:10px 28px; margin-top:42px; max-width:700px; color:var(--muted); font-size:9.8pt; }
  .cover-meta strong { display:block; color:var(--ink); font-size:8.8pt; text-transform:uppercase; letter-spacing:.08em; margin-bottom:3px; }
  .small { color:var(--muted); font-size:8.8pt; }
  h2 { font-size:11.6pt; line-height:1.28; margin:14px 0 5px; padding-top:0; border-top:0; break-after:avoid; }
  h3 { font-size:10.4pt; margin:11px 0 4px; break-after:avoid; }
  p { margin:4px 0; orphans:3; widows:3; }
  ol, ul { margin:4px 0 8px 19px; padding:0; }
  li { margin:2px 0; orphans:2; widows:2; }
  table { width:100%; border-collapse:collapse; margin:7px 0 11px; font-size:9.1pt; break-inside:auto; }
  th, td { border:1px solid var(--line); padding:6px 8px; vertical-align:top; }
  th { background:#FBFAF7; text-align:left; font-weight:700; }
  .narrow th { width:28%; }
  .signature td { height:38px; }
  @media print {
    @page { size: Letter; margin:0.72in 0.78in 0.72in; }
    body { background:white; }
    main { max-width:none; padding:0; }
    section.page { margin:0; border:0; box-shadow:none; padding:0; }
    section.cover { min-height:calc(100vh - 1.3in); break-after:page; }
    section.appendix { break-before:page; }
    tr { break-inside:avoid; break-after:auto; }
    .signature { break-inside:avoid; }
  }
`;

function p(text) {
  return `<p>${text}</p>`;
}

function list(items) {
  return `<ol>${items.map((item) => `<li>${item}</li>`).join("")}</ol>`;
}

function table(rows, cls = "narrow") {
  return `<table class="${cls}">${rows.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join("")}</table>`;
}

function wideTable(rows) {
  const [head, ...body] = rows;
  return `<table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${body.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
}

const en = {
  lang: "en",
  title: "Operation Forge Service Agreement",
  coverTitle: "Operation Forge Service Agreement",
  subtitle: "English Version",
  docLabel: "",
  meta: [
    ["Service", "Operation Forge"],
    ["Project", "90-Day Implementation Plan"],
    ["Client", "[Client Legal Name]"],
    ["Provider", "[Provider Legal Name]"]
  ],
  intro: `This Operation Forge Service Agreement ("Agreement") is entered into as of [Effective Date] by and between [Provider Legal Name], the offshore entity designated by Provider ("Provider"), and [Client Legal Name], the entity designated by Client ("Client"). Client may sign through its Hong Kong or Singapore entity. Provider and Client are each a "Party" and together the "Parties."`,
  sections: [
    ["1. Agreement Structure", [
      `This Agreement sets the general legal terms for Provider's Operation Forge services. Exhibit A is the initial 90-day implementation statement of work ("SOW"). Future work may be performed under additional SOWs signed by both Parties. If there is a conflict, the applicable signed SOW controls for that SOW, and this Agreement controls all general legal terms. Client purchase order terms, procurement portal terms, emails, meeting notes, proposals, or slide decks do not modify this Agreement unless signed by both Parties as an amendment, SOW, or change order.`
    ]],
    ["2. Services and Scope Control", [
      `Provider will provide only the professional services and deliverables expressly stated in the applicable SOW. The initial services are limited to LLM-assisted development workflow adoption, AI-native software delivery enablement, training, pilot workflow design, governance recommendations, and implementation support described in Exhibit A.`,
      `Any work not expressly listed in the applicable SOW is excluded, including production operations, full-time engineering labor, outsourced development, large-scale refactoring, managed services, security audits, legal or compliance advice, ongoing monitoring, maintenance, additional repositories, additional teams, new integrations, source code delivery, escrow, or handover packages. Any change to scope, deliverables, acceptance criteria, systems, permissions, support, schedule, assumptions, fees, or Client responsibilities requires a written change order or new SOW approved by both Parties.`
    ]],
    ["3. Client Responsibilities", [
      `Client will provide timely access to personnel, repositories, systems, documents, technical context, approvals, sandbox or staging environments, third-party accounts, LLM-assisted development tool seats, model/API keys, token or credit budgets, and infrastructure required for the Services. Client remains responsible for its business decisions, personnel management, production systems, security posture, policies, legal and compliance review, open-source review, deployment decisions, and human review of all LLM outputs or recommendations.`
    ]],
    ["4. Deliverables and Acceptance", [
      `Deliverables will be evaluated only against the acceptance criteria stated in the applicable SOW. Client will review each Deliverable within ten (10) business days after delivery and must identify any material non-conformity in reasonable detail during that period. A Deliverable is deemed accepted upon Client's written approval, production use, request for follow-on work based on the Deliverable, or expiration of the review period without valid rejection.`,
      `General dissatisfaction, preference changes, internal resistance, low adoption, imperfect AI output, or failure to achieve expected business results does not constitute non-conformity and is not a basis for rejection, refund, fee reduction, non-payment, or setoff.`
    ]],
    ["5. Fees, Taxes, and Third-Party Costs", [
      `Client will pay the fees stated in the applicable SOW. For the initial SOW, Provider must receive USD 45,000 net as the fixed implementation fee. Fees are not contingent on satisfaction, adoption, revenue increase, cost reduction, engineering velocity, code quality, or AI output quality.`,
      `Fees exclude taxes, duties, VAT, GST, withholding tax, bank charges, wire transfer fees, foreign exchange fees, payment processing fees, third-party service fees, cloud costs, model/API costs, token or credit usage, and similar amounts. Client will gross up or reimburse such amounts so Provider receives the net fees stated in the applicable SOW.`
    ]],
    ["6. LLM and Third-Party Tool Terms", [
      `Client acknowledges that LLM-assisted development tools, AI models, and related third-party services may produce inaccurate, incomplete, insecure, non-deterministic, unsuitable, infringing, or non-compliant outputs, and may change because of model updates, vendor terms, API changes, pricing changes, outages, or platform limitations. Client must apply appropriate human review before relying on, merging, deploying, shipping, or acting on any LLM output.`,
      `LLM-assisted development tools may use only the permissions approved by Client and stated in the applicable SOW or change order. Client is responsible for least-privilege access, approved data sources, repository permissions, credentials, policies, and deciding whether any output is suitable for Client's business or production environment.`
    ]],
    ["7. Confidentiality, Data, and Security", [
      `Each Party will protect the other Party's non-public business, technical, financial, product, source code, workflow, prompt, configuration, and contract information using at least reasonable care and will use it only to perform or receive Services. Client will not provide privileged legal materials, regulated personal data, production secrets, production credentials, or other highly sensitive information unless identified in writing and approved by Provider in advance.`,
      `Provider will use commercially reasonable safeguards for Client Data accessed in connection with the Services. Client remains responsible for Client-controlled systems, repositories, permissions, credentials, endpoints, identity systems, backups, retention, audit logs, and user activity. If required by law, the Parties will enter into a separate data processing addendum.`
    ]],
    ["8. Intellectual Property", [
      `Client retains all rights in Client materials. Provider retains all rights in Operation Forge, Provider's pre-existing and independently developed methods, templates, prompts, workflows, tools, code, scripts, training materials, governance models, review checklists, know-how, improvements, and reusable materials ("Provider Materials").`,
      `Subject to full payment, Provider grants Client a non-exclusive, non-transferable, non-sublicensable, perpetual license to use final Deliverables internally for Client's own business purposes. No ownership transfer, source code delivery, repository access, internal tool delivery, model configuration delivery, or broader license is granted unless expressly stated in an SOW.`
    ]],
    ["9. Warranties and Disclaimers", [
      `Provider will perform the Services in a professional and workmanlike manner. Except as expressly stated in this Agreement, Provider disclaims all warranties, including warranties of merchantability, fitness for a particular purpose, non-infringement, accuracy, uninterrupted operation, error-free operation, security, compliance with Client policies, or achievement of any business result. Projections, examples, demonstrations, benchmarks, and ROI discussions are illustrative only.`
    ]],
    ["10. Liability Cap", [
      `To the maximum extent permitted by law, neither Party is liable for indirect, incidental, special, consequential, punitive, exemplary, or enhanced damages, or lost profits, lost revenue, lost savings, loss of goodwill, business interruption, data loss, source code loss, repository access loss, or replacement service costs. Provider's aggregate liability arising out of or relating to this Agreement, any SOW, the Services, Deliverables, LLM-assisted development tools, or related implementation will not exceed the liability cap stated in the applicable SOW. For Exhibit A, Provider's aggregate liability cap is USD 45,000.`
    ]],
    ["11. Term, Termination, and Support", [
      `This Agreement begins on the Effective Date and continues until terminated. Either Party may terminate this Agreement or a SOW for material breach if the breach is not cured within thirty (30) days after written notice. Client may not terminate the initial 90-day SOW for convenience unless Exhibit A expressly states otherwise. Termination does not relieve Client of payment obligations accrued or committed before termination, including fixed, non-cancellable, or non-refundable fees.`,
      `Unless expressly stated in a SOW, Provider does not provide uptime, response time, SLA, production incident response, ongoing monitoring, maintenance, managed services, or post-delivery operational support.`
    ]],
    ["12. Follow-On Cooperation", [
      `This Agreement may serve as the legal framework for future cooperation. After the initial engagement, any extension, additional training, additional repository or team rollout, ongoing advisory work, managed support, maintenance, monitoring, optimization, integration, refactoring, implementation, or other service requires a new SOW, change order, or service agreement signed by both Parties. Unless separately agreed in writing, this Agreement and the initial SOW do not create any renewal obligation, minimum purchase commitment, exclusivity, retainer, managed service commitment, or future service commitment.`
    ]],
    ["13. Governing Law; Disputes", [
      `This Agreement is governed by the laws of Hong Kong, without regard to conflict-of-law rules. The Parties will first attempt in good faith to resolve disputes through executive-level discussion. If not resolved within thirty (30) days, disputes will be finally resolved by arbitration administered by the Hong Kong International Arbitration Centre (HKIAC) under the HKIAC Administered Arbitration Rules then in force. The seat of arbitration is Hong Kong. The language of arbitration is English.`
    ]],
    ["14. General", [
      `This Agreement may be amended only by a written document signed by both Parties. Neither Party may assign this Agreement without the other Party's prior written consent, except to an affiliate or in connection with a merger, reorganization, or sale of substantially all assets. Neither Party will be liable for delay or failure caused by events beyond its reasonable control. If any provision is held invalid, the remaining provisions remain in effect. This Agreement, together with its signed SOWs and change orders, is the entire agreement between the Parties regarding its subject matter. The English and Chinese versions may each be used for signature. If the English and Chinese versions conflict, the English version controls unless the Parties agree otherwise in writing.`
    ]]
  ],
  exhibitTitle: "Exhibit A: Initial 90-Day Operation Forge Implementation Plan and SOW",
  exhibit: [
    ["1. Project Summary", [
      `Provider will provide a 90-day Operation Forge implementation engagement to help Client adopt LLM-assisted development workflows within a controlled pilot. Provider will train the pilot team, design a practical workflow, support one controlled pilot path, and deliver governance recommendations and a final pilot report. Client remains responsible for review, approval, supervision, production decisions, and production deployment.`
    ]],
    ["2. Included Services", [
      list([
        "Remote discovery and readiness sessions with Client sponsor, product owner, technical owner, reviewers, and pilot engineers.",
        "Review of Client-provided engineering workflow documents, repository context, issue tracking flow, CI/CD flow, testing practices, and review practices.",
        "Design of an Operation Forge pilot workflow covering issue intake, specification, test planning, LLM-assisted implementation practice, pull request preparation, review, acceptance, and workflow update.",
        "Training and enablement on LLM-assisted development tool use, prompt discipline, repository context, SDD/TDD workflow, review discipline, and risk control.",
        "Support for one controlled pilot across one designated engineering team and one to two Client-selected repositories.",
        "Delivery of implementation notes, workflow documents, governance recommendations, and final pilot report."
      ])
    ]],
    ["3. Deliverables and Acceptance Criteria", [
      wideTable([
        ["Deliverable", "Description", "Acceptance Criteria"],
        ["Readiness and Scope Pack", "Readiness notes, stakeholder interview summary, pilot scope definition.", "Identifies pilot team, repository/repositories, workflow goal, assumptions, dependencies, and exclusions."],
        ["Training and Enablement Pack", "Training materials and remote enablement sessions.", "Materials are delivered and agreed sessions are completed or made available as recordings."],
        ["Workflow Pack", "Pilot workflow, SDD/TDD process notes, repository context guidance, specification template, review checklist.", "Identifies workflow steps, human review points, required artifacts, approval gates, and excluded activities."],
        ["Pilot Execution Pack", "Approved pilot specification, test planning notes, LLM-assisted implementation notes, pull request/review traceability notes.", "Documents the pilot path from selected issue or use case through specification, test planning, implementation support, review, and acceptance notes."],
        ["Governance and Final Pack", "LLM governance recommendations, permission principles, usage restrictions, risk controls, pilot result report, Phase 2 readiness memo.", "Summarizes completed work, unresolved dependencies, observed limitations, risks, controls, and recommended next steps."]
      ])
    ]],
    ["4. Client Responsibilities", [
      `Client will designate an executive sponsor, day-to-day owner, technical owner, pilot owner, and reviewers; provide timely access to agreed repositories, CI/CD systems, issue trackers, documents, architecture materials, staging or sandbox environments, tool accounts, model/API keys, token or credit budgets, and infrastructure; and provide legal, security, privacy, compliance, open-source, and engineering approvals where required by Client policies.`
    ]],
    ["5. Exclusions", [
      list([
        "Full-time engineering labor, staff augmentation, outsourced development team, or production operations team.",
        "Production incident response, 24/7 support, SLA, production deployment ownership, emergency maintenance, or managed operations.",
        "Large microservice refactoring, database migration, architecture rewrite, enterprise-wide rollout, or rollout beyond the pilot scope.",
        "Legal, tax, regulatory, medical, insurance, financial, formal security audit, penetration testing, or compliance certification advice.",
        "Third-party licenses, cloud costs, LLM tool subscriptions, model/API/token costs, or Client infrastructure costs.",
        "Source code delivery, repository ownership transfer, source code license, technical escrow, or handover package beyond the listed Deliverables."
      ])
    ]],
    ["6. Timeline", [
      table([
        ["Kickoff and readiness review", "Week 1"],
        ["Workflow and pilot scope approved", "Weeks 2-3"],
        ["Training and enablement sessions", "Weeks 2-5"],
        ["Pilot execution support", "Weeks 4-10"],
        ["Governance and final report", "Weeks 10-12"]
      ]),
      `Unless expressly stated as fixed, dates are estimates.`
    ]],
    ["7. Fees and Payment", [
      `Implementation fee: USD 45,000 net to Provider.`,
      wideTable([
        ["Installment", "Amount", "Due Date"],
        ["Initial payment", "USD 5,000 net to Provider", "Within 5 days after signing"],
        ["Second payment", "USD 15,000 net to Provider", "30 days after signing"],
        ["Third payment", "USD 20,000 net to Provider", "60 days after signing"],
        ["Final payment", "USD 5,000 net to Provider", "90 days after signing"]
      ]),
      `The implementation fee is fixed, non-cancellable, and not divisible by milestone, deliverable, or usage. Client may not reduce, prorate, offset, claw back, request refund of, or avoid payment of the USD 45,000 implementation fee because of termination, dissatisfaction, non-use, delay, business changes, budget issues, or similar reasons. Client will gross up payments so Provider actually receives USD 45,000 net.`
    ]],
    ["8. Liability Cap, Support, and Follow-On Work", [
      `Provider's aggregate liability for this SOW, this Agreement, the Services, Deliverables, LLM-assisted development tools, workflows, or related implementation is capped at USD 45,000.`,
      `Provider will provide fourteen (14) days of limited post-delivery support for material non-conformities within this SOW. New features, new workflows, new repositories, new integrations, ongoing monitoring, optimization, maintenance, or managed services require a separate change order, SOW, or service agreement.`
    ]]
  ]
};

const zh = {
  lang: "zh-Hans",
  title: "Operation Forge 服务契约",
  coverTitle: "Operation Forge 服务契约",
  subtitle: "中文版本",
  docLabel: "",
  meta: [
    ["服务", "Operation Forge"],
    ["项目", "90 日导入计划"],
    ["客户", "[Client Legal Name]"],
    ["服务提供者", "[Provider Legal Name]"]
  ],
  intro: `本 Operation Forge 服务契约（「本契约」）由 [Provider Legal Name]（服务提供者指定之 offshore 签约主体，以下称「服务提供者」）与 [Client Legal Name]（客户指定之签约主体，以下称「客户」）于 [Effective Date] 签订。客户可选择以香港或新加坡主体签约。服务提供者与客户各称「一方」，合称「双方」。`,
  sections: [
    ["1. 契约架构", [
      `本契约约定服务提供者提供 Operation Forge 服务之一般法律条款。附件 A 为初始 90 日导入工作说明书（「SOW」）。日后合作可由双方另行签署新的 SOW 进行。文件间如有冲突，适用 SOW 就该 SOW 事项优先；本契约则适用于一般法律条款。客户采购单、采购系统条款、电子邮件、会议记录、提案或简报均不得修改本契约，除非双方以修正案、SOW 或变更单形式签署同意。`
    ]],
    ["2. 服务及范围控管", [
      `服务提供者仅提供适用 SOW 明确列载之专业服务及交付项目。初始服务限于附件 A 所述之 LLM 辅助研发工作流程导入、AI-native 软件交付 enablement、训练、pilot 工作流程设计、治理建议及导入支持。`,
      `任何未于适用 SOW 明确列明之工作均不包含在服务范围内，包括 production operations、全职工程人力、外包开发、大型重构、代管服务、资安审计、法律或合规建议、持续监控、维护、额外 repositories、额外团队、新整合、source code 交付、escrow 或 handover package。任何范围、交付项目、验收标准、系统、权限、支持、时程、假设、费用或客户责任之变更，均须由双方以书面变更单或新 SOW 确认。`
    ]],
    ["3. 客户责任", [
      `客户应及时提供服务所需之人员、repositories、系统、文件、技术脉络、批准、sandbox 或 staging 环境、第三方帐号、LLM 辅助研发工具席次、model/API keys、token 或 credit 预算及基础设施。客户仍负责其商业决策、人员管理、production systems、安全态势、内部政策、法律与合规审阅、open-source 审阅、部署决策，以及所有 LLM 输出或建议之人为审查。`
    ]],
    ["4. 交付项目及验收", [
      `交付项目仅依适用 SOW 载明之验收标准评估。客户应于各交付项目交付后十 (10) 个营业日内审阅；如认为有重大不符合，应于该期间内以合理细节书面说明。客户书面同意、将交付项目用于 production、基于交付项目要求后续工作，或审阅期间届满且未有效拒收者，均视为验收。`,
      `一般不满意、偏好变更、内部阻力、采纳率低、AI 输出不完美或未达成预期商业结果，不构成不符合，亦不得作为拒收、退款、减费、不付款或抵销之理由。`
    ]],
    ["5. 费用、税费及第三方成本", [
      `客户应支付适用 SOW 所载费用。初始 SOW 下，服务提供者应实收 USD 45,000 净额固定导入费用。费用不以客户满意度、采纳率、营收增加、成本降低、工程速度、代码质量或 AI 输出质量为条件。`,
      `费用不含税费、关税、VAT、GST、预提税、银行费用、银行转账费用、汇率兑换费用、付款处理费、第三方服务费、云端成本、model/API 成本、token 或 credit 使用费及类似费用。客户应补足或偿还该等金额，使服务提供者实收适用 SOW 所载净额费用。`
    ]],
    ["6. LLM 及第三方工具条款", [
      `客户确认 LLM 辅助研发工具、AI 模型及相关第三方服务可能产生不正确、不完整、不安全、非确定性、不适当、侵权或不合规之输出，且可能因模型更新、供应商条款、API 变更、价格变更、中断或平台限制而变动。客户在依赖、merge、deploy、ship 或采取任何 LLM 输出行动前，必须进行适当人为审查。`,
      `LLM 辅助研发工具仅得使用客户批准并载于适用 SOW 或变更单之权限。客户负责最小权限、批准数据来源、repository 权限、credentials、政策，以及判断任何输出是否适合用于客户业务或 production environment。`
    ]],
    ["7. 保密、数据及安全", [
      `双方均应以至少合理注意义务保护他方非公开之商业、技术、财务、产品、source code、workflow、prompt、configuration 及契约信息，并仅得为履行或接受服务而使用。客户不得提供法律特权数据、受管制个人数据、production secrets、production credentials 或其他高度敏感信息，除非已事前书面识别并经服务提供者同意。`,
      `服务提供者将对其因服务访问之客户数据采取商业上合理之保护措施。客户仍负责客户控制之系统、repositories、权限、credentials、endpoints、identity systems、备份、保存、审计记录及使用者活动。如适用法律要求，双方应另行签署数据处理附加协议。`
    ]],
    ["8. 智慧财产权", [
      `客户保留客户材料之一切权利。服务提供者保留 Operation Forge、服务提供者既有或独立开发之方法、模板、prompts、workflows、工具、代码、脚本、训练材料、治理模型、review checklists、know-how、改良及可复用材料（「服务提供者材料」）之一切权利。`,
      `于客户全额付款之前提下，服务提供者授予客户非专属、不可转让、不可再授权、永久之授权，供客户为自身内部业务目的使用最终交付项目。除非 SOW 明确约定，不移转所有权，亦不授予 source code 交付、repository 访问、内部工具交付、模型设置交付或更广泛授权。`
    ]],
    ["9. 声明及免责", [
      `服务提供者将以专业且符合业界惯例之方式提供服务。除本契约明确约定外，服务提供者不作任何明示、默示、法定或其他保证，包括适销性、特定目的适用性、不侵权、正确性、不中断、无错误、安全、符合客户政策或达成任何商业结果之保证。任何预测、范例、展示、benchmark 或 ROI 讨论均仅供说明，不构成保证或承诺。`
    ]],
    ["10. 责任上限", [
      `于法律允许最大范围内，任何一方均不对间接、附随、特殊、衍生、惩罚性、惩戒性或加重损害，或所失利益、营收损失、节省损失、商誉损失、营业中断、数据遗失、source code 遗失、repository access 遗失或替代服务成本负责。服务提供者因本契约、任何 SOW、服务、交付项目、LLM 辅助研发工具或相关导入所生或与其相关之累计总责任，不得超过适用 SOW 所载责任上限。就附件 A 而言，服务提供者之累计总责任上限为 USD 45,000。`
    ]],
    ["11. 期间、终止及支持", [
      `本契约自生效日起生效并持续有效至终止为止。如违约方于收到书面通知后三十 (30) 日内未补救重大违约，任一方得终止本契约或 SOW。除非附件 A 明确另有约定，客户不得无故终止初始 90 日 SOW。终止不免除客户于终止前已发生或已承诺之付款义务，包括任何固定、不可取消或不可退还费用。`,
      `除非 SOW 明确约定，服务提供者不提供 uptime、response time、SLA、production incident response、持续监控、维护、代管服务或交付后运营支持。`
    ]],
    ["12. 后续合作", [
      `本契约可作为双方后续合作之法律基础。初始委托完成后，如客户希望服务提供者提供延伸导入、额外训练、更多 repository 或团队 rollout、持续顾问、代管支持、维护、监控、优化、整合、重构、实施或其他服务，双方应另行签署新的 SOW、变更单或服务契约。除非双方另有书面约定，本契约及初始 SOW 不构成续约义务、最低采购承诺、排他合作、retainer、代管服务承诺或后续服务承诺。`
    ]],
    ["13. 准据法及争议解决", [
      `本契约受香港法律管辖，不适用冲突法原则。双方应先以善意透过高阶主管协商解决争议。如三十 (30) 日内未解决，争议应依香港国际仲裁中心（HKIAC）届时有效之机构仲裁规则，由 HKIAC 最终仲裁解决。仲裁地为香港。仲裁语言为英文。`
    ]],
    ["14. 一般条款", [
      `本契约仅得由双方签署书面文件修改。除让与予关系企业或因合并、重组或出售实质全部资产外，任一方未经他方事前书面同意不得让与本契约。任何一方均不对超出其合理控制事件造成之迟延或未履行负责。如任何条款被认定无效，其余条款仍有效。本契约连同已签署 SOW 及变更单，构成双方就其标的事项之完整协议。英文版本及中文版本均可用于签署；如英文版本与中文版本不一致，除非双方另有书面约定，以英文版本为准。`
    ]]
  ],
  exhibitTitle: "附件 A：初始 90 日 Operation Forge 导入计划及 SOW",
  exhibit: [
    ["1. 项目摘要", [
      `服务提供者将提供 90 日 Operation Forge 导入服务，协助客户在受控 pilot 中导入 LLM 辅助研发工作流程。服务提供者将训练 pilot 团队、设计实用工作流程、支持一条受控 pilot path，并交付治理建议及最终 pilot 报告。客户仍负责审阅、批准、监督、production 决策及 production deployment。`
    ]],
    ["2. 包含服务", [
      list([
        "与客户 sponsor、产品负责人、技术负责人、reviewers 及 pilot 工程师进行远端 discovery 与 readiness 会议。",
        "审阅客户提供之工程流程文件、repository context、issue tracking flow、CI/CD flow、测试实务及 review 实务。",
        "设计 Operation Forge pilot 工作流程，涵盖 issue intake、规格、测试规划、LLM 辅助实施实务、pull request 准备、review、验收及作业程序更新。",
        "就 LLM 辅助研发工具使用、prompt 纪律、repository context、SDD/TDD 工作流程、review 纪律及风险控制提供训练与 enablement。",
        "支持一个指定工程团队及客户选定之一至两个 repositories 进行受控 pilot。",
        "提供导入记录、工作流程文件、治理建议及最终 pilot 报告。"
      ])
    ]],
    ["3. 交付项目及验收标准", [
      wideTable([
        ["交付项目", "描述", "验收标准"],
        ["Readiness and Scope Pack", "Readiness notes、stakeholder interview summary、pilot scope definition。", "识别 pilot team、repository/repositories、workflow goal、假设、依赖事项及排除事项。"],
        ["Training and Enablement Pack", "训练材料与远端 enablement sessions。", "材料已交付，且约定 sessions 已完成或提供录影。"],
        ["Workflow Pack", "Pilot workflow、SDD/TDD process notes、repository context guidance、specification template、review checklist。", "识别 workflow steps、human review points、required artifacts、approval gates 及 excluded activities。"],
        ["Pilot Execution Pack", "已批准 pilot specification、test planning notes、LLM 辅助实施 notes、pull request/review traceability notes。", "记录从选定 issue 或 use case 到 specification、test planning、implementation support、review 及 acceptance notes 之 pilot path。"],
        ["Governance and Final Pack", "LLM 治理建议、permission principles、usage restrictions、risk controls、pilot result report、Phase 2 readiness memo。", "总结已完成工作、未解依赖事项、观察限制、风险、控制措施及建议下一步。"]
      ])
    ]],
    ["4. 客户责任", [
      `客户应指定 executive sponsor、day-to-day owner、technical owner、pilot owner 及 reviewers；及时提供约定 repositories、CI/CD systems、issue trackers、文件、架构材料、staging 或 sandbox 环境、工具帐号、model/API keys、token 或 credit 预算及基础设施；并依客户政策提供法律、资安、隐私、合规、open-source 及工程批准。`
    ]],
    ["5. 排除事项", [
      list([
        "全职工程人力、staff augmentation、外包开发团队或 production operations team。",
        "Production incident response、24/7 支持、SLA、production deployment ownership、紧急维护或代管运营。",
        "大型 microservice 重构、数据库迁移、架构重写、企业全面 rollout 或超出 pilot 范围之 rollout。",
        "法律、税务、法规、医疗、保险、财务、正式资安审计、渗透测试或合规认证建议。",
        "第三方授权、云端成本、LLM 工具订阅、model/API/token 成本或客户端基础设施成本。",
        "超出列载交付项目之 source code 交付、repository ownership transfer、source code license、technical escrow 或 handover package。"
      ])
    ]],
    ["6. 时程", [
      table([
        ["Kickoff and readiness review", "第 1 周"],
        ["Workflow and pilot scope approved", "第 2-3 周"],
        ["Training and enablement sessions", "第 2-5 周"],
        ["Pilot execution support", "第 4-10 周"],
        ["Governance and final report", "第 10-12 周"]
      ]),
      `除非明确标示为固定期限，所有日期均为预估。`
    ]],
    ["7. 费用及付款", [
      `导入费用：服务提供者实收净额 USD 45,000。`,
      wideTable([
        ["分期", "金额", "到期日"],
        ["头期款", "USD 5,000 net to Provider", "本契约签署日起 5 日内"],
        ["第二期", "USD 15,000 net to Provider", "本契约签署日起第 30 日"],
        ["第三期", "USD 20,000 net to Provider", "本契约签署日起第 60 日"],
        ["尾款", "USD 5,000 net to Provider", "本契约签署日起第 90 日"]
      ]),
      `导入费用为固定、不可取消且不可依里程碑、交付项目或使用情形分割之费用。客户不得以终止、不满意、未使用、迟延、业务变更、预算问题或类似理由，减少、按比例计算、抵销、追回、要求退款或避免支付 USD 45,000 导入费用。客户应补足付款，使服务提供者实际收到 USD 45,000 净额。`
    ]],
    ["8. 责任上限、支持及后续工作", [
      `服务提供者因本 SOW、本契约、服务、交付项目、LLM 辅助研发工具、工作流程或相关导入所生或与其相关之累计总责任，以 USD 45,000 为上限。`,
      `服务提供者将就本 SOW 范围内之重大不符合事项，提供十四 (14) 日有限交付后支持。新功能、新工作流程、新 repositories、新整合、持续监控、优化、维护或代管服务均须另以变更单、SOW 或服务契约约定。`
    ]]
  ]
};

function cover(doc) {
  return `
  <section class="page cover">
    <div>
      <div class="brand">
        <div class="lockup">
          <img class="logo" src="${logo}" alt="ManDoNothing logo">
          <div><div class="brand-name">ManDoNothing</div><div class="brand-service">Operation Forge</div></div>
        </div>
        ${doc.docLabel ? `<div class="doc-label">${doc.docLabel}</div>` : ""}
      </div>
      <div class="cover-title">
        <h1>${doc.coverTitle}</h1>
        <p class="subtitle">${doc.subtitle}</p>
      </div>
      <div class="cover-meta">
        ${doc.meta.map(([label, value]) => `<div><strong>${label}</strong>${value}</div>`).join("")}
      </div>
    </div>
  </section>`;
}

function renderSections(sections) {
  return sections.map(([heading, blocks]) => `<h2>${heading}</h2>${blocks.map((block) => block.startsWith("<") ? block : p(block)).join("")}`).join("\n");
}

function render(doc) {
  return `<!doctype html>
<html lang="${doc.lang}">
<head>
  <meta charset="utf-8">
  <title>${doc.title}</title>
  <style>${styles}</style>
</head>
<body>
<main>
  ${cover(doc)}
  <section class="page body">
    <h2>${doc.title}</h2>
    ${p(doc.intro)}
    ${renderSections(doc.sections)}
    <h2>${doc.lang === "en" ? "Signatures" : "签署"}</h2>
    ${wideTable([[doc.lang === "en" ? "Provider" : "服务提供者", doc.lang === "en" ? "Client" : "客户"], ["Legal Name: [Provider Legal Name]", "Legal Name: [Client Legal Name]"], ["Signature:", "Signature:"], ["Name:", "Name:"], ["Title:", "Title:"], ["Date:", "Date:"]])}
  </section>
  <section class="page appendix">
    <h2>${doc.exhibitTitle}</h2>
    ${renderSections(doc.exhibit)}
  </section>
</main>
</body>
</html>`;
}

fs.writeFileSync(path.join(outDir, "operation-forge-service-agreement-en.html"), render(en));
fs.writeFileSync(path.join(outDir, "operation-forge-service-agreement-zh.html"), render(zh));
