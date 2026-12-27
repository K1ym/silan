# Three-Layer Anti-Slop Audit Catalog (V1–V9 / S1–S9 / C1–C7)

Distilled from `prathameshagrawal/design-anti-slop` (MIT). Always remediate in reverse order: **Conceptual (C) -> Structural (S) -> Visual (V)**.

---

## Layer 3 · Conceptual Patterns (`C1–C7`, Always-Slop)

No styling tweak rescues a Layer-3 failure. Fix product truth and functional completeness first.

| ID | Pattern | Signal | Remediation |
| --- | --- | --- | --- |
| **C1** | Aspirational-empty headline | "Build the future of work", "All-in-one AI workspace" | State one concrete verb + real product noun a competitor cannot copy-paste. |
| **C2** | Verb & adjective slop | "seamlessly", "empower", "unlock", "effortlessly", "elevate", "streamline" | Cut adverbs/adjectives first; rewrite with concrete user actions and system facts. |
| **C3** | Section-level genericity | Boilerplate sections ("Security", "Preferences", "Insights") saying nothing specific | Ask what this product uniquely does here; if nothing, remove the section. |
| **C4** | Abstract demo visual | Generic 3D renders, blurred mock dashboards, lorem-ipsum cards | Render a real domain entity (real co-authored document, real scoped approval, real history). |
| **C5** | No point of view | Tries to please every workflow; never states what it refuses to be | Commit to a clear stance and hide out-of-scope or premature modules by default. |
| **C6** | Fake specificity | Unsourced metrics ("3x faster", "98% accuracy", invented counts) | Cite real recorded facts or remove the number completely. |
| **C7** | Missing functional states | Only the happy seeded state works; empty, cold-start, error, conflict, partial, and disabled states are broken or missing | Design neutral cold-start, empty, loading, error, interrupted, and conflict states explicitly. |

---

## Layer 2 · Structural Patterns (`S1–S9`, Execution-Sensitive)

Composition problems where every screen looks like the same template. Fix by cutting containers, changing hierarchy, or inventing a domain-native spatial grammar.

| ID | Pattern | Signal | Remediation |
| --- | --- | --- | --- |
| **S1** | Canonical SaaS hero | Centered H1 + subhead + 2 CTAs + logo strip | Start directly inside the work or anchor immediately on one real product artifact. |
| **S2** | Three-box feature grid | 3 identical icon + 2-word title + 1-line blurb cards | Replace with one deep real interaction or genuinely comparable peer items. |
| **S3** | Logo soup | Faded row of borrowed third-party logos | Remove unless real, attributed context exists. |
| **S4** | Fake testimonial carousel | Invented quotes/avatars | Zero quotes beats fabricated social proof. |
| **S5** | Placeholder bento grid | 6–9 masonry tiles filling space without a dominant subject | Give the primary artifact 60%+ visual dominance; every secondary region must earn its slot. |
| **S6** | Uniform-everything rhythm | Every card/row/section has identical padding, border, radius, and visual weight | Establish unmistakable primary vs. quiet secondary scale; flatten nested boxes into paper, spacing, and hairlines. |
| **S7** | Generic template sidebar | 6–10 inventory menu items mirroring backend tables/routes | Organize strictly around daily human tasks (at most 2–4 primary surfaces); tuck settings into one quiet entry. |
| **S8** | Four-KPI-card row | Four identical metric boxes at the top of a workspace | Lead with the live work object; show counts only when they change a human decision. |
| **S9** | Decorative chart | Sparklines or area charts answering no concrete question | Remove any graphic that does not answer a real user question with real units and source. |

---

## Layer 1 · Visual Patterns (`V1–V9`, Execution-Sensitive)

Surface-level convergence tells. Fix after Conceptual and Structural layers are sound.

| ID | Pattern | Signal | Remediation |
| --- | --- | --- | --- |
| **V1** | Purple/indigo gradient default | Default `#8B5CF6 -> #3B82F6` or shadcn default primary | Use one intentional brand accent grounded in material/light; flat surfaces over decorative gradients. |
| **V2** | Flat geometric sans hierarchy | One font (e.g., Inter) at 14px doing everything with minimal scale contrast | Create clear display/body/meta tension via scale, weight, tracking, or purposeful serif/sans pairing. |
| **V3** | Gradient-filled heavy headline | Heavy sans H1 filled with violet/cyan gradient | Set display text in solid ink; earn attention through composition and words. |
| **V4** | Uniform `rounded-2xl` boxes | Every nested container stamped with identical 16–24px corners | Assign radius intentionally by layer (or eliminate container borders altogether). |
| **V5** | Icon-tile soup | Uniform 20–24px stroked Lucide icons trapped inside 48×48 rounded squares | Reserve icons for functional cues; never decorate headings with rounded icon badges. |
| **V6** | Ubiquitous `shadow-sm` padding | Identical faint drop shadow on every in-flow card | Keep in-flow elements flat (tonal shift or hairline); reserve elevation strictly for genuinely floating layers. |
| **V7** | Decorative gradient blobs / halos | Blurred colored orbs floating behind sections | Delete them; let composition, negative space, and real content carry the frame. |
| **V8** | Glassmorphism-as-skin | `backdrop-filter: blur()` cards stacked over flat backgrounds | Use opaque, well-calibrated surfaces (also enforced by Silan Gate v2 CSS policy). |
| **V9** | Generic 3D clay renders | Plastic AI illustrations standing in for real UI | Use real product surfaces, real typography, or frozen Ring-0 brand geometry. |
