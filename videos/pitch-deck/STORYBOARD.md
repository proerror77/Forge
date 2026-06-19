# Storyboard — Operation Forge

**Format:** 1920×1080
**Audio:** TTS voiceover + minimal electronic underscore
**VO direction:** Male, mid-30s, calm and authoritative. Apple keynote register — measured pace, confident pauses. Not salesy. Think "senior partner presenting to a board."
**Style basis:** DESIGN.md — navy/gold palette, sharp edges, typography-driven, no images.

**Underscore:** Minimal dark electronic. A single sustained warm pad that breathes underneath. Never competes with VO. Subtle bass pulse on beat transitions. Resolves on a clean sustained chord at the end.

---

## Asset Audit

No captured images — this is a pure typography deck. All visuals are procedurally generated:

| Element | Type | Assign to Beat | Role |
|---------|------|----------------|------|
| Gold rule bar | Procedural | Beat 1, 5 | Brand signature element |
| "11%" stat | Typography | Beat 1 | Hook number |
| Six system grid | Layout | Beat 3 | Product architecture |
| Stage timeline | Layout | Beat 4 | Process visualization |
| "$10,000" price | Typography | Beat 4 | Anchor number |

---

## BEAT 1 — HOOK (0:00–0:03)

**VO:** "Only eleven percent of A I pilots ever reach production."

**Concept:** A single devastating number dominates the frame. The viewer is confronted with a failure rate before they even know what this video is about. The number is so large it feels like a warning sign. Then it contextualizes — this is the problem we solve.

**Visual:** Pure black canvas. "11%" SLAMS into center frame at 280px, gold color, weight 600. On impact, a subtle radial pulse ripples outward from the number — concentric rings of `rgba(245,166,35,0.1)` expanding and fading. Below, "of AI pilots reach production" types on character-by-character in muted text at 18px. The Operation Forge wordmark fades in bottom-left at 9px, dim.

**Camera:** Static. The stillness IS the drama.

**Animation choreography:**
- "11%" — SLAMS in from scale 1.5→1.0, opacity 0→1, 0.3s power3.out
- Radial pulse — 3 concentric rings expand from center, 0.8s staggered 0.15s
- Subtitle — types on at 40ms/char after 1.2s delay
- Wordmark — fades in at 0.5s, opacity 0→0.6

**Depth layers:** BG: deep navy `#0A2540` with subtle radial gradient glow behind number. MG: the stat. FG: thin 1px border frame at 24px inset.

**Transition OUT:** Velocity-matched upward — y:-150, blur:30px, 0.33s power2.in

**SFX:** Deep sub-bass hit on "11%" impact. Silence after.

---

## BEAT 2 — PROBLEM (0:03–0:08)

**VO:** "The bottleneck isn't the model. It's the missing system — no governance, no review pipeline, no way to scale."

**Concept:** Three pain points materialize one by one, each with a gold numbered bar — echoing the pitch deck's item-list component. The viewer recognizes these as their own problems. Each item slides in with weight, building pressure.

**Visual:** Navy background. Three items CASCADE in from right, staggered 0.6s apart. Each item: gold "01/02/03" number + 2px gold vertical bar + white title + muted description. The items use the exact pitch deck item-list styling. As each appears, a faint horizontal rule extends from left edge to the item, connecting them to an invisible timeline.

**Camera:** Slow drift rightward, 20px over 5s. Barely perceptible but creates life.

**Animation choreography:**
- Item 1 "No governance" — SLIDES in from x:80, opacity 0→1, 0.5s power2.out, at 0.0s
- Item 2 "No review pipeline" — SLIDES in from x:80, 0.5s power2.out, at 0.6s
- Item 3 "No way to scale" — SLIDES in from x:80, 0.5s power2.out, at 1.2s
- Horizontal rules — DRAW from left, 0.4s each, staggered with items
- Background: subtle particle drift (5-6 small dots floating upward, very slow)

**Depth layers:** BG: navy + floating particles. MG: item list. FG: thin border frame.

**Transition OUT:** Blur through — blur:20px, 0.3s

**SFX:** Soft click on each item appearance. Like a mechanical counter advancing.

---

## BEAT 3 — SOLUTION (0:08–0:13)

**VO:** "Operation Forge builds six core systems that make A I work reliably inside your engineering org."

**Concept:** The six systems reveal themselves as a 3×2 grid — the exact system grid from the pitch deck. Each cell lights up in sequence like a control panel powering on. The gold "SYS 01–06" labels pulse as each activates. This is the product architecture made visual.

**Visual:** The 3×2 grid materializes from 1px border lines DRAWING themselves into existence (SVG path animation). Then each cell FILLS with content — gold system number, white name, muted description. Cells activate left-to-right, top-to-bottom, 0.3s stagger. When all six are lit, a brief gold pulse travels along all grid borders simultaneously.

