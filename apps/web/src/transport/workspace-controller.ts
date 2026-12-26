import type {
  ApprovalTermOverridePreset,
  DockableLiveActivityMode,
  NoteCoAuthorTab,
} from "@silan/ui";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";
import { createThreadStateLedger, makeThreadId, type ThreadStateLedger } from "../state/index.ts";
import { createInitialWorkbenchState } from "../workbench/demo-seed.ts";
import type {
  ContextWindowSnapshot,
  LiveViewLayer,
  PrimaryNavTabId,
  RightWorkbenchTabKind,
  WorkbenchState,
} from "../workbench/types.ts";
import { SilanDaemonClient } from "./daemon-client.ts";
import { mapDaemonNote, toContractApprovalHorizon } from "./daemon-hydration.ts";
import { findRealEntryIdForFiber, projectLedgerIntoWorkbenchState } from "./ledger-projection.ts";
import {
  describeDaemonError,
  executeLiveDecideApproval,
  executeLivePromptTurn,
  executeLiveResolveNoteConflict,
  executeLiveSaveNoteOperations,
  executeLiveSaveNoteParagraph,
  executeLiveStopRun,
  executeLiveUndoLastBatch,
  hydrateSuspendedFiberDetail,
  reconcileLiveRunStatus,
  type LiveActionContext,
} from "./live-actions.ts";
import {
  createPersonalSpaceViaHost,
  hydrateSpaceOnDemandFromDaemon,
  hydrateWorkspaceFromDaemon,
  refreshGrantsFromDaemon,
  refreshNoteFromDaemon,
  refreshSpacesFromDaemon,
  refreshThreadTurnsFromDaemon,
  type LiveBootstrapHost,
} from "./live-bootstrap.ts";
import { DaemonApiError, type NoteEditOperationInput } from "./types.ts";
import {
  reduceAddRightTab,
  reduceCloseRightTab,
  reduceOfflineDemoStopRun,
  reduceOfflineDemoSubmitPrompt,
  reduceOpenRightTab,
  reduceResolveNoteConflict,
  reduceSaveNoteLocally,
  reduceSaveNoteOperationsLocally,
  reduceSetLiveDockMode,
  reduceTriggerSampleConflict,
  reduceUpdateApprovalPreset,
  reduceUpdateSurfaceQty,
  selectContextWindowSnapshot,
} from "./workbench-reducers.ts";
import { DaemonWsClient, type WsClientSocket } from "./ws-client.ts";

export interface WorkspaceControllerOptions {
  readonly baseUrl?: string;
  readonly initialState?: WorkbenchState;
  readonly ledger?: ThreadStateLedger;
  readonly autoConnect?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly createWebSocket?: (url: string) => WsClientSocket;
}

const RIGHT_MIN_PX = 340;
const RIGHT_MAX_PX = 640;
const RIGHT_RAIL_WIDTH_PX = 48;
const RIGHT_LIST_WIDTH_PX = 216;
const STREAM_MIN_PX = 520;

/**
 * React 19 `useSyncExternalStore` controller uniting the 9-rule `ThreadStateLedger`
 * (single source of truth) with Stage 5 workbench UI state and real `BE-W1` Daemon HTTP/WS sync.
 */
export class WorkspaceController {
  readonly ledger: ThreadStateLedger;
  readonly client: SilanDaemonClient;

