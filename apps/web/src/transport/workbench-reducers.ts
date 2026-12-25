import type {
  ApprovalTermOverridePreset,
  DockableLiveActivityMode,
  ThreeWayConflictBlockItem,
} from "@silan/ui";
import type {
  RightWorkbenchTabItem,
  RightWorkbenchTabKind,
  WorkbenchNoteBlock,
  WorkbenchState,
} from "../workbench/types.ts";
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
    artifact: "比价矩阵",
    files: "文件",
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
        history: [{ revision: 1, summary: "新建动态笔记", atLabel: "刚刚", authorLabel: "店主" }],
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
              authorLabel: "店主",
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
    const total = qty * b.surfaceMeta.unitPrice * 1.03;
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
