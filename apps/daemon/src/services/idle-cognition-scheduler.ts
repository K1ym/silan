import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommitmentStore, EvaluateMarginNoteInput, EvaluateMarginNoteResult, FolderSnapshotProvider, MarginNoteStore, MarginNoteTrigger, WikiCompileBudgetStatus } from "../../../../packages/cognition/src/index.ts";
import type { BackgroundCognitionHarnessSecuritySpec, BackgroundCognitionInferencePort, NoteDocument, Space, WikiCompileBatchSummary, WikiNoteStoragePort } from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../../packages/memory/src/index.ts";
import { createWikiNoteStoragePort, type NoteStore } from "../../../../packages/notes/src/index.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import { getPatternOnlySecretScanner, type PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import type { BackgroundCognitionBudgetStore } from "../stores/background-cognition-budget.ts";
import { resolveCognitionQueries, type CognitionQueryStore } from "../stores/cognition-queries.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import { collectWikiExclusions } from "./memory-wiki.ts";

export interface IdleCognitionSchedulerDeps {
  readonly kernel: Microkernel; readonly store: DaemonStore; readonly memoryStore: MemoryProjectionStore;
  readonly noteStore: NoteStore; readonly commitmentStore: CommitmentStore; readonly marginNoteStore: MarginNoteStore;
  readonly folderSnapshotProvider: FolderSnapshotProvider; readonly backgroundCognitionBudgetStore: BackgroundCognitionBudgetStore;
  readonly cognitionQueries?: CognitionQueryStore; readonly backgroundCognitionPort?: BackgroundCognitionInferencePort;
  readonly wikiStorage?: WikiNoteStoragePort; readonly scanner?: PreSendSecretScanner;
  readonly getScannerForSpace?: (spaceId: string) => PreSendSecretScanner;
  readonly dataDir?: string; readonly secretsDir?: string;
  readonly getActiveForegroundRunCount?: () => number; readonly now?: () => number; readonly nowMs?: () => number;
}

export interface IdleCognitionSchedulerOptions {
  readonly enabled?: boolean; readonly intervalMs?: number; readonly quietWindowMs?: number;
  readonly draftQuietWindowMs?: number; readonly dueSoonWindowMs?: number;
  readonly maxOpenMarginNotesPerNote?: number; readonly maxConsolidationItemsPerSpace?: number;
  readonly harnessSecurity?: BackgroundCognitionHarnessSecuritySpec;
  readonly marginNoteEstimatedCostUsd?: number; readonly generateMarginDraft?: EvaluateMarginNoteInput["generateDraft"];
}

export interface IdleSpaceCruiseReport {
  readonly spaceId: string; readonly consolidationBatchId: string | null; readonly consolidationProcessedItems: number;
  readonly wikiBatchId: string | null; readonly wikiBudgetStatus: WikiCompileBudgetStatus | "skipped_no_delta" | "skipped_policy";
  readonly wikiStoppedReason?: WikiCompileBatchSummary["stoppedReason"]; readonly createdMarginNoteIds: readonly string[];
}

export interface IdleCruiseTickResult {
  readonly skipped: boolean;
  readonly reason: "completed" | "disabled" | "already_running" | "foreground_recent" | "foreground_run_active" | "aborted";
  readonly tickedAtMs: number; readonly spaces: readonly IdleSpaceCruiseReport[]; readonly dueSoonMarginNoteIds: readonly string[];
}

const isBudgetStop = (r: EvaluateMarginNoteResult["reason"]): boolean =>
  r === "idle_quota_exceeded" || r === "skipped_budget_inquiry" || r === "skipped_paused" || r === "aborted";

function parseCommitmentNoteRef(sourceRef: string | undefined): { noteId: string; blockId: string | null } | null {
  const raw = sourceRef?.trim();
  if (!raw) return null;
  if (raw.startsWith("note:")) { const [noteId, blockId] = raw.slice(5).split(":").filter(Boolean); return noteId ? { noteId, blockId: blockId ?? null } : null; }
  return /^note_[A-Za-z0-9._-]+$/.test(raw) ? { noteId: raw, blockId: null } : null;
}

