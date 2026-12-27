---
name: Silan — Route A · Warm Pearl & Liquid Frosted Glass
description: Warm pearl canvas (#F6F5F2) and volcanic obsidian dark (#0B0C0F / #14171D / #191D26) with pure solid paper sheets (#FFFFFF / #14171D), liquid frosted glass strictly confined to floating control chrome, sapphire forget-me-not cobalt focus (#1D63ED / #2563EB), and mobile bottom thumb-zone horizontal navigation.
colors:
  canvas: "#F6F5F2"
  surface: "#FFFFFF"
  surface-recessed: "#ECEAE4"
  ink-primary: "#181714"
  ink-secondary: "#4A4740"
  ink-muted: "#5E5B54"
  brand-accent: "#1B5AE0"
  brand-accent-hover: "#174EC7"
  brand-accent-active: "#1342AD"
  accent-on-solid: "#FFFFFF"
  border-hairline: "rgba(24, 23, 20, 0.076)"
  glass-control-bg: "rgba(255, 255, 255, 0.76)"
  glass-control-border: "rgba(24, 23, 20, 0.085)"
  semantic-confirm: "#A66000"
  semantic-danger: "#C9353B"
  dark-canvas: "#0B0C0F"
  dark-surface: "#14171D"
  dark-surface-elevated: "#191D26"
  dark-ink: "#F3F4F6"
  dark-brand-accent: "#2563EB"
  dark-glass-control-bg: "rgba(22, 26, 36, 0.58)"
  dark-glass-control-border: "rgba(255, 255, 255, 0.08)"
typography:
  display:
    fontFamily: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
    fontSize: "1.625rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.022em"
  body:
    fontFamily: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
    fontSize: "0.95rem"
    fontWeight: 400
    lineHeight: 1.65
  meta:
    fontFamily: '"JetBrains Mono Variable", "SF Mono", ui-monospace, Menlo, Consolas, monospace'
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  control: "12px"
  sheet: "16px"
  slip: "14px"
  capsule: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "40px"
components:
  primary-action:
    backgroundColor: "{colors.brand-accent}"
    textColor: "{colors.accent-on-solid}"
    rounded: "{rounded.control}"
    height: "34px"
  confirmation-slip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.slip}"
    padding: "14px 18px"
---

# Design System: Silan (Route A · Warm Pearl & Liquid Frosted Glass)

> **Status**: Locked Production Art Direction (**路线 A · 珠光磨砂风** — Warm Pearl & Liquid Frosted Glass in Light Mode, Volcanic Obsidian `#0B0C0F / #14171D / #191D26` in Dark Mode). Canonical machine tokens live in [tokens.css](packages/ui/src/foundation/tokens.css) and [tailwind-theme.css](packages/ui/src/foundation/tailwind-theme.css), enforced by Gate v2 ([DESIGN_SYSTEM.md](docs/design/DESIGN_SYSTEM.md)).

## Overview

**Creative North Star: "Luminous Pearl Desk & Quiet Floating Chrome"**

People and Silan share one tactile, full-viewport workspace with true desktop productivity proportions (`13.5px–14px` crisp shell chrome paired with `15px–15.5px` sustained reading prose). Documents rest on pure solid paper sheets above a warm pearl ground, while transient navigation and input controls float gently as translucent frosted glass islands.

We permanently ban three failure modes:
1. **Cold Zinc/shadcn admin shells (`#FAFAFA` + `1px` hard gray boxes)** and nested card-inside-card stacks.
2. **Glassmorphism smeared onto content**: blurring document sheets or chat prose destroys reading legibility and muddies contrast.
3. **Engineering leaks & AI clichés**: sparkle icons, neon purple/cyan glows, 6-dot debug swatches in user chrome, and internal protocol jargon (`S2`, `Memory 2.0`, `409`, `入链/出链`, `常青沉淀`, `2 选 1 小样`, `演练`, `模块完好`).

## Colors & Materials

### 1. Light Mode — Warm Pearl & Sculpted Paper
- **Base Canvas (`--color-bg-app` / `--background`)**: `#F6F5F2` — warm pearl ground that eliminates harsh clinical glare and cold gray fatigue.
- **Solid Paper Sheet (`--color-bg-surface` / `--color-bg-paper` / `--card`)**: `#FFFFFF` — 100% opaque reading and co-writing surface separated from pearl canvas via physical multi-layer diffuse shadow (`0 1px 2px rgba(24,23,20,0.04), 0 8px 24px -6px rgba(24,23,20,0.065)`) and an ultra-subtle `rgba(24,23,20,0.055)` edge rather than heavy `1px` dark gray borders.
- **Recessed Pearl Track (`--color-surface-recessed` / `--muted`)**: `#ECEAE4` — recessed capsule troughs and subtle secondary fills; paired ink tokens maintain `>= 4.6:1` WCAG AA contrast across every label and placeholder.
- **Floating Frosted Control (`--color-liquid-glass-bg`, `--glass-filter-control`)**: Restrained Apple HIG translucent pearl `rgba(255, 255, 255, 0.72)` over `blur(20px) saturate(1.45)` with an understated micro-hairline edge (`inset 0 1px 0 rgba(255,255,255,0.55), 0 0 0 0.5px rgba(20,20,20,0.06)`) — zero shiny silver chrome rings or candy gloss.

