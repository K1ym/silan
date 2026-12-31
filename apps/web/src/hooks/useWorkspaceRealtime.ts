import { useEffect, useRef } from "react";
import type { CanvasDocument, DaemonEvent, Space } from "@silan/contracts";
import {
  TRANSCLUSION_SYNC_EVENT,
  type TransclusionSyncEventDetail,
} from "../lib/canvas-adapter.ts";
import { defaultHttpClient, silanApi } from "../transport/api.ts";
import { SilanRealtimeClient } from "../transport/ws-client.ts";

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readNonEmptyStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const s = readNonEmptyString(item);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function readEventPayload(ev: DaemonEvent): Record<string, unknown> {
  return ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
    ? (ev.payload as Record<string, unknown>)
    : {};
}

function dispatchTransclusionSyncForNoteUpdate(
  ev: DaemonEvent,
  payload: Record<string, unknown>,
  fallbackSpaceId?: string,
  activeCanvas?: CanvasDocument | null,
): void {
  if (typeof window === "undefined" || typeof CustomEvent !== "function") return;
  const noteId = readNonEmptyString(ev.entityId) ?? readNonEmptyString(payload.noteId);
  const spaceId =
    readNonEmptyString(ev.spaceId) ??
    readNonEmptyString(payload.spaceId) ??
    fallbackSpaceId ??
    "";
  const affectedCanvasIds = readNonEmptyStringList(payload.affectedCanvasIds);
  const updatedBlockIds = readNonEmptyStringList(payload.updatedBlockIds);
  const fallbackBlockId = readNonEmptyString(payload.blockId);
  const blockIds =
    updatedBlockIds.length > 0 ? updatedBlockIds : fallbackBlockId ? [fallbackBlockId] : [];

  const emit = (detail: TransclusionSyncEventDetail) => {
    window.dispatchEvent(
      new CustomEvent<TransclusionSyncEventDetail>(TRANSCLUSION_SYNC_EVENT, { detail }),
    );
  };

  if (affectedCanvasIds.length > 0) {
    const activeMatched =
      Boolean(noteId) &&
      Boolean(activeCanvas) &&
      !affectedCanvasIds.includes(activeCanvas!.id) &&
      (activeCanvas!.nodes ?? []).some(
        (n) =>
          n.silan?.refNoteId === noteId &&
          Boolean(n.silan?.refBlockId) &&
          (blockIds.length === 0 || blockIds.includes(n.silan!.refBlockId!)),
      );
    emit({
      spaceId,
      noteId: noteId ?? "",
      blockId: blockIds[0] ?? "",
      affectedCanvasIds: activeMatched ? [...affectedCanvasIds, activeCanvas!.id] : affectedCanvasIds,
    });
    return;
  }

  if (noteId && blockIds.length > 0) {
    for (const blockId of blockIds) {
      emit({ spaceId, noteId, blockId, affectedCanvasIds: [] });
    }
    return;
  }

  if (noteId && activeCanvas) {
    const matchedNode = (activeCanvas.nodes ?? []).find(
      (n) => n.silan?.refNoteId === noteId && Boolean(n.silan?.refBlockId),
    );
    if (matchedNode?.silan?.refBlockId) {
      emit({
        spaceId,
        noteId,
        blockId: matchedNode.silan.refBlockId,
        affectedCanvasIds: [activeCanvas.id],
      });
    }
  }
}

export interface UseWorkspaceRealtimeOptions {
  readonly enabled: boolean;
  /** Changing this key (e.g. switching bound hosted device) tears down and reconnects the WebSocket. */
  readonly endpointKey?: string | null;
  readonly activeSpace: Space | null;
  readonly activeCanvas: CanvasDocument | null;
  readonly activeNoteId: string | null;
  readonly onLockWorkspace: () => void;
  readonly onActiveSpaceShredded: () => void;
  readonly onRefreshWorkspace: (preferredSpaceId?: string) => Promise<void>;
  readonly onRefreshSpace: (space: Space) => Promise<void>;
  readonly onRefreshActiveNote: (noteIds: readonly string[]) => Promise<void>;
  readonly onActiveNoteDeleted: () => void;
  readonly onCanvasUpdated: (canvas: CanvasDocument) => void;
  readonly onActiveCanvasDeleted: () => void;
  readonly onBotsChanged?: () => Promise<void> | void;
  readonly onWorkQueueEvent?: (ev: DaemonEvent) => void;
  readonly onCollaborationEvent?: (ev: DaemonEvent) => void;
  readonly onToast: (msg: string) => void;
}

/**
 * Ticket-authenticated WebSocket realtime event subscription (`SilanRealtimeClient`).
 * Keeps latest state & handlers in a ref so the socket connection never tears down
 * on local view transitions or space/note selection changes.
 */
