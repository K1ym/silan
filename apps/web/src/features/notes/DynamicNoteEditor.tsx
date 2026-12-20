import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { ArrowLeft, Check, DotsSixVertical, DownloadSimple, Trash } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import type { DaemonMarginNote, DaemonNote, DaemonNoteConflictDiff } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  normalizeDaemonBlock,
  noteBlocksToTiptapDoc,
  SilanBlockMetaExtension,
  SilanTableBlockNode,
  tiptapDocToNoteBlocks,
  type CanonicalNoteBlock,
} from "@/features/notes/noteBlockAdapter";
import { buildEditNoteBatches, submitNoteEditBatches } from "@/features/notes/noteBlockDiff";
import {
  acceptMarginNoteAsNewBlock,
  appendConflictAsNewBlocks,
  fallbackCanonicalBlocks,
  replayLocalNoteEdits,
  serializeCanonicalNoteMarkdown,
} from "@/features/notes/noteEditorActions";
import { createSlashCommandExtension, NoteSlashMenuPopover, type SlashMenuState } from "@/features/notes/NoteSlashMenu";
import { NoteConflictBanner, NoteMarginNotesPopover, type NoteConflictState } from "@/features/notes/NoteMarginAndConflict";
import type { ActionOutcome, SpaceNote } from "@/types/domain";
import { cn } from "@/lib/cn";

