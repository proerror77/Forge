# SCHEDULE A — STATEMENT OF WORK #001A

**Phase 1 Training + SDD/TDD AI Engineering Pilot**

**ManDoNothing / Operation Forge**  
**AI-native software delivery operating system adoption service**

**Under the Master Services Agreement dated [DATE]**  
**between [CONSULTANT LEGAL NAME] and [CLIENT LEGAL NAME]**

---

## 1. ENGAGEMENT OVERVIEW

This SOW covers a three (3)-month **Phase 1 Training + SDD/TDD AI Engineering Pilot**. Consultant will work with Client's real software delivery environment, including selected repositories, issue tracking, testing, pull request review, CI/CD, and engineering management workflows, to establish a governed AI-assisted software delivery workflow.

The purpose of this phase is not to complete an enterprise-wide Agent OS rollout, provide a general AI coding class, supply staff augmentation, or operate as an outsourced development team. The purpose is to help Client establish the first repeatable SDD/TDD AI Engineering loop in a controlled real-world pilot.

At completion of this phase, Client should have:

- an SDD/TDD AI-assisted delivery workflow adapted to Client's engineering environment;
- reusable spec, test plan, prompt, SOP, and review checklist templates;
- evidence from one real pilot completed to the agreed acceptance point;
- AI Coding Governance Framework v1; and
- a readiness recommendation for any later Delivery System Design, Agent System Design, or Agent OS pilot phase.

Consultant's services are delivered through the Operation Forge service model and Consultant's underlying Operation Forge Methodology. All methodology, reusable templates, frameworks, and general know-how remain Consultant's Background IP as defined in the MSA.

---

## 2. TERM AND COMMERCIAL TERMS

| Item | Detail |
|------|--------|
| SOW Number | SOW #001A |
| Phase | Phase 1: Training + SDD/TDD AI Engineering Pilot |
| Term | Three (3) months |
| Estimated Start Date | [START DATE] |
| Estimated End Date | [END DATE] |
| Delivery Mode | Remote / on-site / hybrid, subject to mutually agreed scheduling |
| Base Program Fee | USD 15,000 per month |
| Total Program Fee | USD 45,000, excluding taxes, third-party tool costs, AI model usage costs, AI token or credit usage, AI coding account fees, and approved travel expenses |
| Payment Terms | Monthly in advance; invoices issued on the first business day of each month or as otherwise agreed in writing |

If the Parties execute or otherwise confirm a separate order form, quotation, payment schedule, or commercial terms attachment, that document controls with respect to fees, payment dates, taxes, invoicing, and expense reimbursement. This SOW controls with respect to scope, deliverables, acceptance criteria, responsibility boundaries, and exclusions.

Phase 2, Phase 3, Managed Agent OS Retainer, microservice refactoring, database migration, architecture-level modernization, production system implementation, and any other implementation project are not included in this SOW unless separately agreed through a later SOW or Change Order.

---

## 3. SCOPE

This SOW covers the following scope:

| Scope Item | Agreed Scope |
|------------|--------------|
| Team Scope | One (1) designated software engineering team |
| Repository Scope | One to two (1-2) designated pilot repositories |
| Pilot Scope | One (1) real, bounded, low-to-medium-risk software development pilot |
| Workflow Scope | Issue / Requirement -> Spec -> Test Plan -> AI-assisted Implementation -> PR -> Review -> Acceptance -> SOP Update |
| Training Scope | Management alignment, engineer training, and pilot team operating training |
| Governance Scope | AI usage boundaries, data boundaries, permissions, approvals, audit, and review gates |
| Deliverable Formats | Markdown, PDF, slides, repository files, runbooks, review checklists, and reports |

Recommended first pilot types include:

| Type | Recommendation | Notes |
|------|----------------|-------|
| Unit test completion or test quality improvement | High | Low risk and well suited for TDD validation |
| Small feature iteration | High | Clear business value and suitable for a complete delivery loop |
| Bug investigation and repair plan | Medium-high | Suitable for establishing spec, test, and review discipline |
| Single-module refactoring | Medium-high | Requires clear boundaries and sufficient test protection |
| Dependency or small framework upgrade | Medium | Requires compatibility and CI/CD review |

