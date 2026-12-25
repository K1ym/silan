# Silan Brand Identity & Visual Asset Guidelines

> **已归档（2026-12-24，Lev 指示）**：这是旧品牌规范的完整快照，其中的配色、字体、材质、动效、图标、音效与 Logo 叙事属于已退役前端，不再约束新设计。现行品牌规范只保留 Logo 几何与产品用语，见[品牌规范](../../brand/BRAND_GUIDELINES.md)。


> **Silan，暂且这么叫你。** — _Silan, as I will call you for now._
>
> Silan 与你维持值得延续的理解、经历和事情。她的记忆承接过去，判断回应当下，行动参与未来。
> *(Silan keeps the understanding, experiences, and work with you that are worth continuing. Her memory carries the past, her judgement answers the present, her actions take part in the future.)*

> **Frontend Asset Retirement & Active Scope (2026-12-24, Lev Directive)**
> - **Still Active (Frozen / Retained)**: §1 Brand Core & Voice boundaries, **§2 Ring-0 Canon C-B Forget-Me-Not Logo geometry invariants** (standalone Logo assets retained), and **§5 Canonical Product Terminology & Copy Discipline** (including live execution status copy & banned-term rules).
> - **Retained Standalone Logos (6 files)**: [silan-logo-cobalt.svg](../../../packages/ui/logo/silan-logo-cobalt.svg) · [silan-logo-quarter-glass.svg](../../../packages/ui/logo/silan-logo-quarter-glass.svg) · [silan-logo-mono.svg](../../../packages/ui/logo/silan-logo-mono.svg) · [favicon.svg](../../../apps/web/public/favicon.svg) · [favicon.ico](../../../apps/web/public/favicon.ico) · [apple-touch-icon.png](../../../apps/web/public/apple-touch-icon.png)
> - **Retired from Working Tree (Historical `fd0f6d0` Reference Only — DO NOT constrain future visuals or copy into new UI)**: §3 legacy color tokens, §4 legacy Web font implementation, §6 legacy CSS motion bindings, §7 Porcelain Totem component, §8 in-app icon component, §9 empty-state illustration component, §10 legacy Web sound cues, §11 deleted README non-logo banners (`readme-banner-{light,dark}.svg`), and §12 legacy `@silan/ui` / `apps/web` / `apps/ui-docs` integration guide.
> - **Design System v1 (Logo-Only) & Visuals TBD**: The 7-layer [Design System architecture & AI engineering constraints](../../design/DESIGN_SYSTEM.md) and manifest contract (`docs/design/ui-manifest.json`, `components: []`) are now established for the 6 retained Logos; **visual style, tokens, UI library selection, and production UI remain TBD and unimplemented**. Only working-tree source assets are retired; deployed `fd0f6d0` remains unchanged.

---

## 1. Brand Core & Visual Anchor

**Silan / Agentic OS / Memory · Judgement · Action**

- **One name, two responsibilities.** In the [product direction](../../PRODUCT_DIRECTION.md), Silan names the system that keeps the record of work and the native agent who works with you. The system reports what happened. She explains why it matters and suggests what to do next. Deployment choices belong in settings.
- **Voice and persona.** “Silan，暂且这么叫你。” The initial voice uses 她 / she. Leave room for people to shape how Silan speaks with them. Aim for **有理解力、有主见、有分寸**. Give the writer space, challenge a shaky assumption and speak up when a deadline changes.
- **Visual direction & exploration scope.** Evaluate composition, type, light and brand recognition independently of how easily people complete a task. Test a quiet workspace, a detailed result and a launch image against the [design principles](../design/DESIGN_PRINCIPLES.md). **Locked vs. explorable boundary**: only the Ring-0 Canon C-B logo geometry (§2) and canonical product terminology/copy guardrails (§5) are strictly frozen; the shipped `95%` achromatic ratio, single-cobalt-field cap, paper/glass material defaults and edge-only framing in §1/§3 are **`fd0f6d0` historical baselines** (that frontend is retired from the working tree) that independent visual exploration prototypes may intentionally challenge for Lev's review before updating this guide.
- **Visual Anchor (一句话视觉锚点)**: **右下角的一枚四分之一液态玻璃勿忘我** — *A quarter forget-me-not crafted in Liquid Glass, resting quietly in the bottom-right corner.*
  - **Forget-Me-Not (勿忘我)**: Memory—remembering what deserves to continue.
  - **Quarter-Crop in the Bottom-Right Corner**: While you work, Silan stays at the edge, never hijacking the center. Cropping to a quarter avoids the decorative clutter of a full 5-petal flower and creates architectural calm.
  - **Liquid Glass Petals**: Clear, light-transmitting, weightless presence—never opaque bloat or muddy gray blur.

