# Plain-Language & Anti-AI-Tone Copywriting Discipline

Distilled from `Leonxlnx/taste-skill` (`taste-copywriting`, MIT) and aligned with Silan `docs/brand/BRAND_GUIDELINES.md §5`.

## Core Principles

1. **Subject and action first.** Name the document, space, or action plainly in 2–4 words. Cut slogans, setup questions, and instructional subtitles beneath headings ("这里可以查看……", "先在局部对话试跑……").
2. **One fact per slot.** Every line of secondary metadata must distinguish two items or change a user decision. Remove repeated totals, redundant status badges, and decorative filler.
3. **Literal button verbs.** A button must name the exact effect it triggers:
   - Good: `允许本次写入`、`仅限当前空间`、`保存修改`、`回到文档`、`撤销授权`
   - Bad: `一键采纳晋升`、`生成 2 选 1 小样`、`演练中断`、`提交审批策略`
4. **Honest system voice vs. Silan's voice.**
   - **System chrome / receipts**: calm, factual, adult. Distinguish recorded facts from pending work and unknown outcomes. Never collapse an interrupted or unverified step into `已完成`.
   - **Silan's voice**: `我 / 你`, observant, concise, direct. Cite real sources, acknowledge human edits, and distinguish a suggestion from an executed action.
5. **Zero engineering or marketing jargon.**
   - Never surface internal codenames, HTTP codes, graph theory terms, or test fixtures: `S2`, `Memory 2.0`, `409`, `入链/出链`, `常青沉淀`, `模块完好`, `2 选 1 小样`, `演练`, `无缝赋能`.
   - Never use retired Silan legacy terms enforced by `scripts/brand-terms.ts`.
6. **Narrow-viewport copy verification.** Read every heading, tab, and button at `700×1120` (foldable) and `390×844` (mobile). If a label wraps awkwardly or clips, shorten the copy rather than shrinking text below readable size.
7. **Punctuation restraint.** Use spacing, typography, and alignment to separate metadata; avoid chains of middle dots (`·`) and em dashes (`—`) as decorative crutches in UI chrome.
