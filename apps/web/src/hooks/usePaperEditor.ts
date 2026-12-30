import { useCallback, useRef, useState } from "react";
import type { NoteDocument } from "@silan/contracts";
import type { PaperBlockItem, PaperBlockKind, PaperConflictItem } from "@silan/ui";
import type { DocumentCoverId } from "../lib/covers.ts";
import {
  buildLosslessNoteEditOps,
  createClientBlockId,
  daemonBlocksToPaper,
} from "../lib/note-ops.ts";
import { DaemonApiError, silanApi } from "../transport/api.ts";

const COVER_STORAGE_KEY = "silan.note.covers.v1";

function loadCoverMap(): Record<string, DocumentCoverId> {
  try {
    const raw = localStorage.getItem(COVER_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, DocumentCoverId>;
  } catch {
    return {};
  }
}

function saveCoverChoice(noteId: string, coverId: DocumentCoverId): void {
  try {
    const map = loadCoverMap();
    map[noteId] = coverId;
    localStorage.setItem(COVER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export interface UsePaperEditorOptions {
  readonly onNoteSaved: (note: NoteDocument) => void;
  readonly onNoteDeleted: (noteId: string) => void;
  readonly onToast: (msg: string) => void;
}

export function usePaperEditor({ onNoteSaved, onNoteDeleted, onToast }: UsePaperEditorOptions) {
  const [note, setNote] = useState<NoteDocument | null>(null);
  const [title, setTitle] = useState("");
  const [blocks, setBlocks] = useState<PaperBlockItem[]>([]);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [conflict, setConflict] = useState<PaperConflictItem | null>(null);
  const [coverMap, setCoverMap] = useState<Record<string, DocumentCoverId>>(loadCoverMap);

  const saveTimerRef = useRef<number | null>(null);
  const noteRef = useRef<NoteDocument | null>(null);
  noteRef.current = note;

  const hydrate = useCallback((fresh: NoteDocument) => {
    setNote(fresh);
    setTitle(fresh.title);
    setBlocks(daemonBlocksToPaper(fresh.blocks));
    setConflict(null);
    setSaveState("idle");
  }, []);

  const openNote = useCallback(
    async (target: NoteDocument) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      try {
        const res = await silanApi.getNote(target.spaceId, target.id);
        hydrate(res.note);
      } catch {
        hydrate(target);
      }
    },
    [hydrate],
  );

  const closeNote = useCallback(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setNote(null);
    setConflict(null);
    setSaveState("idle");
  }, []);

  const refreshActive = useCallback(async (modifiedNoteIds: readonly string[]) => {
    const current = noteRef.current;
    if (!current) return;
    if (modifiedNoteIds.length > 0 && !modifiedNoteIds.includes(current.id)) return;
    try {
      const fresh = await silanApi.getNote(current.spaceId, current.id);
      hydrate(fresh.note);
    } catch {
      // Ignore refresh failure
    }
  }, [hydrate]);

  const flushSave = useCallback(
    async (nextTitle: string, nextBlocks: readonly PaperBlockItem[]) => {
      const base = noteRef.current;
      if (!base) return;
      const operations = buildLosslessNoteEditOps(base.blocks, nextBlocks);
      const titleChanged = nextTitle.trim().length > 0 && nextTitle.trim() !== base.title;
      if (operations.length === 0 && !titleChanged) return;

      setSaveState("saving");
      try {
        const res = await silanApi.editNote(base.spaceId, base.id, {
          baseRevision: base.revision,
          ...(titleChanged ? { title: nextTitle.trim() } : {}),
          operations,
        });
        setNote(res.note);
        setConflict(null);
        setSaveState("saved");
        onNoteSaved(res.note);
      } catch (err) {
        if (err instanceof DaemonApiError && err.status === 409) {
          setSaveState("error");
          const fresh = await silanApi.getNote(base.spaceId, base.id).catch(() => null);
          const changedBlock = nextBlocks.find((b) => {
            const orig = base.blocks.find((ob) => ob.id === b.id);
            return !orig || orig.content !== b.content;
          });
          const serverBlock = fresh?.note.blocks.find((sb) => sb.id === changedBlock?.id);
          setConflict({
            blockId: changedBlock?.id ?? base.blocks[0]?.id ?? "unknown",
            reason: "你修改的同时，文档已出现较新的版本，请确认保留哪一版。",
            humanContent: changedBlock?.content ?? "",
            agentContent: serverBlock?.content ?? fresh?.note.blocks[0]?.content ?? "远端版本已更新",
          });
        } else {
          setSaveState("error");
          onToast(`保存失败：${err instanceof Error ? err.message : "请重试"}`);
        }
      }
    },
    [onNoteSaved, onToast],
  );

  const scheduleSave = useCallback(
    (nextTitle: string, nextBlocks: readonly PaperBlockItem[]) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      setSaveState("saving");
      saveTimerRef.current = window.setTimeout(() => {
        void flushSave(nextTitle, nextBlocks);
      }, 550);
    },
    [flushSave],
  );

  const updateTitle = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      scheduleSave(nextTitle, blocks);
    },
    [blocks, scheduleSave],
  );

  const updateBlock = useCallback(
    (blockId: string, content: string) => {
      const next = blocks.map((b) => (b.id === blockId ? { ...b, content } : b));
      setBlocks(next);
      scheduleSave(title, next);
    },
    [blocks, scheduleSave, title],
  );

  const addBlock = useCallback(
    (kind: PaperBlockKind) => {
      const defaultContent =
        kind === "table"
          ? "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |"
          : kind === "divider"
            ? "---"
            : kind === "heading"
              ? "新小节"
              : "";
      const next: PaperBlockItem[] = [
        ...blocks,
        {
          id: createClientBlockId(),
          kind,
          headingLevel: kind === "heading" ? 2 : null,
          content: defaultContent,
          author: "user",
        },
      ];
      setBlocks(next);
      scheduleSave(title, next);
    },
    [blocks, scheduleSave, title],
  );

  const deleteBlock = useCallback(
    (blockId: string) => {
      const next = blocks.filter((b) => b.id !== blockId);
      setBlocks(next);
      scheduleSave(title, next);
    },
    [blocks, scheduleSave, title],
  );

  const resolveConflict = useCallback(
    async (mode: "keep_mine" | "accept_agent" | "merge_both") => {
      const base = noteRef.current;
      if (!base) return;
      try {
        const fresh = await silanApi.getNote(base.spaceId, base.id);
        setNote(fresh.note);
        if (mode === "accept_agent") {
          hydrate(fresh.note);
          setSaveState("saved");
          onToast("已采用最新保存的版本");
          return;
        }
        const nextBlocks =
          mode === "merge_both" && conflict
            ? daemonBlocksToPaper(fresh.note.blocks).map((b) =>
                b.id === conflict.blockId
                  ? { ...b, content: `${conflict.humanContent}\n\n---\n${conflict.agentContent}` }
                  : b,
              )
            : blocks;
        setBlocks(nextBlocks);
        const ops = buildLosslessNoteEditOps(fresh.note.blocks, nextBlocks);
        if (ops.length > 0) {
          const res = await silanApi.editNote(fresh.note.spaceId, fresh.note.id, {
            baseRevision: fresh.note.revision,
            operations: ops,
          });
          setNote(res.note);
          onNoteSaved(res.note);
        }
        setConflict(null);
        setSaveState("saved");
        onToast(mode === "merge_both" ? "已合并双方版本并保存" : "已保留你的改稿并保存");
      } catch (err) {
        onToast(`冲突处理失败：${err instanceof Error ? err.message : "请重试"}`);
      }
    },
    [blocks, conflict, hydrate, onNoteSaved, onToast],
  );

  const deleteActiveNote = useCallback(async () => {
    const current = noteRef.current;
    if (!current) return;
    try {
      await silanApi.deleteNote(current.spaceId, current.id);
      const deletedId = current.id;
      closeNote();
      onNoteDeleted(deletedId);
      onToast("笔记已删除");
    } catch (err) {
      onToast(`删除失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  }, [closeNote, onNoteDeleted, onToast]);

  const setCover = useCallback((noteId: string, coverId: DocumentCoverId) => {
    saveCoverChoice(noteId, coverId);
    setCoverMap((prev) => ({ ...prev, [noteId]: coverId }));
  }, []);

  const activeCoverId: DocumentCoverId = note
    ? (coverMap[note.id] ?? "sainte-adresse")
    : "sainte-adresse";

  return {
    note,
    title,
    blocks,
    saveState,
    conflict,
    coverId: activeCoverId,
    openNote,
    closeNote,
    refreshActive,
    updateTitle,
    updateBlock,
    addBlock,
    deleteBlock,
    resolveConflict,
    deleteActiveNote,
    setCover,
  };
}
