# Silan Agent Skills (`.agents/skills/`)

Curated, conflict-free frontend craft and anti-AI-slop skills installed in the standard Antigravity / agent discovery directory (`.agents/skills/<name>/SKILL.md`). Zero extraneous IDE hidden folders are committed to the repository root.

## Installed Skills & Upstream Provenance

| Local Skill | Upstream Repository | Exact Commit SHA | License | Ownership & Responsibility |
| :--- | :--- | :--- | :--- | :--- |
| [`impeccable`](impeccable/SKILL.md) | `pbakaus/impeccable` | `6e7765487e0753ba4ac7fd9cd8af6b6086e7d78a` | Apache-2.0 | Design-director command vocabulary (24 playbooks), `PRODUCT.md` / `DESIGN.md` context system, and **63-rule zero-LLM deterministic AI-slop & UI-quality detector**. |
| [`no-slop-ui`](no-slop-ui/SKILL.md) | `LeoStehlik/no-slop-ui` | `50a6a729f009597b3d1b992af475c455bec777ba` | MIT | Operational workbench subtraction (forms, settings, dense lists), neutral cold-start equivalence, zero decorative subtitles, and multi-viewport clipping discipline. |
| [`taste-direction`](taste-direction/SKILL.md) | `Leonxlnx/taste-skill` + `prathameshagrawal/design-anti-slop` | `033b4aa63209158a6a8dd90c8a20bc2e782efbca` / `5937afd3cd2fd271d0655bf166c1e115dc817f4c` | MIT | Deduplicated original Art Direction + upstream 5-axis specificity brief, plain-language copywriting (zero AI voice/jargon), and three-layer convergence audit (`C1–C7` -> `S1–S9` -> `V1–V9`). |

> **Explicitly excluded**: `nextlevelbuilder/ui-ux-pro-max-skill` is intentionally not installed to avoid conflicting 80-style marketing templates fighting the three curated skills above.

## Precedence & Conflict Resolution

1. **Silan Project Canon**: `PRODUCT.md`, `DESIGN.md`, `docs/brand/BRAND_GUIDELINES.md`, and `docs/design/DESIGN_SYSTEM.md` (Gate v2).
2. **`impeccable`**: shared design playbooks + deterministic 63-rule detection.
3. **`no-slop-ui`**: workbench subtraction, neutral-start parity, and responsive integrity.
4. **`taste-direction`**: upstream specificity, original Art Direction, and plain-language copy.

## Running the 63-Rule Deterministic Slop Detector

```bash
# Static scan on source files (CSS / TSX / HTML)
.agents/skills/impeccable/scripts/impeccable detect apps/web/src packages/ui/src

# Full 63-rule DOM & computed-style scan on a static HTML prototype
.agents/skills/impeccable/scripts/impeccable detect /path/to/prototype.html

# Full 63-rule scan on a running Chromium CDP instance (e.g., dev server on an ephemeral port)
.agents/skills/impeccable/scripts/impeccable detect --cdp 19224 --target "14179" --json

# List all 63 built-in rules
.agents/skills/impeccable/scripts/impeccable detect --list-rules
```