The first pilot should not normally include payment flows, authentication, core permission systems, major database schema changes, broad microservice refactoring, multi-team transformation, production incident response, or core system rewrites without test protection.

---

## 4. ENGAGEMENT INTENSITY AND DELIVERY MODEL

Month 1 is a high-intensity use-case deployment and system setup period. Consultant may provide up to four (4) working days per week of remote or on-site collaboration, subject to mutually agreed scheduling, Client readiness, and Consultant availability.

Month 1 activities may include kickoff, stakeholder interviews, engineer training, repository review, pilot scoping, SDD/TDD workflow setup, and Review Pipeline design.

Months 2-3 shift toward structured pilot execution, template development, governance design, review pipeline calibration, capability transfer, and results reporting. This engagement is tied to agreed deliverables and outcomes, not to a fixed hourly allocation. Time allocation may vary by week depending on project needs, Client availability, and delivery progress.

---

## 5. MONTHLY ROADMAP

| Month | Focus | Primary Outcomes |
|-------|-------|------------------|
| Month 1 | Engineering diagnostic, training, use-case deployment, pilot selection | Readiness Assessment, Pilot Candidate List, Pilot Scope, Training Pack, SDD/TDD Workflow v1 |
| Month 2 | Spec + TDD + AI-assisted implementation | Approved Pilot Spec, Test Plan, Traceability Matrix, Repo Context Package, PR Review Checklist |
| Month 3 | Pilot completion, governance, retrospective, capability transfer | Completed Pilot Evidence, Review Pipeline v1, SDD/TDD SOP v1, Governance v1, Pilot Result Report, Phase 2 Readiness Memo |

---

## 6. DELIVERABLES AND ACCEPTANCE CRITERIA

### Month 1: Engineering Diagnostic + Training + Pilot Selection

| ID | Deliverable | Description | Format | Client Dependency | Acceptance Criteria |
|----|-------------|-------------|--------|-------------------|---------------------|
| M1-D1 | AI Engineering Readiness Assessment | Review of repositories, CI/CD, tests, documentation, issues, PRs, and current AI tool usage | PDF / Markdown | Access to 1-2 representative repositories, CI/CD, issue tracker, and documentation | Report covers the agreed scope and identifies key risks and priorities |
| M1-D2 | Stakeholder Interview Notes | Summary of management, Tech Lead, and engineer interviews | Markdown | Client schedules key interviews | Notes capture current bottlenecks, goals, risks, and constraints |
| M1-D3 | Pilot Candidate List | 3-5 candidate development tasks suitable for the pilot | Markdown / Table | Client provides candidate tasks and business priorities | Each candidate includes fit, risk, and estimated scope |
| M1-D4 | Pilot Scope Spec | Selected pilot, scope, non-scope, acceptance criteria, and risks | Markdown / PDF | Client appoints business owner, technical owner, and pilot repository | Parties confirm pilot scope, non-scope, and acceptance criteria |
| M1-D5 | Training Pack v1 | Management and engineer training materials | Slides / Markdown | Client schedules training attendees | Materials cover objectives, workflow, boundaries, and roles |
| M1-D6 | SDD/TDD Workflow v1 | Spec -> Test -> Code -> Review workflow for software development | Repository files + Runbook | Client confirms existing development workflow and approval rules | Pilot team can follow the workflow steps |
| M1-D7 | Tooling & Access Memo | AI tools, repository permissions, CI/CD, and collaboration tool access list | Markdown | Client provides tool, permission, and owner information | Permission and tooling gaps are documented |

### Month 2: Spec + TDD + AI-assisted Implementation

