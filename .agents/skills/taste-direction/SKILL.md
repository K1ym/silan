---
name: taste-direction
description: >-
  Establish original Art Direction, enforce upstream pre-generation specificity,
  eliminate AI-sounding copy, and run three-layer anti-slop audits (Visual V1–V9,
  Structural S1–S9, Conceptual C1–C7). Synthesized without conflict from
  taste-skill (MIT) and design-anti-slop (MIT) for Silan.
metadata:
  version: "1.0.0"
  upstream:
    - "Leonxlnx/taste-skill@033b4aa63209158a6a8dd90c8a20bc2e782efbca (MIT)"
    - "prathameshagrawal/design-anti-slop@5937afd3cd2fd271d0655bf166c1e115dc817f4c (MIT)"
---

# Taste Direction & Upstream Anti-Slop

AI design slop is a **statistical convergence problem** with aesthetic symptoms. Without strong upstream specificity, models sample the center of their training distribution — producing identical cold-gray SaaS shells, nested card stacks, and hollow filler copy. Banning a few tokens only shifts the peak to the next mode (ban Inter -> Space Grotesk; ban purple -> teal).

This skill breaks distribution-mean convergence **before code is written** and strips AI-flavored copy **after code is written**.

## Division of Labor (Zero Rule Conflicts)

Always respect this precedence chain in Silan:

1. **Silan Canon (`PRODUCT.md`, `DESIGN.md`, `docs/brand/BRAND_GUIDELINES.md`)** — product truth, Ring-0 Canon C-B logo geometry, canonical terminology, and Lev's visual decisions always win.
2. **`impeccable`** — design-director command vocabulary (24 playbooks), `PRODUCT.md`/`DESIGN.md` context workflows, and the **63-rule deterministic static/DOM detector**.
3. **`no-slop-ui`** — operational workbench subtraction (forms, tables, settings, neutral cold-start equivalence, zero decorative subtitles, multi-viewport clipping discipline).
4. **`taste-direction` (this skill)** — **upstream Art Direction** (breaking generic template shells via 4/5-axis specificity briefs), **plain-language copywriting** (zero AI-slop phrasing or engineering jargon), and **three-layer convergence audits** (Conceptual C1–C7 -> Structural S1–S9 -> Visual V1–V9).

Where `no-slop-ui`'s operational fallbacks (e.g., "fixed 240px sidebar, single sans font") conflict with an approved original Art Direction in `DESIGN.md` (e.g., editorial serif/sans contrast or frameless living surface), **`DESIGN.md` and the active Art Direction brief win**; keep `no-slop-ui`'s subtraction, neutral-start, and multi-viewport integrity rules intact.

---

## Mode A — Upstream Specificity Brief (Before Writing Any UI)

Do not start coding a new surface or visual concept until five concrete anchors are pinned:

1. **Typography Anchor** — Name the pairing rule and scale contrast (e.g., restrained editorial serif display + clean humanist sans body + tabular mono only for true figures/keys), never a uniform single-weight 14px sans.
2. **Surface & Color World** — Name the physical material/light metaphor and **one** semantic brand accent. Ban both default Tailwind Zinc/shadcn cold-gray shells AND reflex "indigo-to-violet gradient" or unconsidered cream clichés.
3. **Structural Anti-Reference & Spatial Signature** — Explicitly name what the layout must **not** resemble (e.g., "not a 3-pane SaaS admin shell with card-inside-card stacks and a 5-icon floating dock") and define one signature spatial interaction unique to the product.
4. **Concrete Product Claim** — State one true, specific sentence about what the surface lets the user do — never "Build the future of X" or "All-in-one AI workspace".
5. **Real Entity Asset** — Anchor the screen in one real domain object with real fields and states (e.g., an active co-authored Kyoto 5-day guide + one scoped confirmation slip), never abstract placeholders or decorative KPI tiles.

---

## Mode B — Three-Layer Convergence Audit (Highest Leverage First)

Consult [anti-slop-catalog.md](references/anti-slop-catalog.md) and remediate strictly from deepest layer to shallowest:

1. **Conceptual (C1–C7, always-slop)** — Hollow claims, verb slop, generic sections, abstract demo visuals, lack of POV, invented stats, missing functional states (empty, cold start, loading, error, conflict, partial completion).
2. **Structural (S1–S9, execution-sensitive)** — Canonical SaaS hero, 3-box feature grid, logo soup, fake testimonials, placeholder bento, uniform-everything rhythm, generic template sidebar, 4-KPI row, decorative charts.
3. **Visual (V1–V9, execution-sensitive)** — Purple/indigo gradient default, flat typography, gradient headline fill, uniform `rounded-2xl` everywhere, Lucide icon-tile soup, ubiquitous `shadow-sm` padding, decorative radial blobs, glassmorphism-as-skin, generic 3D clay renders.

Never spend time repainting V-layer tokens while an S-layer nested-card dump or C-layer jargon problem remains unfixed.

---

## Mode C — Plain-Language Copywriting (Zero AI Voice)

Consult [copywriting-discipline.md](references/copywriting-discipline.md) on every screen pass:

- **Name the task or object, not the marketing pitch.** Remove instructional subtitles under headings unless removal loses a real distinction or recovery action.
- **Zero engineering jargon in user surfaces.** Never leak internal names, protocol codes, or test scaffolding (`S2`, `Memory 2.0`, `409`, `入链/出链`, `常青沉淀`, `2 选 1 小样`, `演练`, `模块完好`).
- **Honest states & receipts.** Buttons say what they actually do ("发给印厂" sends; "保存草稿" saves). Unknown or interrupted outcomes never render as "已完成".
- **Read aloud at narrow widths.** Every label must hold its meaning without clipping or awkward wraps at `700×1120` (foldable) and `390×844` (mobile).
