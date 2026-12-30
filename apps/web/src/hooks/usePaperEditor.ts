import { useCallback, useRef, useState } from "react";
import type { NoteBlockConflictDiff, NoteDocument } from "@silan/contracts";
import type { PaperBlockItem, PaperBlockKind, PaperConflictItem } from "@silan/ui";
import type { DocumentCoverId } from "../lib/covers.ts";
import {
  buildLosslessNoteEditOps,
  createClientBlockId,
  daemonBlocksToPaper,
  mergeNoteBlocksThreeWay,
  parseRevisionConflicts,
} from "../lib/note-ops.ts";
import { SilanApiError, silanApi } from "../transport/api.ts";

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

function getFirstBlockId(note: NoteDocument): string | null {
  const first = [...note.blocks].sort((a, b) => a.position - b.position)[0];
  return first?.id ?? null;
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
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<PaperConflictItem | null>(null);
  const [conflicts, setConflicts] = useState<readonly NoteBlockConflictDiff[]>([]);
  const [coverMap, setCoverMap] = useState<Record<string, DocumentCoverId>>(loadCoverMap);

  const saveTimerRef = useRef<number | null>(null);
  const noteRef = useRef<NoteDocument | null>(null);
  noteRef.current = note;
  const titleRef = useRef(title);
  titleRef.current = title;
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const conflictBaseRef = useRef<NoteDocument | null>(null);

  const hydrate = useCallback((fresh: NoteDocument) => {
    setNote(fresh);
    setTitle(fresh.title);
    setBlocks(daemonBlocksToPaper(fresh.blocks));
    setConflict(null);
    setConflicts([]);
    setError(null);
    conflictBaseRef.current = null;
    setSaveState("idle");
  }, []);

  const openNote = useCallback(
    async (target: NoteDocument) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      try {
        const res = await silanApi.getNote(target.spaceId, target.id);
        hydrate(res.note);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "读取笔记失败";
        if (err instanceof SilanApiError && (err.isForgotten || err.status === 404)) {
          setNote(null);
          setError(msg);
          setSaveState("error");
          onToast(`无法打开笔记：${msg}`);
          return;
        }
        hydrate(target);
        setError(msg);
        setSaveState("error");
        onToast(`未能刷新最新版本：${msg}`);
      }
    },
    [hydrate, onToast],
  );

  const closeNote = useCallback(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setNote(null);
    setConflict(null);
    setConflicts([]);
    setError(null);
    conflictBaseRef.current = null;
    setSaveState("idle");
  }, []);

  const refreshActive = useCallback(
    async (modifiedNoteIds: readonly string[]) => {
      const current = noteRef.current;
      if (!current) return;
      if (modifiedNoteIds.length > 0 && !modifiedNoteIds.includes(current.id)) return;
      try {
        const fresh = await silanApi.getNote(current.spaceId, current.id);
        hydrate(fresh.note);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "刷新笔记失败";
        setError(msg);
        setSaveState("error");
      }
    },
    [hydrate],
  );

  const flushSave = useCallback(
    async (nextTitle: string, nextBlocks: readonly PaperBlockItem[]) => {
      const base = noteRef.current;
      if (!base) return;
      const operations = buildLosslessNoteEditOps(base.blocks, nextBlocks);
      const trimmedTitle = nextTitle.trim();
      const titleChanged = trimmedTitle.length > 0 && trimmedTitle !== base.title;
      if (operations.length === 0 && !titleChanged) return;

      setSaveState("saving");
      setError(null);
      try {
        const res = await silanApi.editNote(base.spaceId, base.id, {
          baseRevision: base.revision,
          ...(titleChanged ? { title: trimmedTitle } : {}),
          operations,
          anchorBlockId: getFirstBlockId(base),
        });
        setNote(res.note);
        setConflict(null);
        setConflicts([]);
        conflictBaseRef.current = null;
        setError(null);
        setSaveState("saved");
        onNoteSaved(res.note);
      } catch (err) {
        if (err instanceof SilanApiError && err.isConflict) {
          setSaveState("error");
          conflictBaseRef.current = base;
          const serverConflicts = parseRevisionConflicts(err.body);
          setConflicts(serverConflicts);

          let freshNote: NoteDocument | null = null;
          try {
            const freshRes = await silanApi.getNote(base.spaceId, base.id);
            freshNote = freshRes.note;
          } catch (loadErr) {
            setError(loadErr instanceof Error ? loadErr.message : err.message);
          }

          const primaryConflict =
            serverConflicts.find(
              (c) => c.kind === "modified" || c.kind === "human_protected" || c.kind === "deleted",
            ) ?? serverConflicts[0];

          const changedLocalBlock =
            (primaryConflict
              ? nextBlocks.find((b) => b.id === primaryConflict.blockId)
              : undefined) ??
            nextBlocks.find((b) => {
              const orig = base.blocks.find((ob) => ob.id === b.id);
              return !orig || orig.content !== b.content;
            });

          const conflictBlockId =
            primaryConflict?.blockId ?? changedLocalBlock?.id ?? base.blocks[0]?.id ?? base.id;
          const serverBlock = freshNote?.blocks.find((sb) => sb.id === conflictBlockId);

          setError(err.message);
          setConflict({
            blockId: conflictBlockId,
            reason:
              primaryConflict?.reason ||
              "你修改的同时，文档已出现较新的版本，请确认如何合并。",
            humanContent:
              primaryConflict?.attemptedContent ?? changedLocalBlock?.content ?? "",
            agentContent:
              primaryConflict?.currentContent ?? serverBlock?.content ?? "",
          });
        } else {
          const msg = err instanceof Error ? err.message : "保存失败，请重试";
          setSaveState("error");
          setError(msg);
          onToast(`保存失败：${msg}`);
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

  const saveNow = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await flushSave(titleRef.current, blocksRef.current);
  }, [flushSave]);

  const updateTitle = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      titleRef.current = nextTitle;
      scheduleSave(nextTitle, blocksRef.current);
    },
    [scheduleSave],
  );

  const updateBlock = useCallback(
    (blockId: string, content: string) => {
      const next = blocksRef.current.map((b) => (b.id === blockId ? { ...b, content } : b));
      setBlocks(next);
      blocksRef.current = next;
      scheduleSave(titleRef.current, next);
    },
    [scheduleSave],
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
        ...blocksRef.current,
        {
          id: createClientBlockId(),
          kind,
          headingLevel: kind === "heading" ? 2 : null,
          content: defaultContent,
          author: "user",
        },
      ];
      setBlocks(next);
      blocksRef.current = next;
      scheduleSave(titleRef.current, next);
    },
    [scheduleSave],
  );

  const deleteBlock = useCallback(
    (blockId: string) => {
      const next = blocksRef.current.filter((b) => b.id !== blockId);
      setBlocks(next);
      blocksRef.current = next;
      scheduleSave(titleRef.current, next);
    },
    [scheduleSave],
  );

  const appendTextBlock = useCallback(
    (content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const next: PaperBlockItem[] = [
        ...blocksRef.current,
        {
          id: createClientBlockId(),
          kind: "paragraph",
          headingLevel: null,
          content: trimmed,
          author: "user",
        },
      ];
      setBlocks(next);
      blocksRef.current = next;
      scheduleSave(titleRef.current, next);
      onToast("已将解析内容插入当前文档");
    },
    [onToast, scheduleSave],
  );

  const resolveConflict = useCallback(
    async (mode: "keep_mine" | "accept_agent" | "merge_both") => {
      const current = noteRef.current;
      if (!current) return;
      const mergeBase = conflictBaseRef.current ?? current;
      setSaveState("saving");
      setError(null);
      try {
        const freshRes = await silanApi.getNote(current.spaceId, current.id);
        const fresh = freshRes.note;

        if (mode === "accept_agent") {
          hydrate(fresh);
          setSaveState("saved");
          onNoteSaved(fresh);
          onToast("已采用最新保存的版本");
          return;
        }

        // True block-level 3-way merge: strictly preserves concurrent AI-added & untouched server blocks!
        const merged = mergeNoteBlocksThreeWay({
          baseBlocks: mergeBase.blocks,
          localBlocks: blocksRef.current,
          serverBlocks: fresh.blocks,
          mode,
        });

        const ops = buildLosslessNoteEditOps(fresh.blocks, merged.blocks);
        const trimmedLocalTitle = titleRef.current.trim();
        const titleChangedLocally =
          trimmedLocalTitle.length > 0 &&
          trimmedLocalTitle !== mergeBase.title &&
          trimmedLocalTitle !== fresh.title;

        if (ops.length > 0 || titleChangedLocally) {
          const res = await silanApi.editNote(fresh.spaceId, fresh.id, {
            baseRevision: fresh.revision,
            ...(titleChangedLocally ? { title: trimmedLocalTitle } : {}),
            operations: ops,
            anchorBlockId: getFirstBlockId(fresh),
          });
          setNote(res.note);
          setTitle(res.note.title);
          setBlocks(daemonBlocksToPaper(res.note.blocks));
          onNoteSaved(res.note);
        } else {
          setNote(fresh);
          setTitle(fresh.title);
          setBlocks(daemonBlocksToPaper(fresh.blocks));
          onNoteSaved(fresh);
        }

        setConflict(null);
        setConflicts([]);
        conflictBaseRef.current = null;
        setError(null);
        setSaveState("saved");
        onToast(mode === "merge_both" ? "已合并双方版本并保存" : "已保留你的改稿并保留并发新增内容");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "请重试";
        setSaveState("error");
        setError(msg);
        onToast(`冲突处理失败：${msg}`);
      }
    },
    [hydrate, onNoteSaved, onToast],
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
      const msg = err instanceof Error ? err.message : "未知错误";
      setError(msg);
      onToast(`删除失败：${msg}`);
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
    error,
    conflict,
    conflicts,
    coverId: activeCoverId,
    openNote,
    closeNote,
    refreshActive,
    saveNow,
    updateTitle,
    updateBlock,
    addBlock,
    appendTextBlock,
    deleteBlock,
    resolveConflict,
    deleteActiveNote,
    setCover,
  };
}
