import type {
  ApprovalDecisionState,
  ApprovalTermOverridePreset,
  DockableLiveActivityMode,
  NoteCoAuthorTab,
  ThreeWayConflictBlockItem,
} from "@silan/ui";
import type { MotionMode, ThemeMode } from "@silan/ui/foundation";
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
import {
  mapDaemonFiles,
  mapDaemonGrants,
  mapDaemonNote,
  mapDaemonSpaces,
  presetToGrantDecision,
} from "./daemon-hydration.ts";
import {
  reduceAddRightTab,
  reduceCloseRightTab,
  reduceOpenRightTab,
  reduceResolveNoteConflict,
  reduceSaveNoteLocally,
  reduceSetLiveDockMode,
  reduceTriggerSampleConflict,
  reduceUpdateApprovalPreset,
  reduceUpdateSurfaceQty,
} from "./workbench-reducers.ts";
import { DaemonApiError } from "./types.ts";
import { DaemonWsClient } from "./ws-client.ts";

export interface WorkspaceControllerOptions {
  readonly baseUrl?: string;
  readonly initialState?: WorkbenchState;
  readonly ledger?: ThreadStateLedger;
  readonly autoConnect?: boolean;
  readonly fetchImpl?: typeof fetch;
}

const RIGHT_MIN_PX = 340;
const RIGHT_MAX_PX = 640;
const RIGHT_RAIL_WIDTH_PX = 48;
const RIGHT_LIST_WIDTH_PX = 216;
const STREAM_MIN_PX = 520;

/**
 * React 19 `useSyncExternalStore` controller uniting the 9-rule `ThreadStateLedger`
 * with Stage 5 workbench UI state and real `BE-W1` Daemon HTTP/WS synchronization.
 */
export class WorkspaceController {
  readonly ledger: ThreadStateLedger;
  readonly client: SilanDaemonClient;

