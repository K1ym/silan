import { useEffect, useRef } from "react";
import type { CanvasDocument, DaemonEvent, Space } from "@silan/contracts";
import { silanApi } from "../transport/api.ts";
import { SilanRealtimeClient } from "../transport/ws-client.ts";

export interface UseWorkspaceRealtimeOptions {
  readonly enabled: boolean;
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
        if (ev.type === "note.updated" && ev.entityId && cur.activeNoteId === ev.entityId) {
          void cur.onRefreshActiveNote([ev.entityId]);
        } else if (ev.type === "note.deleted" && ev.entityId && cur.activeNoteId === ev.entityId) {
          cur.onActiveNoteDeleted();
          cur.onToast("当前笔记已被删除");
        }
        if (!ev.spaceId || cur.activeSpace?.id === ev.spaceId) {
          scheduleSpaceRefresh();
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
  }, [options.enabled]);
}
