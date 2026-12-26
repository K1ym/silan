import type {
  ApprovalTermOverridePreset,
  DockableLiveActivityMode,
  ThreeWayConflictBlockItem,
} from "@silan/ui";
import type {
  ContextWindowSnapshot,
  RightWorkbenchTabItem,
  RightWorkbenchTabKind,
  WorkbenchNoteBlock,
  WorkbenchState,
  WorkbenchThreadItem,
} from "../workbench/types.ts";
import type { NoteEditOperationInput } from "./types.ts";
import { buildSample409ConflictBlock } from "./daemon-hydration.ts";

export function reduceOpenRightTab(state: WorkbenchState, tabId: string): Partial<WorkbenchState> | null {
  const exists = state.rightTabs.some((t) => t.id === tabId);
  if (!exists) return null;
  const nextMru = [tabId, ...state.rightTabMruOrder.filter((id) => id !== tabId)];
  return {
    rightWorkbenchOpen: true,
    activeRightTabId: tabId,
    rightTabMruOrder: nextMru,
    contextPopoverOpen: false,
  };
}

export function reduceAddRightTab(
  state: WorkbenchState,
  kind: RightWorkbenchTabKind,
): Partial<WorkbenchState> {
  const existing = state.rightTabs.find((t) => t.kind === kind);
  if (existing && kind !== "note") {
    return reduceOpenRightTab(state, existing.id) ?? {};
  }
  const labels: Record<RightWorkbenchTabKind, string> = {
    note: `新建笔记 ${state.rightTabs.filter((t) => t.kind === "note").length + 1}`,
    context: "关联上下文",
    artifact: "成果矩阵",
    files: "挂载文件",
    browser: "外部网页",
    live_view: "实况",
    canvas: "无边画布",
  };
  const id = `tab_${kind}_${Date.now()}`;
  let nextNotes = state.notes;
  let entityId: string | undefined;
  if (kind === "note") {
    entityId = `note_${Date.now()}`;
    nextNotes = {
      ...state.notes,
      [entityId]: {
        id: entityId,
        spaceId: state.activeSpaceId,
        title: labels.note,
        revision: 1,
        updatedAtLabel: "刚刚",
        activeTab: "body",
        syncState: { kind: "synced", updatedLabel: "刚刚新建" },
        blocks: [
          {
            id: `blk_${Date.now()}`,
            kind: "paragraph",
            content: "在这里记录你的想法，Silan 不会覆盖你的手改段落。",
          },
        ],
        conflict409: null,
        history: [{ revision: 1, summary: "新建动态笔记", atLabel: "刚刚", authorLabel: "我" }],
      },
    };
  }
  const newTab: RightWorkbenchTabItem = {
    id,
    kind,
    title: labels[kind],
    entityId,
    closable: true,
    liveActive: kind === "live_view" && state.liveActivity.status === "working",
  };
  return {
    notes: nextNotes,
    rightWorkbenchOpen: true,
    rightTabs: [...state.rightTabs, newTab],
    activeRightTabId: id,
    rightTabMruOrder: [id, ...state.rightTabMruOrder],
  };
}

export function reduceCloseRightTab(state: WorkbenchState, tabId: string): Partial<WorkbenchState> {
  const remaining = state.rightTabs.filter((t) => t.id !== tabId);
  const nextMru = state.rightTabMruOrder.filter((id) => id !== tabId);
  const wasLiveTab = state.rightTabs.find((t) => t.id === tabId)?.kind === "live_view";
  const liveReset: Partial<WorkbenchState> =
    wasLiveTab && state.liveDockMode === "docked_right" ? { liveDockMode: "collapsed" } : {};

  if (remaining.length === 0) {
    return {
      rightTabs: [],
      activeRightTabId: null,
      rightTabMruOrder: [],
      rightWorkbenchOpen: false,
      ...liveReset,
    };
  }

  // #S2 = A MRU fallback: closing active tab returns to most recently viewed remaining tab
  const nextActive =
    state.activeRightTabId === tabId
      ? (nextMru.find((id) => remaining.some((t) => t.id === id)) ?? remaining[0]!.id)
      : state.activeRightTabId;

  return {
    rightTabs: remaining,
    activeRightTabId: nextActive,
    rightTabMruOrder: nextMru,
    ...liveReset,
  };
}

