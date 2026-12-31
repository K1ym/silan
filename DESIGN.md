---
name: Silan — Craft Luminous Neutral × 丝绒勿忘我 (Velvet Forget-Me-Not)
description: Single source of truth for Silan's visual system. Luminous neutral paper (#FFFFFF / #F4F4F5) in Light Mode and restrained deep-sapphire velvet graphite (#12151F / #171B26 / #1C202E) in Dark Mode, anchored by Velvet Forget-Me-Not Cobalt (#164CE0 / #123EC2 / #2F6BFF), 4-role aligned typography (Syne · Cormorant Garamond · System/Inter Variable · JetBrains Mono Variable), strict 4/8pt spacing, 12px type floor, and platform-native material adaptation (never locked globally to Liquid Glass).
colors:
  app: "#FFFFFF"
  studio: "#F4F4F5"
  surface: "#FFFFFF"
  recessed: "#F5F5F6"
  ink-primary: "#1A1A1D"
  ink-secondary: "#52525A"
  ink-muted: "#6C6C75"
  brand-accent: "#164CE0"
  brand-accent-hover: "#123EC2"
  brand-accent-active: "#0E319E"
  brand-accent-soft: "#EBF1FF"
  brand-accent-text: "#123EC2"
  accent-on-solid: "#FFFFFF"
  border-hairline: "rgba(0, 0, 0, 0.065)"
  semantic-confirm: "#A05200"
  semantic-danger: "#C82820"
  semantic-success: "#157347"
  dark-app: "#12151F"
  dark-studio: "#171B26"
  dark-surface: "#1C202E"
  dark-recessed: "#222736"
  dark-ink: "#F2F4F9"
  dark-brand-accent: "#2F6BFF"
  dark-brand-accent-hover: "#477EFF"
  dark-brand-accent-text: "#9BB8FF"
typography:
  wordmark:
    fontFamily: '"Syne", -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
    usage: "SILAN wordmark & THE AGENTIC OS eyebrow only (replaces legacy Outfit)"
  editorial:
    fontFamily: '"Cormorant Garamond", "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC Variable", "Noto Serif SC", Georgia, serif'
    usage: "Welcome headline, empty-state awakening line, space & document display titles (>= 24px)"
  ui:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Silan Sans Variable", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Noto Sans SC", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif'
    scale: "display 24/32 · title 18/24 · heading 15/22 · body 15/24 · ui 14/20 · caption 13/18 · micro 12/16 (strict 12px floor)"
  mono:
    fontFamily: '"JetBrains Mono Variable", "SF Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace'
    usage: "Code blocks, tool traces, SHA digests, tabular/timestamp metadata (replaces legacy IBM Plex Mono)"
spacing:
  scale: "4px / 8px / 12px / 16px / 24px / 32px / 48px"
  tokens: "--space-1 .. --space-12"
rounded:
  sm: "8px"
  control: "12px"
  card: "16px"
  pill: "9999px"
icons:
  sizes: "sm 14px / md 16px / lg 20px"
  strokeWidth: "1.75 default / 2 emphasis"
motion:
  easing: "cubic-bezier(0.16, 1, 0.3, 1)"
  durationFast: "160ms"
  durationBase: "280ms"
---

# Design System: Silan (Craft Luminous Neutral × 丝绒勿忘我 / Velvet Forget-Me-Not)

> **Single Source of Truth**: This document is maintained solely by the Silan frontend workspace and stays strictly synchronized with [`packages/ui/src/foundation/tokens.css`](packages/ui/src/foundation/tokens.css), [`packages/ui/src/foundation/tailwind-theme.css`](packages/ui/src/foundation/tailwind-theme.css), and the AST-verified machine manifest [`docs/design/ui-manifest.json`](docs/design/ui-manifest.json) enforced by Gate v2 ([`docs/design/DESIGN_SYSTEM.md`](docs/design/DESIGN_SYSTEM.md)).

## 1. Brand Aesthetic Soul: 丝绒勿忘我 (Velvet Forget-Me-Not)