**Camera:** Slight zoom out from 1.05→1.0 over the full beat, revealing the complete system.

**Animation choreography:**
- Grid borders — SVG path DRAW, 0.8s, starting from top-left corner
- Cell 1-6 content — FADES in staggered 0.3s each, starting at 0.8s
- Gold pulse along borders — travels at 1.5s after all cells visible
- "Operation Forge" wordmark bottom-left — already visible from Beat 1, steady

**Depth layers:** BG: navy with very subtle diagonal gradient stripe. MG: the grid. FG: border frame + wordmark.

**Transition OUT:** Cinematic Zoom shader — 0.5s, power2.inOut

**SFX:** Soft electronic "power-on" tone for each cell. Rising pitch. Final pulse gets a warm resonant chord.

---

## BEAT 4 — PROCESS (0:13–0:18)

**VO:** "Start with a two to four week Discovery Sprint. Validate in ninety days. Scale from there."

**Concept:** A horizontal timeline unfolds left to right — four stages, each with its duration and price. Stage 0 is highlighted in gold (the entry point). The timeline communicates: this is structured, phased, low-risk entry. The "$10,000" price anchors the viewer's sense of commitment level.

**Visual:** A horizontal progress bar DRAWS itself from left to right. At each stage marker, a card DROPS down: Stage label + name + duration. Stage 0 card has gold border and "$10,000" in large gold type. Other stages have dim borders. Below the timeline, a focus strip with gold border fades in: "Start small. Validate. Then scale."

**Camera:** Slow pan left-to-right following the timeline draw, 40px over 5s.

**Animation choreography:**
- Timeline bar — DRAWS left to right, 1.2s, power2.inOut
- Stage 0 card — DROPS from y:-30, 0.4s power2.out, at 0.4s
- Stage 1 card — DROPS at 0.8s
- Stage 2 card — DROPS at 1.2s  
- Stage 3 card — DROPS at 1.6s
- "$10,000" — COUNTS UP from $0, 0.6s, gold color
- Focus strip — FADES in at 2.5s

**Depth layers:** BG: navy + subtle grid pattern (very faint). MG: timeline + cards. FG: focus strip + frame.

**Transition OUT:** Velocity-matched upward — y:-150, blur:30px, 0.33s power2.in

**SFX:** Soft "tick" on each stage card drop. Cash register "ding" on $10,000 count completion.

---

## BEAT 5 — CTA (0:18–0:25)

**VO:** "From pilot to production. Operation Forge."

**Concept:** The brand moment. Everything strips away to pure typography. "Operation Forge" appears massive, confident, final. The gold rule bar — the brand's signature element — draws itself above the name. This is the last thing the viewer sees. It should feel like a closing statement, not a sales pitch.

**Visual:** Clean navy canvas. The gold rule bar (28×2px) DRAWS itself at center-top. Below it, "Operation" appears at 70px, then "Forge" below at 70px — the exact cover typography from the pitch deck. Below, "From pilot to production" in muted text at 18px. The entire composition breathes — a very slow scale pulse from 1.0→1.01→1.0 over 3s. Contact info fades in at bottom: "Sonic Shih · Proerror@gmail.com" in dim text.

**Camera:** Static with the breathing scale pulse. Stillness = confidence.

**Animation choreography:**
- Gold rule bar — DRAWS from center outward, 0.4s
- "Operation" — FADES in from below, y:20→0, 0.5s power2.out, at 0.4s
- "Forge" — FADES in from below, y:20→0, 0.5s power2.out, at 0.7s
- Tagline — types on at 50ms/char, at 1.5s
- Contact — FADES in at 3.0s, opacity 0→0.5
- Breathing pulse — continuous scale 1.0→1.01→1.0, 3s ease-in-out loop

**Depth layers:** BG: navy with centered radial glow (gold at 5% opacity). MG: typography. FG: border frame.

**Transition:** None — hold to end. Fade to black at 24.5s over 0.5s.

**SFX:** Warm sustained chord resolves. Silence on the hold.

---

## Production Architecture

```
videos/pitch-deck/
├── index.html                    root — VO + underscore + beat orchestration
├── DESIGN.md                     brand reference
├── SCRIPT.md                     narration text
├── STORYBOARD.md                 THIS FILE
├── transcript.json               word-level timestamps (Step 5)
├── narration.wav                 TTS audio (Step 5)
├── capture/                      captured website data
│   ├── screenshots/
│   ├── assets/
│   └── extracted/
└── compositions/
    ├── beat-1-hook.html
    ├── beat-2-problem.html
    ├── beat-3-solution.html
    ├── beat-4-process.html
    └── beat-5-cta.html
```
