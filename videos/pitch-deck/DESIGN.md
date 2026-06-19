# Design System

## Overview

Operation Forge is a dark, cinematic enterprise pitch deck with a navy-and-gold palette. The layout uses a fixed 38/62 split-column grid across all 8 slides — left column for headlines and eyebrow labels, right column for structured content (lists, tables, grids). Typography is large and confident with tight letter-spacing on headlines. The overall feel is Stripe-meets-McKinsey: technically precise but visually premium. No images — pure typography and structured data.

## Colors

- **Primary Surface**: `#0A2540` (Navy) — deep background across all slides
- **Surface Gradient**: `#102C4A` → `#0A2540` → `#081D32` — subtle vertical gradient
- **Accent Gold**: `#F5A623` — highlights, active states, key numbers, gold rule bars
- **Accent Gold Dim**: `#C4841A` — secondary gold for borders
- **Primary Text**: `#E8EEF4` — headlines and key content
- **Muted Text**: `#93ABC2` — descriptions and supporting copy
- **Dim Text**: `#6E8FB2` — eyebrow labels, metadata, counters
- **Rule/Border**: `#1E3A5A` — thin 1px dividers between items and columns

## Typography

- **Primary**: Noto Sans SC (300-700). All Chinese text, headlines at 56-70px weight 600, body at 15-18px.
- **Secondary**: IBM Plex Sans (300-600). Eyebrow labels at 9-10px, all-caps, letter-spacing 0.15-0.22em.
- **Heading Scale**: H1 70px (cover only), H2 56px (all other slides), body 15-18px.
- **Distinctive**: Eyebrow labels use extreme letter-spacing (0.22em) and uppercase transform.

## Elevation

Flat design with depth created through color layering, not shadows. 1px solid borders at `#1E3A5A` define all structural boundaries — column dividers, list item separators, grid cells. The only elevated element is the cover-note card which uses `backdrop-filter: blur(6px)` with a semi-transparent background. Gold-bordered focus strips use a linear gradient from `rgba(245,166,35,0.16)` to `rgba(245,166,35,0.03)`.

## Components

- **Split-Column Slide**: Fixed 38/62 grid. Left: eyebrow + headline + sub + meta. Right: structured content.
- **Gold Rule Bar**: 28x2px gold accent bar above headlines.
- **Numbered Item List**: Vertical list with number + 2px bar + title/desc. Gold bar for highlighted items.
- **Stage Row**: Three-column grid (label / name+desc / duration) with 1px bottom borders.
- **System Grid**: 3x2 grid with 1px gap borders, each cell has gold SYS number + name + description.
- **Compare Table**: Three-column table with gold-highlighted "Us" column.
- **Stat Row**: Three equal-width stats with gold large numbers and dim labels.
- **Gold Focus Strip**: Gold-bordered callout with gradient background for key judgments.

## Do's and Don'ts

### Do's
- Use the gold accent sparingly — only for the most important element per slide
- Maintain the 38/62 column split for visual consistency
- Use 1px borders at `#1E3A5A` for all structural separation
- Keep eyebrow labels at 9-10px, all-caps, high letter-spacing

### Don'ts
- Do not use any color outside the navy/gold/white palette
- Do not use drop shadows or box-shadows — depth comes from borders and color shifts
- Do not use images or illustrations — this is a pure typography deck
- Do not use rounded corners — all elements are sharp-edged
