import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CommitmentStore, EvaluateMarginNoteInput, MarginNoteStore, MarginNoteTrigger } from "../../../../packages/cognition/src/index.ts";
import {
  ProactiveCalendarChangeEventSchema, ProactiveEmailReplyEventSchema, ProactiveTriggerConfigSchema,
  ProactiveTriggerRunRecordSchema, UpdateProactiveTriggerConfigBodySchema,
  type MarginNote, type ProactiveCalendarChangeEventInput, type ProactiveEmailReplyEventInput,
  type ProactiveTriggerConfig, type ProactiveTriggerRunRecord, type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { CalDavSyncResult, CompartmentEnvelopeStore, ImapSyncResult } from "../../../../packages/ports/src/index.ts";
import { getPatternOnlyLeakFirewall, OutputRedactor, type OutboundLeakFirewall, type PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { stageConnectorDraft, verifyStagedEmailDraft, type StagedEmailDraftPreview } from "../connectors/dispatch.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall, type SensitiveWriteFinding } from "../security/sensitive-write-guard.ts";
import type { BackgroundCognitionBudgetStore } from "../stores/background-cognition-budget.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type {
  DaemonAuthContext, RouteSafeCommitmentStore, RouteSafeDaemonDeps,
  RouteSafeDaemonStore, RouteSafeMemoryStore, RouteSafeNoteStore,
} from "../types.ts";
import type { ShredParticipant } from "./shred-participants.ts";

export interface ProactiveTriggerServiceDeps {
  readonly db?: DatabaseSync; readonly dataDir: string; readonly kernel: Microkernel;
  readonly store: DaemonStore | RouteSafeDaemonStore; readonly envelopeStore: CompartmentEnvelopeStore;
  readonly memoryStore: RouteSafeMemoryStore; readonly noteStore: RouteSafeNoteStore;
  readonly commitmentStore: CommitmentStore | RouteSafeCommitmentStore; readonly marginNoteStore: MarginNoteStore;
  readonly backgroundCognitionBudgetStore: BackgroundCognitionBudgetStore; readonly leakFirewall: OutboundLeakFirewall;
  readonly getLeakFirewallForAuth?: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  readonly getLeakFirewallForSpace?: (spaceId: string) => OutboundLeakFirewall;
  readonly getRedactorForSpace?: (spaceId: string) => OutputRedactor;
  readonly scanner?: PreSendSecretScanner; readonly getScannerForSpace?: (spaceId: string) => PreSendSecretScanner;
  readonly getActiveForegroundRunCount?: () => number; readonly nowMs?: () => number;
}

export interface ProactiveTriggerServiceOptions {
  readonly routinePollIntervalMs?: number; readonly defaultEstimatedCostUsd?: number;
  readonly maxOpenMarginNotesPerNote?: number; readonly generateMarginDraft?: EvaluateMarginNoteInput["generateDraft"];
}

export interface ProactiveTriggerActionResult {
  readonly run: ProactiveTriggerRunRecord; readonly executed: boolean; readonly marginNote?: MarginNote;
  readonly stagedDraft?: {
    readonly draftId: string; readonly accountId: string; readonly effectId: string; readonly effectState: string;
    readonly preSendPreview: StagedEmailDraftPreview | null; readonly confirmationCard: Record<string, unknown>;
  };
  readonly findings?: readonly SensitiveWriteFinding[];
}

export interface ProactiveRoutineTickResult {
  readonly skipped: boolean; readonly reason: "completed" | "already_running" | "foreground_run_active" | "aborted";
  readonly tickedAtMs: number; readonly enabledSpaceCount: number; readonly runs: readonly ProactiveTriggerActionResult[];
}

type ConfigRow = {
  space_id: string; compartment_id: string; enabled: number; email_reply_enabled: number;
  calendar_change_enabled: number; routine_interval_ms: number; allow_draft_replies: number;
  allow_margin_notes: number; max_actions_per_tick: number; updated_at_ms: number;
};
type RunRow = {
  id: string; space_id: string; compartment_id: string; trigger_kind: ProactiveTriggerRunRecord["triggerKind"];
  action_kind: ProactiveTriggerRunRecord["actionKind"]; status: ProactiveTriggerRunRecord["status"];
  summary: string; margin_note_id: string | null; draft_id: string | null; effect_id: string | null;
  effect_state: string | null; spent_cost_usd: number; created_at_ms: number;
};

const DEFAULT_CONFIG: ProactiveTriggerConfig = ProactiveTriggerConfigSchema.parse({});

export function initProactiveTriggerSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS proactive_trigger_configs (
      space_id TEXT PRIMARY KEY, compartment_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      email_reply_enabled INTEGER NOT NULL DEFAULT 0 CHECK (email_reply_enabled IN (0, 1)), calendar_change_enabled INTEGER NOT NULL DEFAULT 0 CHECK (calendar_change_enabled IN (0, 1)),
      routine_interval_ms INTEGER NOT NULL DEFAULT 1800000, allow_draft_replies INTEGER NOT NULL DEFAULT 0 CHECK (allow_draft_replies IN (0, 1)),
      allow_margin_notes INTEGER NOT NULL DEFAULT 1 CHECK (allow_margin_notes IN (0, 1)), max_actions_per_tick INTEGER NOT NULL DEFAULT 3, updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proactive_cfg_cmp ON proactive_trigger_configs(compartment_id);
    CREATE TABLE IF NOT EXISTS proactive_trigger_runs (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
      trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('email_reply', 'calendar_change', 'routine_tick')),
      action_kind TEXT NOT NULL CHECK (action_kind IN ('margin_note', 'email_reply_draft', 'skipped', 'blocked')),
      status TEXT NOT NULL, summary TEXT NOT NULL, margin_note_id TEXT, draft_id TEXT, effect_id TEXT, effect_state TEXT,
      spent_cost_usd REAL NOT NULL DEFAULT 0, created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proactive_runs_space ON proactive_trigger_runs(space_id, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_proactive_runs_cmp ON proactive_trigger_runs(compartment_id);
  `);
}

const mapConfigRow = (r: ConfigRow): ProactiveTriggerConfig => ProactiveTriggerConfigSchema.parse({
  enabled: r.enabled === 1, emailReplyEnabled: r.email_reply_enabled === 1, calendarChangeEnabled: r.calendar_change_enabled === 1,
  routineIntervalMs: Number(r.routine_interval_ms), allowDraftReplies: r.allow_draft_replies === 1,
  allowMarginNotes: r.allow_margin_notes === 1, maxActionsPerTick: Number(r.max_actions_per_tick), updatedAtMs: Number(r.updated_at_ms),
});

const mapRunRow = (r: RunRow): ProactiveTriggerRunRecord => ProactiveTriggerRunRecordSchema.parse({
  id: r.id, spaceId: r.space_id, compartmentId: r.compartment_id, triggerKind: r.trigger_kind, actionKind: r.action_kind,
  status: r.status, summary: r.summary, marginNoteId: r.margin_note_id, draftId: r.draft_id, effectId: r.effect_id,
  effectState: r.effect_state, spentCostUsd: Number(r.spent_cost_usd), createdAtMs: Number(r.created_at_ms),
});

/** v0.7 Proactive Trigger Engine (default OFF, per-space opt-in): imapflow/CalDAV/Routine behind budget, foreground yield, LeakFirewall & Ring-0 2PC. */
export class ProactiveTriggerService {
  private readonly db: DatabaseSync;
  private readonly deps: ProactiveTriggerServiceDeps;
  private readonly opts: ProactiveTriggerServiceOptions;
  private readonly nowMs: () => number;
  private readonly activeAborts = new Map<string, Set<AbortController>>();
  private readonly lastRoutineTickBySpace = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private routineRunning = false;

  constructor(deps: ProactiveTriggerServiceDeps, opts: ProactiveTriggerServiceOptions = {}) {
    const db = deps.db ?? (deps.store as DaemonStore).getDatabase?.();
    if (!db) throw new Error("ProactiveTriggerService requires a daemon.sqlite DatabaseSync handle");
    this.db = db; this.deps = deps; this.opts = opts; this.nowMs = deps.nowMs ?? (() => Date.now());
    initProactiveTriggerSchema(this.db);
  }

  start(intervalMs = this.opts.routinePollIntervalMs ?? 60_000): void {
    if (intervalMs <= 0 || this.timer) return;
    this.timer = setInterval(() => { void this.runRoutineTick(); }, intervalMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } this.notifyForegroundActivity("ProactiveTriggerServiceStopped"); }
  notifyForegroundActivity(reason = "ForegroundUserActivity"): number {
    let aborted = 0;
    for (const set of this.activeAborts.values()) {
      for (const ctrl of [...set]) if (!ctrl.signal.aborted) { ctrl.abort(new Error(`ProactiveYielded:${reason}`)); aborted += 1; }
      set.clear();
    }
    this.activeAborts.clear();
    return aborted + this.deps.backgroundCognitionBudgetStore.abortAllForForegroundActivity(reason);
  }
  getSpaceConfig(spaceId: string): ProactiveTriggerConfig {
    const row = this.db.prepare(`SELECT * FROM proactive_trigger_configs WHERE space_id = ?`).get(spaceId) as ConfigRow | undefined;
    return row ? mapConfigRow(row) : { ...DEFAULT_CONFIG };
  }
  setSpaceConfig(spaceId: string, patch: Partial<ProactiveTriggerConfig>, opts?: { compartmentId?: string }): ProactiveTriggerConfig {
    const space = this.deps.store.getSpace(spaceId);
    const compartmentId = opts?.compartmentId ?? space?.compartmentId;
    if (!compartmentId) throw new Error(`SpaceNotFound: '${spaceId}'`);
    if (space?.spaceKind === "shared" && patch.enabled === true) throw new Error("SharedSpaceProactiveDenied: personal Spaces only");
    const mergedPatch = UpdateProactiveTriggerConfigBodySchema.parse(Object.fromEntries(Object.entries(patch).filter(([k, v]) => k !== "updatedAtMs" && v !== undefined)));
    const now = this.nowMs();
    const next = ProactiveTriggerConfigSchema.parse({ ...this.getSpaceConfig(spaceId), ...mergedPatch, updatedAtMs: now });
    this.db.prepare(`INSERT INTO proactive_trigger_configs(space_id, compartment_id, enabled, email_reply_enabled, calendar_change_enabled, routine_interval_ms, allow_draft_replies, allow_margin_notes, max_actions_per_tick, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(space_id) DO UPDATE SET compartment_id = excluded.compartment_id, enabled = excluded.enabled, email_reply_enabled = excluded.email_reply_enabled, calendar_change_enabled = excluded.calendar_change_enabled, routine_interval_ms = excluded.routine_interval_ms, allow_draft_replies = excluded.allow_draft_replies, allow_margin_notes = excluded.allow_margin_notes, max_actions_per_tick = excluded.max_actions_per_tick, updated_at_ms = excluded.updated_at_ms`)
      .run(spaceId, compartmentId, next.enabled ? 1 : 0, next.emailReplyEnabled ? 1 : 0, next.calendarChangeEnabled ? 1 : 0, next.routineIntervalMs, next.allowDraftReplies ? 1 : 0, next.allowMarginNotes ? 1 : 0, next.maxActionsPerTick, now);
    return next;
  }
  listRuns(spaceId: string, limit = 50): ProactiveTriggerRunRecord[] {
    return (this.db.prepare(`SELECT * FROM proactive_trigger_runs WHERE space_id = ? ORDER BY created_at_ms DESC, id ASC LIMIT ?`).all(spaceId, Math.max(1, Math.min(200, Math.floor(limit)))) as unknown as RunRow[]).map(mapRunRow);
  }
  /** Space Forget hook: aborts live tasks and erases all config & run rows with 0-byte residue. */
  purgeBySpaceId(spaceId: string, opts?: { compartmentId?: string }): { deletedConfigs: number; deletedRuns: number; abortedTasks: number } {
    let abortedTasks = 0;
    for (const ctrl of [...(this.activeAborts.get(spaceId) ?? [])]) if (!ctrl.signal.aborted) { ctrl.abort(new Error("SpaceForgotten")); abortedTasks += 1; }
    this.activeAborts.delete(spaceId); this.lastRoutineTickBySpace.delete(spaceId);
    this.db.exec("PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
    try {
      const cmp = opts?.compartmentId;
      const delRuns = cmp ? this.db.prepare(`DELETE FROM proactive_trigger_runs WHERE space_id = ? OR compartment_id = ?`).run(spaceId, cmp) : this.db.prepare(`DELETE FROM proactive_trigger_runs WHERE space_id = ?`).run(spaceId);
      const delCfg = cmp ? this.db.prepare(`DELETE FROM proactive_trigger_configs WHERE space_id = ? OR compartment_id = ?`).run(spaceId, cmp) : this.db.prepare(`DELETE FROM proactive_trigger_configs WHERE space_id = ?`).run(spaceId);
      this.db.exec("COMMIT");
      return { deletedConfigs: Number(delCfg.changes), deletedRuns: Number(delRuns.changes), abortedTasks };
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  private resolveEligibleSpace(spaceId: string): Space | null {
    const sp = this.deps.store.getSpace(spaceId);
    if (!sp || sp.spaceKind === "shared" || sp.lifecycleState !== "active" || sp.status !== "active") return null;
    if (isSpaceCompartmentShredded(this.deps, sp) || isCompartmentShreddedAnywhere(this.deps, sp.compartmentId)) return null;
    return sp;
  }

  private trackAbort(spaceId: string): { ctrl: AbortController; release: () => void } {
    const ctrl = new AbortController();
    const set = this.activeAborts.get(spaceId) ?? new Set<AbortController>();
    this.activeAborts.set(spaceId, set);
    set.add(ctrl);
    return { ctrl, release: () => { set.delete(ctrl); if (set.size === 0) this.activeAborts.delete(spaceId); } };
  }

  private static readonly RUN_SQL = `INSERT INTO proactive_trigger_runs(id, space_id, compartment_id, trigger_kind, action_kind, status, summary, margin_note_id, draft_id, effect_id, effect_state, spent_cost_usd, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  private recordRun(rec: Omit<ProactiveTriggerRunRecord, "id" | "createdAtMs">): ProactiveTriggerRunRecord {
    const p = ProactiveTriggerRunRecordSchema.parse({ id: `ptr_${crypto.randomBytes(8).toString("hex")}`, ...rec, summary: rec.summary.trim().slice(0, 600) || "Proactive trigger evaluated", createdAtMs: this.nowMs() });
    this.db.prepare(ProactiveTriggerService.RUN_SQL).run(p.id, p.spaceId, p.compartmentId, p.triggerKind, p.actionKind, p.status, p.summary, p.marginNoteId, p.draftId, p.effectId, p.effectState, p.spentCostUsd, p.createdAtMs);
    return p;
  }

  private skipResult(space: Space, triggerKind: ProactiveTriggerRunRecord["triggerKind"], status: ProactiveTriggerRunRecord["status"], summary: string, opts?: { persist?: boolean; spentCostUsd?: number }): ProactiveTriggerActionResult {
    const base = { spaceId: space.id, compartmentId: space.compartmentId, triggerKind, actionKind: "skipped" as const, status, summary, marginNoteId: null, draftId: null, effectId: null, effectState: null, spentCostUsd: opts?.spentCostUsd ?? 0 };
    const run = opts?.persist === false
      ? ProactiveTriggerRunRecordSchema.parse({ id: `ptr_noop_${crypto.randomBytes(4).toString("hex")}`, ...base, createdAtMs: this.nowMs() })
      : this.recordRun(base);
    return { run, executed: false };
  }

  private blockResult(space: Space, triggerKind: ProactiveTriggerRunRecord["triggerKind"], source: string, summary: string, findings: readonly SensitiveWriteFinding[]): ProactiveTriggerActionResult {
    this.deps.store.emitEvent({ type: "secret.scan_blocked", spaceId: space.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { source, findingCount: findings.length } });
    return {
      run: this.recordRun({ spaceId: space.id, compartmentId: space.compartmentId, triggerKind, actionKind: "blocked", status: "blocked_leak_firewall", summary, marginNoteId: null, draftId: null, effectId: null, effectState: null, spentCostUsd: 0 }),
      executed: false, findings,
    };
  }

  private evaluateBudget(estimatedCostUsd: number, now: number) {
    const budgetStore = this.deps.backgroundCognitionBudgetStore;
    if (budgetStore.hasCustomPolicy()) {
      const gate = budgetStore.evaluateBudgetGate({ taskKind: "margin_notes", estimatedCostUsd, isManualOnDemand: false, nowMs: now });
      return { allowed: gate.allowed, reason: gate.reason, policy: gate.policy, spend: gate.spend };
    }
    const spend = budgetStore.getSpendSnapshot(now);
    const cap = Number((this.deps.store.getSpendBudget().dailyLimitUsd * 0.05).toFixed(6));
    return spend.dailySpentUsd + estimatedCostUsd > cap + 1e-12
      ? { allowed: false, reason: `Daily idle cognition cap ($${cap.toFixed(4)}) exceeded`, policy: undefined, spend }
      : { allowed: true, reason: "allowed", policy: undefined, spend };
  }

  private inspectOutbound(space: Space, auth: DaemonAuthContext | undefined, texts: readonly string[]) {
    const callerAuth: DaemonAuthContext = auth ?? { ok: true, principal: "human:proactive-owner", isHuman: true, spaceId: space.id };
    const callerFw = resolveSensitiveWriteFirewall(this.deps, callerAuth, space);
    const spaceFw = this.deps.getLeakFirewallForSpace?.(space.id) ?? this.deps.leakFirewall;
    const sample = texts.filter(Boolean).join("\n");
    const scanner = callerAuth.isHuman ? (this.deps.getScannerForSpace?.(space.id) ?? this.deps.scanner ?? null) : null;
    const callerCheck = inspectSensitiveWritePayload({ firewall: callerFw, scanner, texts, sourceKind: "export", includeEntropyFindings: true });
    const spaceVerdict = spaceFw.inspect(sample);
    const globalVerdict = this.deps.leakFirewall.inspect(sample);
    const blocked = callerCheck.action === "block" || spaceVerdict.action === "block" || globalVerdict.action === "block";
    const mapFindings = (list: typeof spaceVerdict.findings) => list.map((f) => ({ kind: f.kind, maskedPreview: f.maskedPreview, ruleId: f.ruleId, confidence: f.confidence }));
    const findings: SensitiveWriteFinding[] = callerAuth.isHuman
      ? [...callerCheck.findings, ...mapFindings(spaceVerdict.findings), ...(callerAuth.spaceId === undefined ? mapFindings(globalVerdict.findings) : [])]
      : blocked ? [{ kind: "secret_detected", maskedPreview: "[REDACTED]", confidence: "high" }] : [];
    return { blocked, findings };
  }

  private async runMarginAction(params: {
    space: Space; triggerKind: ProactiveTriggerRunRecord["triggerKind"]; marginTrigger: MarginNoteTrigger;
    summary: string; text: string; estimatedCostUsd: number; auth?: DaemonAuthContext; signal: AbortSignal;
    generateMarginDraft?: EvaluateMarginNoteInput["generateDraft"];
  }): Promise<ProactiveTriggerActionResult> {
    const { space, triggerKind, marginTrigger, summary, text, estimatedCostUsd, auth, signal } = params;
    const leak = this.inspectOutbound(space, auth, [summary, text]);
    if (leak.blocked) return this.blockResult(space, triggerKind, `proactive.${triggerKind}.margin`, "Blocked margin note containing sensitive secret pattern", leak.findings);
    const now = this.nowMs();
    const budget = this.evaluateBudget(estimatedCostUsd, now);
    if (!budget.allowed) return this.skipResult(space, triggerKind, "skipped_budget", budget.reason);

    const notes = this.deps.noteStore.listNotes({ spaceId: space.id })
      .filter((n) => n.compartmentId === space.compartmentId && n.wikiStatus !== "archived")
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id)).slice(0, 5);
    const maxOpen = Math.max(1, this.opts.maxOpenMarginNotesPerNote ?? 2);
    const budgetStore = this.deps.backgroundCognitionBudgetStore;

    for (const note of notes) {
      if (signal.aborted || (this.deps.getActiveForegroundRunCount?.() ?? 0) > 0) return this.skipResult(space, triggerKind, "aborted", "Yielded immediately to active foreground activity");
      if (this.deps.marginNoteStore.listMarginNotes({ spaceId: space.id, noteId: note.id }).length >= maxOpen) continue;
      const lease = budgetStore.beginBackgroundTask("margin_notes", undefined, { spaceId: space.id, compartmentId: space.compartmentId });
      let res;
      try {
        const draftGen = params.generateMarginDraft ?? this.opts.generateMarginDraft;
        res = await this.deps.marginNoteStore.evaluateTrigger({
          spaceId: space.id, compartmentId: space.compartmentId, noteId: note.id, trigger: marginTrigger,
          triggerSummary: summary, triggerText: text, noteReader: this.deps.noteStore,
          dailySpendUsd: budget.spend.dailySpentUsd, monthlySpendUsd: budget.spend.monthlySpentUsd, estimatedCostUsd, nowMs: now,
          ...(budget.policy ? { budgetPolicy: budget.policy } : {}), ...(draftGen ? { generateDraft: draftGen } : {}),
          signal: AbortSignal.any([lease.signal, signal]),
        });
      } finally { lease.finish(); }
      if (res.spentCostUsd > 0) budgetStore.recordSpend({ taskKind: "margin_notes", billingSource: budget.policy ? budget.policy.billingSource : "metered_api", costUsd: res.spentCostUsd, requestId: res.marginNote?.id, spaceId: space.id, compartmentId: space.compartmentId, nowMs: now });
      if (res.reason === "aborted") return this.skipResult(space, triggerKind, "aborted", "Aborted mid-evaluation due to foreground activity", { spentCostUsd: res.spentCostUsd });
      if (res.reason === "idle_quota_exceeded" || res.reason === "skipped_budget_inquiry" || res.reason === "skipped_paused") {
        return this.skipResult(space, triggerKind, "skipped_budget", `Skipped margin note (${res.reason})`, { spentCostUsd: res.spentCostUsd });
      }
      if (res.created && res.marginNote) {
        this.deps.store.emitEvent({ type: "margin_note.created", spaceId: space.id, entityId: res.marginNote.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { noteId: res.marginNote.noteId, trigger: res.marginNote.trigger, source: `proactive.${triggerKind}` } });
        const run = this.recordRun({ spaceId: space.id, compartmentId: space.compartmentId, triggerKind, actionKind: "margin_note", status: "completed", summary: res.marginNote.title, marginNoteId: res.marginNote.id, draftId: null, effectId: null, effectState: null, spentCostUsd: res.spentCostUsd });
        return { run, executed: true, marginNote: res.marginNote };
      }
    }
    return this.skipResult(space, triggerKind, "skipped_no_match", `No eligible colliding note found for ${triggerKind}`);
  }

  private async runEmailDraftAction(params: {
    space: Space; triggerKind: ProactiveTriggerRunRecord["triggerKind"]; accountId?: string;
    toAddress: string; subject: string; replyText: string; estimatedCostUsd: number; auth?: DaemonAuthContext; signal: AbortSignal;
  }): Promise<ProactiveTriggerActionResult> {
    const { space, triggerKind, accountId, toAddress, subject, replyText, estimatedCostUsd, auth, signal } = params;
    const accounts = this.deps.store.connectors.listAccounts({ spaceId: space.id, kind: "email_imap_smtp" }).filter((a) => a.status === "active");
    const account = (accountId ? accounts.find((a) => a.id === accountId) : accounts[0]) ?? null;
    if (!account) return this.skipResult(space, triggerKind, "skipped_no_match", "No active email connector account configured in Space");

    const leak = this.inspectOutbound(space, auth, [account.accountAddress, toAddress, subject, replyText]);
    if (leak.blocked) return this.blockResult(space, triggerKind, `proactive.${triggerKind}.email_draft`, "Outbound email reply draft blocked by OutboundLeakFirewall", leak.findings);

    const now = this.nowMs();
    const budget = this.evaluateBudget(estimatedCostUsd, now);
    if (!budget.allowed) return this.skipResult(space, triggerKind, "skipped_budget", budget.reason);
    if (signal.aborted || (this.deps.getActiveForegroundRunCount?.() ?? 0) > 0) return this.skipResult(space, triggerKind, "aborted", "Yielded before staging email reply draft due to foreground activity");

    const budgetStore = this.deps.backgroundCognitionBudgetStore;
    const lease = budgetStore.beginBackgroundTask("margin_notes", undefined, { spaceId: space.id, compartmentId: space.compartmentId });
    try {
      const stageAuth: DaemonAuthContext = { ok: true, principal: "human:proactive-draft", isHuman: true, spaceId: space.id };
      const dispatchDeps = {
        ...this.deps, nowMs: this.nowMs,
        getLeakFirewallForAuth: (a: DaemonAuthContext) => this.deps.getLeakFirewallForAuth?.(a) ?? this.deps.getLeakFirewallForSpace?.(space.id) ?? this.deps.leakFirewall ?? getPatternOnlyLeakFirewall(),
        getLeakFirewallForSpace: (sid: string) => this.deps.getLeakFirewallForSpace?.(sid) ?? this.deps.leakFirewall ?? getPatternOnlyLeakFirewall(),
        getRedactorForSpace: (sid: string) => this.deps.getRedactorForSpace?.(sid) ?? new OutputRedactor(),
      } as unknown as RouteSafeDaemonDeps;

      const staged = await stageConnectorDraft({
        deps: dispatchDeps, auth: stageAuth, space: { id: space.id, compartmentId: space.compartmentId }, account,
        input: { draftKind: "email_send", email: { to: [toAddress], cc: [], bcc: [], subject, text: replyText, attachments: [] } },
      });
      if (staged.status === 422) return this.blockResult(space, triggerKind, `proactive.${triggerKind}.email_draft`, "Email reply draft blocked by OutboundLeakFirewall during staging", (staged.body.findings as SensitiveWriteFinding[] | undefined) ?? []);
      if (staged.status !== 202) return this.skipResult(space, triggerKind, "skipped_no_match", `Draft staging returned status ${staged.status}: ${String(staged.body.error ?? "failed")}`);

      const draft = staged.body.draft as { id: string };
      const effectId = String(staged.body.effectId);
      const effectState = String(staged.body.state ?? "Prepared");
      const previewRes = await verifyStagedEmailDraft({ deps: dispatchDeps, auth: stageAuth, draftId: draft.id });
      const preSendPreview = previewRes.status === 200 ? (previewRes.body.preview as StagedEmailDraftPreview) : null;
      if (estimatedCostUsd > 0) budgetStore.recordSpend({ taskKind: "margin_notes", billingSource: budget.policy ? budget.policy.billingSource : "metered_api", costUsd: estimatedCostUsd, requestId: draft.id, spaceId: space.id, compartmentId: space.compartmentId, nowMs: now });
      const run = this.recordRun({ spaceId: space.id, compartmentId: space.compartmentId, triggerKind, actionKind: "email_reply_draft", status: "completed", summary: `Staged reply draft awaiting 2PC confirmation: ${subject}`.slice(0, 600), marginNoteId: null, draftId: draft.id, effectId, effectState, spentCostUsd: estimatedCostUsd });
      return { run, executed: true, stagedDraft: { draftId: draft.id, accountId: account.id, effectId, effectState, preSendPreview, confirmationCard: (staged.body.confirmationCard as Record<string, unknown>) ?? {} } };
    } finally { lease.finish(); }
  }

  private guardChannel(spaceId: string, triggerKind: "email_reply" | "calendar_change", channelKey: "emailReplyEnabled" | "calendarChangeEnabled", signal?: AbortSignal) {
    const space = this.resolveEligibleSpace(spaceId);
    if (!space) throw new Error(`SpaceUnavailable: '${spaceId}' is missing, shared, archived, or shredded`);
    const cfg = this.getSpaceConfig(space.id);
    if (!cfg.enabled || !cfg[channelKey]) return { ok: false as const, res: this.skipResult(space, triggerKind, "skipped_disabled", `Proactive ${triggerKind} trigger is disabled for this Space`, { persist: false }) };
    if ((this.deps.getActiveForegroundRunCount?.() ?? 0) > 0 || signal?.aborted) return { ok: false as const, res: this.skipResult(space, triggerKind, "skipped_foreground_active", `Skipped ${triggerKind} trigger while foreground run is active`) };
    return { ok: true as const, space, cfg };
  }

  /** Trigger 1: Handle incoming email / reply event (imapflow sync or explicit delivery). */
  async handleEmailReplyEvent(
    spaceId: string, rawEvent: Omit<ProactiveEmailReplyEventInput, "kind"> & { kind?: "email_reply" },
    opts?: { readonly auth?: DaemonAuthContext; readonly signal?: AbortSignal; readonly generateMarginDraft?: EvaluateMarginNoteInput["generateDraft"] },
  ): Promise<ProactiveTriggerActionResult> {
    const event = ProactiveEmailReplyEventSchema.parse({ ...rawEvent, kind: "email_reply" });
    const g = this.guardChannel(spaceId, "email_reply", "emailReplyEnabled", opts?.signal);
    if (!g.ok) return g.res;
    const { space, cfg } = g;
    const { ctrl, release } = this.trackAbort(space.id);
    const signal = opts?.signal ? AbortSignal.any([ctrl.signal, opts.signal]) : ctrl.signal;
    const estCost = event.estimatedCostUsd ?? this.opts.defaultEstimatedCostUsd ?? 0.004;
    try {
      const wantsDraft = event.preferredAction === "email_reply_draft" || (event.preferredAction === "auto" && Boolean(event.suggestedReplyText));
      if (wantsDraft && cfg.allowDraftReplies) {
        const replySubject = /^re:/i.test(event.subject.trim()) ? event.subject.trim() : `Re: ${event.subject.trim()}`;
        const replyBody = event.suggestedReplyText?.trim() || `收到关于「${event.subject}」的回信，已整理草稿待本人审阅确认后发出。`;
        return await this.runEmailDraftAction({ space, triggerKind: "email_reply", accountId: event.accountId, toAddress: event.replyToAddress ?? event.from, subject: replySubject, replyText: replyBody, estimatedCostUsd: estCost, auth: opts?.auth, signal });
      }
      if (!cfg.allowMarginNotes) return this.skipResult(space, "email_reply", "skipped_disabled", "Margin notes and draft replies are both disabled");
      return await this.runMarginAction({ space, triggerKind: "email_reply", marginTrigger: "folder_new_material", summary: `新回信：${event.subject} (${event.from})`, text: `${event.subject}\n${event.textBody}`, estimatedCostUsd: estCost, auth: opts?.auth, signal, generateMarginDraft: opts?.generateMarginDraft });
    } finally { release(); }
  }

  /** Trigger 2: Handle CalDAV calendar change / conflict event. */
  async handleCalendarChangeEvent(
    spaceId: string, rawEvent: Omit<ProactiveCalendarChangeEventInput, "kind"> & { kind?: "calendar_change" },
    opts?: { readonly auth?: DaemonAuthContext; readonly signal?: AbortSignal; readonly generateMarginDraft?: EvaluateMarginNoteInput["generateDraft"] },
  ): Promise<ProactiveTriggerActionResult> {
    const event = ProactiveCalendarChangeEventSchema.parse({ ...rawEvent, kind: "calendar_change" });
    const g = this.guardChannel(spaceId, "calendar_change", "calendarChangeEnabled", opts?.signal);
    if (!g.ok) return g.res;
    const { space, cfg } = g;
    const { ctrl, release } = this.trackAbort(space.id);
    const signal = opts?.signal ? AbortSignal.any([ctrl.signal, opts.signal]) : ctrl.signal;
    const estCost = event.estimatedCostUsd ?? this.opts.defaultEstimatedCostUsd ?? 0.004;
    try {
      if (event.preferredAction === "email_reply_draft" && cfg.allowDraftReplies && event.organizerEmail) {
        const replyBody = event.suggestedReplyText?.trim() || `关于日程「${event.summary}」(${new Date(event.startMs).toISOString()}) 的时间变动，建议协调替代时段。`;
        return await this.runEmailDraftAction({ space, triggerKind: "calendar_change", accountId: event.accountId, toAddress: event.organizerEmail, subject: `Re: ${event.summary}`, replyText: replyBody, estimatedCostUsd: estCost, auth: opts?.auth, signal });
      }
      const conflictNote = event.conflictingEventSummary ? ` 与「${event.conflictingEventSummary}」冲突` : "";
      return await this.runMarginAction({ space, triggerKind: "calendar_change", marginTrigger: "commitment_due_soon", summary: `日程变更(${event.changeKind})：${event.summary}${conflictNote}`, text: `${event.summary} ${event.description} ${event.location} ${event.conflictingEventSummary ?? ""}`.trim(), estimatedCostUsd: estCost, auth: opts?.auth, signal, generateMarginDraft: opts?.generateMarginDraft });
    } finally { release(); }
  }

  /** Adapter: feeds real `imapflow` `ImapSyncResult` messages into `handleEmailReplyEvent`. */
  async ingestImapSyncResult(spaceId: string, accountId: string, syncRes: ImapSyncResult, opts?: { readonly auth?: DaemonAuthContext; readonly signal?: AbortSignal }): Promise<ProactiveTriggerActionResult[]> {
    const cfg = this.getSpaceConfig(spaceId);
    if (!cfg.enabled || !cfg.emailReplyEnabled) return [];
    const results: ProactiveTriggerActionResult[] = [];
    for (const msg of syncRes.messages.slice(0, cfg.maxActionsPerTick)) {
      if (opts?.signal?.aborted) break;
      const res = await this.handleEmailReplyEvent(spaceId, { accountId, mailbox: syncRes.mailbox, uid: msg.uid, messageId: msg.messageId, from: msg.from || "unknown@local", to: msg.to, subject: msg.subject, textBody: msg.textBody, occurredAtMs: msg.dateMs, preferredAction: "auto" }, opts);
      results.push(res);
      if (["skipped_budget", "skipped_foreground_active", "aborted"].includes(res.run.status)) break;
    }
    return results;
  }

  /** Adapter: feeds real `CalDavCalendarPort` `CalDavSyncResult` changes/conflicts into `handleCalendarChangeEvent`. */
  async ingestCalDavSyncResult(spaceId: string, accountId: string, syncRes: CalDavSyncResult, opts?: { readonly auth?: DaemonAuthContext; readonly signal?: AbortSignal }): Promise<ProactiveTriggerActionResult[]> {
    const cfg = this.getSpaceConfig(spaceId);
    if (!cfg.enabled || !cfg.calendarChangeEnabled) return [];
    const results: ProactiveTriggerActionResult[] = [];
    for (let i = 0; i < Math.min(syncRes.events.length, cfg.maxActionsPerTick); i++) {
      if (opts?.signal?.aborted) break;
      const ev = syncRes.events[i]!;
      const conflict = syncRes.events.find((o, j) => j !== i && ev.startMs < o.endMs && o.startMs < ev.endMs);
      const res = await this.handleCalendarChangeEvent(spaceId, { accountId, calendarUrl: syncRes.calendarUrl, remoteUid: ev.uid, remoteEtag: ev.remoteEtag, summary: ev.summary, description: ev.description, location: ev.location, startMs: ev.startMs, endMs: ev.endMs, changeKind: conflict ? "conflict" : "updated", ...(conflict ? { conflictingEventSummary: conflict.summary } : {}), preferredAction: "margin_note" }, opts);
      results.push(res);
      if (["skipped_budget", "skipped_foreground_active", "aborted"].includes(res.run.status)) break;
    }
    return results;
  }

  /** Trigger 3: Periodic Routine tick over active personal Spaces with explicit `enabled === true`. */
  async runRoutineTick(opts?: { readonly spaceId?: string; readonly force?: boolean; readonly auth?: DaemonAuthContext; readonly signal?: AbortSignal; readonly estimatedCostUsd?: number }): Promise<ProactiveRoutineTickResult> {
    const tickedAtMs = this.nowMs();
    if (this.routineRunning) return { skipped: true, reason: "already_running", tickedAtMs, enabledSpaceCount: 0, runs: [] };
    if ((this.deps.getActiveForegroundRunCount?.() ?? 0) > 0 || opts?.signal?.aborted) return { skipped: true, reason: "foreground_run_active", tickedAtMs, enabledSpaceCount: 0, runs: [] };
    const enabledRows = opts?.spaceId
      ? (this.db.prepare(`SELECT * FROM proactive_trigger_configs WHERE enabled = 1 AND space_id = ?`).all(opts.spaceId) as unknown as ConfigRow[])
      : (this.db.prepare(`SELECT * FROM proactive_trigger_configs WHERE enabled = 1 ORDER BY space_id ASC`).all() as unknown as ConfigRow[]);
    if (enabledRows.length === 0) return { skipped: false, reason: "completed", tickedAtMs, enabledSpaceCount: 0, runs: [] };

    this.routineRunning = true;
    const runs: ProactiveTriggerActionResult[] = [];
    let aborted = false;
    try {
      for (const row of enabledRows) {
        if (opts?.signal?.aborted || (this.deps.getActiveForegroundRunCount?.() ?? 0) > 0) { aborted = true; break; }
        const space = this.resolveEligibleSpace(row.space_id);
        if (!space) continue;
        const cfg = mapConfigRow(row);
        if (!opts?.force && tickedAtMs - (this.lastRoutineTickBySpace.get(space.id) ?? 0) < cfg.routineIntervalMs) continue;
        this.lastRoutineTickBySpace.set(space.id, tickedAtMs);

        const { ctrl, release } = this.trackAbort(space.id);
        const signal = opts?.signal ? AbortSignal.any([ctrl.signal, opts.signal]) : ctrl.signal;
        const estCost = opts?.estimatedCostUsd ?? this.opts.defaultEstimatedCostUsd ?? 0.004;
        try {
          const surfacing = this.deps.commitmentStore.getSurfacingCommitments({ spaceId: space.id, nowMs: tickedAtMs, dueSoonWindowMs: 86_400_000, markSurfaced: false }).filter((it) => it.reason === "due_soon" || it.reason === "overdue");
          let actions = 0;
          for (const { commitment, reason } of surfacing) {
            if (actions >= cfg.maxActionsPerTick || signal.aborted || !cfg.allowMarginNotes) break;
            const res = await this.runMarginAction({ space, triggerKind: "routine_tick", marginTrigger: "commitment_due_soon", summary: `定时例行巡检(${reason})：${commitment.title}`, text: `${commitment.title} ${commitment.description ?? ""} ${commitment.counterparty ?? ""}`.trim(), estimatedCostUsd: estCost, auth: opts?.auth, signal });
            runs.push(res); actions += 1;
            if (res.run.status === "aborted") { aborted = true; break; }
            if (res.run.status === "skipped_budget") break;
          }
          if (aborted) break;
        } finally { release(); }
      }
      return { skipped: false, reason: aborted ? "aborted" : "completed", tickedAtMs, enabledSpaceCount: enabledRows.length, runs };
    } finally { this.routineRunning = false; }
  }
}

/** Creates a `ShredParticipant` adapter so Space Forget erases proactive trigger configs & runs with 0-byte residue. */
export function createProactiveTriggerShredParticipant(service: ProactiveTriggerService): ShredParticipant {
  return {
    id: "builtin:proactive-triggers", priority: 37, phase: "post_store_purge",
    purge(ctx) {
      if (!ctx.spaceId) return { deletedRows: 0, scrubbedItems: 0 };
      const res = service.purgeBySpaceId(ctx.spaceId, { compartmentId: ctx.compartmentId });
      return { deletedRows: res.deletedConfigs + res.deletedRuns, scrubbedItems: res.abortedTasks, detail: res };
    },
  };
}