| ID | Deliverable | Description | Format | Client Dependency | Acceptance Criteria |
|----|-------------|-------------|--------|-------------------|---------------------|
| M2-D1 | Approved Pilot Spec | Background, objectives, scope, non-scope, requirements, acceptance criteria, and risks | Markdown / PDF | Business owner and technical owner review | Spec is confirmed in writing by Client |
| M2-D2 | Test Plan + Traceability Matrix | Mapping from acceptance criteria to unit, integration, and regression test strategy | Spreadsheet / Markdown | Existing test structure and CI constraints | Each acceptance criterion has a corresponding test strategy |
| M2-D3 | Spec Template Pack | Feature Spec, Refactor Spec, Bug Fix Spec, and Technical Task Spec templates | Repository files | Client provides sample task types | Templates cover the agreed task types |
| M2-D4 | Repository Context Package | CLAUDE.md / Cursor Rules / Repo Guide / ADR / README Checklist | Repository files | Architecture docs, ADRs, README files, and code boundaries | AI-readable context files are available in the pilot repository |
| M2-D5 | AI-assisted Implementation Notes | Record of how AI assisted implementation, human decisions, risks, and limitations | Markdown | Implementation records and review feedback | Key AI decisions and human judgments are traceable |
| M2-D6 | PR Review Checklist v1 | Spec compliance, test adequacy, security, and architecture review checklist | Markdown / PR template | Current PR template and review rules | Checklist can be used for pilot PR review |
| M2-D7 | Mid-Pilot Review Memo | Mid-pilot status, issues, scope changes, and Month 3 plan | Markdown / PDF | Pilot status and blocker information | Memo states whether scope or pace should be adjusted |

Before AI-assisted implementation begins, the pilot should have an Approved Spec, Test Plan, Repo Context, Coding Rules, Architecture Constraints, Non-Scope, and Risk Boundary.

### Month 3: Pilot Completion + Governance + Capability Transfer

| ID | Deliverable | Description | Format | Client Dependency | Acceptance Criteria |
|----|-------------|-------------|--------|-------------------|---------------------|
| M3-D1 | Completed Pilot Evidence | One agreed pilot completed to the agreed acceptance point; this is not a production launch commitment | Demo / PR / Report | Client engineering team implements, reviews, and accepts | Agreed acceptance point in the Pilot Scope Spec is met |
| M3-D2 | Review Pipeline v1 | Spec Review, Test Review, Code Review, Security Review, and Architecture Review | Repository configuration / Markdown | Review owners and branch rules | Pipeline can be executed or simulated |
| M3-D3 | SDD/TDD SOP v1 | Runbook for future AI-assisted development under SDD/TDD | Markdown / Runbook | Client confirms internal workflow | SOP can be reused by the engineering team |
| M3-D4 | AI Coding Governance Framework v1 | AI usage boundaries, data policy, prompt policy, tool rules, approvals, and audit | Markdown / PDF | Security, compliance, and permission requirements | Governance v1 is reviewed by Client's core owner |
| M3-D5 | Pilot Result Report | Completed work, test results, issues, risks, and lessons learned | PDF / Markdown | Test, PR, and review records | Report supports next-stage decision-making |
| M3-D6 | Capability Transfer Report | What Client can operate independently and where support remains needed | PDF / Markdown | Client appoints internal owner | Independently operable scope is clearly stated |
| M3-D7 | Phase 2 Readiness Memo | Recommendation on whether to proceed to Delivery System Design / Agent System Design | Markdown / PDF | Candidate workflows and risk preference | Recommendation to continue, pause, or adjust is supported by evidence |

---

## 7. CLIENT RESPONSIBILITIES

Client shall:

1. appoint an executive sponsor, day-to-day contact, technical owner, and pilot owner within three (3) business days after execution of this SOW;
2. provide reasonable access to the agreed repositories, CI/CD, issue tracker, documentation, PR records, and relevant workflow materials within five (5) business days after request;
3. provide access to the designated pilot repository, sandbox systems, or staging environment as reasonably required for approved pilot activities;
4. schedule management, Tech Lead, and engineer participation in kickoff, interviews, training, workshops, review sessions, and acceptance meetings;
5. provide timely written feedback on the Spec, Test Plan, Pilot Scope, Governance Framework, and key deliverables;
6. remain responsible for internal approvals, production code ownership, business judgment, release decisions, and production environment operations;
7. remain responsible for third-party licenses, AI tool subscriptions, AI model usage costs, AI token or credit usage, infrastructure costs, internal account permissions, and security approvals; and
8. provide or pay for any development-related AI accounts, seats, API tokens, model credits, or usage quotas required for the pilot, including Claude, Codex, and similar AI coding or agent tools.

If Client delays or fails to perform its responsibilities, Consultant may adjust the delivery schedule accordingly and shall not be responsible for delays caused by such dependency failures. Any commercial impact shall be governed by the Parties' separately agreed commercial terms.

---

## 8. OUT OF SCOPE

This SOW does not include:

1. staff augmentation, full-time engineering placement, or outsourced development team services;
2. replacement of Client's engineering manager, CTO, product owner, or security owner;
3. software development services, long-term code implementation, or production maintenance outside the agreed pilot;
4. production on-call support, 24/7 support, incident response, or SLA obligations;
5. broad microservice refactoring, database migration, architecture-level modernization, production migration, or core system rewrite;
6. new major Agent workflows, complex connectors, private platform development, or enterprise-wide rollout;
7. formal legal, tax, regulatory, penetration testing, or security audit opinions;
8. guarantees of business outcomes, efficiency improvement percentages, cost reduction percentages, launch results, or staffing changes;
9. third-party software licenses, infrastructure fees, cloud fees, AI tool subscription costs, AI model usage costs, AI token or credit usage, or Claude / Codex / similar AI coding account fees; or
10. services for Client subsidiaries, affiliates, or third parties unless separately agreed through a SOW or Change Order.

---

## 9. CHANGE ORDER PROCESS

The following require a Change Order or separate SOW:

- additional teams or repositories;
- additional pilots or material expansion of pilot scope;
- material acceleration of delivery pace;
- additional specialist resources;
- new major Agent workflows or complex connectors;
- microservice refactoring, database migration, architecture-level modernization, or production migration;
- production incident response or SLA obligations; and
- additional deliverables outside this SOW.

Verbal requests, chat messages, and informal meeting discussions do not modify this SOW. Any change to scope, timeline, fees, or responsibility boundaries must be confirmed in writing by both Parties.

---

## 10. ON-SITE WORK AND EXPENSES

On-site participation is subject to mutually agreed scheduling. Travel, lodging, and reasonable out-of-pocket expenses outside the primary engagement city are not included in the Base Program Fee and shall be reimbursed at cost with prior Client approval or handled under separately agreed commercial terms.

Additional on-site days beyond the confirmed schedule require separate written confirmation by both Parties.

---

## 11. ACCEPTANCE

Client shall review each deliverable within five (5) business days after submission and either accept it in writing or provide specific, actionable revision comments.

Consultant shall address reasonable revision comments and resubmit the deliverable. Each deliverable includes up to two (2) reasonable revision rounds. Additional revisions, directional rewrites, or rework caused by new Client requests require a Change Order or other written confirmation by both Parties.

If Client does not respond within the review period, the deliverable will be deemed accepted.

---

## 12. LATER PHASES

After completion of this SOW, Client may choose to proceed to later phases:

| Later Phase | Description | Start Mechanism |
|-------------|-------------|-----------------|
| Phase 2: AI-Assisted Delivery System + Agent System Design | Convert the Phase 1 pilot into a repeatable delivery system and Agent System design | Separate SOW or Change Order |
| Phase 3: Agent OS Pilot for Software Engineering | Implement a limited Agent OS pilot, including workflow, connector, approval, and audit | Separate SOW or Change Order |
| Managed Agent OS Retainer | Ongoing governance, review, light maintenance, and roadmap updates for deployed workflows | Separate SOW, renewal, or commercial terms confirmation |

Later phases do not commence automatically. Consultant has no obligation to provide later-phase services until the Parties execute a later SOW or Change Order.

---

## 13. ASSUMPTIONS

1. Client uses [GitHub / GitLab / Bitbucket] or an equivalent source control system.
2. Client has at least a basic CI/CD pipeline, even if its current maturity is limited.
3. The pilot team consists of approximately [N] engineers.
4. The primary communication language is [English / Chinese / bilingual].
5. Consultant requires sandbox or staging access; production environment access is not required unless separately agreed.
6. Client will provide internal approvals, access, meeting participation, and written feedback within a reasonable time.
7. The pilot is evaluated primarily on learning, system adoption, delivery loop evidence, and governance quality, not solely on production launch or business KPI outcomes.

---

## 14. SIGNATURES

The authorized representatives of the Parties agree to the scope, deliverables, commercial terms, acceptance criteria, and responsibility boundaries in this SOW.

| | |
|---|---|
| **CONSULTANT** | **CLIENT** |
| Signature: _________________ | Signature: _________________ |
| Name: _________________ | Name: _________________ |
| Title: _________________ | Title: _________________ |
| Date: _________________ | Date: _________________ |
