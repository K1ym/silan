---
name: Silan (Draft Anchor — Pending Art Direction Selection)
description: One shared desk for people and Silan — quiet conversation growing into living co-authored pages and proportionate confirmation slips, never a nested admin console.
colors:
  canvas: "#F7F5F0"
  surface: "#FFFFFF"
  surface-subtle: "#EFECE5"
  ink-primary: "#1C1A17"
  ink-secondary: "#5C564E"
  ink-muted: "#847D73"
  brand-accent: "#1D5E96"
  accent-on-solid: "#FFFFFF"
  border-hairline: "rgba(28, 26, 23, 0.10)"
  semantic-confirm: "#9A5B13"
  semantic-danger: "#B43B2F"
  dark-canvas: "#151412"
  dark-surface: "#1E1C19"
  dark-ink: "#F2EFEA"
typography:
  display:
    fontFamily: '"Noto Serif SC", "Songti SC", "Newsreader", Georgia, serif'
    fontSize: "1.75rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  body:
    fontFamily: '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "IBM Plex Sans", system-ui, sans-serif'
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.65
  meta:
    fontFamily: '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace'
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  control: "8px"
  sheet: "12px"
  slip: "6px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "40px"
components:
  primary-action:
    backgroundColor: "{colors.ink-primary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
    height: "36px"
  confirmation-slip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.slip}"
    padding: "16px 20px"
---

# Design System: Silan (Upstream Anchor · Draft)

> **Status**: Upstream anti-slop design anchor (draft). Exact visual tokens above will be locked to the winning Art Direction once Lev chooses among the three original concepts in `/tmp/silan-art-direction-lab/` (1. Tactile Editorial Desk / 2. Architectural Monograph / 3. Frameless Living Surface) and approves token migration in `packages/ui/src/foundation/tokens.css`.

## Overview

**Creative North Star: "Shared Living Desk"**

People and Silan share the same desk and the same living workpiece. Conversation is not trapped in a noisy messaging silo, and documents are not buried in nested SaaS boxes: quiet dialogue unfolds naturally into an editable sheet, while permissions appear as thin, proportionate slips clipped to the edge of the work rather than heavy modal walls.

We explicitly reject two failure modes observed in earlier iterations:

1. **Four-app collage in a Tailwind Zinc/shadcn shell**: Stitching Claude-style chat, Craft-style thick-bordered cards, and Linear-style settings inside `#FFFFFF / #FAFAFA / #141414` + ubiquitous `1px` gray boxes produces an unmistakable "imitation" look with no visual soul of its own.
2. **Backend-route form dumping**: Exposing internal cognition experiments (`Memory 2.0`, 2-choice preference samplers, graph edge counts, cross-domain analogy forms) as card-inside-card stacks causes immediate visual fatigue and breaks narrow viewports.

**Key Characteristics:**
- **Original material & spatial grammar**: Choose one authored world (warm editorial desk, borderless architectural monograph, or frameless living surface) and commit end-to-end across every screen.
- **Content dominance (>= 65%)**: Primary documents and active dialogue occupy the vast majority of pixels; chrome recedes to quiet edges.
- **Zero nested boxes**: Prefer optical tonal steps, generous whitespace, typography scale, and hairline rules over cards inside cards.
- **Single disciplined brand accent**: Frozen Canon C-B forget-me-not geometry (`packages/ui/logo/`) paired with one restrained accent hue reserved for true focus and active intent.

## Colors

Tokens stay semantic and dual-mode (light and dark), never relying on pure `#000000` dark traps, neon cyan/violet glows, or default Tailwind Zinc grays.

### Named Rules

- **The Single Focal Accent Rule.** At least 90% of any viewport remains calm ground and ink. The brand accent marks active intent, the frozen Silan mark, or one decisive call to action — never decorative pills, icon tiles, or card borders.
- **The No-Box-Nesting Rule.** Never stack a bordered card inside a bordered card on a tinted box. Separate sibling sections with spacing (`24px–40px`) or a single hairline divider (`1px solid var(--border-hairline)`).
- **The Honest State Contrast Rule.** Confirmed, waiting, and interrupted states must read cleanly through both copy and >= 4.5:1 contrast without relying on pulsing status dots or color-only badges.

## Typography

Break flat 14px uniform `Inter` typography (flagged as `overused-font` by the deterministic detector in `packages/ui/src/foundation/tokens.css:4`). Pair an intentional Chinese + Latin display voice with a calm reading body and tabular numerals for dates, budgets, and counts.

### Hierarchy