export function reduceSetLiveDockMode(
  state: WorkbenchState,
  mode: DockableLiveActivityMode,
): Partial<WorkbenchState> {
  if (mode !== "docked_right") {
    return { liveDockMode: mode };
  }
  const existingLive = state.rightTabs.find((t) => t.kind === "live_view");
  const liveTabId = existingLive?.id ?? "tab_live_computer";
  const nextTabs = existingLive
    ? state.rightTabs.map((t) => (t.id === liveTabId ? { ...t, liveActive: true } : t))
    : [
        ...state.rightTabs,
        { id: liveTabId, kind: "live_view" as const, title: "实况", liveActive: true, closable: true },
      ];
  return {
    liveDockMode: "docked_right",
    rightWorkbenchOpen: true,
    rightTabs: nextTabs,
    activeRightTabId: liveTabId,
    rightTabMruOrder: [liveTabId, ...state.rightTabMruOrder.filter((id) => id !== liveTabId)],
  };
}

export function reduceUpdateApprovalPreset(
  state: WorkbenchState,
  fiberId: string,
  preset: ApprovalTermOverridePreset,
  customExpiresAtMs?: number,
): Partial<WorkbenchState> {
  return {
    threads: state.threads.map((t) => ({
      ...t,
      messages: t.messages.map((m) =>
        m.approval && m.approval.fiberId === fiberId
          ? {
              ...m,
              approval: {
                ...m.approval,
                selectedPreset: preset,
                customExpiresAtMs,
                isTermEdited: preset !== m.approval.proposedPreset,
              },
            }
          : m,
      ),
    })),
  };
}

export function reduceSaveNoteLocally(
  state: WorkbenchState,
  noteId: string,
  blockId: string,
  nextContent: string,
): { patch: Partial<WorkbenchState>; nextRevision: number } | null {
  const note = state.notes[noteId];
  if (!note) return null;
  const nextRevision = note.revision + 1;
  const nextBlocks: WorkbenchNoteBlock[] = note.blocks.map((b) =>
    b.id === blockId ? { ...b, content: nextContent } : b,
  );
  return {
    nextRevision,
    patch: {
      notes: {
        ...state.notes,
        [noteId]: {
          ...note,
          revision: nextRevision,
          updatedAtLabel: "刚刚",
          syncState: { kind: "manual_edit_unread", savedRevision: nextRevision, savedAtLabel: "刚刚" },
          blocks: nextBlocks,
          history: [
            {
              revision: nextRevision,
              summary: "你手动编辑了正文段落（相邻模块完好）",
              atLabel: "刚刚",
              authorLabel: "我",
            },
            ...note.history,
          ],
        },
      },
    },
  };
}