---

## 2. Brand Architecture: Ring-0 Invariants × Ring-2 Variants

Mirroring Silan's software architecture, brand assets strictly separate **immutable structural invariants (Ring-0)** from **adaptable surface expressions (Ring-2)**.

### Ring-0 Brand Invariants (NEVER Change)

Icons, favicons, lockups, tray marks and motion follow **Canon C-B (Exact Twin-Circle Cordate)**. Standalone Logo assets are retained; the legacy React wrapper ([`SilanLogo.tsx`, `fd0f6d0` retired](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/SilanLogo.tsx)) has been retired from the working tree.

| Parameter | Exact Invariant | Notes |
| --- | --- | --- |
| Master Canvas | `1024 × 1024`, squircle `rx = 225.28` (`22%`) | Apple/desktop squircle harmony |
| Corner Anchor | `(896, 896)` = exact `7/8` (`87.5%`) | Fixed `12.5%` bottom-right margin |
| Petal Span | `576` = exact `9/16` (`56.25%`) | Exact breathing balance |
| Flower Eye Cutout | `r_eye = 1 / φ³ = 0.236068` (`135.98px`) | Golden ratio cube |
| Symmetry Step | `-72°` (`360° / 5`) | Exact 5-fold rotation around `(896, 896)` |
| Twin-Circle Crown | `r_L = 0.295`, centers `±0.205`, `y_L = 0.705`, saddle `r_S = 0.200` | Pure tangent circles + straight origin tangents; zero hand-drawn splines |
| Overlap Topology | Vertical petal (`0°`) always rests delicately over side petal (`-72°`) | Constant shared optical overlap lens |
| Strict Crop Rule | Top-left quadrant (`x ≤ 896, y ≤ 896`) only | **Never expose the full 5-petal flower** |

### Ring-2 Legal Variant Layers (Allowed to Vary)

As long as the Ring-0 C-B structure does not deform, the following surface attributes may adapt cleanly by context:

1. **Color & Polarity Themes**:
   - **Flagship Forget-Me-Not Cobalt** (default primary icon)
   - **Obsidian Sapphire** (dark desktop / dark mode)
   - **Porcelain Frost** (ultra-light minimal surfaces)
   - **Pure Monochrome** (print, stencil, emboss, monochrome UI)
   - Future OS-tinted / adaptive themes (must preserve exact C-B geometry).
2. **Size-Adaptive Optical LOD (Level of Detail)**:
   - `≥ 48px` (Desktop App Icon, Dock, Hero): Full **Liquid Glass** optical craft (`silan-icon.svg`, `silan-icon-dark.svg`, `silan-icon-light.svg`).
   - `20px–47px` (Sidebar, Navbar, Small Tiles): Crisp translucent 2-layer vector without Gaussian blur (`silan-icon-32.svg`).
   - `≤ 19px` (Browser Favicon, 16px Tab): High-contrast sharpened translucent C-B vector (`silan-favicon.svg`).
   - `18px` Menu Bar / Tray: Pure monochrome 2-tone template (`tray/macos-trayTemplate.svg`).

---

## 3. Color System

> **Retired Legacy Baseline (`fd0f6d0` historical only)** — Kept for historical record; **no longer constrains future visual design or AI implementation**. New Design System tokens are TBD.

Legacy product color tokens lived in [`tokens.css` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/styles/tokens.css).
In that retired `fd0f6d0` baseline, the product UI stayed **95% pure achromatic neutral** (zero warm/cool tint), with **Forget-Me-Not Cobalt (`#2F5FA8`)** as the single signature brand color.