export function DynamicNoteEditor({
  spaceId,
  spaceName,
  note,
  compact = false,
  onNoteSaved,
  onDeleteNote,
  onBack,
  onNotify,
}: {
  spaceId: string;
  spaceName: string;
  note: SpaceNote;
  compact?: boolean;
  onNoteSaved?: (updated: DaemonNote) => void;
  onDeleteNote?: () => Promise<ActionOutcome>;
  onBack?: () => void;
  onNotify: (msg: string) => void;
}) {
  const initialCanonical = useMemo(() => fallbackCanonicalBlocks(note), [note.id]);
  const [title, setTitle] = useState(note.title);
  const [revision, setRevision] = useState(note.revision);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [conflict, setConflict] = useState<NoteConflictState | null>(null);
  const [marginNotes, setMarginNotes] = useState<DaemonMarginNote[]>([]);
  const [slashState, setSlashState] = useState<SlashMenuState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const serverBlocksRef = useRef<CanonicalNoteBlock[]>(initialCanonical);
  const serverTitleRef = useRef<string>(note.title);
  const serverRevRef = useRef<number>(note.revision);
  const titleRef = useRef<string>(note.title);
  titleRef.current = title;
  const isComposingRef = useRef(false);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteIdRef = useRef(note.id);

  const slashExtension = useMemo(() => createSlashCommandExtension(isComposingRef, setSlashState), []);

  const clearTimer = () => {
    if (flushTimerRef.current) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
      Placeholder.configure({ placeholder: "输入正文，或键入 / 插入标题、引用、待办清单…" }),
      TaskList,
      TaskItem.configure({ nested: true }),
      SilanBlockMetaExtension,
      SilanTableBlockNode,
      slashExtension,
    ],
    content: noteBlocksToTiptapDoc(initialCanonical),
    onUpdate: () => {
      dirtyRef.current = true;
      if (!isComposingRef.current) scheduleFlush(800);
    },
  });

  const applyServerDoc = useCallback(
    (doc: DaemonNote) => {
      const canonical = doc.blocks.map(normalizeDaemonBlock);
      serverBlocksRef.current = canonical;
      serverTitleRef.current = doc.title;
      serverRevRef.current = doc.revision;
      setTitle(doc.title);
      setRevision(doc.revision);
      dirtyRef.current = false;
      setConflict(null);
      editor?.commands.setContent(noteBlocksToTiptapDoc(canonical), { emitUpdate: false });
      onNoteSaved?.(doc);
    },
    [editor, onNoteSaved],
  );

  const flushEdits = useCallback(async () => {
    clearTimer();
    if (!editor || savingRef.current || isComposingRef.current || editor.view.composing) return;
    const localBlocks = tiptapDocToNoteBlocks(editor.getJSON());
    const nextTitle = titleRef.current.trim() || serverTitleRef.current;
    if (redactAllSecrets(`${nextTitle}\n${localBlocks.map((b) => b.content).join("\n")}`).redactedCount > 0) {
      onNotify("检测到疑似明文凭据，已阻止写入动态笔记");
      return;
    }
    const batches = buildEditNoteBatches(serverBlocksRef.current, localBlocks, {
      baseRevision: serverRevRef.current,
      title: nextTitle,
      prevTitle: serverTitleRef.current,
    });
    if (batches.length === 0) { dirtyRef.current = false; return; }
    savingRef.current = true;
    setSaveState("saving");
    try {
      const updated = await submitNoteEditBatches(
        (spId, nId, payload) => silanClient.editNote(spId, nId, payload),
        spaceId,
        note.id,
        batches,
      );
      if (updated) {
        serverBlocksRef.current = updated.blocks.map(normalizeDaemonBlock);
        serverTitleRef.current = updated.title;
        serverRevRef.current = updated.revision;
        setRevision(updated.revision);
        dirtyRef.current = false;
        setConflict(null);
        setSaveState("saved");
        onNoteSaved?.(updated);
      }
    } catch (err) {
      setSaveState("idle");
      if (err instanceof SilanApiError && err.status === 409) {
        const rawConflicts = Array.isArray(err.details?.conflicts) ? (err.details.conflicts as DaemonNoteConflictDiff[]) : [];
        const actualRevision = typeof err.details?.actualRevision === "number" ? err.details.actualRevision : undefined;
        setConflict({ message: err.message, actualRevision, conflicts: rawConflicts });
        onNotify("检测到并发修订冲突，本地改动已保留");
      } else {
        onNotify(err instanceof Error ? err.message : "动态笔记保存失败");
      }
    } finally {
      savingRef.current = false;
    }
  }, [editor, spaceId, note.id, onNotify, onNoteSaved]);

  const scheduleFlush = useCallback((delayMs: number) => {
    clearTimer();
    flushTimerRef.current = setTimeout(() => { void flushEdits(); }, delayMs);
  }, [flushEdits]);

  useEffect(() => {
    if (noteIdRef.current !== note.id) {
      noteIdRef.current = note.id;
      const fresh = fallbackCanonicalBlocks(note);
      serverBlocksRef.current = fresh;
      serverTitleRef.current = note.title;
      serverRevRef.current = note.revision;
      setTitle(note.title);
      setRevision(note.revision);
      setConflict(null);
      dirtyRef.current = false;
      editor?.commands.setContent(noteBlocksToTiptapDoc(fresh), { emitUpdate: false });
    }
    let alive = true;
    void silanClient.listMarginNotes(spaceId, note.id).then((res) => {
      if (alive) setMarginNotes(res.marginNotes.filter((m) => m.status === "open"));
    }).catch(() => {});
    return () => { alive = false; };
  }, [note.id, spaceId, editor]);

  // CJK IME Composition Guard + Cmd/Ctrl+S immediate save
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onCompStart = () => { isComposingRef.current = true; setSlashState(null); clearTimer(); };
    const onCompEnd = () => { isComposingRef.current = false; if (dirtyRef.current) scheduleFlush(300); };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushEdits(); }
    };
    dom.addEventListener("compositionstart", onCompStart);
    dom.addEventListener("compositionend", onCompEnd);
    dom.addEventListener("keydown", onKeyDown);
    return () => {
      dom.removeEventListener("compositionstart", onCompStart);
      dom.removeEventListener("compositionend", onCompEnd);
      dom.removeEventListener("keydown", onKeyDown);
      clearTimer();
    };
  }, [editor, scheduleFlush, flushEdits]);

  const runAction = async (fn: () => Promise<void>, errFallback: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (err) { onNotify(err instanceof Error ? err.message : errFallback); } finally { setBusy(false); }
  };

  const exportMarkdown = () => {
    const curBlocks = editor ? tiptapDocToNoteBlocks(editor.getJSON()) : serverBlocksRef.current;
    const md = serializeCanonicalNoteMarkdown(title, curBlocks);
    void navigator.clipboard?.writeText(md).then(
      () => onNotify(`已复制《${title}》Markdown（v${revision}）`),
      () => onNotify("剪贴板写入被拒绝，请手动复制"),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2 text-ui">
          {onBack && (
            <>
              <button type="button" onClick={onBack} className="-ml-2 inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                <ArrowLeft size={14} />
                <span className="truncate">{spaceName}</span>
              </button>
              <span className="text-line-strong">/</span>
            </>
          )}
          <span className="truncate font-medium text-ink">{title}</span>
          <span className="shrink-0 font-mono text-meta text-ink-4 tabular-nums">v{revision}</span>
          {saveState === "saving" && <span className="shrink-0 text-micro text-ink-4">保存中…</span>}
          {saveState === "saved" && <span className="inline-flex shrink-0 items-center gap-0.5 text-micro text-green"><Check size={11} weight="bold" />已保存</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <NoteMarginNotesPopover
            marginNotes={marginNotes}
            busy={busy}
            onAccept={(mn) => runAction(async () => {
              const updated = await acceptMarginNoteAsNewBlock(spaceId, note.id, mn);
              setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id));
              applyServerDoc(updated);
              onNotify("已采纳边注并插入为新段落");
            }, "采纳边注失败")}
            onDismiss={(mn) => runAction(async () => {
              await silanClient.dismissMarginNote(mn.id);
              setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id));
              onNotify("已收起该边注");
            }, "操作边注失败")}
          />
          <button type="button" onClick={exportMarkdown} aria-label="复制 Markdown" className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <DownloadSimple size={13.5} />
            {!compact && <span>复制 Markdown</span>}
          </button>
          {onDeleteNote && (confirmDelete ? (
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-control px-2 py-1 text-micro text-ink-3 hover:bg-hover hover:text-ink">取消</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(async () => {
                  const r = await onDeleteNote();
                  setConfirmDelete(false);
                  onNotify(r.message);
                  if (r.ok) onBack?.();
                }, "删除动态笔记失败")}
                className="rounded-control bg-red-solid px-2 py-1 text-micro font-medium text-on-danger disabled:opacity-40"
              >
                确认删除
              </button>
            </div>
          ) : (
            <button type="button" aria-label="删除动态笔记" onClick={() => setConfirmDelete(true)} className="inline-flex h-7 items-center rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-red">
              <Trash size={13.5} />
            </button>
          ))}
        </div>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-y-auto", compact ? "px-5 py-6" : "px-6 py-10 md:px-12")}>
        <div className={cn("anim-fade-up mx-auto w-full", compact ? "max-w-[600px]" : "max-w-[660px]")}>
          <input
            type="text"
            value={title}
            aria-label="动态笔记标题"
            onChange={(e) => { setTitle(e.target.value); dirtyRef.current = true; if (!isComposingRef.current) scheduleFlush(800); }}
            onBlur={() => { if (dirtyRef.current) void flushEdits(); }}
            className="w-full bg-transparent font-display text-display font-title tracking-display leading-display text-ink outline-none"
          />
          <div className="mt-2 flex items-center gap-2 text-meta text-ink-3 tabular-nums">
            <span>{note.wordCount}</span>
            <span className="text-line-strong">·</span>
            <span>更新于 {note.updatedAt}</span>
            <span className="text-line-strong">·</span>
            <span>键入 / 插入区块 · ⌘S 保存</span>
          </div>

          {conflict && (
            <NoteConflictBanner
              conflict={conflict}
              busy={busy}
              onReplayMine={() => runAction(async () => {
                if (!editor) return;
                const updated = await replayLocalNoteEdits(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()), titleRef.current);
                applyServerDoc(updated);
                onNotify("已基于最新修订重放并保存你的改动");
              }, "重放改动失败")}
              onAdoptLatest={() => runAction(async () => {
                const { note: latestDoc } = await silanClient.getNote(spaceId, note.id);
                applyServerDoc(latestDoc);
                onNotify(`已加载最新修订 v${latestDoc.revision}`);
              }, "读取最新修订失败")}
              onAppendAsNewBlocks={() => runAction(async () => {
                if (!editor) return;
                const { note: updated, appendedCount } = await appendConflictAsNewBlocks(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()));
                applyServerDoc(updated);
                onNotify(`已将 ${appendedCount} 处冲突内容另存为新段落块`);
              }, "另存新段落失败")}
            />
          )}

          <div className="silan-tiptap relative mt-7">
            {editor && (
              <DragHandle editor={editor} className="silan-drag-handle">
                <DotsSixVertical size={14} />
              </DragHandle>
            )}
            <EditorContent editor={editor} />
          </div>
          <NoteSlashMenuPopover state={slashState} onSelect={(item) => { slashState?.command(item); setSlashState(null); }} />
        </div>
      </div>
    </div>
  );
}