function readMountedExcerpt(mountedFolders: readonly string[], relPath: string, dataDir?: string, secretsDir?: string): string {
  try {
    const base = dataDir ?? path.join(os.tmpdir(), ".silan-idle-noop");
    const guard = new PathGuard({ mountedFolders, secretsDir: secretsDir ?? path.join(base, "secrets"), preimageDir: path.join(base, "preimages"), kernelDir: base });
    for (const root of guard.getCanonicalMounts()) {
      const full = path.resolve(root, relPath);
      try { guard.resolveAndValidate(full); } catch { continue; }
      const st = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink > 1 || st.size === 0) continue;
      const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try { const buf = Buffer.allocUnsafe(Math.min(2048, st.size)); const slice = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)); return slice.includes(0) ? "" : slice.toString("utf8").trim(); }
      finally { fs.closeSync(fd); }
    }
  } catch { /* ignore unreadable or mock-only paths */ }
  return "";
}

/** Unified F-02.07 Idle Consolidation/Wiki Cruise Scheduler & F-02.08 Quiet Margin Trigger. */
export class IdleCognitionScheduler {
  private readonly deps: IdleCognitionSchedulerDeps;
  private readonly queries: CognitionQueryStore;
  private readonly wikiStorage: WikiNoteStoragePort;
  private readonly now: () => number;
  private readonly opts: IdleCognitionSchedulerOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private activeAbort: AbortController | null = null;
  private lastForegroundAtMs: number;
  private readonly spaceState = new Map<string, { consTs: number; wikiTs: number; folderTs: number; seenFiles: Map<string, number> }>();
  private readonly pendingDrafts = new Map<string, { spaceId: string; noteId: string; blockIds: Set<string>; editedAtMs: number }>();

  constructor(deps: IdleCognitionSchedulerDeps, opts: IdleCognitionSchedulerOptions = {}) {
    this.deps = deps; this.queries = resolveCognitionQueries(deps);
    this.wikiStorage = deps.wikiStorage ?? createWikiNoteStoragePort(deps.noteStore);
    this.now = deps.now ?? deps.nowMs ?? (() => Date.now());
    this.opts = opts; this.lastForegroundAtMs = this.now();
  }

  private getSpaceState(spaceId: string) {
    let st = this.spaceState.get(spaceId);
    if (!st) { st = { consTs: 0, wikiTs: 0, folderTs: 0, seenFiles: new Map() }; this.spaceState.set(spaceId, st); }
    return st;
  }

