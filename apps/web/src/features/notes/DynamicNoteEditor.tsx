import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { ArrowLeft, Check, DotsSixVertical, DownloadSimple, Trash } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import type { DaemonMarginNote, DaemonNote, DaemonNoteConflictDiff } from "@/api/silanTypes";
import { copyText } from "@/lib/copyText";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  normalizeDaemonBlock, noteBlocksToTiptapDoc, SilanBlockMetaExtension,
  SilanTableBlockNode, tiptapDocToNoteBlocks, type CanonicalNoteBlock,
} from "@/features/notes/noteBlockAdapter";
import { buildEditNoteBatches, submitNoteEditBatches } from "@/features/notes/noteBlockDiff";
import {
  acceptMarginNoteAsNewBlock, appendConflictAsNewBlocks, fallbackCanonicalBlocks,
  replayLocalNoteEdits, serializeCanonicalNoteMarkdown,
} from "@/features/notes/noteEditorActions";
import { NoteSaveCoordinator } from "@/features/notes/noteSaveCoordinator";
import { createSlashCommandExtension, NoteSlashMenuPopover, type SlashMenuState } from "@/features/notes/NoteSlashMenu";
import { NoteConflictBanner, NoteMarginNotesPopover, type NoteConflictState } from "@/features/notes/NoteMarginAndConflict";
import type { ActionOutcome, SpaceNote } from "@/types/domain";
import { cn } from "@/lib/cn";