Silan's visual soul is **丝绒勿忘我 (Velvet Forget-Me-Not)**: neither neon SaaS blue nor flat utilitarian gray, but a deep, tactile, low-glare velvet cobalt paired with luminous pure-white paper, whisper `1px hairline` rules, and neoclassical museum light.

- **Hall (`silan.io`) vs. Study (`app.silan.io`)**: The website is the ceremonial hall; the product is the daily study. Both share the exact Velvet Forget-Me-Not DNA—cobalt focus (`#164CE0` / `#123EC2`), 4-role aligned typography, curated neoclassical & velvet oil paintings, hairline editorial slips, and `cubic-bezier(0.16, 1, 0.3, 1)` deceleration—while respecting long-session ergonomics.
- **Study Boundaries**: Never flood daily writing or reading canvases with saturated blue backgrounds; never place paintings underneath editable prose; never blur document sheets or chat transcripts; never use `< 12px` micro-text or raw protocol jargon (`409`, `S2`, internal fiber IDs).

### Locked Brand Copy & Awakening Language
- **Primary Declaration**: `去触碰你本该拥有的一切。` (`Reach everything meant for you.`)
- **Empty-State Awakening Line**: `Silan，暂且这么叫你。`
- **Category Subtitle**: `THE AGENTIC OS`
- **Frozen Brand Emblem**: Ring-0 Canon C-B quarter forget-me-not SVGs in [`packages/ui/logo/`](packages/ui/logo/), rendered exclusively through `SilanLogo` (geometry permanently unchanged; used for OS brand identity in sidebars, welcome stage, mobile nav, and favicons—distinct from live companion avatars).

---

## 2. Colors, Contrast & Platform-Native Material Philosophy

### Light Mode — Craft Luminous Neutral + Velvet Forget-Me-Not
- **Surfaces**: Pure white paper & floating panels (`--color-bg-surface: #FFFFFF`), neutral studio desk (`--color-bg-studio: #F4F4F5`), quiet recessed fills (`--color-bg-recessed: #F5F5F6`), whisper hairline (`--color-border-hairline: rgba(0, 0, 0, 0.065)`).
- **Velvet Forget-Me-Not Accent (Website-Aligned, WCAG Verified)**:
  - `--color-accent-solid: #164CE0` (`#FFFFFF` foreground = **6.68:1** AA+)
  - `--color-accent-hover: #123EC2` (`#FFFFFF` foreground = **8.42:1** AAA)
  - `--color-accent-active: #0E319E`
  - `--color-accent-soft: #EBF1FF` + `--color-accent-text: #123EC2` (**7.43:1** AAA)
- **Single Focal Discipline**: Over 92% of every working viewport remains calm neutral paper and ink (`#1A1A1D / #52525A / #6C6C75`). Velvet Cobalt is reserved for `SilanLogo`, primary confirmation verbs (`允许本次操作`, `保存`), active send buttons, and active calendar/navigation indicators.

### Dark Mode — Restrained Deep-Sapphire Velvet Graphite
- **Surfaces**: Subtle velvet-graphite stratification (`--color-bg-app: #12151F`, `--color-bg-studio: #171B26`, `--color-bg-surface: #1C202E`, `--color-bg-recessed: #222736`)—quiet enough for multi-hour reading while carrying unmistakable kinship with `silan.io`'s midnight velvet sapphire.
- **Accent**: `--color-accent-solid: #2F6BFF` (`#FFFFFF` foreground = **4.50:1** AA), `--color-accent-hover: #477EFF`, `--color-accent-text: #9BB8FF` (**8.72:1** AAA).

### Material Philosophy — Paper & Hairline Core, Platform-Native System Capabilities
**Silan is NEVER globally locked into Liquid Glass or any single OS translucent trend.**