  private wsClient: DaemonWsClient | null = null;
  private readonly createWebSocket?: (url: string) => WsClientSocket;
  private state: WorkbenchState;
  private authToken: string | null = null;
  private readonly listeners = new Set<() => void>();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorkspaceControllerOptions = {}) {
    this.ledger = options.ledger ?? createThreadStateLedger();
    this.createWebSocket = options.createWebSocket;
    this.client = new SilanDaemonClient({
      baseUrl: options.baseUrl ?? "",
      getAuthToken: () => this.authToken,
      fetchImpl: options.fetchImpl,
    });
    this.state = options.initialState ?? createInitialWorkbenchState(options.baseUrl ?? "");

    for (const thread of this.state.threads) {
      const space = this.state.spaces.find((s) => s.id === thread.spaceId);
      this.ledger.registerThread(thread.spaceId, thread.conversationId, {
        compartmentId: space?.compartmentId ?? null,
        initialCursor: 0,
      });
      // Register demo approval cards (grant_or_action & c3_revoke) into ThreadStateLedger so Rule 4 owns locks everywhere
      for (const msg of thread.messages) {
        if (msg.approval) {
          this.ledger.registerApprovalCard(
            thread.spaceId,
            thread.conversationId,
            {
              fiberId: msg.approval.fiberId,
              kind: "confirmation",
              summary: msg.approval.question,
              approvalHorizon: toContractApprovalHorizon(msg.approval.horizon),
            },
            Date.now(),
          );
        }
      }
    }

    // [B-4] Subscribe to ThreadStateLedger as the single source of truth
    this.ledger.subscribe(() => {
      const projected = projectLedgerIntoWorkbenchState(this.state, this.ledger.getSnapshot());
      if (projected !== this.state) {
        this.state = projected;
        this.emit();
      }
    });

    if (options.autoConnect) {
      void this.connectToDaemon();
    }
  }

  getSnapshot = (): WorkbenchState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private patch(next: Partial<WorkbenchState>): void {
    this.state = { ...this.state, ...next };
    this.emit();
  }

  private bootstrapHost(): LiveBootstrapHost {
    return {
      client: this.client,
      ledger: this.ledger,
      getState: () => this.state,
      replaceState: (next) => {
        this.state = next;
        this.emit();
      },
      patch: (next) => this.patch(next),
    };
  }

  private liveCtx(): LiveActionContext {
    return {
      client: this.client,
      ledger: this.ledger,
      getState: () => this.state,
      patch: (next) => this.patch(next),
      showToast: (msg) => this.showToast(msg),
      refreshThreadTurns: (spaceId, conversationId) =>
        refreshThreadTurnsFromDaemon(this.bootstrapHost(), spaceId, conversationId),
      refreshGrants: (spaceId) => refreshGrantsFromDaemon(this.bootstrapHost(), spaceId),
    };
  }

  showToast(message: string): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.patch({ toastMessage: message, toastSeq: (this.state.toastSeq ?? 0) + 1 });
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.patch({ toastMessage: null });
    }, 2800);
  }

  // --- Real Daemon Bootstrap & Session Auth ([B-1], [B-3]) ---

  async connectToDaemon(token?: string): Promise<boolean> {
    if (token !== undefined && token.trim().length > 0) {
      this.authToken = token.trim();
    }
    this.patch({ connectionMode: "checking", connectionMessage: "正在连接本机工作区…", connectionError: null });

    let healthOk = false;
    try {
      const health = await this.client.getHealth();
      healthOk = health.ok === true;
    } catch {
      // Network unreachable -> genuine offline preview fallback
      this.patch({
        connectionMode: "offline_demo",
        connectionMessage: "未检测到运行中的本机服务，当前展示离线体验工作台。",
        connectionError: null,
      });
      return false;
    }

    if (!healthOk) {
      this.patch({
        connectionMode: "offline_demo",
        connectionMessage: "本机服务尚未就绪，当前以离线体验模式展示。",
        connectionError: null,
      });
      return false;
    }

    if (this.authToken) {
      try {
        await this.client.loginSession(this.authToken);
      } catch (err) {
        if (err instanceof DaemonApiError && err.status === 401) {
          this.authToken = null;
          this.patch({
            connectionMode: "auth_required",
            authModalOpen: true,
            connectionMessage: "访问凭据未通过验证，请重新输入本机访问口令。",
            connectionError: null,
          });
          return false;
        }
        const msg = describeDaemonError(err, "登录本机服务失败");
        this.patch({ connectionMode: "auth_required", connectionMessage: msg, connectionError: msg });
        return false;
      }
    }

    try {
      const session = await this.client.getAuthSession();
      if (!session.authenticated) {
        this.patch({
          connectionMode: "auth_required",
          connectionMessage: "已检测到本机服务，登录后可同步实时工作区。",
          connectionError: null,
        });
        return false;
      }

      await hydrateWorkspaceFromDaemon(this.bootstrapHost(), session.principal ?? "本机用户");
      this.startWsLoop();
      return true;
    } catch (err) {
      // [B-1]: NEVER swallow hydration errors as "offline"! Report honest error cleanly.
      const msg = describeDaemonError(err, "同步本机工作区数据失败");
      this.patch({
        connectionMode: "auth_required",
        connectionMessage: msg,
        connectionError: msg,
      });
      this.showToast(msg);
      return false;
    }
  }

  private startWsLoop(): void {
    this.wsClient?.disconnect("unmount");
    this.wsClient = new DaemonWsClient({
      ledger: this.ledger,
      client: this.client,
      createWebSocket: this.createWebSocket,
      onDaemonEvent: (ev) => {
        if (
          (ev.type === "s2.run_updated" || ev.type === "s2.run_settled") &&
          ev.spaceId &&
          typeof ev.payload.runId === "string"
        ) {
          void reconcileLiveRunStatus(this.liveCtx(), ev.spaceId, ev.payload.runId);
        } else if (ev.type === "s2.fiber_suspended" && ev.spaceId) {
          const fiberId = typeof ev.payload.fiberId === "string" ? ev.payload.fiberId : ev.entityId;
          const payloadConvId =
            typeof ev.payload.conversationId === "string" && ev.payload.conversationId.length > 0
              ? ev.payload.conversationId
              : null;
          const activeThread = this.getActiveThread();
          const sameSpaceFallbackConvId =
            activeThread?.spaceId === ev.spaceId
              ? activeThread.conversationId
              : this.state.threads.find((t) => t.spaceId === ev.spaceId)?.conversationId;
          const convId = payloadConvId ?? sameSpaceFallbackConvId ?? null;
          if (fiberId && convId) {
            void hydrateSuspendedFiberDetail(this.liveCtx(), ev.spaceId, convId, fiberId);
          }
        }
      },
      onNoteEvent: (ev) => {
        if (ev.spaceId && ev.entityId) {
          void refreshNoteFromDaemon(this.bootstrapHost(), ev.spaceId, ev.entityId);
        }
      },
      onCompartmentShredded: (ev) => {
        const shreddedSpaceId =
          typeof ev.payload.shreddedSpaceId === "string" ? ev.payload.shreddedSpaceId : null;
        if (shreddedSpaceId) {
          this.showToast("已物理清理该空间的本地缓存与记录。");
        }
      },
      onGrantEvent: (ev) => {
        if (ev.spaceId && ev.spaceId === this.state.activeSpaceId) {
          void refreshGrantsFromDaemon(this.bootstrapHost(), ev.spaceId);
        }
      },
    });
    void this.wsClient.connect();
  }

  retryObserverConnection(): void {
    if (this.wsClient) {
      this.wsClient.retryNow();
      this.showToast("正在重新接回实时进展，后台任务未受影响。");
      return;
    }
    this.patch({ observerDisconnected: false });
    this.showToast("已恢复观察连接，后台整理持续推进中。");
  }

  simulateObserverDetachForPreview(detached: boolean): void {
    this.patch({ observerDisconnected: detached });
  }

  // --- Shell Navigation & Layout ---

  async logoutSession(): Promise<void> {
    if (this.state.connectionMode === "live") {
      try {
        await this.client.logoutSession();
      } catch {
        // Ignore network errors while locking locally
      }
      this.wsClient?.disconnect("unmount");
      this.wsClient = null;
      this.authToken = null;
      this.patch({
        connectionMode: "auth_required",
        authModalOpen: true,
        connectionMessage: "已安全锁定工作区，请输入本机访问口令重新解锁。",
        connectionError: null,
      });
      return;
    }
    this.patch({
      connectionMode: "auth_required",
      authModalOpen: true,
      connectionMessage: "输入本机访问口令后可与你的真实工作区实时同步。",
    });
  }

  setTheme(theme: ThemeMode): void {
    this.patch({ theme });
  }

  setAccent(accent: AccentPresetId): void {
    this.patch({ accent });
  }

  setMotion(motion: MotionMode): void {
    this.patch({ motion });
  }

  setActiveExecutor(activeExecutorId: string): void {
    this.patch({ activeExecutorId });
  }

  setCraftInspectorOpen(craftInspectorOpen: boolean): void {
    this.patch({ craftInspectorOpen });
  }

  setDemoLiveActivityVisible(visible: boolean): void {
    this.patch({
      liveActivity: { ...this.state.liveActivity, visible },
      ...(visible ? {} : { liveDockMode: "collapsed" as const }),
    });
  }

  setPrimaryTab(tab: PrimaryNavTabId): void {
    this.patch({ activePrimaryTab: tab, contextPopoverOpen: false });
  }

  toggleLeftList(force?: boolean): void {
    this.patch({ leftListOpen: force !== undefined ? force : !this.state.leftListOpen });
  }

  setSearchQuery(searchQuery: string): void {
    this.patch({ searchQuery });
  }

  toggleChannelsExpanded(): void {
    this.patch({ channelsExpanded: !this.state.channelsExpanded });
  }

  selectSpace(spaceId: string, opts?: { readonly keepPrimaryTab?: boolean }): void {
    if (this.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
    const matchThread = this.state.threads.find((t) => t.spaceId === spaceId) ?? this.state.threads[0];
    this.patch({
      ...(opts?.keepPrimaryTab ? {} : { activePrimaryTab: "chat" as const }),
      activeSpaceId: spaceId,
      activeThreadId: matchThread ? matchThread.id : this.state.activeThreadId,
      contextPopoverOpen: false,
    });
    if (this.state.connectionMode === "live") {
      void hydrateSpaceOnDemandFromDaemon(this.bootstrapHost(), spaceId);
    }
  }

  selectThread(threadId: string): void {
    const target = this.state.threads.find((t) => t.id === threadId);
    if (!target || this.ledger.getSnapshot().shreddedSpaceIds.includes(target.spaceId)) return;
    this.patch({
      activePrimaryTab: "chat",
      activeSpaceId: target.spaceId,
      activeThreadId: target.id,
      contextPopoverOpen: false,
    });
    if (this.state.connectionMode === "live") {
      void refreshThreadTurnsFromDaemon(this.bootstrapHost(), target.spaceId, target.conversationId);
    }
  }

  createNewSidechat(spaceId?: string): void {
    const targetSpaceId = spaceId ?? this.state.activeSpaceId;
    if (!targetSpaceId || this.ledger.getSnapshot().shreddedSpaceIds.includes(targetSpaceId)) return;
    const convId = `conv_side_${Date.now()}`;
    const threadId = makeThreadId(targetSpaceId, convId);
    const space = this.state.spaces.find((s) => s.id === targetSpaceId);
    const nextThread = {
      id: threadId,
      spaceId: targetSpaceId,
      conversationId: convId,
      title: "新支线对话",
      kind: "sidechat" as const,
      status: "idle" as const,
      updatedLabel: "刚刚",
      contextUsagePercent: 4,
      contextMemorySummary: "全新独立上下文 · 已自动延续你的长期偏好。",
      activeAgents: [{ id: "ag_silan", name: "Silan", roleSummary: "原生主智能体", status: "idle" as const }],
      recentSourceTouches: [],
      messages: [],
    };
    this.ledger.registerThread(targetSpaceId, convId, {
      compartmentId: space?.compartmentId ?? null,
      initialCursor: this.ledger.getSnapshot().highWaterCursor,
    });
    this.patch({
      activePrimaryTab: "chat",
      activeSpaceId: targetSpaceId,
      activeThreadId: threadId,
      threads: [nextThread, ...this.state.threads],
      rightWorkbenchOpen: false,
      contextPopoverOpen: false,
    });
    this.showToast("已创建独立支线对话。");
  }

  // --- Right Workbench & Multi-Tabs (#S1 = A, #S2 = A, #S4 = A) ---

  toggleRightWorkbench(force?: boolean): void {
    const next = force !== undefined ? force : !this.state.rightWorkbenchOpen;
    this.patch({
      rightWorkbenchOpen: next,
      contextPopoverOpen: false,
      activeRightTabId: next ? (this.state.activeRightTabId ?? this.state.rightTabs[0]?.id ?? null) : this.state.activeRightTabId,
    });
  }

  resizeRightWorkbench(desiredWidthPx: number, viewportWidthPx: number): void {
    const clamped = Math.max(RIGHT_MIN_PX, Math.min(RIGHT_MAX_PX, Math.round(desiredWidthPx)));
    let nextLeftListOpen = this.state.leftListOpen;
    if (nextLeftListOpen && viewportWidthPx - RIGHT_RAIL_WIDTH_PX - RIGHT_LIST_WIDTH_PX - clamped < STREAM_MIN_PX) {
      nextLeftListOpen = false;
    }
    this.patch({ rightWorkbenchWidthPx: clamped, leftListOpen: nextLeftListOpen });
  }

  openRightTab(tabId: string): void {
    const next = reduceOpenRightTab(this.state, tabId);
    if (next) this.patch(next);
  }

  /** [M-6] Opens an existing right tab by semantic kind or creates one if absent (zero hardcoded demo IDs). */
  openRightTabByKind(kind: RightWorkbenchTabKind): void {
    const existing = this.state.rightTabs.find((t) => t.kind === kind);
    if (existing) {
      this.openRightTab(existing.id);
      return;
    }
    void this.addRightTab(kind);
  }

  async addRightTab(kind: RightWorkbenchTabKind): Promise<void> {
    if (kind === "note" && this.state.connectionMode === "live" && this.state.activeSpaceId) {
      try {
        const title = `新建笔记 ${this.state.rightTabs.filter((t) => t.kind === "note").length + 1}`;
        const res = await this.client.createNote(this.state.activeSpaceId, {
          title,
          blocks: [{ kind: "paragraph", content: "在这里记录你的想法，Silan 不会覆盖你的手改段落。" }],
        });
        const id = `tab_note_${res.note.id}`;
        this.patch({
          notes: { ...this.state.notes, [res.note.id]: mapDaemonNote(res.note) },
          rightWorkbenchOpen: true,
          rightTabs: [...this.state.rightTabs, { id, kind: "note", title, entityId: res.note.id, closable: true }],
          activeRightTabId: id,
          rightTabMruOrder: [id, ...this.state.rightTabMruOrder],
        });
        return;
      } catch (err) {
        if (err instanceof DaemonApiError && err.shredded410) {
          this.ledger.reconcileShredded410(err.shredded410, { spaceId: this.state.activeSpaceId });
        }
        this.showToast(describeDaemonError(err, "新建动态笔记失败"));
        return;
      }
    }
    this.patch(reduceAddRightTab(this.state, kind));
  }

  closeRightTab(tabId: string): void {
    this.patch(reduceCloseRightTab(this.state, tabId));
  }

  setLiveDockMode(mode: DockableLiveActivityMode): void {
    this.patch(reduceSetLiveDockMode(this.state, mode));
  }

  setLiveViewLayer(layer: LiveViewLayer): void {
    this.patch({
      liveViewLayer: layer,
      liveTerminalExpanded: layer === "raw_terminal" ? true : this.state.liveTerminalExpanded,
    });
  }

  toggleLiveTerminalExpanded(): void {
    this.patch({ liveTerminalExpanded: !this.state.liveTerminalExpanded });
  }

  dismissLiveActivity(): void {
    this.patch({
      liveActivity: { ...this.state.liveActivity, visible: false },
      liveDockMode: "collapsed",
    });
  }

  /** [M-7] Manual takeover for Live Computer View — pauses automated steps and switches to user control. */
  async takeoverLiveControl(): Promise<void> {
    if (this.state.connectionMode === "live" && this.state.liveActivity.runId) {
      const ok = await executeLiveStopRun(this.liveCtx());
      if (!ok) return;
    }
    this.patch({
      liveActivity: {
        ...this.state.liveActivity,
        paused: true,
        takenOver: true,
        stepLabel: "已由你接管控制 · Silan 已暂停自动操作",
      },
    });
    this.showToast("已切换为由你接管操作，你可以直接编辑动态笔记或查看文件。");
  }

  async stopActiveRun(): Promise<boolean> {
    if (this.state.connectionMode === "live") {
      return executeLiveStopRun(this.liveCtx());
    }
    this.patch(reduceOfflineDemoStopRun(this.state));
    this.showToast("已立即停止当前任务，已保存的笔记与文件完好保留。");
    return true;
  }

  // --- Prompt Submission & Replay Guard ([B-2], [B-3], [B-4] Rule 9) ---

  setPromptDraft(promptDraft: string): void {
    this.patch({ promptDraft });
  }

  setPromptOptions(opts: { modeLabel?: string; routeLabel?: string }): void {
    this.patch({
      ...(opts.modeLabel ? { promptModeLabel: opts.modeLabel } : {}),
      ...(opts.routeLabel ? { promptRouteLabel: opts.routeLabel } : {}),
    });
  }

  requestEntryReplay(entryOrRunId: string): boolean {
    const thread = this.getActiveThread();
    if (!thread) return false;
    const guard = this.ledger.requestReplay(thread.id, entryOrRunId);
    if (!guard.allowed) {
      this.showToast("该操作结果尚未完全确认，已锁定禁止自动重放。");
      return false;
    }
    return true;
  }

  async submitPrompt(rawText?: string): Promise<void> {
    const text = (rawText ?? this.state.promptDraft).trim();
    if (!text) return;
    const thread = this.getActiveThread();
    if (!thread) return;

    if (this.state.connectionMode === "live") {
      await executeLivePromptTurn(this.liveCtx(), thread, text);
      return;
    }

    this.patch(reduceOfflineDemoSubmitPrompt(this.state, thread, text));
  }

  // --- Approvals, Revocation & Undo ([B-2], [B-4], [M-1]) ---

  updateApprovalTermPreset(fiberId: string, preset: ApprovalTermOverridePreset, customExpiresAtMs?: number): void {
    this.patch(reduceUpdateApprovalPreset(this.state, fiberId, preset, customExpiresAtMs));
  }

  async decideApproval(
    fiberId: string,
    approved: boolean,
    opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
  ): Promise<boolean> {
    const thread = this.getActiveThread();
    if (!thread) return false;

    if (this.state.connectionMode === "live") {
      return executeLiveDecideApproval(this.liveCtx(), thread, fiberId, approved, opts);
    }

    // [R2-M3]: Settle offline_demo approvals through ThreadStateLedger locks so later ledger events NEVER revert to pending
    const ownerThread =
      this.state.threads.find((t) => t.messages.some((m) => m.approval?.fiberId === fiberId)) ?? thread;
    const now = Date.now();
    const entryId = findRealEntryIdForFiber(this.ledger, ownerThread.id, fiberId) ?? `entry_${fiberId}`;
    const beginRes = this.ledger.beginFiberDecision({
      spaceId: ownerThread.spaceId,
      conversationId: ownerThread.conversationId,
      entryId,
      fiberId,
      approved,
      occurredAtMs: now,
      sourceSurface: "chat_card",
    });
    if (!beginRes.applied) return false;
    this.ledger.reconcileResumeResponse(
      ownerThread.spaceId,
      ownerThread.conversationId,
      entryId,
      fiberId,
      { status: approved ? "committed" : "rejected", fiberId },
      now,
    );

    const nextGrants =
      opts?.isRevoke && approved && opts.grantId
        ? this.state.grants.map((g) => (g.grantId === opts.grantId ? { ...g, status: "revoked" as const } : g))
        : this.state.grants;

    this.patch({
      grants: nextGrants,
      threads: this.state.threads.map((t) =>
        t.messages.some((m) => m.approval?.fiberId === fiberId)
          ? { ...t, status: approved ? "done" : "idle" }
          : t,
      ),
      feedReceipts: this.state.feedReceipts.map((r) =>
        r.threadId === ownerThread.id && r.status === "waiting" ? { ...r, status: "done" } : r,
      ),
    });
    this.showToast(
      opts?.isRevoke
        ? approved
          ? "已立即收回目录持续权限，已保存文件完好保留。"
          : "已保持当前目录权限。"
        : approved
          ? "已确认授权，Silan 正在继续整理。"
          : "已取消此次操作。",
    );
    return true;
  }

  async revokeGrantDirectly(grantId: string): Promise<boolean> {
    const grant = this.state.grants.find((g) => g.grantId === grantId);
    if (!grant) return false;
    if (this.state.connectionMode === "live") {
      try {
        await this.client.revokeGrant(grant.spaceId, grantId, "用户从上下文浮窗收回权限");
      } catch (err) {
        if (err instanceof DaemonApiError && err.shredded410) {
          this.ledger.reconcileShredded410(err.shredded410, { spaceId: grant.spaceId });
        }
        this.showToast(describeDaemonError(err, "收回目录权限失败"));
        return false;
      }
    }
    this.patch({
      grants: this.state.grants.map((g) => (g.grantId === grantId ? { ...g, status: "revoked" } : g)),
    });
    this.showToast(`已收回「${grant.scopeName}」目录权限，已保存文件完好保留。`);
    return true;
  }

  async undoLastBatch(): Promise<boolean> {
    if (this.state.connectionMode === "live") {
      return executeLiveUndoLastBatch(this.liveCtx());
    }
    this.showToast("已按份核验文件摘要：你手改过的段落完好保留，其余变更已可安全回退。");
    return true;
  }

  // --- Dynamic Notes Co-Authoring & 409 Conflict ([B-2], [M-6]) ---

  setNoteSubTab(noteId: string, activeTab: NoteCoAuthorTab): void {
    const note = this.state.notes[noteId];
    if (!note) return;
    this.patch({ notes: { ...this.state.notes, [noteId]: { ...note, activeTab } } });
  }

  async saveNoteParagraph(
    noteId: string,
    blockId: string,
    nextContent: string,
    baseRevisionOverride?: number,
  ): Promise<boolean> {
    if (this.state.connectionMode === "live") {
      return executeLiveSaveNoteParagraph(this.liveCtx(), noteId, blockId, nextContent, baseRevisionOverride);
    }
    const local = reduceSaveNoteLocally(this.state, noteId, blockId, nextContent);
    if (!local) return false;
    this.patch(local.patch);
    this.showToast(`已保存第 ${local.nextRevision} 版 · Silan 尚未重读最新版本。`);
    return true;
  }

  async saveNoteOperations(
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevisionOverride?: number,
  ): Promise<boolean> {
    if (operations.length === 0) return true;
    if (this.state.connectionMode === "live") {
      return executeLiveSaveNoteOperations(this.liveCtx(), noteId, operations, baseRevisionOverride);
    }
    const local = reduceSaveNoteOperationsLocally(this.state, noteId, operations);
    if (!local) return false;
    this.patch(local.patch);
    this.showToast(`已保存第 ${local.nextRevision} 版 · Silan 尚未重读最新版本。`);
    return true;
  }

  async appendArtifactSummaryToNote(): Promise<boolean> {
    const summaryLine = `成果要点（${this.state.artifact.activeFilter}）：${this.state.artifact.sourceCaption}`;
    const noteTab = this.state.rightTabs.find((t) => t.kind === "note");
    const targetNote =
      (noteTab?.entityId ? this.state.notes[noteTab.entityId] : null) ?? Object.values(this.state.notes)[0] ?? null;

    if (!targetNote) {
      await this.addRightTab("note");
      return true;
    }
    const lastPara = [...targetNote.blocks].reverse().find((b) => b.kind === "paragraph");
    if (lastPara) {
      const ok = await this.saveNoteParagraph(targetNote.id, lastPara.id, `${lastPara.content}\n${summaryLine}`);
      if (ok) this.openRightTabByKind("note");
      return ok;
    }
    this.openRightTabByKind("note");
    return true;
  }

  acknowledgeNoteReread(noteId: string): void {
    const note = this.state.notes[noteId];
    if (!note) return;
    this.patch({
      notes: {
        ...this.state.notes,
        [noteId]: { ...note, syncState: { kind: "synced", updatedLabel: "Silan 已重读最新版" } },
      },
    });
    this.showToast(`Silan 已按第 ${note.revision} 版最新内容继续协同。`);
  }

  updateNoteSurfaceQuantity(noteId: string, blockId: string, delta: number): void {
    const next = reduceUpdateSurfaceQty(this.state, noteId, blockId, delta);
    if (next) this.patch(next);
  }

  triggerSample409Conflict(noteId?: string): void {
    const resolvedId = noteId ?? Object.keys(this.state.notes)[0];
    if (!resolvedId) return;
    const next = reduceTriggerSampleConflict(this.state, resolvedId);
    if (next) this.patch(next);
  }

  async resolveNoteConflict(
    noteId: string,
    blockId: string,
    choice: "kept_human" | "accepted_agent" | "merged_manually",
    mergedText?: string,
  ): Promise<boolean> {
    if (this.state.connectionMode === "live") {
      return executeLiveResolveNoteConflict(this.liveCtx(), noteId, blockId, choice, mergedText);
    }
    const res = reduceResolveNoteConflict(this.state, noteId, blockId, choice, mergedText);
    if (!res) return false;
    this.patch(res.patch);
    if (res.unresolved === 0) {
      this.showToast(`冲突已解决并保存第 ${res.nextRev} 版，另一版本已保留于历史快照。`);
    }
    return true;
  }

  // --- Artifact, Files, Browser, Tasks, Overlays & Sovereignty ([B-2], [B-3]) ---

  setArtifactFilter(filter: string): void {
    this.patch({ artifact: { ...this.state.artifact, activeFilter: filter } });
  }

  async selectFile(fileId: string): Promise<void> {
    this.patch({ selectedFileId: fileId });
    if (this.state.connectionMode !== "live") return;
    const file = this.state.files.find((f) => f.id === fileId);
    if (!file || file.kind !== "file" || !this.state.activeSpaceId) return;
    try {
      const read = await this.client.readFile(this.state.activeSpaceId, file.path);
      this.patch({
        files: this.state.files.map((f) =>
          f.id === fileId ? { ...f, previewText: read.content, updatedLabel: "已读取" } : f,
        ),
      });
    } catch (err) {
      if (err instanceof DaemonApiError && err.shredded410) {
        this.ledger.reconcileShredded410(err.shredded410, { spaceId: this.state.activeSpaceId });
      }
      this.showToast(describeDaemonError(err, "读取文件内容失败"));
    }
  }

  toggleBrowserTakeover(): void {
    const takenOver = !this.state.browser.takenOver;
    this.patch({ browser: { ...this.state.browser, takenOver } });
    this.showToast(takenOver ? "已切换为人工接管浏览，Silan 已暂停页面操作。" : "已恢复为只读参考预览。");
  }

  toggleCommitment(id: string): void {
    this.patch({
      commitments: this.state.commitments.map((c) => (c.id === id ? { ...c, completed: !c.completed } : c)),
    });
  }

  setContextPopoverOpen(open: boolean): void {
    this.patch({ contextPopoverOpen: open });
  }

  setCommandPaletteOpen(open: boolean): void {
    this.patch({ commandPaletteOpen: open, contextPopoverOpen: false });
  }

  setSettingsOpen(open: boolean): void {
    this.patch({ settingsOpen: open, contextPopoverOpen: false });
  }

  setAuthModalOpen(open: boolean): void {
    this.patch({ authModalOpen: open });
  }

  openForgetSpaceDialog(spaceId: string | null): void {
    this.patch({ forgetDialogSpaceId: spaceId });
  }

  async refreshSpaces(): Promise<void> {
    if (this.state.connectionMode !== "live") return;
    try {
      await refreshSpacesFromDaemon(this.bootstrapHost());
    } catch (err) {
      this.showToast(describeDaemonError(err, "刷新空间列表失败"));
    }
  }

  async createPersonalSpace(input: { name: string; description?: string }): Promise<boolean> {
    try {
      const ok = await createPersonalSpaceViaHost(this.bootstrapHost(), input);
      if (ok) this.showToast(`已新建个人空间「${input.name.trim()}」。`);
      return ok;
    } catch (err) {
      this.showToast(describeDaemonError(err, "新建个人空间失败"));
      return false;
    }
  }

  async archiveSpaceById(spaceId: string): Promise<boolean> {
    if (this.state.connectionMode === "live") {
      try {
        await this.client.archiveSpace(spaceId);
      } catch (err) {
        if (err instanceof DaemonApiError && err.shredded410) {
          this.ledger.reconcileShredded410(err.shredded410, { spaceId });
        }
        this.showToast(describeDaemonError(err, "归档空间失败"));
        return false;
      }
    }
    this.patch({
      spaces: this.state.spaces.map((s) => (s.id === spaceId ? { ...s, archived: true } : s)),
      forgetDialogSpaceId: null,
    });
    this.showToast("已将该空间归档（可随时唤醒恢复）。");
    return true;
  }

  async confirmForgetSpace(spaceId: string): Promise<boolean> {
    const targetSpace = this.state.spaces.find((s) => s.id === spaceId);
    if (this.state.connectionMode === "live") {
      try {
        await this.client.deleteSpaceAndShred(spaceId);
      } catch (err) {
        // [B-2]: On 409 SpaceHasActiveLegalHold or any error, NEVER purge space or fake success!
        if (err instanceof DaemonApiError && err.shredded410) {
          this.ledger.reconcileShredded410(err.shredded410, { spaceId });
          this.patch({ forgetDialogSpaceId: null });
          return true;
        }
        this.patch({ forgetDialogSpaceId: null });
        this.showToast(describeDaemonError(err, "彻底遗忘空间失败"));
        return false;
      }
    }
    this.ledger.reconcileShredded410(
      {
        code: "compartment_shredded",
        error: "Space shredded",
        compartmentId: targetSpace?.compartmentId,
        shreddedSpaceId: spaceId,
      },
      { spaceId, compartmentId: targetSpace?.compartmentId },
    );
    this.patch({ forgetDialogSpaceId: null });
    this.showToast("已物理清理该空间的本地缓存与记录。");
    return true;
  }

  async revokeAuthorizedDevice(deviceId: string): Promise<boolean> {
    const target = this.state.devices.find((d) => d.deviceId === deviceId);
    if (!target || target.isCurrentDevice) return false;
    if (this.state.connectionMode === "live") {
      try {
        await this.client.revokeDevice(deviceId);
      } catch (err) {
        this.showToast(describeDaemonError(err, `移除「${target.name}」授权失败`));
        return false;
      }
    }
    this.patch({
      devices: this.state.devices.filter((d) => d.deviceId !== deviceId),
      revokedDeviceReceipt: {
        deviceName: target.name,
        stoppedRunningWork: target.presence === "busy",
        localCopyDisclaimer: `「${target.name}」将无法再连接或同步新内容；该设备上先前已下载的本地副本需在设备端自行清理。`,
      },
    });
    this.showToast(`已立即移除「${target.name}」的访问授权。`);
    return true;
  }

  // --- Derived Selectors ---

  getActiveThread() {
    return this.state.threads.find((t) => t.id === this.state.activeThreadId) ?? this.state.threads[0] ?? null;
  }

  getActiveSpace() {
    return this.state.spaces.find((s) => s.id === this.state.activeSpaceId) ?? this.state.spaces[0] ?? null;
  }

  getContextWindowSnapshot(): ContextWindowSnapshot {
    return selectContextWindowSnapshot(this.state);
  }

  dispose(): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.wsClient?.disconnect("unmount");
    this.listeners.clear();
  }
}