  private wsClient: DaemonWsClient | null = null;
  private state: WorkbenchState;
  private authToken: string | null = null;
  private readonly listeners = new Set<() => void>();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorkspaceControllerOptions = {}) {
    this.ledger = options.ledger ?? createThreadStateLedger();
    this.client = new SilanDaemonClient({
      baseUrl: options.baseUrl ?? "",
      getAuthToken: () => this.authToken,
      fetchImpl: options.fetchImpl,
    });
    this.state = options.initialState ?? createInitialWorkbenchState(options.baseUrl ?? "");

    for (const thread of this.state.threads) {
      this.ledger.registerThread(thread.spaceId, thread.conversationId, { initialCursor: 0 });
    }

    this.ledger.subscribe(() => {
      const snap = this.ledger.getSnapshot();
      const disconnected =
        this.state.connectionMode === "live" &&
        snap.connectionState !== "connected";
      if (disconnected !== this.state.observerDisconnected) {
        this.patch({ observerDisconnected: disconnected });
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

  showToast(message: string): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.patch({ toastMessage: message });
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.patch({ toastMessage: null });
    }, 2800);
  }

  // --- Real Daemon Bootstrap & Session Auth ---

  async connectToDaemon(token?: string): Promise<boolean> {
    if (token !== undefined && token.trim().length > 0) {
      this.authToken = token.trim();
    }
    this.patch({ connectionMode: "checking", connectionMessage: "正在连接本机工作区…" });

    try {
      const health = await this.client.getHealth();
      if (!health.ok) {
        this.patch({
          connectionMode: "offline_demo",
          connectionMessage: "本机服务尚未就绪，当前以离线体验模式展示。",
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
            });
            return false;
          }
        }
      }

      const session = await this.client.getAuthSession();
      if (!session.authenticated) {
        this.patch({
          connectionMode: "auth_required",
          connectionMessage: "已检测到本机服务，登录后可同步实时工作区。",
        });
        return false;
      }

      await this.hydrateFromBootstrap(session.principal ?? "店主（本机）");
      this.startWsLoop();
      return true;
    } catch {
      this.patch({
        connectionMode: "offline_demo",
        connectionMessage: "未检测到运行中的本机服务，当前展示离线体验工作台。",
      });
      return false;
    }
  }

  private async hydrateFromBootstrap(principal: string): Promise<void> {
    const boot = await this.client.getWorkspaceBootstrap({ includeFiles: true });
    this.ledger.applyWsHubFrame({ type: "synced", cursor: boot.cursor }, Date.now());

    if (boot.spaces.length === 0) {
      this.patch({
        connectionMode: "live",
        connectionMessage: null,
        sessionPrincipal: principal,
        authModalOpen: false,
      });
      return;
    }

    const mappedSpaces = mapDaemonSpaces(boot, principal);
    const activeSpaceId = mappedSpaces[0]!.id;
    const snap = await this.client.getSpaceSnapshot(activeSpaceId, { includeFiles: true });
    const grantsRes = await this.client.listGrants(activeSpaceId, { activeOnly: true }).catch(() => null);

    const mappedNotes = { ...this.state.notes };
    for (const note of snap.notes) {
      mappedNotes[note.id] = mapDaemonNote(note, mappedNotes[note.id]);
    }
    const mappedFiles = mapDaemonFiles(snap);
    const mappedGrants = mapDaemonGrants(grantsRes?.grants ?? []);

    this.patch({
      connectionMode: "live",
      connectionMessage: null,
      sessionPrincipal: principal,
      authModalOpen: false,
      spaces: mappedSpaces,
      activeSpaceId,
      notes: mappedNotes,
      files: mappedFiles.length > 0 ? mappedFiles : this.state.files,
      grants: mappedGrants,
    });
  }

  private startWsLoop(): void {
    this.wsClient?.disconnect("unmount");
    this.wsClient = new DaemonWsClient({
      ledger: this.ledger,
      client: this.client,
      onNoteEvent: (ev) => {
        if (ev.spaceId && ev.entityId) {
          void this.refreshNoteFromDaemon(ev.spaceId, ev.entityId);
        }
      },
      onCompartmentShredded: (ev) => {
        const shreddedSpaceId =
          typeof ev.payload.shreddedSpaceId === "string" ? ev.payload.shreddedSpaceId : null;
        if (shreddedSpaceId) {
          this.purgeShreddedSpaceLocalCache(shreddedSpaceId);
        }
      },
      onGrantEvent: (ev) => {
        if (ev.spaceId) {
          void this.refreshGrantsFromDaemon(ev.spaceId);
        }
      },
    });
    void this.wsClient.connect();
  }

  private async refreshNoteFromDaemon(spaceId: string, noteId: string): Promise<void> {
    if (this.state.connectionMode !== "live") return;
    try {
      const { note } = await this.client.getNote(spaceId, noteId);
      const existing = this.state.notes[note.id];
      this.patch({
        notes: {
          ...this.state.notes,
          [note.id]: mapDaemonNote(note, existing, "已实时同步"),
        },
      });
    } catch {
      // Ignore transient refresh failure; user draft stays preserved
    }
  }

  private async refreshGrantsFromDaemon(spaceId: string): Promise<void> {
    if (this.state.connectionMode !== "live") return;
    try {
      const res = await this.client.listGrants(spaceId, { activeOnly: true });
      this.patch({ grants: mapDaemonGrants(res.grants) });
    } catch {
      // Ignore
    }
  }

  private purgeShreddedSpaceLocalCache(spaceId: string): void {
    const remainingSpaces = this.state.spaces.filter((s) => s.id !== spaceId);
    const remainingThreads = this.state.threads.filter((t) => t.spaceId !== spaceId);
    const nextNotes: Record<string, (typeof this.state.notes)[string]> = {};
    for (const [id, note] of Object.entries(this.state.notes)) {
      if (note.spaceId !== spaceId) nextNotes[id] = note;
    }
    const nextSpaceId = remainingSpaces[0]?.id ?? "";
    const nextThreadId = remainingThreads[0]?.id ?? "";
    this.patch({
      spaces: remainingSpaces,
      threads: remainingThreads,
      notes: nextNotes,
      grants: this.state.grants.filter((g) => g.spaceId !== spaceId),
      activeSpaceId: this.state.activeSpaceId === spaceId ? nextSpaceId : this.state.activeSpaceId,
      activeThreadId: this.state.activeThreadId.startsWith(`${spaceId}::`) ? nextThreadId : this.state.activeThreadId,
      forgetDialogSpaceId: null,
    });
    this.showToast("已物理清理该空间的本地缓存与记录。");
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

  setTheme(theme: ThemeMode): void {
    this.patch({ theme });
  }

  setMotion(motion: MotionMode): void {
    this.patch({ motion });
  }

  setPrimaryTab(tab: PrimaryNavTabId): void {
    this.patch({ activePrimaryTab: tab, contextPopoverOpen: false });
  }

  toggleLeftList(force?: boolean): void {
    const next = force !== undefined ? force : !this.state.leftListOpen;
    this.patch({ leftListOpen: next });
  }

  setSearchQuery(searchQuery: string): void {
    this.patch({ searchQuery });
  }

  toggleChannelsExpanded(): void {
    this.patch({ channelsExpanded: !this.state.channelsExpanded });
  }

  selectSpace(spaceId: string): void {
    const matchThread = this.state.threads.find((t) => t.spaceId === spaceId) ?? this.state.threads[0];
    this.patch({
      activePrimaryTab: "chat",
      activeSpaceId: spaceId,
      activeThreadId: matchThread ? matchThread.id : this.state.activeThreadId,
      contextPopoverOpen: false,
    });
  }

  selectThread(threadId: string): void {
    const target = this.state.threads.find((t) => t.id === threadId);
    if (!target) return;
    this.patch({
      activePrimaryTab: "chat",
      activeSpaceId: target.spaceId,
      activeThreadId: target.id,
      contextPopoverOpen: false,
    });
  }

  createNewSidechat(spaceId?: string): void {
    const targetSpaceId = spaceId ?? this.state.activeSpaceId;
    const convId = `conv_side_${Date.now()}`;
    const threadId = makeThreadId(targetSpaceId, convId);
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
    this.ledger.registerThread(targetSpaceId, convId, { initialCursor: this.ledger.getSnapshot().highWaterCursor });
    this.patch({
      activePrimaryTab: "chat",
      activeSpaceId: targetSpaceId,
      activeThreadId: threadId,
      threads: [nextThread, ...this.state.threads],
      // #S1 = A: new conversation keeps right workbench quiet & collapsed
      rightWorkbenchOpen: false,
      contextPopoverOpen: false,
    });
    this.showToast("已创建独立支线对话。");
  }

  // --- Right Workbench & Craft Multi-Tabs (#S1 = A, #S2 = A, #S4 = A) ---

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
    // Stage 5 conservation rule: protect center stream >= 520px by auto-collapsing 216px list first while keeping 48px rail
    if (nextLeftListOpen && viewportWidthPx - RIGHT_RAIL_WIDTH_PX - RIGHT_LIST_WIDTH_PX - clamped < STREAM_MIN_PX) {
      nextLeftListOpen = false;
    }
    this.patch({
      rightWorkbenchWidthPx: clamped,
      leftListOpen: nextLeftListOpen,
    });
  }

  openRightTab(tabId: string): void {
    const next = reduceOpenRightTab(this.state, tabId);
    if (next) this.patch(next);
  }

  addRightTab(kind: RightWorkbenchTabKind): void {
    this.patch(reduceAddRightTab(this.state, kind));
  }

  closeRightTab(tabId: string): void {
    this.patch(reduceCloseRightTab(this.state, tabId));
  }

  // --- Manus 2.0 Live Dock & Right Live View (#P3 = A, #S4 = A) ---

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

  async stopActiveRun(): Promise<void> {
    const { liveActivity, activeSpaceId, activeThreadId } = this.state;
    const runId = liveActivity.runId;
    // 0ms immediate local lock to stopping / stopped
    this.patch({
      liveActivity: {
        ...liveActivity,
        status: "done",
        paused: true,
        stepLabel: "已停止本轮整理 · 已保存文件完好保留",
      },
      threads: this.state.threads.map((t) => (t.id === activeThreadId ? { ...t, status: "idle" } : t)),
    });
    if (this.state.connectionMode === "live" && runId) {
      try {
        const res = await this.client.stopS2Run(activeSpaceId, runId);
        const convId = this.getActiveThread()?.conversationId ?? "conv_default";
        this.ledger.reconcileStopResponse(activeSpaceId, convId, res, Date.now());
      } catch {
        // Already stopped or offline
      }
    }
    this.showToast("已立即停止当前任务，已保存的笔记与文件完好保留。");
  }

  // --- Prompt Submission ---

  setPromptDraft(promptDraft: string): void {
    this.patch({ promptDraft });
  }

  setPromptOptions(opts: { modeLabel?: string; routeLabel?: string }): void {
    this.patch({
      ...(opts.modeLabel ? { promptModeLabel: opts.modeLabel } : {}),
      ...(opts.routeLabel ? { promptRouteLabel: opts.routeLabel } : {}),
    });
  }

  async submitPrompt(rawText?: string): Promise<void> {
    const text = (rawText ?? this.state.promptDraft).trim();
    if (!text) return;
    const thread = this.getActiveThread();
    if (!thread) return;

    const isLightThread = thread.kind === "main_inbox" && text.length <= 80;
    const userMsgId = `msg_u_${Date.now()}`;
    const replyMsgId = `msg_a_${Date.now() + 1}`;
    const timeLabel = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

    const userMsg = isLightThread
      ? { id: userMsgId, kind: "user_light" as const, text, timestampLabel: timeLabel }
      : { id: userMsgId, kind: "user_turn" as const, text, timestampLabel: timeLabel };

    const pendingAssistant = isLightThread
      ? {
          id: replyMsgId,
          kind: "assistant_light" as const,
          text: `收到，已按你的要求处理「${text.slice(0, 28)}」，稍后如有变动会第一时间回报。`,
          timestampLabel: timeLabel,
        }
      : {
          id: replyMsgId,
          kind: "assistant_deep" as const,
          timestampLabel: timeLabel,
          thinkingStatus: "done" as const,
          thinkingSummary: "已整理请求并同步最新上下文",
          thinkingElapsed: "2 秒",
          text: `已收到你的指令：「${text}」。当前工作区已记录该安排，如需写入本机目录或外发信息，仍会先请你确认。`,
        };

    this.patch({
      promptDraft: "",
      threads: this.state.threads.map((t) =>
        t.id === thread.id
          ? {
              ...t,
              updatedLabel: "刚刚",
              status: "done",
              messages: [...t.messages, userMsg, pendingAssistant],
            }
          : t,
      ),
    });

    if (this.state.connectionMode === "live") {
      try {
        const res = await this.client.runTurnJson({
          spaceId: thread.spaceId,
          conversationId: thread.conversationId,
          prompt: text,
          detachOnDisconnect: true,
        });
        const reply =
          (typeof res.replyText === "string" && res.replyText) ||
          (typeof res.assistantReply === "string" && res.assistantReply) ||
          null;
        if (reply) {
          this.patch({
            threads: this.state.threads.map((t) =>
              t.id === thread.id
                ? {
                    ...t,
                    messages: t.messages.map((m) => (m.id === replyMsgId ? { ...m, text: reply } : m)),
                  }
                : t,
            ),
          });
        }
      } catch (err) {
        if (err instanceof DaemonApiError && err.shredded410) {
          this.ledger.reconcileShredded410(err.shredded410, { spaceId: thread.spaceId });
          this.purgeShreddedSpaceLocalCache(thread.spaceId);
        }
      }
    }
  }

  // --- Approvals & C3 Revocation (Rule 4 0ms Cross-Entry Lock) ---

  updateApprovalTermPreset(fiberId: string, preset: ApprovalTermOverridePreset, customExpiresAtMs?: number): void {
    this.patch(reduceUpdateApprovalPreset(this.state, fiberId, preset, customExpiresAtMs));
  }

  async decideApproval(
    fiberId: string,
    approved: boolean,
    opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
  ): Promise<void> {
    const existing = this.state.fiberDecisions[fiberId] ?? "pending";
    if (existing !== "pending") return;

    const thread = this.getActiveThread();
    // 0ms immediate single-decision lock across all surfaces (Rule 4)
    this.patch({
      fiberDecisions: { ...this.state.fiberDecisions, [fiberId]: "in_flight" },
    });

    if (thread) {
      this.ledger.beginFiberDecision({
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: `entry_${fiberId}`,
        fiberId,
        approved,
        occurredAtMs: Date.now(),
        sourceSurface: "chat_card",
      });
    }

    if (this.state.connectionMode === "live" && thread) {
      try {
        if (opts?.isRevoke && opts.grantId && approved) {
          await this.client.revokeGrant(thread.spaceId, opts.grantId, "用户确认收回目录权限");
        } else {
          const approvalModel = thread.messages.find((m) => m.approval?.fiberId === fiberId)?.approval;
          const grantDecision =
            approved && opts?.preset && approvalModel?.proposalDigestSha256
              ? presetToGrantDecision(opts.preset, approvalModel.proposalDigestSha256, opts.customExpiresAtMs)
              : undefined;
          const res = await this.client.resumeS2Fiber(thread.spaceId, fiberId, {
            approved,
            continueRun: approved,
            grantDecision,
          });
          this.ledger.reconcileResumeResponse(
            thread.spaceId,
            thread.conversationId,
            `entry_${fiberId}`,
            fiberId,
            res,
            Date.now(),
          );
        }
      } catch (err) {
        if (err instanceof DaemonApiError && err.conflict409) {
          this.ledger.dispatch(thread.id, {
            kind: "conflict_409",
            error: err.conflict409,
            occurredAtMs: Date.now(),
          });
          const nextState: ApprovalDecisionState =
            err.conflict409.code === "already_settled" ? "settled" : "stale";
          this.patch({
            fiberDecisions: { ...this.state.fiberDecisions, [fiberId]: nextState },
          });
          this.showToast("这条确认已在其他入口处理或前提已更新。");
          return;
        }
      }
    }

    const settledState: ApprovalDecisionState = approved ? "settled" : "rejected";
    const nextGrants =
      opts?.isRevoke && approved && opts.grantId
        ? this.state.grants.map((g) => (g.grantId === opts.grantId ? { ...g, status: "revoked" as const } : g))
        : this.state.grants;

    this.patch({
      fiberDecisions: { ...this.state.fiberDecisions, [fiberId]: settledState },
      grants: nextGrants,
      threads: this.state.threads.map((t) =>
        t.messages.some((m) => m.approval?.fiberId === fiberId)
          ? { ...t, status: approved ? "done" : "idle" }
          : t,
      ),
      feedReceipts: this.state.feedReceipts.map((r) =>
        r.threadId === thread?.id && r.status === "waiting" ? { ...r, status: "done" } : r,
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
  }

  async revokeGrantDirectly(grantId: string): Promise<void> {
    const grant = this.state.grants.find((g) => g.grantId === grantId);
    if (!grant) return;
    if (this.state.connectionMode === "live") {
      try {
        await this.client.revokeGrant(grant.spaceId, grantId, "用户从上下文浮窗收回权限");
      } catch {
        // Fallback to local state update if offline
      }
    }
    this.patch({
      grants: this.state.grants.map((g) => (g.grantId === grantId ? { ...g, status: "revoked" } : g)),
    });
    this.showToast(`已收回「${grant.scopeName}」目录权限，已保存文件完好保留。`);
  }

  // --- Dynamic Notes Co-Authoring & 409 Three-Way Conflict ---

  setNoteSubTab(noteId: string, activeTab: NoteCoAuthorTab): void {
    const note = this.state.notes[noteId];
    if (!note) return;
    this.patch({
      notes: { ...this.state.notes, [noteId]: { ...note, activeTab } },
    });
  }

  async saveNoteParagraph(noteId: string, blockId: string, nextContent: string): Promise<void> {
    const note = this.state.notes[noteId];
    if (!note) return;

    if (this.state.connectionMode === "live") {
      try {
        const res = await this.client.editNote(note.spaceId, note.id, {
          baseRevision: note.revision,
          operations: [{ op: "update", blockId, content: nextContent }],
        });
        this.patch({
          notes: {
            ...this.state.notes,
            [noteId]: {
              ...note,
              revision: res.note.revision,
              updatedAtLabel: "刚刚",
              syncState: {
                kind: "manual_edit_unread",
                savedRevision: res.note.revision,
                savedAtLabel: "刚刚",
              },
              blocks: note.blocks.map((b) => (b.id === blockId ? { ...b, content: nextContent } : b)),
              conflict409: null,
            },
          },
        });
        this.showToast(`已保存第 ${res.note.revision} 版，相邻模块保持完好。`);
        return;
      } catch (err) {
        if (err instanceof DaemonApiError && err.conflict409?.code === "revision_conflict") {
          const conflicts: ThreeWayConflictBlockItem[] = (err.conflict409.conflicts ?? []).map((c) => ({
            blockId: c.blockId,
            conflictKind: c.kind,
            humanVersion: { text: nextContent, savedAtLabel: "刚刚手改" },
            agentProposal: {
              text: c.currentContent ?? c.attemptedContent ?? "",
              baseRevision: err.conflict409?.expectedRevision ?? note.revision,
            },
            resolutionState: "unresolved",
          }));
          this.patch({
            notes: {
              ...this.state.notes,
              [noteId]: {
                ...note,
                syncState: { kind: "conflict_pending", conflictCount: Math.max(1, conflicts.length) },
                conflict409: {
                  baseRevision: err.conflict409.expectedRevision ?? note.revision,
                  currentRevision: err.conflict409.actualRevision ?? note.revision + 1,
                  preservedCleanBlockCount: Math.max(1, note.blocks.length - conflicts.length),
                  blocks: conflicts,
                },
              },
            },
          });
          return;
        }
      }
    }

    const local = reduceSaveNoteLocally(this.state, noteId, blockId, nextContent);
    if (!local) return;
    this.patch(local.patch);
    this.showToast(`已保存第 ${local.nextRevision} 版 · Silan 尚未重读最新版本。`);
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

  triggerSample409Conflict(noteId = "note_pricing_01"): void {
    const next = reduceTriggerSampleConflict(this.state, noteId);
    if (next) this.patch(next);
  }

  resolveNoteConflict(
    noteId: string,
    blockId: string,
    choice: "kept_human" | "accepted_agent" | "merged_manually",
    mergedText?: string,
  ): void {
    const res = reduceResolveNoteConflict(this.state, noteId, blockId, choice, mergedText);
    if (!res) return;
    this.patch(res.patch);
    if (res.unresolved === 0) {
      this.showToast(`冲突已解决并保存第 ${res.nextRev} 版，另一版本已保留于历史快照。`);
    }
  }

  // --- Artifact, Files, Browser, Tasks, Overlays & Sovereignty ---

  setArtifactFilter(filter: string): void {
    this.patch({ artifact: { ...this.state.artifact, activeFilter: filter } });
  }

  selectFile(fileId: string): void {
    this.patch({ selectedFileId: fileId });
  }

  setBrowserUrl(url: string): void {
    this.patch({ browser: { ...this.state.browser, url } });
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

  async archiveSpaceById(spaceId: string): Promise<void> {
    if (this.state.connectionMode === "live") {
      try {
        await this.client.archiveSpace(spaceId);
      } catch {
        // Fallback local archive
      }
    }
    this.patch({
      spaces: this.state.spaces.map((s) => (s.id === spaceId ? { ...s, archived: true } : s)),
      forgetDialogSpaceId: null,
    });
    this.showToast("已将该空间归档（可随时唤醒恢复）。");
  }

  async confirmForgetSpace(spaceId: string): Promise<void> {
    if (this.state.connectionMode === "live") {
      try {
        await this.client.deleteSpaceAndShred(spaceId);
      } catch {
        // Proceed with local cache purge on demo/error
      }
    }
    this.purgeShreddedSpaceLocalCache(spaceId);
  }

  async revokeAuthorizedDevice(deviceId: string): Promise<void> {
    const target = this.state.devices.find((d) => d.deviceId === deviceId);
    if (!target || target.isCurrentDevice) return;
    if (this.state.connectionMode === "live") {
      try {
        await this.client.revokeDevice(deviceId);
      } catch {
        // Fallback local removal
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
  }

  setActiveContextUsageForTest(usagePercent: number): void {
    this.patch({
      threads: this.state.threads.map((t) =>
        t.id === this.state.activeThreadId ? { ...t, contextUsagePercent: usagePercent } : t,
      ),
    });
  }

  // --- Derived Selectors ---

  getActiveThread() {
    return this.state.threads.find((t) => t.id === this.state.activeThreadId) ?? this.state.threads[0] ?? null;
  }

  getActiveSpace() {
    return this.state.spaces.find((s) => s.id === this.state.activeSpaceId) ?? this.state.spaces[0] ?? null;
  }

  getContextWindowSnapshot(): ContextWindowSnapshot {
    const space = this.getActiveSpace();
    const thread = this.getActiveThread();
    const activeGrants = this.state.grants.filter(
      (g) => g.spaceId === (space?.id ?? "") && g.status === "active",
    );
    return {
      humans: space?.members ?? [],
      isolationBoundaryNote:
        space?.isolationBoundaryNote ?? "你的私人记录与个人记忆默认隔离。",
      agents: thread?.activeAgents ?? [],
      usagePercent: thread?.contextUsagePercent ?? 0,
      memorySummary: thread?.contextMemorySummary ?? "尚未触发压缩",
      activeGrants,
      recentSourceTouches: thread?.recentSourceTouches ?? [],
    };
  }

  dispose(): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.wsClient?.disconnect("unmount");
    this.listeners.clear();
  }
}