| Role | Name | Hex | Usage |
| --- | --- | --- | --- |
| **Primary Brand** | Forget-Me-Not Cobalt | `#2F5FA8` | Primary icon field (`#366DC2 → #2F5FA8 → #193A73`), focus rings, primary brand links. Max one large cobalt field per composition. |
| **Light Canvas** | Pure White | `#FFFFFF` | Primary light workspace background |
| **Light Sidebar** | Airy Neutral | `#FBFBFB` | Light sidebar & quiet framing surface |
| **Dark Canvas** | Pure Obsidian | `#0E0E0F` | Primary dark workspace background (`#121214` sidebar) |
| **Primary Ink** | Ink / Light Ink | `#111113` / `#F4F4F5` | Primary typography & monochrome marks |
| **Warm Accent** | Ochre | `#C8963E` | UI-only restrained highlights (approval badges, search matches). Never used as a logo/motion registration plate, and never used at 400 for body text (use Ochre 700 `#745002` in light, Ochre 300 `#E2B66D` in dark). |
| **Error Status** | Brick | `#AB4235` | UI-only error text/status badges (never stamped onto the brand icon) |
| **Success Status** | Moss | `#437746` | UI-only success badges |

---

## 4. Typography & Wordmark

> **Wordmark geometry retained; legacy Web font bundling & UI type stack below retired (`fd0f6d0` historical only)** — New UI typography & visual tokens are TBD (see [DESIGN_SYSTEM.md](../../design/DESIGN_SYSTEM.md)).