export function reduceSaveNoteOperationsLocally(
  state: WorkbenchState,
  noteId: string,
  operations: readonly NoteEditOperationInput[],
): { patch: Partial<WorkbenchState>; nextRevision: number } | null {
  const note = state.notes[noteId];
  if (!note || operations.length === 0) return null;
  let nextBlocks: WorkbenchNoteBlock[] = [...note.blocks];
  for (const op of operations) {
    if (op.op === "update" && op.blockId && op.content !== undefined) {
      nextBlocks = nextBlocks.map((b) => {
        if (b.id !== op.blockId || b.kind === "surface") return b;
        const nextKind: WorkbenchNoteBlock["kind"] =
          op.kind === "heading" || op.kind === "list" || op.kind === "paragraph"
            ? op.kind
            : b.kind;
        const nextHeadingLevel: 1 | 2 | 3 | null =
          nextKind === "heading"
            ? op.headingLevel === 1 || op.headingLevel === 2 || op.headingLevel === 3
              ? op.headingLevel
              : (b.headingLevel ?? 2)
            : null;
        return {
          ...b,
          kind: nextKind,
          headingLevel: nextHeadingLevel,
          content: op.content!,
        };
      });
    } else if (op.op === "insert" && op.content !== undefined) {
      const kind = op.kind === "heading" || op.kind === "list" ? op.kind : "paragraph";
      const headingLevel: 1 | 2 | 3 | null =
        kind === "heading"
          ? op.headingLevel === 1 || op.headingLevel === 2 || op.headingLevel === 3
            ? op.headingLevel
            : 2
          : null;
      const inserted: WorkbenchNoteBlock = {
        id: `blk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        ...(kind === "heading" ? { headingLevel } : {}),
        content: op.content,
      };
      if (op.afterBlockId === null) {
        nextBlocks = [inserted, ...nextBlocks];
      } else if (typeof op.afterBlockId === "string" && op.afterBlockId.length > 0) {
        const idx = nextBlocks.findIndex((b) => b.id === op.afterBlockId);
        if (idx >= 0) {
          nextBlocks = [...nextBlocks.slice(0, idx + 1), inserted, ...nextBlocks.slice(idx + 1)];
        } else {
          nextBlocks = [...nextBlocks, inserted];
        }
      } else {
        nextBlocks = [...nextBlocks, inserted];
      }
    } else if (op.op === "delete" && op.blockId) {
      nextBlocks = nextBlocks.filter((b) => !(b.id === op.blockId && b.kind !== "surface"));
    }
  }
  const nextRevision = note.revision + 1;
  return {
    nextRevision,
    patch: {
      notes: {
        ...state.notes,
        [noteId]: {
          ...note,
          revision: nextRevision,
          updatedAtLabel: "刚刚",
          syncState: { kind: "manual_edit_unread", savedRevision: nextRevision, savedAtLabel: "刚刚" },
          blocks: nextBlocks,
          history: [
            {
              revision: nextRevision,
              summary: "你手动编辑了纸面笔记（相邻模块完好）",
              atLabel: "刚刚",
              authorLabel: "我",
            },
            ...note.history,
          ],
        },
      },
    },
  };
}

export function reduceUpdateSurfaceQty(
  state: WorkbenchState,
  noteId: string,
  blockId: string,
  delta: number,
): Partial<WorkbenchState> | null {
  const note = state.notes[noteId];
  if (!note) return null;
  const nextBlocks = note.blocks.map((b) => {
    if (b.id !== blockId || !b.surfaceMeta) return b;
    const qty = Math.max(1, Math.min(99, b.surfaceMeta.quantity + delta));
    const lossRate =
      typeof b.surfaceMeta.lossRate === "number" && Number.isFinite(b.surfaceMeta.lossRate)
        ? b.surfaceMeta.lossRate
        : 0;
    const total = qty * b.surfaceMeta.unitPrice * (1 + lossRate);
    return {
      ...b,
      surfaceMeta: {
        ...b.surfaceMeta,
        quantity: qty,
        totalLabel: `¥${total.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      },
    };
  });
  return { notes: { ...state.notes, [noteId]: { ...note, blocks: nextBlocks } } };
}

export function reduceTriggerSampleConflict(
  state: WorkbenchState,
  noteId: string,
): Partial<WorkbenchState> | null {
  const note = state.notes[noteId];
  if (!note) return null;
  const sampleBlock: ThreeWayConflictBlockItem = buildSample409ConflictBlock(note.revision);
  return {
    rightWorkbenchOpen: true,
    activeRightTabId: state.rightTabs.find((t) => t.entityId === noteId)?.id ?? state.activeRightTabId,
    notes: {
      ...state.notes,
      [noteId]: {
        ...note,
        syncState: { kind: "conflict_pending", conflictCount: 1 },
        conflict409: {
          baseRevision: note.revision,
          currentRevision: note.revision + 1,
          preservedCleanBlockCount: Math.max(1, note.blocks.length - 1),
          blocks: [sampleBlock],
        },
      },
    },
  };
}