export function DynamicNoteEditor({
  spaceId, spaceName, note, compact = false, onNoteSaved, onDeleteNote, onBack, onNotify,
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

  const coordRef = useRef<NoteSaveCoordinator>(new NoteSaveCoordinator(spaceId, note.id));
  const serverBlocksRef = useRef<CanonicalNoteBlock[]>(initialCanonical);
  const serverTitleRef = useRef<string>(note.title);
  const serverRevRef = useRef<number>(note.revision);
  const titleRef = useRef<string>(note.title); titleRef.current = title;
  const conflictRef = useRef<NoteConflictState | null>(null); conflictRef.current = conflict;
  const onNoteSavedRef = useRef(onNoteSaved); onNoteSavedRef.current = onNoteSaved;
  const onNotifyRef = useRef(onNotify); onNotifyRef.current = onNotify;
  const spaceIdRef = useRef(spaceId); const noteRef = useRef(note); noteRef.current = note;
  const isComposingRef = useRef(false);
  const inFlightFlushRef = useRef<Promise<void> | null>(null);
  const latestDocJsonRef = useRef<JSONContent | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const scheduleFlushRef = useRef<(delayMs: number) => void>(() => {});
  const slashExtension = useMemo(() => createSlashCommandExtension(isComposingRef, setSlashState), []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
      Placeholder.configure({ placeholder: "输入正文，或键入 / 插入标题、引用、待办清单…" }),
      TaskList, TaskItem.configure({ nested: true }), SilanBlockMetaExtension, SilanTableBlockNode, slashExtension,
    ],
    content: noteBlocksToTiptapDoc(initialCanonical),
    onUpdate: ({ editor: ed }) => {
      latestDocJsonRef.current = ed.getJSON();
      coordRef.current.markDirty();
      if (!coordRef.current.composing && !isComposingRef.current) scheduleFlushRef.current(800);
    },
  });
  editorRef.current = editor;

  const hydrateCleanDoc = useCallback((canonical: CanonicalNoteBlock[], nextTitle: string, nextRev: number) => {
    serverBlocksRef.current = canonical; serverTitleRef.current = nextTitle; serverRevRef.current = nextRev;
    setTitle(nextTitle); setRevision(nextRev);
    const nextJson = noteBlocksToTiptapDoc(canonical);
    latestDocJsonRef.current = nextJson;
    editorRef.current?.commands.setContent(nextJson, { emitUpdate: false });
  }, []);

  const applyServerDoc = useCallback((doc: DaemonNote) => {
    coordRef.current.dirty = false; conflictRef.current = null; setConflict(null);
    hydrateCleanDoc(doc.blocks.map(normalizeDaemonBlock), doc.title, doc.revision);
    onNoteSavedRef.current?.(doc);
  }, [hydrateCleanDoc]);

  const flushOutgoingSnapshot = useCallback((outSpaceId: string, outNoteId: string, prevBlocks: CanonicalNoteBlock[], prevTitle: string, baseRev: number) => {
    const coord = coordRef.current;
    coord.cancelTimer();
    if (!coord.dirty || coord.composing || isComposingRef.current) return;
    const ed = editorRef.current;
    const rawDoc = ed && !ed.isDestroyed ? ed.getJSON() : latestDocJsonRef.current;
    if (!rawDoc) return;
    const localBlocks = tiptapDocToNoteBlocks(rawDoc);
    const nextTitle = titleRef.current.trim() || prevTitle;
    if (redactAllSecrets(`${nextTitle}\n${localBlocks.map((b) => b.content).join("\n")}`).redactedCount > 0) return;
    const batches = buildEditNoteBatches(prevBlocks, localBlocks, { baseRevision: baseRev, title: nextTitle, prevTitle });
    if (batches.length === 0) return;
    void submitNoteEditBatches((spId, nId, payload) => silanClient.editNote(spId, nId, payload), outSpaceId, outNoteId, batches)
      .then((updated) => { if (updated) onNoteSavedRef.current?.(updated); }).catch(() => {});
  }, []);

  const flushEdits = useCallback(async () => {
    const coord = coordRef.current;
    coord.cancelTimer();
    if (inFlightFlushRef.current) await inFlightFlushRef.current;
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed || coord.composing || isComposingRef.current || ed.view.composing) return;
    const localBlocks = tiptapDocToNoteBlocks(ed.getJSON());
    const nextTitle = titleRef.current.trim() || serverTitleRef.current;
    if (redactAllSecrets(`${nextTitle}\n${localBlocks.map((b) => b.content).join("\n")}`).redactedCount > 0) {
      onNotifyRef.current("检测到疑似明文凭据，已阻止写入动态笔记");
      return;
    }
    const baseRev = serverRevRef.current;
    const batches = buildEditNoteBatches(serverBlocksRef.current, localBlocks, {
      baseRevision: baseRev, title: nextTitle, prevTitle: serverTitleRef.current,
    });
    if (batches.length === 0) { coord.dirty = false; return; }
    const token = coord.beginSave(baseRev);
    setSaveState("saving");
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        const updated = await submitNoteEditBatches((spId, nId, payload) => silanClient.editNote(spId, nId, payload), token.spaceId, token.noteId, batches);
        const { accepted } = coord.finishSave(token, Boolean(updated));
        if (updated) onNoteSavedRef.current?.(updated);
        if (!accepted || !updated) return;
        serverBlocksRef.current = updated.blocks.map(normalizeDaemonBlock);
        serverTitleRef.current = updated.title; serverRevRef.current = updated.revision;
        setRevision(updated.revision); conflictRef.current = null; setConflict(null); setSaveState("saved");
      } catch (err) {
        const { accepted } = coord.finishSave(token, false);
        if (!accepted) return;
        setSaveState("idle");
        if (err instanceof SilanApiError && err.status === 409) {
          const rawConflicts = Array.isArray(err.details?.conflicts) ? (err.details.conflicts as DaemonNoteConflictDiff[]) : [];
          const actualRevision = typeof err.details?.actualRevision === "number" ? err.details.actualRevision : undefined;
          const nextConflict = { message: err.message, actualRevision, conflicts: rawConflicts };
          conflictRef.current = nextConflict; setConflict(nextConflict);
          onNotifyRef.current("检测到并发修订冲突，本地改动已保留");
        } else {
          onNotifyRef.current(err instanceof Error ? err.message : "动态笔记保存失败");
        }
      } finally {
        if (inFlightFlushRef.current === run) inFlightFlushRef.current = null;
      }
    })();
    inFlightFlushRef.current = run;
    await run;
  }, []);

  const scheduleFlush = useCallback((delayMs: number) => {
    coordRef.current.schedule(delayMs, serverRevRef.current, () => { void flushEdits(); });
  }, [flushEdits]);
  scheduleFlushRef.current = scheduleFlush;

  useEffect(() => {
    const coord = coordRef.current;
    if (coord.activeNoteId !== note.id || coord.activeSpaceId !== spaceId) {
      flushOutgoingSnapshot(coord.activeSpaceId, coord.activeNoteId, serverBlocksRef.current, serverTitleRef.current, serverRevRef.current);
      coord.switchContext(spaceId, note.id);
      spaceIdRef.current = spaceId; isComposingRef.current = false;
      setSaveState("idle"); conflictRef.current = null; setConflict(null);
      hydrateCleanDoc(fallbackCanonicalBlocks(note), note.title, note.revision);
    }
    let alive = true;
    void silanClient.listMarginNotes(spaceId, note.id).then((res) => {
      if (alive) setMarginNotes(res.marginNotes.filter((m) => m.status === "open"));
    }).catch(() => {});
    return () => { alive = false; };
  }, [note.id, spaceId, editor, flushOutgoingSnapshot, hydrateCleanDoc]);

  useEffect(() => {
    if (!coordRef.current.canApplyExternalUpdate(spaceId, note.id, note.revision, serverRevRef.current)) return;
    hydrateCleanDoc(fallbackCanonicalBlocks(note), note.title, note.revision);
  }, [spaceId, note, editor, hydrateCleanDoc]);

  useEffect(() => () => {
    const coord = coordRef.current;
    flushOutgoingSnapshot(coord.activeSpaceId, coord.activeNoteId, serverBlocksRef.current, serverTitleRef.current, serverRevRef.current);
    coord.dispose();
  }, [flushOutgoingSnapshot]);

  // CJK IME Composition Guard + Cmd/Ctrl+S immediate save (stable deps so parent re-renders NEVER cancel timer)
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onCompStart = () => { isComposingRef.current = true; coordRef.current.setComposing(true); setSlashState(null); };
    const onCompEnd = () => { isComposingRef.current = false; coordRef.current.setComposing(false); if (coordRef.current.dirty) scheduleFlush(300); };
    const onKeyDown = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushEdits(); } };
    dom.addEventListener("compositionstart", onCompStart);
    dom.addEventListener("compositionend", onCompEnd);
    dom.addEventListener("keydown", onKeyDown);
    return () => {
      dom.removeEventListener("compositionstart", onCompStart);
      dom.removeEventListener("compositionend", onCompEnd);
      dom.removeEventListener("keydown", onKeyDown);
    };
  }, [editor, scheduleFlush, flushEdits]);

  const runAction = async (fn: () => Promise<void>, errFallback: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (err) { onNotifyRef.current(err instanceof Error ? err.message : errFallback); } finally { setBusy(false); }
  };

  const exportMarkdown = () => {
    const curBlocks = editor ? tiptapDocToNoteBlocks(editor.getJSON()) : serverBlocksRef.current;
    const md = serializeCanonicalNoteMarkdown(title, curBlocks);
    void copyText(md).then((ok) =>
      onNotifyRef.current(ok ? `已复制《${title}》Markdown（v${revision}）` : "剪贴板写入不可用，请手动复制"),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2 text-ui">
          {onBack && (
            <>
              <button type="button" onClick={() => void (async () => { if (coordRef.current.dirty || coordRef.current.hasPendingTimer()) await flushEdits(); onBack(); })()} className="-ml-2 inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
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
              if (coordRef.current.dirty || coordRef.current.hasPendingTimer()) await flushEdits();
              if (coordRef.current.dirty || conflictRef.current) { onNotifyRef.current("请先处理当前未保存改动或修订冲突后再采纳边注"); return; }
              const updated = await acceptMarginNoteAsNewBlock(spaceIdRef.current, noteRef.current.id, mn);
              setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id));
              applyServerDoc(updated); onNotifyRef.current("已采纳边注并插入为新段落");
            }, "采纳边注失败")}
            onDismiss={(mn) => runAction(async () => {
              await silanClient.dismissMarginNote(mn.id);
              setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id));
              onNotifyRef.current("已收起该边注");
            }, "操作边注失败")}
          />
          <button type="button" onClick={exportMarkdown} aria-label="复制 Markdown" className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <DownloadSimple size={13.5} />
            {!compact && <span>复制 Markdown</span>}
          </button>
          {onDeleteNote && (confirmDelete ? (
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-control px-2 py-1 text-micro text-ink-3 hover:bg-hover hover:text-ink">取消</button>
              <button type="button" disabled={busy} onClick={() => void runAction(async () => { const r = await onDeleteNote(); setConfirmDelete(false); onNotifyRef.current(r.message); if (r.ok) onBack?.(); }, "删除动态笔记失败")} className="rounded-control bg-red-solid px-2 py-1 text-micro font-medium text-on-danger disabled:opacity-40">确认删除</button>
            </div>
          ) : (
            <button type="button" aria-label="删除动态笔记" onClick={() => setConfirmDelete(true)} className="inline-flex h-7 items-center rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-red"><Trash size={13.5} /></button>
          ))}
        </div>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-y-auto", compact ? "px-5 py-6" : "px-6 py-10 md:px-12")}>
        <div className={cn("anim-fade-up mx-auto w-full", compact ? "max-w-[600px]" : "max-w-[660px]")}>
          <input
            type="text"
            value={title}
            aria-label="动态笔记标题"
            onCompositionStart={() => { isComposingRef.current = true; coordRef.current.setComposing(true); }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false; coordRef.current.setComposing(false);
              setTitle(e.currentTarget.value); titleRef.current = e.currentTarget.value;
              coordRef.current.markDirty(); scheduleFlush(300);
            }}
            onChange={(e) => {
              setTitle(e.target.value); titleRef.current = e.target.value; coordRef.current.markDirty();
              if (!coordRef.current.composing && !isComposingRef.current) scheduleFlush(800);
            }}
            onBlur={() => { if (coordRef.current.dirty && !coordRef.current.composing) void flushEdits(); }}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushEdits(); } }}
            className="w-full bg-transparent font-display text-display font-title tracking-display leading-display text-ink outline-none"
          />
          <div className="mt-2 flex items-center gap-2 text-meta text-ink-3 tabular-nums">
            <span>{note.wordCount}</span><span className="text-line-strong">·</span><span>更新于 {note.updatedAt}</span><span className="text-line-strong">·</span><span>键入 / 插入区块 · ⌘S 保存</span>
          </div>

          {conflict && (
            <NoteConflictBanner
              conflict={conflict}
              busy={busy}
              onReplayMine={() => runAction(async () => {
                if (!editor) return;
                const updated = await replayLocalNoteEdits(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()), titleRef.current);
                applyServerDoc(updated); onNotifyRef.current("已基于最新修订重放并保存你的改动");
              }, "重放改动失败")}
              onAdoptLatest={() => runAction(async () => {
                const { note: latestDoc } = await silanClient.getNote(spaceId, note.id);
                applyServerDoc(latestDoc); onNotifyRef.current(`已加载最新修订 v${latestDoc.revision}`);
              }, "读取最新修订失败")}
              onAppendAsNewBlocks={() => runAction(async () => {
                if (!editor) return;
                const { note: updated, appendedCount } = await appendConflictAsNewBlocks(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()));
                applyServerDoc(updated); onNotifyRef.current(`已将 ${appendedCount} 处冲突内容另存为新段落块`);
              }, "另存新段落失败")}
            />
          )}

          <div className="silan-tiptap relative mt-7">
            {editor && <DragHandle editor={editor} className="silan-drag-handle"><DotsSixVertical size={14} /></DragHandle>}
            <EditorContent editor={editor} />
          </div>
          <NoteSlashMenuPopover state={slashState} onSelect={(item) => { slashState?.command(item); setSlashState(null); }} />
        </div>
      </div>
    </div>
  );
}