1. **Universal Core Material (All Platforms & All Reading/Writing Surfaces)**:
   - Solid luminous paper (`#FFFFFF` / `#1C202E`), `1px hairline` rules, calm tonal surfaces, and minimal single-layer depth define Silan across Web, desktop, and mobile.
   - All document sheets, cards, approval slips, settings dialogs, welcome/entry forms, and conversation streams remain **100% crisp opaque or clean atmospheric surfaces**—never frosted boxes.
2. **Native Platform Capability Adoption (iOS / macOS / Platform-Specific Shells)**:
   - When building native **iOS / macOS** apps (or iOS-convention mobile navigation shells via Konsta UI v5.6 `<Glass>` / `<Tabbar>`), Silan may **selectively invoke the host OS's native system material layer** (such as iOS 26 Liquid Glass / `UIVisualEffectView`) strictly on floating system control chrome (bottom navigation docks, floating studio pills, corner controls).
   - On Web, Windows, Linux, and Android—or wherever native system glass is absent—controls gracefully stay crisp solid translucent/tonal surfaces without forcing artificial glass decoration.
   - Light-mode floating controls (including the Dynamic Island) are **never black**.
   - `@media (prefers-reduced-transparency: reduce)` drops all backdrop filters to crisp solid surfaces automatically.

---

## 3. Spatial Grid, 4-Role Typography, Radii & Icons

### Strict 4/8pt Spacing System (`0` Off-Grid Tolerance)

| Token | Value | Tailwind Utility | Role |
| :--- | :--- | :--- | :--- |
| `--space-1` | `4px` | `1` | Tight icon-to-label pairing, segmented control padding |
| `--space-2` | `8px` | `2` | Button groups, inline badges, compact list rhythm |
| `--space-3` | `12px` | `3` | Symmetric 3-column desktop gutters, card grid gap, input padding |
| `--space-4` | `16px` | `4` | Mobile page horizontal padding, card/slip body padding |
| `--space-6` | `24px` | `6` | Primary section separation, dialog container padding |
| `--space-8` | `32px` | `8` | Desktop page horizontal margin, major group breaks |
| `--space-12` | `48px` | `12` | Standard desktop header height, primary action inputs |

### 4-Role Aligned Typography DNA (Website-Aligned · Legacy `Outfit` & `IBM Plex Mono` Retired)

All bundled offline Latin `.woff2` assets live in [`packages/ui/src/foundation/fonts/`](packages/ui/src/foundation/fonts/) (`155KB` combined, zero external CDN) and inherit historical Silan typography discipline: **strict Latin `unicode-range` isolation** (never intercepting CJK ideographs or color emoji), **restrained `400 / 500` primary weight cadence** (`600` reserved for deliberate anchors), and zero synthetic faux-bolding.

| Role | Token | Self-Hosted Asset / Stack | Scope |
| :--- | :--- | :--- | :--- |
| **1 · Wordmark** | `--font-wordmark` | `Syne` `500 / 600` (`syne-latin-500.woff2`, `syne-latin-600.woff2`, `28KB`) | `SILAN` wordmark & `THE AGENTIC OS` eyebrow only (replaces legacy `Outfit`) |
| **2 · Editorial Serif** | `--font-editorial` | `Cormorant Garamond` `400–700` (`cormorant-garamond-latin-wght.woff2`, `39KB`) + `local()`-first CJK fallback (`Songti SC` / `STSong` / `Noto Serif CJK SC` / `Source Han Serif SC` → `@fontsource-variable/noto-serif-sc` via [`scripts/vite-cjk-fonts.ts`](scripts/vite-cjk-fonts.ts)) | `>= 24px` ceremonial anchors only (`WelcomeView`, empty chat awakening line, space & paper titles); **0 KB** CJK webfont download on macOS & Noto-Linux, emoji-safe (`U+1F000–1FFFF` stripped), `400–700` weight-clamped, `font-display: swap`; never applied to `<= 15px` controls or tables |
| **3 · UI & Prose Sans** | `--font-ui` / `--font-display` | System-first (`-apple-system`, `SF Pro`) + `Silan Sans Variable` (`inter-latin-wght-normal.woff2`, `48KB`, `400–700`) + `PingFang SC / Noto Sans CJK SC / Segoe UI / Microsoft YaHei` | Preserves native `SF Pro` on macOS/iOS while giving Windows & Linux crisp Latin/tabular metrics |
| **4 · Code & Metadata Mono** | `--font-mono` | `JetBrains Mono Variable` `400–700` (`jetbrains-mono-latin-wght-normal.woff2`, `40KB`) + `SF Mono / ui-monospace` | Code blocks, tool traces, SHA digests, timestamps, tabular metadata (replaces legacy `IBM Plex Mono`) |

