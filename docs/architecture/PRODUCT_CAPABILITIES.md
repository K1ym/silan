# Silan Product Capability Map

> **Audience**: Product owner (Lev), design/prototype threads, and control threads evaluating whether engineering work actually delivers user value.
> **Rule**: Plain factual language only—zero marketing hype, zero internal architecture jargon on user-facing surfaces. Product terminology and voice align strictly with [`../brand/BRAND_GUIDELINES.md`](../brand/BRAND_GUIDELINES.md) §5 (*Dynamic Note*, *Needs Confirmation*, *Memory Citation*, *Privacy & Access*, *Agents*, *Playbook*, *Forget*, *Margin Note*, *Model Routing*).

---

## 1. Product Identity

The [product direction](../PRODUCT_DIRECTION.md) pairs an **Agentic OS** with a native agent, both named Silan. People can work directly on the same material they entrust to the agent. The system keeps the authoritative record of work, access and effects. The agent brings judgement, remembers reasons and coordinates action within that access. The [next three demonstrations](../plans/agentic-os.md) test this division of responsibility.

- **Understanding** keeps choices, reasons and later corrections connected to their sources.
- **Continuity** makes the current result, remaining work and open decisions available within the user's current permissions.
- **Action** uses authorized resources to produce something the person can inspect, correct and, where possible, undo.
- **Experience** gives the person's work room and brings changes to their attention when a decision matters.

Local-first operation gives people a choice of where to run Silan. Remote compute, cloud models and collaboration are optional. The pillars below include goals and work in progress. See the [feature map](./FEATURE_MAP.md) for delivery status.

---

## 2. Eight Core Product Pillars

### Pillar 1 — Unified Calm Workspace, `Today` & Dynamic Notes (New OS Interaction Paradigm)
- **Not a chat-window clone**: Built on the Track A-0 paradigm so five first-class realities coexist cleanly: calm **`Today`** daily rhythm & calendar, *dynamic notes & workspace artifacts* (with multi-space zero-copy mounts), *concurrent running agents*, *commitments & items needing confirmation*, and *fluid dialogue* (expanding in `v0.5.5` with pure `@silan/ui` + living Design & UX Studio, governed OSS Infinite Canvas, and declarative `SurfaceSpec` cards).
- **Co-editable dynamic notes + plain local folders**: Work directly inside existing user folders (PDFs, spreadsheets, docs, images, code) and co-edit dynamic notes without overwriting human edits (`base_revision` locking).
- **File edits and confirmation**. Silan can undo a batch and preserve later manual edits. A new personal space still asks repeatedly for multi-file edits. The [F-01.07 target](../plans/authorization-journey.md) is to edit within an explicitly granted scope without repeat prompts. Keep a separate decision for sending, payment or irreversible actions.
- **Preference Calibration Samples** (optional preference feature): When intent is hard to verbalize ("feels off"), present 2–3 single-dimension contrast samples to choose from and persist the revealed tacit preference inside that specific space.

