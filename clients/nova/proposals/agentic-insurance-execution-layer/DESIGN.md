# Design System — Nova Insurance Business Execution Layer Proposal

## Source

This proposal follows the ManDoNothing / Operation Front visual identity in `brand/ci-system.md`.
It also follows the frontend design guidance in Anthropic's `frontend-design/SKILL.md`: the deck needs a subject-specific thesis, a distinctive signature element, intentional typography, and structure that carries information rather than decoration.

## Brand

- Company brand: ManDoNothing
- Service brand: Operation Front
- Proposal subject: Insurance Business Execution Layer for Nova Technology
- Core tone: board-ready, architectural, evidence-first, consulting-grade

## Design Thesis

The signature element is the **insurance execution terrain map**.

Insurance operations are not a linear workflow. They are a terrain of risks, promises, events, obligations, losses, evidence, authority gates, and audit trails. The deck should feel like it is mapping the whole insurance execution system, then showing how Nova can prove the system through one concrete module such as Loss Integrity / FWA.

Every page should have:

- an action title that states the conclusion;
- one exhibit that proves or explains the conclusion;
- one `So what` line that tells Nova what to do next.

## Colors

- Ink: `#0D1117`, primary text and dark sections
- Graphite: `#171A1F`, high-contrast panels
- Paper: `#F7F4EF`, main canvas
- Paper 2: `#EEE8DF`, terrain and secondary surface
- White: `#FFFFFF`, exhibit cards
- Line: `#D8D2C8`, structural rules and dividers
- Muted: `#667085`, secondary text
- Blue: `#2F6FED`, controlled action path only
- Rust: `#B46A38`, risk / payment / authority markers

## Typography

- Display: `Songti SC` / `STSong` / `Georgia`, used on the cover only for the evidence-terrain signature.
- Body: `Avenir Next` / `PingFang SC` / `Microsoft YaHei`.
- Utility/data: `IBM Plex Mono` / `JetBrains Mono` / `SFMono-Regular`.
- Headlines: 30-47px on regular pages, conclusion-first and readable from a meeting room.
- Body: 16-24px, sparse and functional.
- Exhibit labels: mono, 10-12px.

## Layout

- 16:9 slide frame, optimized for desktop presentation and 1920x1080 screenshots. Mobile layout is intentionally out of scope for this pitch deck.
- McKinsey-style consulting rhythm: `action title → exhibit → so what`.
- Structural devices only when they encode real information: state machine, module map, reference architecture, object graph, authority ladder, workbench family, roadmap.
- Logo appears in the cover and compact topbar.

## Motion

- Web presentation uses restrained keyboard navigation.
- Motion should be quiet. This is a board deck, not a product launch page.
- If converting to HyperFrames, use one orchestrated reveal per exhibit and avoid scattered effects.

## What Not To Do

- Do not use generic AI gradients, brains, robots, or chat bubbles.
- Do not present the product as automation or human replacement.
- Do not use numbered markers unless the content is a true sequence.
- Do not let images become decoration. Every image must be an exhibit with a claim.
- Do not hide governance. Governance is part of the product value.