### 2. Dark Mode — Volcanic Obsidian Stratification
- **Base Canvas (`--color-bg-app` / `--background`)**: `#0B0C0F` — deep volcanic obsidian base (never pure `#000000` dead black, never muddy blue-brown gray).
- **Elevated Paper Sheet (`--color-bg-surface` / `--card`)**: `#14171D` (lifted interactive & user bubble `#191D26` / `#1B1F2A`) with a crisp `1px` top specular highlight (`inset 0 1px 0 rgba(255,255,255,0.075), 0 12px 32px -8px rgba(0,0,0,0.55)`).
- **Floating Obsidian Frosted Control (`--color-liquid-glass-bg`, `--glass-filter-control`)**: Restrained translucent obsidian `rgba(20, 23, 30, 0.72)` over `blur(22px) saturate(1.4)` with a quiet `inset 0 1px 0 rgba(255,255,255,0.10)` top edge and `rgba(255,255,255,0.06)` hairline — letting real underlying content breathe through without glowing silver rings.

### 3. Sapphire Forget-Me-Not Cobalt Focus
- **Default Brand Accent (`--color-accent-solid`)**: Clean satin-matte cobalt — Light `#1D63ED` (hover `#1854CC`, active `#1447B3`) / Dark `#2563EB` (hover `#2F6CEB`, active `#1D4ED8`), foreground `#FFFFFF`, with at most a quiet micro top edge (`inset 0 1px 0 rgba(255,255,255,0.14)` — zero candy water-drop gloss).
- **Single Focal Discipline**: Over 92% of every viewport remains calm pearl/obsidian ground and ink. Sapphire cobalt is reserved for the frozen Ring-0 Canon C-B quarter forget-me-not mark ([packages/ui/logo/](packages/ui/logo/)), primary confirmation verbs (`允许本次`, `合并两版`, `保存`), active circular send buttons, and active toggle/outline indicators. Optional presets (`obsidian-ink`, `silan-cerulean`, etc.) remain selectable via `[data-accent]`.

### 4. Apple Liquid Glass Iron Law (Control Layer Only)
- **Strict Layer Separation**: True Optical Liquid Glass (`--glass-filter-control`, `--glass-filter-overlay`, `.silan-liquid-glass`, `.silan-liquid-glass-pill`, `.silan-liquid-glass-overlay`, and aliases `.silan-glass-control` / `.silan-glass-overlay`) is **permitted exclusively on floating control chrome**:
  1. Floating rounded sidebar island (`Sidebar` `variant="floating"`)
  2. Segmented control capsules (`SegmentedControl` + `.silan-liquid-active-pill`)
  3. Floating prompt/composer capsule & inline confirmation slip (`PromptBar` / `Composer` / floating `ApprovalCard` `variant="slip"`)
  4. Global `⌘K` command palette (`CommandDialog`)
  5. Text-selection formatting bubble (`FloatingFormatToolbar`) and transient `Popover` / `Menu` / floating `RightInspector` islands
  6. Mobile bottom thumb dock (`MobileBottomThumbDock` & `MobileCleanHeader` action pill)
- **Content Layer 100% Solid**: Document sheets, content cards, settings panels, and conversation prose are **100% opaque solid surfaces**.
- **Accessibility Fallback & Gate v2 Enforcement**: Under `@media (prefers-reduced-transparency: reduce)`, all liquid glass utilities automatically fall back to high-contrast opaque pearl/obsidian surfaces (`backdrop-filter: none`). Gate v2 blocks any raw `backdrop-filter: blur(40px)` or `filter: blur(...)` outside semantic `--glass-filter-*` / `--blur-glass-*` tokens.

## Typography

- **Shell & Controls (`13px–14px`, line-height `18px–20px`, weight `500`)**: Crisp humanist CJK + Latin UI labels; **no UI label may drop below `11px`** (zero `10px` undersized micro-text).
- **Sustained Reading & Dialogue Prose (`15px–15.5px`, line-height `1.65–1.72`, measure `62–68ch`)**: Calm, unhurried rhythm for long-form co-writing and agent replies; optional editorial serif (`--font-reading-serif`) and tabular monospace (`--font-mono`) selectable in the document inspector.
- **Display & Artifact Titles (`20px–28px`, scale ratio `>= 1.25` over body, weight `600`, tracking `-0.02em`)**: Unmistakable document hierarchy without uppercase eyebrow kickers or instructional subtitle paragraphs.

## Layout, Page-Group Matrix & Mobile Bottom Thumb Zone

### Page-Group 1:1 Anatomy Matrix