### Pillar 2 — Compounding Cross-Context Brain
- **Continuity goal**. Keep progress, file edits, open questions and preferences available across conversations. [Disconnecting a live turn](../../apps/daemon/src/routes/runtime.ts#L450) can currently interrupt it before the conversation is saved.
- **Judgment lineage & flip alerts**: Records rejected alternatives, supporting evidence, and explicit flip conditions; when new facts break an earlier assumption, alerts you and auto-revokes stale undispatched approvals.
- **Zero-keyword cross-domain recall**: Recognizes structural analogies across unrelated spaces without shared keywords; stays silent when no genuine match exists.
- **Margin Notes**: Event-driven quiet edge annotations triggered on draft close, new folder material, or review date—never edits main drafts, never pops up, auto-archives after 2 ignores.
- **White-box, governable, archive-and-wake memory & Living Personal Wiki (`v0.5.5`)**: Three-layer memory hierarchy combining **conversation history and encrypted S2 tool traces** (scoped read-only search can recover exact quotes. [A fresh conversation](../../tests/decision-continuity.test.ts) may need an explicit history lookup to find an exception), **`512d Int8` hybrid semantic+FTS5 `MemCell` hot cache** (low-latency L0/L1 context + single-head `is_head` proactive-interference eviction + 0-byte `Vec2Text` physical Forget), and **auto-compiled, human-coeditable Personal Wiki** (zero touch to human blocks, 1-click batch undo, builtin 35-model catalog with automatic gateway Embedding detection).
- **Minimal Output & Bounded Absence Triggers**: Guided by the rule that *AI may consume more attention only when it leaves the human spending less*—bounded absence alerts apply strictly to user-confirmed `My Follow-ups / Awaiting Others` commitments and key projects, weak-signal margin notes require `>= 2` verbatim `evidenceQuote`s, and 2 ignores auto-archive silently.

### Pillar 3 — Omni-Entry Capture & Multi-Device Continuity
- **60-second onboarding**: Auto-detect available models/keys; drop a messy folder in Minute 1 to get a usable living plan immediately.
- **Silan IME (`K1ym/silan-ime` M5)**: Standalone offline Rime + on-device streaming voice keyboard that comes alive when paired via narrow-scope hardware-bound QR pairing—app-aware voice polish, context-aware completion, select-to-rewrite, in-box "Ask Silan" with memory citations, and automatic capture of verbal/chat commitments (excluding password/banking fields; sync opt-in; instant revoke).
- **Desktop global summon & web clipper**: Call Silan from any desktop app (quick ask, rewrite selection, global voice-to-text, clip webpage/text directly into a space).
- **Mobile & sleep continuity**: Responsive mobile web connects to the same host; optional lightweight encrypted standby relay holds notifications/captures when the main desktop sleeps.

### Pillar 4 — Multimodal Understanding, Search & Cost Sovereignty
- **Native multimodal intake**: Screenshots/images, long PDFs, spreadsheets/CSVs, voice memos/meeting transcripts.
- **Global instant search (`Cmd+K`)** across conversations, living notes, local file summaries, memories, commitments, and past deliberations.
- **Periodic reflection review**: Weekly/project digest of key judgments, assumptions validated or overturned, and open commitments—turning daily work into human cognitive growth.
- **Transparent routing & spend guardrails**: Automatic light/heavy model routing, clear token/cost ledger per space/task, daily spend caps, and graceful offline/rate-limit degradation.

### Pillar 5 — Neutral Model Routing, First-Class Agents & Kernel-Backed Clean-Room Isolation
- **Zero vendor lock-in**: Mix API keys and pluggable agent harnesses (e.g., `Codex`, `Claude Code`, `Pi`, `Antigravity`, or custom harness slugs); switch providers mid-task without losing memory, judgment history, or file progress.
- **First-Class Agents (Bots) under one All-Knowing Silan Brain**: Agents stand alongside Spaces as first-class citizens with dedicated Ring-0 compartments, distinct personas, preferred models/harnesses, private long-term memory, and a calm **Agent Home** (neither a cluttered console nor a cramped config sheet). Start every Space zero-friction with Silan Brain alone, summon any Agent via `@` on demand, and let the All-Knowing Brain govern cross-boundary disclosure and attenuated permissions downward.
- **External-grounded heterogeneous multi-agent collaboration & Kernel-Backed Clean-Room Isolated Runs**: Multi-agent tasks stay grounded via real external evidence (files, browser captures, script/test runs, plus domain-agnostic advisory `verifyHint` drift alerts), heterogeneous models/harnesses, and Ring-0 turn/budget ceilings—never ungrounded circular dialogue. The timeless OS primitive **Kernel-Backed Clean-Room Isolated Run (`sealed_runs` / `cmp_isolated_*`)** provides ephemeral Ring-0 compartments (`sensitive: true, indexInFts: false`), fresh `attenuateCap` read-only closures, configurable identity/path masking, optional seal-before-reveal (default auto-shred of raw input & mapping upon reveal), non-broadcasting spend accounting, recoverable parent-child cascade shred, and byte-identical non-interference. **Blind review, anonymous resume screening, devil's advocate, and fresh-eyes reader** sit cleanly as user-customizable Space recipes / guided templates on top of this general primitive—never a hardcoded engineering-only feature—with trust amortization over time.

### Pillar 6 — Real-World Execution, On-Demand Code Support & Team Repeatable Playbooks
- **Built-in execution**. Silan supports search, sandboxed calculation, batch edits with undo, steering and live policy reloads. The backend can [continue a suspended task on request](../../apps/daemon/src/s2/resume-runner.ts#L210). The Web batch card defaults to applying the edit only. [Showing the actual outcome of the remaining work](../plans/authorization-journey.md) is still pending.
- **Real-world connectors & On-Demand Skydive-class desktop collaboration**: Email, Calendar, mainstream MCP tools, and conversational triggers / portable `.md` Space recipes (`v0.6`). Legacy Playwright browser delegation (`v0.4`) evolves in `v0.6` into strictly **on-demand** embedded Electron `WebContentsView` CDP + cross-OS native desktop control (`DesktopUsePort`: OS Accessibility Tree + Visual Grounding) + model-neutral real-time video/audio `LiveScreenPort` with default read-only Cobalt `Guide` overlays, instant physical human takeover, anti-spoof Ring-0 confirmation, and a flagship **automated frontend/desktop visual & interactive QA testing** mode (never 24/7 ambient recording).
- **On-demand Code & Pluggable Remote Compute Support**: Appears **only** inside spaces with code/compute capabilities enabled (`isCodeSpace` preserved as a backward-compatible field while moving toward composable Space capabilities): syntax-highlighted Diff, Space-configurable verification & clean-room review recipes, pluggable remote compute gates, and leak-checked fast-forward merge—subservient to personal Agent OS calm, never turning Silan into a heavy multi-agent IDE console.
- **Multi-machine nodes (partial)**. Pairing and dispatch are available. The default CLI worker returns an input digest. Running actual workloads on another machine remains open under [F-06.06](./FEATURE_MAP.md).
- **High-difficulty repeatable Playbooks & Small-Team Shared Spaces**: Turn recurring complex workflows into adaptive reusable Playbooks; 3–5 person teams share a Space, Playbooks, and acceptance standards while every member's private memory stays strictly personal.

### Pillar 7 — Commitments, Privacy & Access & Credential Vault
- **Bidirectional Commitment Ledger (My Follow-ups / Awaiting Others · 我来跟进 / 对方跟进)**: Unified neutral tracking of outgoing and incoming follow-ups across 4 postures (*drive / watch / prep-to-last-inch / witness-only*); surfaces in `Today` only on real change or deadline.
- **User-visible Privacy & Access**: One clear view of every connected device, IME, agent, and external tool—what memories they accessed, what files they touched, one-click revoke, and explicit irreversible **Forget**.
- **Zero-plaintext Credential Vault**: Dedicated secure cards or external secret refs; pre-send secret interception; honest rotation warning + full local scrub if pasted by mistake; local secrets never sync off-machine.
- **Data sovereignty**: One-click encrypted backup, lossless machine restore, and open Markdown+JSON export at any time.

### Pillar 8 — Cross-Person Agent OS Collaboration
- Sovereign agent-to-agent coordination between independent Silan users (proposals, material handoffs, acceptance receipts, obligation tracking, dispute resolution).
- Strict sovereignty firewall: peer messages enter as untrusted external claims (`peer_asserted`), private spaces remain invisible, and outbound sharing enforces minimum disclosure.

---

## 3. Product Promise ↔ Kernel Guarantee Alignment

| User-Visible Product Promise | Underlying Enforced Mechanism |
| :--- | :--- |
| "Archived or paused context stays out of my way, yet can be woken on demand (and explicit sensitive-data destruction truly purges)" | Archive/decay active-context governance for everyday hygiene; Ring-0 compartment crypto-shredding + atomic Ring-1.5 projection purge reserved for explicit irreversible secret/NDA destruction |
| "Undo preserves my subsequent manual edits" | Encrypted pre-image and conflict-aware restore. [Batch policy](../../packages/cognition/src/s2-coedit-saga.ts#L204) separately decides whether to ask before editing. |
| "If I change my mind, pending actions stop immediately" | Mandate flip advances Ring-0 `authority_epoch` + `v0.1.1` lease/hash/state checks |
| "My keyboard helps everywhere without seeing my PC files or private vault" | Narrow `ime:*` capabilities + hardware-bound ES256 DPoP + instant revocation |
| "Heavy agents and self-hosting won't leak private docs or corrupt main" | Isolated worktrees + `bwrap` read-only referee + outbound leak firewall + RAM-only credential leases |
| "The interface stays refined, calm, and coherent" | Track A-0 paradigm redesign + Lev prototype approval gate before React code |