- **Document / Page Display** (`24px–32px`, tight line-height `1.2–1.25`, crisp CJK + Latin contrast): Anchors the active artifact or space title immediately.
- **Reading Body** (`15px`, line-height `1.65–1.75`, max measure `62–68ch`): Comfortable sustained reading and co-authoring.
- **UI Control & Metadata** (`13px–14px` controls, `12px` minimum for true metadata): Never drop functional UI text below `12px`.

## Layout

### Four-Viewport Acceptance Iron Law

Every screen and prototype must be verified at real pixel rendering (`@2x`, zero horizontal overflow, zero clipped actions):

| Viewport | Class | Spatial Rule |
| :--- | :--- | :--- |
| `1440×900` | Desktop | Unmistakable primary focus (artifact or conversation) with quiet companion rail/pane; >= 65% real work content. |
| `820×1180` | Tablet | Clean single-stage or collapsible companion layout; no cramped 3-column squeeze. |
| **`700×1120`** | **Foldable Gap Band (`640–767px` CSS, matching `1250×2000` foldable devices)** | **First-class layout target**: zero clipped right-edge buttons, zero floating bottom dock covering content, zero trapped Base UI backdrop portals, clear single-column rhythm with effortless switch between dialogue and artifact. |
| `390×844` | Mobile | Thumb-safe controls (`>= 44px` hit target), zero horizontal overflow, shortened unambiguous labels. |

## Elevation & Depth

Flat by default. In-flow content sits directly on the surface through tonal shifts, spacing, and hairlines. Reserve elevation shadows strictly for transient layers that genuinely float above work (command bar, popover, confirmation sheet). Never use `backdrop-filter: blur(...)` as fake glassmorphism (enforced by Gate v2 CSS policy in `docs/design/DESIGN_SYSTEM.md`).

## Shapes

Use border-radius as a deliberate hierarchy signal rather than stamping `rounded-2xl` everywhere:
- Large editorial surfaces / sheets: sharp or restrained (`0px–12px`) according to the chosen Art Direction.
- Interactive controls: crisp `6px–8px`.
- Avoid pill-soup rows where every filter, tag, and button shares an identical rounded pill outline.

## Components

Core signatures that distinguish Silan from generic chat/SaaS templates:

1. **Co-Authored Artifact Surface**: Editable human prose and structured blocks sit cleanly on paper/canvas with quiet attribution for Silan's edits (no loud colored stripes across paragraphs).
2. **Proportionate Confirmation Slip**: Scoped, in-flow approval displaying exact actor, target scope, duration (`仅本次` / `至撤销` / finite term), and two literal actions (`允许本次写入` / `暂不修改`). Collapses to a single quiet receipt line once decided.
3. **Two-Line Honest Receipt**: Separates "already saved" from "remaining / interrupted" truthfully — never collapses partial or unknown runs into `已完成`.
4. **Quiet Navigation & Single Settings Entry**: Daily spaces, active documents, and Today follow-ups only; Settings (with first-screen model API Key setup) lives in one calm, non-intrusive entry.

## Do's and Don'ts

### Human Aesthetic Veto Redlines (Instant Reject)

1. **Content ratio < 65% or card-inside-card nesting**: Reject any screen where borders, sidebars, toolbars, and nested wrappers outnumber actual human work.
2. **Engineering jargon or instructional subtitle manuals**: Reject any visible `S2`, `Memory 2.0`, `409`, `入链/出链`, `常青沉淀`, `2 选 1 小样`, `演练`, `模块完好`, 6-dot debug theme swatches, or explanatory paragraphs pasted beneath headings.
3. **Fixture-only beauty (`?preview=1` illusion)**: Reject any surface that looks curated only with demo seeds while breaking or collapsing on a neutral cold start.

### Do:
- **Do** run `.agents/skills/impeccable/scripts/impeccable detect` (both static source and live rendered DOM) alongside manual screenshot review at `1440`, `820`, `700`, and `390`.
- **Do** lead with the active document or task and delete subtitles before rewriting them.
- **Do** preserve Ring-0 Canon C-B logo geometry (`packages/ui/logo/`) without distortion or exposing the full 5-petal flower.

### Don't:
- **Don't** fall back to `Inter` + Tailwind Zinc `#FAFAFA` + `1px` gray card grids + 5-icon floating pill docks.
- **Don't** decorate headings with rounded-square icon tiles, uppercase eyebrow chips, or pulsing status dots.
- **Don't** invent claims, fake metrics, or silent permission upgrades in UI copy.
