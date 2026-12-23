# @silan/web

The Ring-2 desktop and mobile client uses React, Vite and Tailwind. Compose [shared UI](../../packages/ui/src/) with application state here. The daemon owns persisted work and permissions. See [architecture](../../docs/architecture/ARCHITECTURE.md) for known client contract gaps.

From the repository root, run `npm --prefix apps/web run typecheck` and `npm --prefix apps/web test`. The build command is `npm --prefix apps/web run build`.

## Visual approval

Keep Lev’s 2026-12-17 prototype gate. Design for shared work and direct handoff. Avoid a generic chat column with a sidebar. New visual, layout or DOM changes require a high-fidelity prototype with dense realistic content, independent review and Lev’s explicit approval. Check [workflow](../../docs/DEV_WORKFLOW.md#2-six-step-task-loop) and the [current handoff plan](../../docs/plans/agentic-os.md#今天能派什么).

Run `node scripts/verify-prototype.mjs docs/design/prototypes/agentic-os-handoff.html` for desktop, tablet and phone widths in light and dark themes. Preflight covers mechanical checks only.