export function reduceResolveNoteConflict(
  state: WorkbenchState,
  noteId: string,
  blockId: string,
  choice: "kept_human" | "accepted_agent" | "merged_manually",
  mergedText?: string,
): { patch: Partial<WorkbenchState>; unresolved: number; nextRev: number } | null {
  const note = state.notes[noteId];
  if (!note?.conflict409) return null;
  const target = note.conflict409.blocks.find((b) => b.blockId === blockId);
  const chosenText =
    choice === "kept_human"
      ? target?.humanVersion.text
      : choice === "accepted_agent"
        ? target?.agentProposal.text
        : (mergedText ?? target?.humanVersion.text);
  const nextBlocks = note.conflict409.blocks.map((b) =>
    b.blockId === blockId ? { ...b, resolutionState: choice } : b,
  );
  const unresolved = nextBlocks.filter((b) => b.resolutionState === "unresolved").length;
  const nextRev = unresolved === 0 ? note.conflict409.currentRevision + 1 : note.revision;
  return {
    unresolved,
    nextRev,
    patch: {
      notes: {
        ...state.notes,
        [noteId]: {
          ...note,
          revision: nextRev,
          blocks: chosenText
            ? note.blocks.map((blk) => (blk.id === blockId ? { ...blk, content: chosenText } : blk))
            : note.blocks,
          syncState:
            unresolved === 0
              ? { kind: "synced", updatedLabel: `已合并保存第 ${nextRev} 版` }
              : { kind: "conflict_pending", conflictCount: unresolved },
          conflict409: { ...note.conflict409, blocks: nextBlocks },
        },
      },
    },
  };
}

export function reduceOfflineDemoSubmitPrompt(
  state: WorkbenchState,
  thread: WorkbenchThreadItem,
  text: string,
): Partial<WorkbenchState> {
  const isLightThread = thread.kind === "main_inbox" && text.length <= 80;
  const userMsgId = `msg_u_${Date.now()}`;
  const replyMsgId = `msg_a_${Date.now() + 1}`;
  const timeLabel = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const userMsg = isLightThread
    ? { id: userMsgId, kind: "user_light" as const, text, timestampLabel: timeLabel }
    : { id: userMsgId, kind: "user_turn" as const, text, timestampLabel: timeLabel };
  const assistantMsg = isLightThread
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
  return {
    promptDraft: "",
    threads: state.threads.map((t) =>
      t.id === thread.id
        ? { ...t, updatedLabel: "刚刚", status: "done", messages: [...t.messages, userMsg, assistantMsg] }
        : t,
    ),
  };
}

export function reduceOfflineDemoStopRun(state: WorkbenchState): Partial<WorkbenchState> {
  const { liveActivity, activeThreadId } = state;
  return {
    liveActivity: {
      ...liveActivity,
      status: "done",
      paused: true,
      stepLabel: "已停止本轮整理 · 已保存文件完好保留",
    },
    threads: state.threads.map((t) => (t.id === activeThreadId ? { ...t, status: "idle" } : t)),
  };
}

export function selectContextWindowSnapshot(state: WorkbenchState): ContextWindowSnapshot {
  const space = state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0] ?? null;
  const thread = state.threads.find((t) => t.id === state.activeThreadId) ?? state.threads[0] ?? null;
  const activeGrants = state.grants.filter(
    (g) => g.spaceId === (space?.id ?? "") && g.status === "active",
  );
  return {
    humans: space?.members ?? [],
    isolationBoundaryNote: space?.isolationBoundaryNote ?? "你的私人记录与个人记忆默认隔离。",
    agents: thread?.activeAgents ?? [],
    usagePercent: thread?.contextUsagePercent ?? 0,
    memorySummary: thread?.contextMemorySummary ?? "尚未触发压缩",
    activeGrants,
    recentSourceTouches: thread?.recentSourceTouches ?? [],
  };
}