The retired `fd0f6d0` Web client served [`Outfit` and `IBM Plex Mono` (`fd0f6d0`)](https://github.com/K1ym/silan/tree/fd0f6d0/apps/web/public/fonts) locally, declared in [`tokens.css#L2` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/styles/tokens.css#L2).

- **Wordmark (`Silan` / `SILAN`)**. Set in **Outfit**. Outline the lettering in standalone vector exports.
  - Title case `Silan`: weight `400`, tracking `0`.
  - All caps `SILAN`: weight `500`, tracking `+0.12em`.
  - Never use lowercase `silan`; never italicize; never embed a full 5-petal flower inside the `i`.
- **Product UI Type Stack**:
  - **Display headings, counts, dates**: `--font-silan-display` (`Outfit` 400–500, falling back to host sans).
  - **Metadata tags, timestamps, short codes (`12px`)**: `--font-silan-mono` (`IBM Plex Mono` 400 only; never bolded to 500/600).
  - **Body copy, CJK text, chat streams, notes, code**: Host system font stack (`--font-sans`, `--font-mono`); no bundled CJK webfonts. Use `tabular-nums` for aligned numbers.
- **Lockup Geometry**
  - Horizontal lockup pairs the C-B squircle icon (`1.35×` cap height for `Silan`, `1.46×` for `SILAN`) on the left with a gap of `0.34×` icon width.
  - Clear space: `0.25×` icon width around standalone icons; `1×` cap height around wordmarks and lockups.

---

## 5. Product Terminology, Voice & Copy Discipline

- **System UI copy**. Interface chrome, labels, receipts, permissions, and status copy stay calm, adult, factual, and dependable, matching modern macOS / Notion / Linear restraint. Avoid translation-ese ("活笔记"), theatrical jargon ("剧本"), workplace slang ("拍板"), overly colloquial filler ("做完了 / 没做成"), fake urgency, and gamified praise. Keep recorded system facts distinct from agent suggestions and unshipped capabilities.
- **Silan's voice.** Use 我 / 你 (`I` / `you`). Cite sources, acknowledge corrections and distinguish a suggestion from an action. Never invent a shared history, a completed action or a physical sensation. Be honest about being an AI. A change of persona confers no additional permissions.

For a partially completed task, a system receipt might read “两篇稿件已更新，核对说明尚未完成。” Silan may add “我看到了你改的打样日期，核对时会用周一。” Use the second sentence only after she has read the saved change.

### Canonical Product Terminology

| Legacy / Avoid | Canonical 中文 | Canonical English | Notes |
| --- | --- | --- | --- |
| ~~活笔记 / 活对象~~ | **动态笔记** | Dynamic Note | Co-editable notes evolving continuously with context |
| ~~待拍板~~ | **待确认** | Needs Confirmation | Calm pause before irreversible actions |
| ~~实名溯源~~ | **记忆引用** | Memory Citation | Transparent per-turn memory attribution |
| ~~隐私掌控~~ | **隐私与权限** | Privacy & Access | Clear visibility & instant revoke without heavy tone |
| ~~分身委派~~ | **协作者 / 代理** | Agents | Lightweight delegated specialists (`F-05.04`) |
| ~~剧本~~ | **流程** | Playbook | Repeatable multi-step workflows (avoid theatrical wording) |
| ~~擦除~~ | **彻底遗忘** | Forget | Connects Ring-0 cryptographic erasure directly to Forget-Me-Not |
| ~~旁注提醒~~ | **边注** | Margin Note | Quiet, non-intrusive edge annotations |
| ~~多 AI 中继~~ | **模型路由** | Model Routing | Neutral provider & model orchestration |
| ~~被欠着 / 我欠别人 / 别人欠我~~ | **我来跟进 / 对方跟进** | My Follow-ups / Awaiting Others | Neutral, calm bidirectional commitment labels (zero debt or legal tone) |

### Live Execution Status Copy

| State | 中文 | English |
| --- | --- | --- |
| `thinking` | 思考中 | Thinking |
| `working` | 处理中 | Running |
| `waiting` | 等待确认 | Waiting |
| `done` | 已完成 | Done |
| `error` | 未完成 | Interrupted |

---

## 6. Motion & Natural Flower Behavior System

> **Retired Legacy Code Binding (`fd0f6d0` historical only)** — Kept as reference for Logo motion concepts; does not constrain new Design System motion implementation.

In `fd0f6d0`, [`SilanLogo.tsx#L62` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/SilanLogo.tsx#L62) bound `data-silan-state` to [`silan-motion.css` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/styles/silan-motion.css).

- **Design Principle**: All legacy 2D print-misregistration plates (Ochre/Brick offset layers) are permanently retired. Motion observes **real natural behaviors of a Forget-Me-Not** in Liquid Glass, preserving Ring-0 C-B geometry without ever collapsing into a lone isolated petal or exposing the full 5-petal flower.
- **`idle`**: Quiet stillness in exact Canon C-B (`0` running animations).
- **`wind`（微风拂瓣）**: Asymmetric gentle breeze with `~240ms` phase lag between upper and lower petals and soft elastic spring damping.
- **`dew` / `thinking`（晨露滑瓣）**: An optical Liquid Glass dewdrop condenses on the upper petal, gently dips it under weight, glides down the petal face into the flower eye, and releases a soft concentric water ripple as the petal rebounds.
- **`bloom` / `done`（暮合晨开）**: Botanical time-lapse nyctinasty—petals curl and cool sequentially at dusk (`bloom`) or perform a single calm dawn unfurl back into Canon C-B (`done`).
- **`water` / `working`（静水浮转 72°）**: Smooth 5-fold `0° → 72°` progression strictly clipped inside the `7/8` quarter quadrant, with gentle liquid buoyancy and deep-water caustic shimmer.
- **Standalone SVG Safety**: All animated helper layers (`silan-dewdrop`, `silan-dew-ripple`, `silan-layer-water`, `silan-water-caustic`) carry explicit `opacity="0"` SVG attributes so raw SVGs viewed without `silan-motion.css` always render cleanly in exact static Canon C-B.
- **Voice Mode（Parking Lot）**: Deferred to a future dedicated visual R&D pass; intentionally not locked into the current brand asset bundle.
- **Reduced Motion**: Under `prefers-reduced-motion: reduce` (or `.silan-reduced`), all loops halt cleanly in exact static Canon C-B.

---

## 7. Multi-Agent / Persona Visual System (Composable Porcelain Totems)

> **Retired Legacy UI System (`fd0f6d0` historical only)** — Do not copy or treat as active component spec; future agent visuals are TBD.

In `fd0f6d0`, this system used [`AgentTotem.tsx` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/AgentTotem.tsx) and [`silan-agent-motion.css` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/styles/silan-agent-motion.css).

- **Design Discipline (Grok Bot × Meta Muse × Silan)**:
  - **Master Mark Separation**. Pure **Forget-Me-Not Cobalt (`#2F5FA8`) Liquid Glass Canon C-B** belongs **exclusively** to Silan (the Agentic OS and its native agent). Sub-agents and lightweight persona templates (`F-05.04`) never clone the cobalt flower tile.
  - **"Faces, Not Roles"**: Each agent identity is assembled from tactile **matte Japanese porcelain / stone silhouettes** + minimalist mouthless eyes with a micro catchlight dot—warm and recognizable at `20px` in sidebars without cartoonish mouths or sharp polygon clutter (**no triangles, no hexagons, no stars**).
- **Composable / Random Assembly Matrix (`8 × 8 × 6 × 3 = 1,152` curated safe combinations)**:
  - **8 Organic Shapes** (`TOTEM_SHAPES`): `pebble` (卵石), `pillow` (方枕), `arch` (拱门), `capsule` (横囊), `bell` (瓷铃), `cloud` (云瓣), `drop` (露石), `crest` (柔盾).
  - **8 Architectural Ceramic Glazes** (`TOTEM_GLAZES`): `glacier` (冰瓷), `obsidian` (曜石), `celadon` (青瓷), `limestone` (石灰), `mist` (雾紫), `bone` (骨白), `slate` (青灰), `clay` (陶土)—all tested for crisp contrast on both `#FFFFFF` and `#0E0E0F`.
  - **6 Mouthless Eye Expressions** (`TOTEM_EYES`): `calm`, `focused`, `serene`, `observant`, `curious`, `gentle`.
  - **3 Gaze Postures** (`TOTEM_GAZES`): `center`, `left`, `right`.
- **Programmatic Usage (`apps/web` / `@silan/ui/brand`)**:

```tsx
import { AgentTotem, resolveTotemSpec } from "@silan/ui/brand";

// 1. Deterministic assembly from an agent ID or name
const spec = resolveTotemSpec("research-mirror");
<AgentTotem seed="research-mirror" size={32} state="thinking" />;

// 2. Freely customized assembly
<AgentTotem spec={{ shape: "bell", glaze: "celadon", eyes: "curious", gaze: "right" }} size={32} />;
```

---

## 8. In-App UI Iconography System (90% Phosphor + 10% Silan Core)

> **Retired Legacy UI System (`fd0f6d0` historical only)** — Do not copy or treat as active component spec; future iconography is TBD.

Never hand-redraw 500 generic utility icons, and never ship raw generic AI clichés (`brain`, `4-point sparkles`, `robot`) for Silan's core primitives.

- **90% Base Utility Library**: **`@phosphor-icons/react`** (MIT license, 1,500+ icons).
  - **Default / Inactive State**: `weight="regular"` (`1.5px` optical stroke, rounded geometry harmonizing with `Outfit` & Canon C-B petals, monochrome neutral `currentColor`).
  - **Active / Selected State**: `weight="duotone"` in Forget-Me-Not Cobalt (`#2F5FA8` light / `#76B4FA` dark), activating a `16–18%` translucent optical wash that echoes Silan's Liquid Glass petals throughout the UI.
- **10% Bespoke Silan Core Domain Icons (18 icons)**:
  - In `fd0f6d0`, rendered via [`SilanUiIcon.tsx` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/SilanUiIcon.tsx) and [`silan-ui-icons.css` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/styles/silan-ui-icons.css).
  - **Optical Grid Spec**: `24×24` viewBox, `20×20` live optical area (`2px` padding), `stroke-width="1.5"`, `stroke-linecap="round"`, `stroke-linejoin="round"`, standalone-safe `opacity="0"` on `.silan-ui-duotone`.
  - **Complete 18-Icon Roster**: `memory` (记忆), `dynamic-note` (动态笔记), `canvas` (无边画布), `approval` (待确认), `commitment` (承诺), `agent` (协作者), `space` (空间), `privacy` (隐私与权限), `forget` (彻底遗忘), `citation` (记忆引用), `deliberate` (深度思考 · 双焦透镜), `playbook` (流程), `margin-note` (边注), `devices` (多端设备), `quick-summon` (随处呼出), `model-routing` (模型路由), `secret-vault` (密钥库), `federation` (联邦协作).

```tsx
import { SilanUiIcon } from "@silan/ui/brand";

<SilanUiIcon name="memory" size={18} variant="regular" />;
<SilanUiIcon name="deliberate" size={18} variant="duotone" active />;
```

---

## 9. Empty States & Trust-Boundary Micro-Illustrations

> **Retired Legacy UI System (`fd0f6d0` historical only)** — Do not copy or treat as active component spec; future empty-state visuals are TBD.

In `fd0f6d0`, the five illustrations were exposed through [`EmptyStateIllustration.tsx` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand/EmptyStateIllustration.tsx).

| File | Scenario | Visual Metaphor |
| --- | --- | --- |
| `silan-empty-welcome.svg` | 空白空间（Fresh Space） | Clean blank page frame with Silan's quarter Forget-Me-Not resting calmly in the bottom-right corner |
| `silan-empty-no-results.svg` | 记忆 / 搜索无匹配 | Separated Dual-Focus optical lenses over a quiet dashed horizon |
| `silan-empty-approval-gate.svg` | 待确认 · 不可逆边界 | Staged local draft paused cleanly at a Cobalt approval seal before crossing externally |
| `silan-empty-forgotten.svg` | 彻底遗忘完成 | Memory block cleanly dissolving across a vertical Ring-0 erasure plane into clear air |
| `silan-empty-offline-relay.svg` | 模型离线 · 静默降级 | Intact luminous local workspace while the external model bridge rests gracefully paused |

---

## 10. "Water & Porcelain" Micro-Sound Palette (Optional Desktop / Web Cues)

> **Retired Legacy Implementation Reference (`fd0f6d0` historical only)**

The following table is a design reference for optional sounds. In `fd0f6d0`, the retired [Web client sound module (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/soundCues.ts) supported `confirm`, `attention` and `done` (opt-in).

| Cue ID | 中文名 | Trigger | Acoustic Character |
| --- | --- | --- | --- |
| `done` | 晨露落瓣 | 已完成 / 保存落定 | Minnaert glass water-drop upward glide (`510 → 890Hz`, `260ms`) |
| `waiting` | 瓷石轻叩 | 等待确认 / 不可逆边界 | Warm muted matte-ceramic double tap (`240ms`, zero alarm anxiety) |
| `forget` | 光学消散 | 彻底遗忘完成 | Downward-swept filtered air whisper (`1650 → 340Hz`, `290ms`) |
| `summon` | 轻启 | 随处呼出 / 快速指令窗 | Breathy consonant fifth shimmer (`A4 + E5`, `180ms`) |

---

## 11. Brand assets and reference inventory

> **Retired Non-Logo Banners & Legacy Studio (`fd0f6d0` historical only)** — The non-logo README banners ([`readme-banner-light.svg` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/docs/brand/readme-banner-light.svg), [`readme-banner-dark.svg` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/docs/brand/readme-banner-dark.svg)) and the legacy UI Studio ([`aiA2uiBrandStories.tsx` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/ui-docs/src/stories/aiA2uiBrandStories.tsx)) have been retired from the working tree. Only standalone Logo assets are retained; no banners remain in this directory.

The inventory below preserves the historical design package checklist for reference only.

| Directory | Contents |
| --- | --- |
| `readme-banner-{light,dark}.svg` | Retired README banners (`fd0f6d0` historical; `1280×320`, `Silan / Agentic OS / Memory · Judgement · Action`) |
| `SPECIMEN.html` | Self-contained interactive living brand manual & `Track A-0` component rhythm specimen |
| `generator/` | `generate-brand-svgs.mjs`, `agent-totem-kit.mjs`, `ui-icon-kit.mjs`, `empty-state-kit.mjs`, `sound-kit.mjs`, `build-raster-assets.mjs`, `build-specimen.mjs` |
| `svg/icon/` | `silan-icon.svg` (Cobalt master), `-dark.svg` (Obsidian), `-light.svg` (Porcelain), `-mono.svg`, `-32.svg` (UI LOD), `silan-favicon.svg` (16px) |
| `svg/symbol/` | `silan-quarter-glass.svg` (Light `#FFFFFF`), `silan-quarter-glass-dark.svg` (Dark `#0E0E0F`), `silan-quarter-mono.svg` (`currentColor`), `silan-blueprint.svg` |
| `svg/wordmark/` | `silan-wordmark.svg`, `silan-wordmark-dark.svg`, `silan-wordmark-caps.svg` |
| `svg/lockup/` | `silan-lockup-light.svg`, `silan-lockup-dark.svg`, `silan-lockup-caps.svg` |
| `svg/tray/` | `macos-trayTemplate.svg`, `macos-tray-attentionTemplate.svg` (18×18 C-B Quarter) |
| `svg/motion/` | `silan-mark.svg` (Boxed Natural Motion), `silan-mark-frameless.svg` (Frameless Light/Dark Natural Motion), `silan-motion.css` |
| `svg/agents/` | 8 static Porcelain Totem preset SVGs (`silan-agent-{pebble,pillow,arch,capsule,bell,cloud,drop,crest}.svg`) + `silan-agent-motion.css` |
| `svg/ui/` | 18 bespoke Silan core domain UI icons (`silan-ui-*.svg`, 24×24 Phosphor 1.5px + Duotone grid) + `silan-ui-icons.css` |
| `svg/empty/` | 5 architectural empty-state & trust-boundary micro-illustrations (`silan-empty-{welcome,no-results,approval-gate,forgotten,offline-relay}.svg`) |
| `svg/social/` | **Flagship S2 Cobalt**: `silan-og-{light,dark}.svg` (`1200×630`), `silan-github-social-{light,dark}.svg` (`1280×640`), `silan-readme-banner-{light,dark}.svg` (`1280×320`); **Editorial Refraction S4**: `silan-poster-glass-{light,dark}.svg`; **Classic Minimalist**: `silan-og-classic-{light,dark}.svg`, `silan-readme-banner-classic-{light,dark}.svg` |
| `export/desktop/` | `silan-icon-{16..1024}.png`, `-dark-{512,1024}.png`, `-light-{512,1024}.png`, macOS `Silan.icns` |
| `export/web/` | `favicon.ico` (`16+32+48`), `favicon-{16x16,32x32}.png`, full-bleed `apple-touch-icon.png` (`180×180`), `pwa-{192,512}.png` |
| `export/tray/` | `macos-trayTemplate{@2x}.png`, `macos-tray-attentionTemplate{@2x}.png` (`18px` / `36px`) |
| `export/social/` | Lossless PNG exports of all 12 Social / OG / GitHub / Refraction Poster / README Banners |
| `tokens/` | `tokens.css`, `palette.json` |
| `fonts/` | `outfit-latin.woff2`, `ibm-plex-mono-latin.woff2`, `silan-fonts.css`, OFL licenses |

---

## 12. Integration Guide for `@silan/ui` and `apps/web`

> **Retired (`fd0f6d0` historical only)** — Legacy `@silan/ui`, `apps/web`, and `apps/ui-docs` are retired from the working tree (only 6 standalone Logo assets remain). Do **not** recreate these paths or copy these rules; see [DESIGN_SYSTEM.md](../../design/DESIGN_SYSTEM.md) and `docs/design/ui-manifest.json` for the active 7-layer Logo-only v1 contract (`components: []`; visual style, UI library, and production UI remain TBD).

1. Historical `fd0f6d0` shared styles lived at [`packages/ui/src/styles/` (`fd0f6d0`)](https://github.com/K1ym/silan/tree/fd0f6d0/packages/ui/src/styles) and local fonts at [`apps/web/public/fonts/` (`fd0f6d0`)](https://github.com/K1ym/silan/tree/fd0f6d0/apps/web/public/fonts).
2. Historical `fd0f6d0` [`apps/web/index.html#L9` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/index.html#L9) linked to [`favicon.svg` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/public/favicon.svg), [`favicon.ico` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/public/favicon.ico) and [`apple-touch-icon.png` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/public/apple-touch-icon.png).
3. Historical `fd0f6d0` [`@silan/ui/brand` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/brand.ts) and [`icons.ts` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/packages/ui/src/icons.ts) are retired.
4. Historical `fd0f6d0` [`soundCues.ts` (`fd0f6d0`)](https://github.com/K1ym/silan/blob/fd0f6d0/apps/web/src/lib/soundCues.ts) is retired; the principle that every decision and outcome must remain legible with sound off still applies.