export function useWorkspaceRealtime(options: UseWorkspaceRealtimeOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!options.enabled) return;
    if (typeof WebSocket !== "function") return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSpaceRefresh = () => {
      if (refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        const { activeSpace, onRefreshSpace } = optionsRef.current;
        if (activeSpace) {
          void onRefreshSpace(activeSpace);
        }
      }, 180);
    };

    const client = new SilanRealtimeClient({
      wsOriginProvider: () => defaultHttpClient.getWsBaseUrl(),
      ticketProvider: async () => {
        const res = await silanApi.createWsTicket();
        if (!res || typeof res.ticket !== "string" || res.ticket.trim().length === 0) {
          throw new Error("Missing realtime ticket");
        }
        return res;
      },
    });

    const handleRealtimeEvent = (ev: DaemonEvent) => {
      const cur = optionsRef.current;

      if (ev.type === "system.locked") {
        cur.onLockWorkspace();
        cur.onToast("工作区已锁定，请重新验证访问令牌");
        return;
      }

      if (ev.type === "compartment.shredded") {
        if (ev.spaceId && cur.activeSpace?.id === ev.spaceId) {
          cur.onActiveSpaceShredded();
          cur.onToast("当前空间已被彻底遗忘并销毁");
        }
        void cur.onRefreshWorkspace();
        return;
      }

      if (ev.type === "space.created" || ev.type === "space.updated" || ev.type === "space.deleted") {
        void cur.onRefreshWorkspace(cur.activeSpace?.id);
        return;
      }

      if (ev.type === "note.updated" || ev.type === "note.created" || ev.type === "note.deleted") {
        if (ev.type === "note.updated") {
          const payload = readEventPayload(ev);
          const updatedNoteId =
            readNonEmptyString(ev.entityId) ?? readNonEmptyString(payload.noteId);
          if (updatedNoteId && cur.activeNoteId === updatedNoteId) {
            void cur.onRefreshActiveNote([updatedNoteId]);
          }
          dispatchTransclusionSyncForNoteUpdate(ev, payload, cur.activeSpace?.id, cur.activeCanvas);
        } else if (ev.type === "note.deleted" && ev.entityId && cur.activeNoteId === ev.entityId) {
          cur.onActiveNoteDeleted();
          cur.onToast("当前笔记已被删除");
        }
        if (!ev.spaceId || cur.activeSpace?.id === ev.spaceId) {
          scheduleSpaceRefresh();
        }
        if (ev.type === "note.created" || ev.type === "note.deleted") {
          void cur.onRefreshWorkspace(cur.activeSpace?.id);
        }
        return;
      }

      if (ev.type === "canvas.updated" || ev.type === "canvas.created" || ev.type === "canvas.deleted") {
        const openCv = cur.activeCanvas;
        if (ev.type === "canvas.deleted" && ev.entityId && openCv?.id === ev.entityId) {
          cur.onActiveCanvasDeleted();
          cur.onToast("当前画布已被删除");
        } else if (ev.type === "canvas.updated" && ev.entityId && openCv?.id === ev.entityId) {
          void silanApi
            .getCanvas(openCv.spaceId, openCv.id)
            .then((res) => {
              if (res?.canvas) optionsRef.current.onCanvasUpdated(res.canvas);
            })
            .catch(() => undefined);
        }
        if (!ev.spaceId || cur.activeSpace?.id === ev.spaceId) {
          scheduleSpaceRefresh();
        }
        if (ev.type === "canvas.created" || ev.type === "canvas.deleted") {
          void cur.onRefreshWorkspace(cur.activeSpace?.id);
        }
        return;
      }

      if (
        ev.type === "bot.created" ||
        ev.type === "bot.updated" ||
        ev.type === "bot.archived" ||
        ev.type === "bot.woken"
      ) {
        void cur.onBotsChanged?.();
        return;
      }

      if (ev.type.startsWith("collaboration.")) {
        cur.onCollaborationEvent?.(ev);
        cur.onWorkQueueEvent?.(ev);
        if (!ev.spaceId || cur.activeSpace?.id === ev.spaceId) {
          scheduleSpaceRefresh();
        }
        return;
      }

      if (
        ev.type === "s2.run_started" ||
        ev.type === "s2.run_updated" ||
        ev.type === "s2.run_settled"
      ) {
        cur.onWorkQueueEvent?.(ev);
        if (ev.type === "s2.run_settled" && (!ev.spaceId || cur.activeSpace?.id === ev.spaceId)) {
          scheduleSpaceRefresh();
        }
        return;
      }

      if (
        ev.type === "effect.prepared" ||
        ev.type === "s2.fiber_suspended" ||
        ev.type === "s2.fiber_resumed" ||
        ev.type === "batch_coedit.committed" ||
        ev.type === "batch_coedit.undone" ||
        ev.type === "commitment.created" ||
        ev.type === "commitment.updated"
      ) {
        cur.onWorkQueueEvent?.(ev);
        if (ev.type === "effect.prepared" || ev.type === "s2.fiber_suspended") {
          cur.onToast("有新的操作等待你确认");
        }
        if (!ev.spaceId || cur.activeSpace?.id === ev.spaceId) {
          scheduleSpaceRefresh();
        }
      }
    };

    const unsub = client.onEvent(handleRealtimeEvent);
    void client.connect();

    return () => {
      unsub();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      client.disconnect();
    };
  }, [options.enabled, options.endpointKey]);
}