### 7-Step Semantic Type Scale (`12px` Strict Floor)

| Token / Utility | Size / Line-Height | Weight | Role |
| :--- | :--- | :--- | :--- |
| `text-display` | `24px / 32px` | `600` / `700` | Page titles, paper title, Welcome headline (mobile) |
| `text-title` | `18px / 24px` | `600` | Section headers, mobile inset group headers, active date heading |
| `text-heading` | `15px / 22px` | `600` | Card titles, dialog headers, H3 headings |
| `text-body` | `15px / 24px` | `400` | Long-form paper prose, full-page Silan replies, mobile list rows |
| `text-ui` | `14px / 20px` | `400` / `500` | Inputs, list labels, approval body, default interactive controls |
| `text-caption` | `13px / 18px` | `400` / `500` | Desktop sidebar navigation, buttons, tool traces, secondary prose |
| `text-micro` | `12px / 16px` | `400` / `500` | Timestamps, revisions, shortcuts, metadata (**hard 12px floor**) |

- **`tailwind-merge` Safety**: [`packages/ui/src/lib/cn.ts`](packages/ui/src/lib/cn.ts) registers all 7 font-size utilities and custom radii via `extendTailwindMerge` so foreground text-color tokens (`text-solid-fg`, `text-accent-fg`) are never stripped when merged with semantic font sizes.

### Copy & Label Restraint
- **Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.**
- Omit explanatory subtitles directly beneath self-evident page or section headings, verbose empty-state paragraphs that restate the title or primary action, and duplicate badges when icons, spatial grouping, or interactive controls already communicate the state.
- Retain essential primary labels, live dynamic data (counts, timestamps, revisions, errors), and concise safety disclosures for irreversible or security-boundary actions (physical forget, withdraw share, conflict recovery, unconfigured runtime fallbacks).

### 4-Tier Radii & Single Elevation Iron Law

| Tier | Token | Value | Elevation Rule |
| :--- | :--- | :--- | :--- |
| **Tier 0 · Embedded** | `rounded-sm` | `8px` | Flat tonal surface (`bg-recessed`) or `1px hairline`, zero shadow |
| **Tier 1 · Controls** | `rounded-control` | `12px` | `bg-recessed` or single `--shadow-card` (never border + shadow together) |
| **Tier 2 · Floating Sheets & Slips** | `rounded-card` | `16px` | Pure `--shadow-paper` / `--shadow-card` **OR** pure `1px hairline` (never both; zero `hover:-translate-y` bounce) |
| **Tier 3 · Capsules & Floating Pills** | `rounded-pill` | `9999px` | Native OS control chrome or `--shadow-island-dock` |

### Unified 3-Tier Icon System ([`Icon.tsx`](packages/ui/src/components/Icon/Icon.tsx))
- **`size="sm"` (`14px`)**: Inline metadata, small buttons, tree children, tool step glyphs.
- **`size="md"` (`16px`)**: Primary navigation, toolbar icons, dialog close, send arrows.
- **`size="lg"` (`20px`)**: Mobile top bar icons, mobile dock tab icons, empty-state emblems.
- **Stroke weight**: `1.75` default; `2` reserved strictly for active tab icons, checkmarks, plus triggers, and send arrows.

---

## 4. Layout Architecture & Interaction Patterns