| Group | Reference Craft | Route A Surface Contract |
| :--- | :--- | :--- |
| **G1 · Standalone Dialogue & Slip** | ChatGPT / Codex × Route A | Full-height calm pearl/obsidian stream: lifted white/obsidian user bubble, frameless assistant prose, single-line silent tool trace (`✓ 已核对 3 项营业时间 · 0.4s`), 8-ray staggered `ThinkingLoader`, inline ceramic `ApprovalCard` (`variant="slip"`), single-line `HonestReceipt` with underlined `撤回`, and floating frosted `PromptBar` capsule with human-readable model selector (`Claude Sonnet 4.5 ⌄`). |
| **G2 · Living Co-Authored Document** | Craft / Notion × Route A | Solid `#FFFFFF` / `#14171D` paper sheet with atmospheric cover header, liquid frosted `FloatingFormatToolbar` (`B / I / H2 / 链接 / 批注 / 问 Silan`), 3px cobalt `HumanEditCallout` (`你刚手改 · 已保留`), zero-red/green `InlineMergeStrip` (`合并两版 / 保留我的 / 忽略`), compact `DecisionQueue`, and floating frosted `RightInspector` (`样式 \| 大纲`, 4 paper backdrop rings, 3 `Aa` typography tiles, cobalt-dot vertical outline). |
| **G3 · Document Gallery & Today** | Craft / Things 3 × Route A | Tactile `ContentCard` gallery featuring recessed warm-mineral studio wells with crisp miniature floating paper top-sheets (`sage-wash`, `mist-wash`, `warm-topography`, `twilight-ink` — zero thick 3px colored card borders, zero amateur SVG scribbles) paired with clean `Today` circular-checkbox rows. |
| **G4 · Infinite Space Canvas & Settings** | Apple / Craft Canvas × Linear Clarity | Dot-grid infinite canvas with live interactive budget/checklist cards and bottom frosted canvas bar; 2-column calm Settings featuring `ModelKeySetupCard` (`Anthropic \| OpenAI \| Gemini` segmented switch, model dropdown, masked key input, `测试` / cobalt `保存`, green vault dot `已加密保存在本机保险库`) and badge-free `MemoryPlainRow` list with quiet hover delete. |
| **G5 · Foldable & Mobile Thumb Zone** | iOS Liquid Frosted Thumb Ergonomics (`<= 767px`) | **Top horizontal tabs permanently moved down to the bottom thumb zone**: `MobileCleanHeader` renders only left `[Silan Logo + 空间切换 ⌄]` and right circular frosted `•••` (`0` top tabs). `MobileBottomThumbDock` anchors a slim floating frosted `向 Silan 提问...` input capsule above a frosted horizontal icon+label segmented capsule `[ 文稿 \| 对话 \| 文档 \| 今日 ]` plus a detached circular frosted settings button (`>= 44px` hit targets, `env(safe-area-inset-bottom)`). |

### Four-Viewport Acceptance Iron Law

| Viewport | Class | Spatial & Ergonomic Rule |
| :--- | :--- | :--- |
| `1440×900` | Desktop | Floating frosted sidebar island + dominant primary stage (`>= 65%` work pixels) + optional floating companion inspector/chat; `0px` horizontal overflow. |
| `820×1180` | Tablet | Single primary stage with collapsible drawer/inspector; zero cramped 3-column squeeze. |
| **`700×1120`** | **Foldable (`640–767px` CSS)** | **Bottom thumb dock active**: `MobileCleanHeader` at top + `MobileBottomThumbDock` at bottom; zero clipped right-edge buttons, zero lingering `[data-base-ui-inert]` portals. |
| `390×844` | Mobile | **Bottom thumb dock active**: 44px thumb-safe controls, crisp 2-character Chinese segment labels (`文稿 / 对话 / 文档 / 今日`), `0px` horizontal overflow. |

## Do's and Don'ts

### Do:
- **Do** keep `packages/ui/logo/` Ring-0 Canon C-B quarter forget-me-not SVGs byte-for-byte untouched and render them via `SilanLogo` (never invent generic cubes or AI sparkle stars).
- **Do** confine frosted glass strictly to `.silan-glass-control` / `.silan-glass-overlay` floating chrome while keeping all paper sheets, cards, and prose 100% solid.
- **Do** verify every surface with `.agents/skills/impeccable/scripts/impeccable detect` (zero primary `low-contrast`, `undersized-ui-text`, `nested-cards`, or `cramped-padding` findings) and `@2x` Chromium captures across `1440×900`, `700×1120`, and `390×844`.

### Don't:
- **Don't** put horizontal view-switching tabs at the top of mobile/foldable screens (`<= 767px`) or revert to an unlabeled 5-icon bottom bar.
- **Don't** nest bordered cards inside bordered trays, add 3px colored outer frames to `ContentCard`, or use red/green developer diff stripes for prose co-writing merges.
- **Don't** write raw hex colors, raw `backdrop-filter: blur(40px)`, `filter: blur(...)`, `100vh`, or `< 11px` text in component styles.