  start(): void {
    const intervalMs = Math.max(0, this.opts.intervalMs ?? 15 * 60_000);
    if (this.opts.enabled === false || intervalMs <= 0 || this.timer) return;
    this.timer = setInterval(() => { void this.runCruiseTick(); }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.activeAbort?.abort(new Error("IdleSchedulerStopped"));
    this.deps.backgroundCognitionBudgetStore.abortAllForForegroundActivity("idle_scheduler_stopped");
  }

  isRunning(): boolean { return this.running; }

  recordForegroundActivity(atMs?: number): void {
    this.lastForegroundAtMs = Math.max(this.lastForegroundAtMs, atMs ?? this.now());
    this.activeAbort?.abort(new Error("ForegroundUserActivity"));
    this.deps.backgroundCognitionBudgetStore.abortAllForForegroundActivity("foreground_activity");
  }

  recordHumanNoteEdit(spaceId: string, noteId: string, blockIds?: readonly string[], atMs?: number): void {
    const ts = atMs ?? this.now(), key = `${spaceId}:${noteId}`, prev = this.pendingDrafts.get(key);
    this.recordForegroundActivity(ts);
    if (prev) { prev.editedAtMs = Math.max(prev.editedAtMs, ts); for (const id of blockIds ?? []) prev.blockIds.add(id); }
    else this.pendingDrafts.set(key, { spaceId, noteId, blockIds: new Set(blockIds ?? []), editedAtMs: ts });
  }

  private isEligibleSpace(sp: Space | null | undefined): sp is Space {
    return Boolean(sp && sp.spaceKind !== "shared" && sp.lifecycleState === "active" && sp.status === "active"
      && !isSpaceCompartmentShredded(this.deps, sp) && !isCompartmentShreddedAnywhere(this.deps, sp.compartmentId));
  }

  private latestMemoryTs(spaceId: string, cmpId: string): number {
    const row = this.deps.memoryStore.getDatabase().prepare(
      `SELECT MAX(recorded_at) AS max_ts FROM memory_entries WHERE is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active' AND compartment_id = ? AND space_id = ?`,
    ).get(cmpId, spaceId) as { max_ts: number | null } | undefined;
    return Number(row?.max_ts ?? 0);
  }

  private recentNotes(space: Space, limit = 5): NoteDocument[] {
    return this.deps.noteStore.listNotes({ spaceId: space.id }).filter((n) => n.compartmentId === space.compartmentId && n.wikiStatus !== "archived")
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id)).slice(0, limit);
  }

  private async evaluateMargin(p: {
    space: Space; noteId: string; blockId?: string | null; sourceCmps?: readonly string[];
    trigger: MarginNoteTrigger; summary: string; text: string; signal?: AbortSignal;
  }): Promise<EvaluateMarginNoteResult | null> {
    if (p.signal?.aborted) return null;
    if (this.deps.marginNoteStore.listMarginNotes({ spaceId: p.space.id, noteId: p.noteId }).length >= Math.max(1, this.opts.maxOpenMarginNotesPerNote ?? 2)) return null;
    const scanner = this.deps.getScannerForSpace?.(p.space.id) ?? this.deps.scanner ?? getPatternOnlySecretScanner();
    if (!scanner.scan(`${p.summary}\n${p.text}`).clean) return null;
    const budgetStore = this.deps.backgroundCognitionBudgetStore;
    const policy = budgetStore.hasCustomPolicy() ? budgetStore.getPolicy() : undefined;
    const now = this.now(), spend = budgetStore.getSpendSnapshot(now);
    const lease = budgetStore.beginBackgroundTask("margin_notes", undefined, { spaceId: p.space.id, compartmentId: p.space.compartmentId });
    let res: EvaluateMarginNoteResult;
    try {
      res = await this.deps.marginNoteStore.evaluateTrigger({
        spaceId: p.space.id, compartmentId: p.space.compartmentId, sourceCompartmentIds: p.sourceCmps,
        noteId: p.noteId, blockId: p.blockId ?? null, trigger: p.trigger, triggerSummary: p.summary, triggerText: p.text,
        noteReader: this.deps.noteStore, dailySpendUsd: spend.dailySpentUsd, monthlySpendUsd: spend.monthlySpentUsd, nowMs: now,
        ...(policy ? { budgetPolicy: policy } : {}),
        ...(this.opts.marginNoteEstimatedCostUsd !== undefined ? { estimatedCostUsd: this.opts.marginNoteEstimatedCostUsd } : {}),
        ...(this.opts.generateMarginDraft ? { generateDraft: this.opts.generateMarginDraft } : {}),
        signal: p.signal ? AbortSignal.any([lease.signal, p.signal]) : lease.signal,
      });
    } finally { lease.finish(); }
    if (res.spentCostUsd > 0) budgetStore.recordSpend({ taskKind: "margin_notes", billingSource: policy ? policy.billingSource : "metered_api", costUsd: res.spentCostUsd, requestId: res.marginNote?.id, spaceId: p.space.id, compartmentId: p.space.compartmentId, nowMs: now });
    if (policy && res.reason === "skipped_budget_inquiry" && policy.promptState === "confirmed_active") budgetStore.evaluateBudgetGate({ taskKind: "margin_notes", estimatedCostUsd: this.opts.marginNoteEstimatedCostUsd ?? 0.005, isManualOnDemand: false, nowMs: now });
    if (res.created && res.marginNote) this.deps.store.emitEvent({ type: "margin_note.created", spaceId: p.space.id, entityId: res.marginNote.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { noteId: res.marginNote.noteId, trigger: res.marginNote.trigger } });
    return res;
  }

  async notifyDraftClosed(spaceId: string, noteId: string, blockIds?: readonly string[], opts?: { readonly force?: boolean; readonly signal?: AbortSignal }): Promise<EvaluateMarginNoteResult[]> {
    const key = `${spaceId}:${noteId}`, pending = this.pendingDrafts.get(key), space = this.deps.store.getSpace(spaceId);
    const doc = this.isEligibleSpace(space) ? this.deps.noteStore.getNote(noteId, { spaceId: space.id }) : null;
    if (!this.isEligibleSpace(space) || !doc || doc.compartmentId !== space.compartmentId) { this.pendingDrafts.delete(key); return []; }
    if (!opts?.force && this.now() - (pending?.editedAtMs ?? doc.updatedAtMs) < Math.max(0, this.opts.draftQuietWindowMs ?? 3 * 60_000)) return [];
    const validBlocks = [...new Set([...(blockIds ?? []), ...(pending ? [...pending.blockIds] : [])])].filter((id) => doc.blocks.some((b) => b.id === id)).slice(0, 3);
    const targets: Array<string | null> = validBlocks.length > 0 ? validBlocks : [null];
    const mems = this.queries.listVisibleMemoriesPaginated({ actorId: "silan:idle_scheduler", spaceId: space.id, allowCrossSpace: false, ...collectLiveMemoryExclusions(this.deps) }, this.now(), { limit: 20 }).entries;
    const materials = [
      ...mems.filter((m) => m.compartmentId === space.compartmentId).map((m) => ({ summary: `草稿对照：${m.title}`, text: `${m.title} ${m.content}`, cmpId: m.compartmentId })),
      ...this.deps.commitmentStore.listCommitments({ spaceId: space.id, openOnly: true }).filter((c) => c.compartmentId === space.compartmentId).map((c) => ({ summary: `关联承诺：${c.title}`, text: `${c.title} ${c.description ?? ""}`.trim(), cmpId: c.compartmentId })),
    ];
    const results: EvaluateMarginNoteResult[] = [];
    let aborted = false;
    outer: for (const blockId of targets) {
      for (const mat of materials) {
        const res = await this.evaluateMargin({ space, noteId: doc.id, blockId, sourceCmps: [mat.cmpId], trigger: "draft_closed", summary: mat.summary, text: mat.text, signal: opts?.signal });
        if (!res) break outer;
        results.push(res);
        if (res.reason === "aborted") { aborted = true; break outer; }
        if (isBudgetStop(res.reason)) break outer;
        if (res.created) break;
      }
    }
    if (!aborted) this.pendingDrafts.delete(key);
    return results;
  }

  private async scanFolderChanges(space: Space, signal?: AbortSignal): Promise<string[]> {
    if (space.mountedFolders.length === 0) return [];
    const st = this.getSpaceState(space.id);
    const fresh = this.deps.folderSnapshotProvider.getRecentChanges(space.mountedFolders, { sinceMs: st.folderTs, maxItems: 8 }).filter((ch) => st.seenFiles.get(ch.path) !== ch.atMs);
    if (fresh.length === 0) return [];
    const notes = this.recentNotes(space, 5), created: string[] = [];
    outer: for (const ch of fresh) {
      if (signal?.aborted) break;
      const excerpt = readMountedExcerpt(space.mountedFolders, ch.path, this.deps.dataDir, this.deps.secretsDir);
      const text = excerpt ? `${ch.path}\n${excerpt}` : `Mounted folder material updated: ${ch.path}`;
      for (const note of notes) {
        const res = await this.evaluateMargin({ space, noteId: note.id, trigger: "folder_new_material", summary: `挂载目录变更：${ch.path}`, text, signal });
        if (!res) continue;
        if (res.created && res.marginNote) { created.push(res.marginNote.id); break; }
        if (isBudgetStop(res.reason)) break outer;
      }
      st.seenFiles.set(ch.path, ch.atMs);
      if (ch.atMs > st.folderTs) st.folderTs = ch.atMs;
    }
    return created;
  }

  async evaluateDueSoonMarginNotes(spaceId?: string, opts?: { readonly dueSoonWindowMs?: number; readonly signal?: AbortSignal }): Promise<EvaluateMarginNoteResult[]> {
    const items = this.deps.commitmentStore.getSurfacingCommitments({ spaceId, nowMs: this.now(), dueSoonWindowMs: opts?.dueSoonWindowMs ?? Math.max(0, this.opts.dueSoonWindowMs ?? 86_400_000), markSurfaced: false }).filter((it) => it.reason === "due_soon" || it.reason === "overdue");
    const results: EvaluateMarginNoteResult[] = [];
    for (const { commitment, reason } of items) {
      if (opts?.signal?.aborted) break;
      const space = this.deps.store.getSpace(commitment.spaceId);
      if (!this.isEligibleSpace(space) || commitment.compartmentId !== space.compartmentId) continue;
      const ref = parseCommitmentNoteRef(commitment.sourceRef), refDoc = ref ? this.deps.noteStore.getNote(ref.noteId, { spaceId: space.id }) : null;
      const targets = refDoc && refDoc.compartmentId === space.compartmentId ? [{ note: refDoc, blockId: ref!.blockId }] : this.recentNotes(space, 5).map((note) => ({ note, blockId: null }));
      for (const t of targets) {
        const res = await this.evaluateMargin({ space, noteId: t.note.id, blockId: t.blockId, sourceCmps: [commitment.compartmentId], trigger: "commitment_due_soon", summary: `${reason === "overdue" ? "承诺已逾期" : "承诺临近到期"}：${commitment.title}`, text: `${commitment.title} ${commitment.description ?? ""} ${commitment.counterparty ?? ""}`.trim(), signal: opts?.signal });
        if (!res) continue;
        results.push(res);
        if (isBudgetStop(res.reason)) return results;
        if (res.created) break;
      }
    }
    return results;
  }

  async runCruiseTick(): Promise<IdleCruiseTickResult> {
    const tickedAtMs = this.now(), skip = (reason: IdleCruiseTickResult["reason"]): IdleCruiseTickResult => ({ skipped: true, reason, tickedAtMs, spaces: [], dueSoonMarginNoteIds: [] });
    if (this.opts.enabled === false) return skip("disabled");
    if (this.running) return skip("already_running");
    if (tickedAtMs - this.lastForegroundAtMs < Math.max(0, this.opts.quietWindowMs ?? 10 * 60_000)) return skip("foreground_recent");
    if ((this.deps.getActiveForegroundRunCount?.() ?? 0) > 0) return skip("foreground_run_active");
    this.running = true; const cruiseAbort = new AbortController(); this.activeAbort = cruiseAbort;
    const spaces: IdleSpaceCruiseReport[] = [], dueSoonMarginNoteIds: string[] = [];
    try {
      const budgetStore = this.deps.backgroundCognitionBudgetStore, strictCmps = listSharedSpaceCompartmentIds(this.deps), draftQuietMs = Math.max(0, this.opts.draftQuietWindowMs ?? 3 * 60_000);
      for (const space of this.deps.store.listSpaces({ includeArchived: false }).filter((sp) => this.isEligibleSpace(sp))) {
        if (cruiseAbort.signal.aborted) return { skipped: false, reason: "aborted", tickedAtMs, spaces, dueSoonMarginNoteIds };
        const st = this.getSpaceState(space.id), createdMarginNoteIds: string[] = [];
        let consolidationBatchId: string | null = null, consolidationProcessedItems = 0, wikiBatchId: string | null = null;
        let wikiBudgetStatus: IdleSpaceCruiseReport["wikiBudgetStatus"] = "skipped_no_delta", wikiStoppedReason: WikiCompileBatchSummary["stoppedReason"] | undefined;
        const policy = budgetStore.hasCustomPolicy() ? budgetStore.getPolicy() : undefined;
        const allowIdleCons = !policy || (!policy.paused && policy.promptState !== "paused_by_user" && policy.enabled && policy.runSchedule === "idle_auto");
        const latestTs = this.latestMemoryTs(space.id, space.compartmentId);
        if (allowIdleCons && latestTs > st.consTs) {
          const lease = budgetStore.beginBackgroundTask("idle_consolidation", undefined, { spaceId: space.id, compartmentId: space.compartmentId });
          try {
            if (!lease.signal.aborted && !cruiseAbort.signal.aborted) {
              const excl = collectLiveMemoryExclusions(this.deps);
              const cons = this.deps.memoryStore.runIdleConsolidation({ spaceId: space.id, compartmentId: space.compartmentId, excludedCompartmentIds: excl.excludedCompartmentIds, excludedBotIds: excl.excludedBotIds, budget: { maxCostUsd: 0, dailyCostCapUsd: 1, maxItemsPerRun: Math.max(1, this.opts.maxConsolidationItemsPerSpace ?? 50), costPerItemUsd: 0, summaryMinLength: 280, nearDuplicateThreshold: 0.75 } });
              consolidationProcessedItems = cons.batch.processedItems;
              st.consTs = Math.max(latestTs, this.latestMemoryTs(space.id, space.compartmentId));
              if (cons.batch.processedItems > 0) {
                consolidationBatchId = cons.batch.batchId;
                budgetStore.recordSpend({ taskKind: "idle_consolidation", billingSource: "none", costUsd: 0, requestId: cons.batch.batchId, spaceId: space.id, compartmentId: space.compartmentId, nowMs: this.now() });
                this.deps.store.emitEvent({ type: "memory.consolidated", spaceId: space.id, entityId: cons.batch.batchId, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { summarizedCount: cons.batch.summarizedCount, mergedClusterCount: cons.batch.mergedClusterCount, conflictCandidateCount: cons.batch.conflictCandidateCount, stoppedReason: cons.batch.stoppedReason } });
              }
            }
          } finally { lease.finish(); }
        }
        const wikiMemTs = this.latestMemoryTs(space.id, space.compartmentId);
        if (!cruiseAbort.signal.aborted && wikiMemTs > st.wikiTs) {
          const wLease = budgetStore.beginBackgroundTask("wiki_compile", undefined, { spaceId: space.id, compartmentId: space.compartmentId });
          const spend = budgetStore.getSpendSnapshot(this.now()), wExcl = collectWikiExclusions(this.deps, { allowSharedSpaceId: null });
          try {
            const compiled = await this.queries.compilePersonalWikiWithBudget({
              noteStore: this.deps.noteStore, marginNoteStore: this.deps.marginNoteStore, wikiStorage: this.wikiStorage,
              defaultDailyBudgetUsd: this.deps.store.getSpendBudget().dailyLimitUsd, excludedCompartmentIds: wExcl.excludedCompartmentIds, excludedBotIds: wExcl.excludedBotIds, strictCompartmentIds: strictCmps,
              dailySpendUsd: spend.dailySpentUsd, monthlySpendUsd: spend.monthlySpentUsd, isManualOnDemand: false, signal: AbortSignal.any([wLease.signal, cruiseAbort.signal]), nowMs: this.now,
              ...(policy ? { budgetPolicy: policy, evaluateBudgetGate: (req) => budgetStore.evaluateBudgetGate(req), inferencePort: this.deps.backgroundCognitionPort, ...(this.opts.harnessSecurity ? { harnessSecurity: this.opts.harnessSecurity } : {}) } : {}),
            }, { spaceId: space.id, compartmentId: space.compartmentId, maxItems: 50, autoTriggered: true });
            wikiBudgetStatus = compiled.budgetStatus; wikiStoppedReason = compiled.result.batch.stoppedReason;
            const incSpend = Number(Math.max(0, compiled.result.batch.estimatedCostUsd - (compiled.inferenceResult?.status === "completed" ? (compiled.inferenceResult.usage?.estimatedCostUsd ?? 0) : 0)).toFixed(6));
            if (incSpend > 0) budgetStore.recordSpend({ taskKind: "wiki_compile", billingSource: policy ? policy.billingSource : "metered_api", costUsd: incSpend, requestId: compiled.result.batch.batchId, spaceId: space.id, compartmentId: space.compartmentId, nowMs: this.now() });
            if (compiled.result.batch.createdNoteIds.length + compiled.result.batch.updatedNoteIds.length + compiled.result.batch.createdMarginNoteIds.length > 0) {
              wikiBatchId = compiled.result.batch.batchId;
              this.deps.store.emitEvent({ type: "memory.consolidated", spaceId: space.id, entityId: compiled.result.batch.batchId, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { kind: "personal_wiki_compile", createdNoteCount: compiled.result.batch.createdNoteIds.length, updatedNoteCount: compiled.result.batch.updatedNoteIds.length, marginNoteCount: compiled.result.batch.createdMarginNoteIds.length, stoppedReason: compiled.result.batch.stoppedReason, budgetStatus: compiled.budgetStatus } });
            }
            if (compiled.budgetStatus === "completed" && compiled.result.batch.stoppedReason !== "budget_cap") st.wikiTs = wikiMemTs;
          } finally { wLease.finish(); }
        }
        for (const edit of [...this.pendingDrafts.values()]) {
          if (cruiseAbort.signal.aborted) break;
          if (edit.spaceId !== space.id || this.now() - edit.editedAtMs < draftQuietMs) continue;
          for (const r of await this.notifyDraftClosed(edit.spaceId, edit.noteId, [...edit.blockIds], { signal: cruiseAbort.signal })) if (r.created && r.marginNote) createdMarginNoteIds.push(r.marginNote.id);
        }
        if (!cruiseAbort.signal.aborted) createdMarginNoteIds.push(...(await this.scanFolderChanges(space, cruiseAbort.signal)));
        spaces.push({ spaceId: space.id, consolidationBatchId, consolidationProcessedItems, wikiBatchId, wikiBudgetStatus, ...(wikiStoppedReason ? { wikiStoppedReason } : {}), createdMarginNoteIds });
      }
      if (!cruiseAbort.signal.aborted) for (const r of await this.evaluateDueSoonMarginNotes(undefined, { signal: cruiseAbort.signal })) if (r.created && r.marginNote) dueSoonMarginNoteIds.push(r.marginNote.id);
      return { skipped: false, reason: cruiseAbort.signal.aborted ? "aborted" : "completed", tickedAtMs, spaces, dueSoonMarginNoteIds };
    } finally { this.activeAbort = null; this.running = false; }
  }
}