### Desktop (`>= 1024px`) — Craft macOS 26 Three-Column Floating Trio
- **Symmetric `12px` Spatial Rhythm**: Left floating sidebar (`256px` expanded ↔ `48px` collapsed icon dock via `⌘\` or top-right collapse toggle), center floating stage (`SpaceHomeView` / `PaperStudioView` / `CanvasWorkspaceView` / `TodayView` / `KnowledgeSpaceView` / `BotsView` / `SilanDock mode="page"`), and detached floating right companion (`FloatingSidePanel` / docked `SilanDock`), all floating as `rounded-card bg-surface` panels over neutral `--color-bg-studio`.
- **Left Floating Sidebar Anatomy**: Brand header + quick compose (`squarePen`) + collapse (`panelLeft`) → full-width tactile search bar (`⌘K`) → primary destinations (`Silan 对话` with live running/waiting indicator, `今天` with live day-of-month `24px` squircle badge, `Bot`) → `置顶` quick return with painted cover miniatures → expandable `空间` tree (built-in `知识库` + project spaces with `24px` cover squircles, `border-l` tree guide lines, hover `+` quick-create) → bottom OS status bar (`●` model/runtime status + 1-click theme toggle + settings).

### Mobile & Foldable (`< 768px`) — Craft × Muse × Native Mobile Control Layer
- **Home (`MobileHomeView`)**: Quiet bold `首页` header with direct Search & More triggers (no fake chevrons, no misleading `•••`), high-affordance inline pending approval strip when `pendingCount > 0`, `152×184px` portrait miniature carousel (`12px` floor), and inset list sections (`知识库`, `置顶`, `空间`).
- **Bottom Chrome**: Split floating bottom navigation (`首页 / 今天 / 知识库 / Bot` + detached circular Silan orb; invoking iOS 26 native glass where supported) on top-level screens; replaced by a single floating bottom Silan pill inside full-bleed title-free Studio screens (`PaperStudioView` / `CanvasWorkspaceView`) with floating corner controls.

### Welcome / Entry Stage (`WelcomeView`) — Extracted Velvet Forget-Me-Not Style
- **Extracts the Website Hero's Aesthetic DNA Without Duplicating Its Billboard Layout**: Uses `COVER_WELCOME_VELVET` (`丝绒勿忘我`, cascading forget-me-nots over open velvet cobalt sky) rather than repeating `silan.io`'s Act I Madonna poster.
- **Asymmetric Editorial Atelier Composition**: Places a restrained, left-aligned product entry flow directly in the natural open velvet sky on the left half—human-scale editorial serif heading (`去触碰你本该拥有的一切。`), bare `1px` bottom-hairline token input (zero frosted modal box, zero glass pill), and one crisp pure-white architectural CTA (`进入工作区 →`)—leaving the right half open for the oil light and forget-me-nots. On mobile (`< 768px`), the painting breathes cleanly across the top half with a vertical velvet veil anchoring the hairline entry flow below.

### Agentic OS Editorial Surfaces & Motion
- **Live Companion Avatar (`BotAvatar` / VelvetBoop)**: Built on MIT `boopface/lite` with a procedural Charlie-Sheen `细密微绒` (`material="flocked"`) velvet finish and semantic `--color-bot-*` Design Tokens in [`tokens.css`](packages/ui/src/foundation/tokens.css) (never hardcoded in app views). Enforces four strict invariants: permanently antenna-free (`antenna="false"`), crisp optical silhouette at `<= 36px` (no outer fuzz halo on 20–24px icons), calm steady forward gaze during `running` / `thinking` / `waiting` with zero spinning eyes (paired with subtle `.silan-bot-running` breathing that honors `prefers-reduced-motion`), and clear separation from the frozen Ring-0 Canon C-B `SilanLogo` brand emblem.
- **Editorial Approval Slip (`ApprovalSlip`)**: Pure luminous white paper (`bg-surface rounded-card border border-hairline`) divided into header / scope-bearing summary / hairline-separated action bar (`添加附言`, `暂不执行`, Velvet Cobalt `允许本次操作`)—never a heavy gray alert box and never a one-sided accent stripe inside a rounded box.
- **Tool Trace (`ToolTrace`)**: Silent vertical 1px timeline; omits redundant `"只读"` / `"可撤回"` badges on routine steps and surfaces `"需确认"` only when `effectClass === "irreversible"`.
- **Memory List & Zero-Blur Forget Dissolution**: Frameless `divide-y divide-hairline` rows with generous `py-4` vertical breathing room; clicking `遗忘` triggers `.silan-forget-row[data-forgetting="true"]` (pure `opacity + translate3d(0, -6px, 0) scale(0.985) + max-height` using `cubic-bezier(0.16, 1, 0.3, 1)`, zero `filter: blur`, backed by real `DELETE /api/memory/:id`).

### Curated Art Matrix (`apps/web/src/lib/covers.ts`)
- All covers ship offline as optimized WebP (zero external CDN), balancing Velvet Forget-Me-Not masterpieces (`加利利海上的风暴` Rembrandt 1633, `触碰与勿忘我`, `勿忘我花落`, `钴蓝圣女与勿忘我` Velázquez 1645) alongside neoclassical & impressionist light (`圣阿德雷斯花园` Monet 1867, `观海胜境` & `爱奥尼亚海风` Alma-Tadema, `吕根岛白垩崖` Friedrich 1818)—maintaining visual richness without over-indexing on any single motif.

---

## 5. Non-Negotiable Mechanical Gates

Every change under `packages/ui`, `apps/web`, or `DESIGN.md` must pass:
1. `node scripts/generate-ui-manifest.ts --check` & `node --test tests/design-system.test.ts` (Gate v2: zero raw hex outside `tokens.css`, zero `filter: blur`, zero raw `backdrop-filter: blur(...)`, zero `vh/dvh/svh/lvh`, valid WOFF2 signatures in `foundation/fonts/`).
2. **Zero-Hand-Rolling Form Gate** (`scanForbiddenRawJsxElements` in `scripts/design-system/ast-guard.ts`): Runtime `apps/web/src/**/*.tsx` cannot hand-roll raw `<input>`, `<textarea>`, `<select>`, `<dialog>`, `<datalist>`, `<* role="tablist">`, or fixed `<* role="status">` toast overlays—all interactive form, feedback, and canvas chrome must compose `@silan/ui`'s high-frequency catalog (`Input`, `Textarea`, `Combobox`, `SelectField`, `Tabs`, `Tooltip`, `Toast` / `Toaster`, `Badge`, `EmptyState`, `ErrorBanner`, `DiffView`, `Dialog`, `Drawer`, `InfiniteCanvas`).
3. **Single-Port Vendor Isolation Gate** (`CANONICAL_APP_ALLOWED_EXTERNAL_PACKAGES` & `CANONICAL_UI_VENDOR_PORT_SCOPES` in `scripts/design-system/schema.ts` + `import-graph.ts`): `apps/web/src/**` may import only `react`, `react-dom`, `zod`, `@fontsource-variable/*`, and workspace ports (`@silan/ui`, `@silan/contracts`); inside `packages/ui/src/**`, every swappable third-party UI vendor (`@base-ui/react`, `lucide-react`, `@xyflow/react`, `@tiptap/*`, `boopface`, `diff`, `streamdown` / `@streamdown/*`, `react-day-picker`, `@tanstack/react-table`, `konsta`) is strictly confined to its designated adapter directory so any future vendor swap stays bounded to its port.
4. `node --test tests/brand-boundary.test.ts tests/documentation.test.ts` & `npm run test:boundary` (4-Ring DAG, pure Props-Only `packages/ui`, `<= 1000` LOC ceiling).
5. `.agents/skills/impeccable/scripts/impeccable detect --json packages/ui/src apps/web/src` (`[]` zero warnings — blocks one-sided borders on rounded cards, low contrast, undersized text, nested bordered cards).
6. Strict 4/8pt spacing scan (`0` off-grid classes) and semantic typography scan (`0` arbitrary `text-[...px]` classes).
