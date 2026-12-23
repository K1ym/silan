import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import { ArrowLeft, Check, DownloadSimple, Trash } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import { editSharedSpaceNote, extractSharedConflictCard } from "@/api/sharedSpacesApi";
import type { DaemonMarginNote, DaemonNote, DaemonNoteConflictDiff } from "@/api/silanTypes";
import { copyText } from "@/lib/copyText";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { normalizeDaemonBlock, noteBlocksToTiptapDoc, tiptapDocToNoteBlocks, type CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { acceptMarginNoteAsNewBlock, appendConflictAsNewBlocks, fallbackCanonicalBlocks, NoteConflictReplayBlockedError, prepareSafeNoteSaveBatches, replayLocalNoteEdits, serializeCanonicalNoteMarkdown } from "@/features/notes/noteEditorActions";
import { createNoteEditorExtensions, extractPlainTextFromBlocks, extractPlainTextFromDoc, formatNoteWordCount, shouldTitleEnterFocusEditor, syncTitleTextareaHeight } from "@/features/notes/noteCraftExtensions";
import { NoteSaveCoordinator } from "@/features/notes/noteSaveCoordinator";
import { createSlashCommandExtension, NoteSlashMenuPopover, type SlashMenuState } from "@/features/notes/NoteSlashMenu";
import { NoteConflictBanner, NoteMarginNotesPopover, submitDynamicNoteBatches, type NoteConflictState } from "@/features/notes/NoteMarginAndConflict";
import { NoteBubbleMenu } from "@/features/notes/NoteBubbleMenu";
import { NoteBlockMenu } from "@/features/notes/NoteBlockMenu";
import { NoteEdgeMargins, scrollToAnchoredBlock, useAnchoredMarginHighlights } from "@/features/notes/NoteEdgeMargins";
import type { ActionOutcome, SpaceNote } from "@/types/domain";
import { cn } from "@/lib/cn";

type NoteSnapshot = { blocks: CanonicalNoteBlock[]; title: string };
const hasSecretInSnap = (s: NoteSnapshot) => redactAllSecrets(`${s.title}\n${s.blocks.map((b) => b.content).join("\n")}`).redactedCount > 0;
const hasReliableRawBlocks = (n: SpaceNote) => Array.isArray(n.rawBlocks) && (n.rawBlocks.length > 0 || n.blocks.length === 0);

export function DynamicNoteEditor({
  spaceId, spaceName, spaceKind, note, compact = false, onNoteSaved, onDeleteNote, onBack, onNotify,
}: {
  spaceId: string; spaceName: string; spaceKind?: "personal" | "shared"; note: SpaceNote; compact?: boolean;
  onNoteSaved?: (updated: DaemonNote) => void;
  onDeleteNote?: () => Promise<ActionOutcome>;
  onBack?: () => void;
  onNotify: (msg: string) => void;
}) {
  const initialCanonical = useMemo(() => fallbackCanonicalBlocks(note), [note.id]);
  const [title, setTitle] = useState(note.title); const [revision, setRevision] = useState(note.revision);
  const [liveWordCount, setLiveWordCount] = useState(() => formatNoteWordCount(extractPlainTextFromBlocks(initialCanonical)));
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [conflict, setConflict] = useState<NoteConflictState | null>(null);
  const [marginNotes, setMarginNotes] = useState<DaemonMarginNote[]>([]);
  const [hoveredMarginBlockId, setHoveredMarginBlockId] = useState<string | null>(null);
  const [slashState, setSlashState] = useState<SlashMenuState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false); const [confirmLeaveDirty, setConfirmLeaveDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const coordRef = useRef<NoteSaveCoordinator<NoteSnapshot>>(new NoteSaveCoordinator(spaceId, note.id, note.revision));
  const serverBlocksRef = useRef<CanonicalNoteBlock[]>(initialCanonical);
  const serverTitleRef = useRef(note.title); const serverRevRef = useRef(note.revision);
  const serverTagsRef = useRef<string[]>(note.tags ?? []); const serverBaseReliableRef = useRef<boolean>(hasReliableRawBlocks(note));
  const deferredExternalNoteRef = useRef<SpaceNote | null>(null);
  const titleRef = useRef(note.title); titleRef.current = title;
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const editorHostRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<NoteConflictState | null>(null); conflictRef.current = conflict;
  const onNoteSavedRef = useRef(onNoteSaved); onNoteSavedRef.current = onNoteSaved;
  const onNotifyRef = useRef(onNotify); onNotifyRef.current = onNotify;
  const spaceIdRef = useRef(spaceId); const noteRef = useRef(note); noteRef.current = note;
  const isComposingRef = useRef(false); const inFlightFlushRef = useRef<Promise<boolean> | null>(null);
  const latestDocJsonRef = useRef<JSONContent | null>(null); const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const scheduleFlushRef = useRef<(delayMs: number) => void>(() => {});
  const extensions = useMemo(() => createNoteEditorExtensions(createSlashCommandExtension(isComposingRef, setSlashState)), []);

  const editor = useEditor({
    extensions,
    content: noteBlocksToTiptapDoc(initialCanonical),
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON(); latestDocJsonRef.current = json; setLiveWordCount(formatNoteWordCount(extractPlainTextFromDoc(json)));
      coordRef.current.markDirty(); setConfirmLeaveDirty(false);
      if (!coordRef.current.composing && !isComposingRef.current) scheduleFlushRef.current(800);
    },
  });
  editorRef.current = editor;
  useAnchoredMarginHighlights(editorHostRef, marginNotes, hoveredMarginBlockId);
  useEffect(() => { syncTitleTextareaHeight(titleInputRef.current); }, [title, compact]);

  const hydrateCleanDoc = useCallback((canonical: CanonicalNoteBlock[], nextTitle: string, nextRev: number, nextTags: readonly string[] = serverTagsRef.current, reliable = true) => {
    serverBlocksRef.current = canonical; serverTitleRef.current = nextTitle; serverRevRef.current = nextRev;
    serverTagsRef.current = [...nextTags]; serverBaseReliableRef.current = reliable;
    coordRef.current.observeRevision(spaceIdRef.current, noteRef.current.id, nextRev);
    setTitle(nextTitle); setRevision(nextRev);
    const nextJson = noteBlocksToTiptapDoc(canonical);
    latestDocJsonRef.current = nextJson;
    setLiveWordCount(formatNoteWordCount(extractPlainTextFromDoc(nextJson)));
    editorRef.current?.commands.setContent(nextJson, { emitUpdate: false });
  }, []);

  const reconcileDeferredExternal = useCallback(() => {
    const d = deferredExternalNoteRef.current;
    if (!d || d.id !== noteRef.current.id || !coordRef.current.canApplyExternalUpdate(spaceIdRef.current, d.id, d.revision, serverRevRef.current)) return;
    deferredExternalNoteRef.current = null;
    hydrateCleanDoc(fallbackCanonicalBlocks(d), d.title, d.revision, d.tags ?? [], hasReliableRawBlocks(d));
  }, [hydrateCleanDoc]);

  const applyServerDoc = useCallback((doc: DaemonNote, startEditGen?: number, startNonce?: number): boolean => {
    const coord = coordRef.current;
    if (coord.observeRevision(spaceIdRef.current, doc.id, doc.revision)) onNoteSavedRef.current?.(doc);
    if (startEditGen !== undefined && !coord.canApplyServerDoc(startEditGen, startNonce)) { onNotifyRef.current("检测到新的本地输入，已保留你的改动，未覆盖编辑区"); return false; }
    coord.dirty = false; conflictRef.current = null; deferredExternalNoteRef.current = null;
    setConflict(null); setConfirmLeaveDirty(false); hydrateCleanDoc(doc.blocks.map(normalizeDaemonBlock), doc.title, doc.revision, doc.tags, true);
    return true;
  }, [hydrateCleanDoc]);

  const runSerializedSave = useCallback((
    targetSpaceId: string, targetNoteId: string,
    baseBlocks: CanonicalNoteBlock[], baseTitle: string, baseRev: number,
    snap: NoteSnapshot, snapEditGen: number, snapNonce: number,
  ): Promise<boolean> => {
    const coord = coordRef.current;
    if (hasSecretInSnap(snap)) { onNotifyRef.current("检测到疑似明文凭据，已阻止写入动态笔记"); return Promise.resolve(false); }
    if (coord.isKeyInFlight(targetSpaceId, targetNoteId)) {
      coord.enqueuePending(targetSpaceId, targetNoteId, snap, snapEditGen, snapNonce);
      return inFlightFlushRef.current ?? Promise.resolve(true);
    }
    let run: Promise<boolean> | null = null;
    run = (async () => {
      let ackBlocks = baseBlocks, ackTitle = baseTitle, ackRev = baseRev, ok = true;
      let curSnap: NoteSnapshot | null = snap, curEditGen = snapEditGen, curNonce = snapNonce;
      while (curSnap) {
        const prepared = prepareSafeNoteSaveBatches(ackBlocks, curSnap.blocks, { baseRevision: ackRev, title: curSnap.title, prevTitle: ackTitle });
        if (!prepared.ok) { coord.clearPending(targetSpaceId, targetNoteId); ok = false; onNotifyRef.current(prepared.message); break; }
        const batches = prepared.batches;
        if (batches.length === 0) {
          if (curNonce === coord.nonce && targetSpaceId === coord.activeSpaceId && targetNoteId === coord.activeNoteId && coord.editGen === curEditGen && !coord.hasPending(targetSpaceId, targetNoteId)) {
            coord.dirty = false; reconcileDeferredExternal();
          }
          const next = coord.takePending(targetSpaceId, targetNoteId);
          if (next) { curSnap = next.snapshot; curEditGen = next.editGen; curNonce = next.nonce; continue; }
          break;
        }
        const token = coord.beginSave(ackRev, { spaceId: targetSpaceId, noteId: targetNoteId, editGen: curEditGen, nonce: curNonce });
        if (coord.isCurrent(token)) setSaveState("saving");
        try {
          const updated = await submitDynamicNoteBatches(spaceKind, token.spaceId, token.noteId, batches, curSnap.title);
          const { accepted, clearedDirty } = coord.finishSave(token, Boolean(updated));
          if (updated) {
            if (coord.observeRevision(token.spaceId, token.noteId, updated.revision)) onNoteSavedRef.current?.(updated);
            ackBlocks = updated.blocks.map(normalizeDaemonBlock); ackTitle = updated.title; ackRev = updated.revision;
            if (accepted) {
              serverBlocksRef.current = ackBlocks; serverTitleRef.current = ackTitle; serverRevRef.current = ackRev;
              serverTagsRef.current = [...updated.tags]; serverBaseReliableRef.current = true;
              setRevision(ackRev); conflictRef.current = null; setConflict(null); setConfirmLeaveDirty(false);
              setSaveState(clearedDirty ? "saved" : "idle");
            }
          }
          const next = coord.takePending(token.spaceId, token.noteId);
          if (next) {
            if (hasSecretInSnap(next.snapshot)) { onNotifyRef.current("检测到疑似明文凭据，已阻止写入动态笔记"); ok = false; break; }
            curSnap = next.snapshot; curEditGen = next.editGen; curNonce = next.nonce; continue;
          }
          if (accepted && clearedDirty) reconcileDeferredExternal();
          break;
        } catch (err) {
          const { accepted } = coord.finishSave(token, false);
          coord.clearPending(token.spaceId, token.noteId); ok = false;
          if (accepted) {
            setSaveState("idle");
            if (err instanceof SilanApiError && err.status === 409) {
              const rawConflicts = Array.isArray(err.details?.conflicts) ? (err.details.conflicts as DaemonNoteConflictDiff[]) : [];
              const nextConflict: NoteConflictState = { message: err.message, actualRevision: typeof err.details?.actualRevision === "number" ? err.details.actualRevision : undefined, conflicts: rawConflicts, sharedConflictCard: extractSharedConflictCard(err) ?? undefined, targetBlockId: (err as { __targetBlockId?: string }).__targetBlockId };
              conflictRef.current = nextConflict; setConflict(nextConflict); onNotifyRef.current("检测到并发修订冲突，本地改动已保留");
            } else { onNotifyRef.current(err instanceof Error ? err.message : "动态笔记保存失败"); }
          } else { onNotifyRef.current(err instanceof Error ? `原笔记保存失败：${err.message}` : "原笔记保存失败，改动可能未同步"); }
          break;
        }
      }
      if (inFlightFlushRef.current === run) inFlightFlushRef.current = null;
      return ok;
    })();
    inFlightFlushRef.current = run;
    return run;
  }, [reconcileDeferredExternal, spaceKind]);

  const flushOutgoingSnapshot = useCallback((outSpaceId: string, outNoteId: string, prevBlocks: CanonicalNoteBlock[], prevTitle: string, baseRev: number) => {
    const coord = coordRef.current;
    coord.cancelTimer();
    const ed = editorRef.current, rawDoc = ed && !ed.isDestroyed ? ed.getJSON() : latestDocJsonRef.current;
    if (!rawDoc) return;
    const localBlocks = tiptapDocToNoteBlocks(rawDoc), nextTitle = titleRef.current.trim() || prevTitle;
    if (!coord.dirty && nextTitle === prevTitle) return;
    void runSerializedSave(outSpaceId, outNoteId, prevBlocks, prevTitle, baseRev, { blocks: localBlocks, title: nextTitle }, coord.editGen, coord.nonce);
  }, [runSerializedSave]);

  const flushEdits = useCallback(async (): Promise<boolean> => {
    const coord = coordRef.current; coord.cancelTimer();
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed || coord.composing || isComposingRef.current || ed.view.composing) return !coord.dirty;
    const localBlocks = tiptapDocToNoteBlocks(ed.getJSON()), nextTitle = titleRef.current.trim() || serverTitleRef.current;
    return runSerializedSave(coord.activeSpaceId, coord.activeNoteId, serverBlocksRef.current, serverTitleRef.current, serverRevRef.current, { blocks: localBlocks, title: nextTitle }, coord.editGen, coord.nonce);
  }, [runSerializedSave]);

  const scheduleFlush = useCallback((delayMs: number) => {
    coordRef.current.schedule(delayMs, serverRevRef.current, () => { void flushEdits(); });
  }, [flushEdits]);
  scheduleFlushRef.current = scheduleFlush;

  useEffect(() => {
    const coord = coordRef.current;
    if (coord.activeNoteId !== note.id || coord.activeSpaceId !== spaceId) {
      flushOutgoingSnapshot(coord.activeSpaceId, coord.activeNoteId, serverBlocksRef.current, serverTitleRef.current, serverRevRef.current);
      coord.switchContext(spaceId, note.id, note.revision);
      spaceIdRef.current = spaceId; isComposingRef.current = false; deferredExternalNoteRef.current = null;
      setSaveState("idle"); conflictRef.current = null; setConflict(null); setConfirmLeaveDirty(false);
      hydrateCleanDoc(fallbackCanonicalBlocks(note), note.title, note.revision, note.tags ?? [], hasReliableRawBlocks(note));
    }
    let alive = true;
    void silanClient.listMarginNotes(spaceId, note.id).then((res) => { if (alive) setMarginNotes(res.marginNotes.filter((m) => m.status === "open")); }).catch(() => {});
    return () => { alive = false; };
  }, [note.id, spaceId, editor, flushOutgoingSnapshot, hydrateCleanDoc]);

  useEffect(() => {
    const coord = coordRef.current; coord.observeRevision(spaceId, note.id, note.revision);
    if (note.revision <= serverRevRef.current) return;
    if (coord.canApplyExternalUpdate(spaceId, note.id, note.revision, serverRevRef.current)) {
      deferredExternalNoteRef.current = null; hydrateCleanDoc(fallbackCanonicalBlocks(note), note.title, note.revision, note.tags ?? [], hasReliableRawBlocks(note));
    } else if (!deferredExternalNoteRef.current || note.revision > deferredExternalNoteRef.current.revision) {
      deferredExternalNoteRef.current = note;
    }
  }, [spaceId, note, editor, hydrateCleanDoc]);

  useEffect(() => () => {
    const coord = coordRef.current;
    flushOutgoingSnapshot(coord.activeSpaceId, coord.activeNoteId, serverBlocksRef.current, serverTitleRef.current, serverRevRef.current);
    coord.dispose();
  }, [flushOutgoingSnapshot]);

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onCompStart = () => { isComposingRef.current = true; coordRef.current.setComposing(true); setSlashState(null); };
    const onCompEnd = () => { isComposingRef.current = false; coordRef.current.setComposing(false); if (coordRef.current.dirty) scheduleFlush(300); else reconcileDeferredExternal(); };
    const onKeyDown = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushEdits(); } };
    dom.addEventListener("compositionstart", onCompStart); dom.addEventListener("compositionend", onCompEnd); dom.addEventListener("keydown", onKeyDown);
    return () => { dom.removeEventListener("compositionstart", onCompStart); dom.removeEventListener("compositionend", onCompEnd); dom.removeEventListener("keydown", onKeyDown); };
  }, [editor, scheduleFlush, flushEdits, reconcileDeferredExternal]);
  const currentReplayBase = () => ({ revision: serverRevRef.current, blocks: serverBlocksRef.current, title: serverTitleRef.current, tags: serverTagsRef.current, reliable: serverBaseReliableRef.current });
  const runAction = async (fn: () => Promise<void>, errFallback: string) => { if (busy) return; setBusy(true); try { await fn(); } catch (err) { onNotifyRef.current(err instanceof Error ? err.message : errFallback); } finally { setBusy(false); } };
  const handleAcceptMargin = (mn: DaemonMarginNote) => runAction(async () => {
    if (coordRef.current.dirty || coordRef.current.hasPendingTimer()) await flushEdits();
    if (coordRef.current.dirty || conflictRef.current) { onNotifyRef.current("请先处理当前未保存改动或修订冲突后再采纳边注"); return; }
    const startGen = coordRef.current.editGen, startNonce = coordRef.current.nonce;
    const updated = await acceptMarginNoteAsNewBlock(spaceIdRef.current, noteRef.current.id, mn);
    setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id));
    if (applyServerDoc(updated, startGen, startNonce)) onNotifyRef.current("已采纳边注并插入为新段落");
  }, "采纳边注失败");
  const handleDismissMargin = (mn: DaemonMarginNote) => runAction(async () => { await silanClient.dismissMarginNote(mn.id); setMarginNotes((cur) => cur.filter((x) => x.id !== mn.id)); onNotifyRef.current("已收起该边注"); }, "操作边注失败");
  const handleLocateMarginBlock = (blockId: string) => { scrollToAnchoredBlock(editorHostRef.current, blockId); };
  const handleBackClick = async () => {
    if (!onBack) return;
    if (coordRef.current.dirty || coordRef.current.hasPendingTimer() || inFlightFlushRef.current) {
      const ok = await flushEdits();
      if (!ok || coordRef.current.dirty || conflictRef.current) { setConfirmLeaveDirty(true); onNotifyRef.current("保存未完成，本地改动已保留；可重试或确认放弃离开"); return; }
    }
    onBack();
  };
  const exportMarkdown = () => {
    const curBlocks = editor ? tiptapDocToNoteBlocks(editor.getJSON()) : serverBlocksRef.current;
    void copyText(serializeCanonicalNoteMarkdown(title, curBlocks)).then((ok) => onNotifyRef.current(ok ? `已复制《${title}》Markdown（v${revision}）` : "剪贴板写入不可用，请手动复制"));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2 text-ui">
          {onBack && (
            <>
              <button type="button" onClick={() => void handleBackClick()} className="-ml-2 inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                <ArrowLeft size={14} /><span className="truncate">{spaceName}</span>
              </button>
              <span className="text-line-strong">/</span>
            </>
          )}
          <span className="truncate font-medium text-ink">{title}</span>
          <span className="shrink-0 font-mono text-meta text-ink-4 tabular-nums">v{revision}</span>
          {saveState === "saving" && <span className="shrink-0 text-micro text-ink-4">保存中…</span>}
          {saveState === "saved" && <span className="inline-flex shrink-0 items-center gap-0.5 text-micro text-green"><Check size={11} weight="bold" />已保存</span>}
          {confirmLeaveDirty && onBack && (
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" onClick={() => setConfirmLeaveDirty(false)} className="rounded-control px-2 py-0.5 text-micro text-ink-3 hover:bg-hover hover:text-ink">留在此页</button>
              <button type="button" onClick={() => { coordRef.current.dirty = false; titleRef.current = serverTitleRef.current; setConfirmLeaveDirty(false); onBack(); }} className="rounded-control bg-red-solid px-2 py-0.5 text-micro font-medium text-on-danger">放弃改动离开</button>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <NoteMarginNotesPopover marginNotes={marginNotes} busy={busy} onAccept={handleAcceptMargin} onDismiss={handleDismissMargin} onLocateBlock={handleLocateMarginBlock} onHoverBlock={setHoveredMarginBlockId} />
          <button type="button" onClick={exportMarkdown} aria-label="复制 Markdown" className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <DownloadSimple size={13.5} />{!compact && <span>复制 Markdown</span>}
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
          <textarea
            ref={titleInputRef} rows={1} value={title} aria-label="动态笔记标题" placeholder="无标题动态笔记"
            onCompositionStart={() => { isComposingRef.current = true; coordRef.current.setComposing(true); }}
            onCompositionEnd={(e) => { isComposingRef.current = false; coordRef.current.setComposing(false); setTitle(e.currentTarget.value); titleRef.current = e.currentTarget.value; coordRef.current.markDirty(); scheduleFlush(300); }}
            onChange={(e) => { setTitle(e.target.value); titleRef.current = e.target.value; syncTitleTextareaHeight(e.currentTarget); coordRef.current.markDirty(); setConfirmLeaveDirty(false); if (!coordRef.current.composing && !isComposingRef.current) scheduleFlush(800); }}
            onBlur={() => { if (coordRef.current.dirty && !coordRef.current.composing) void flushEdits(); }}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushEdits(); return; } if (shouldTitleEnterFocusEditor({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing || isComposingRef.current })) { e.preventDefault(); editorRef.current?.commands.focus("start"); } }}
            className="silan-note-title w-full resize-none overflow-hidden bg-transparent font-display text-display font-title tracking-display leading-display text-ink outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2 text-meta text-ink-3 tabular-nums">
            <span>{liveWordCount}</span><span className="text-line-strong">·</span><span>更新于 {note.updatedAt}</span><span className="text-line-strong">·</span><span>键入 / 插入区块 · ⌘S 保存</span>
          </div>
          {conflict && (
            <NoteConflictBanner
              conflict={conflict} busy={busy}
              onReplayMine={() => runAction(async () => {
                if (!editor) return;
                coordRef.current.cancelTimer();
                const startGen = coordRef.current.editGen, startNonce = coordRef.current.nonce;
                try {
                  const updated = await replayLocalNoteEdits(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()), titleRef.current.trim() || serverTitleRef.current, currentReplayBase());
                  if (applyServerDoc(updated, startGen, startNonce)) onNotifyRef.current("已基于最新修订重放并保存你的改动");
                } catch (err) {
                  if (!(err instanceof NoteConflictReplayBlockedError)) throw err;
                  const nextConflict: NoteConflictState = { message: err.message, actualRevision: err.latestDoc.revision, conflicts: err.conflicts };
                  conflictRef.current = nextConflict; setConflict(nextConflict); onNotifyRef.current(err.message);
                }
              }, "重放改动失败")}
              onAdoptLatest={() => runAction(async () => {
                const startGen = coordRef.current.editGen, startNonce = coordRef.current.nonce;
                const { note: latestDoc } = await silanClient.getNote(spaceId, note.id);
                if (applyServerDoc(latestDoc, startGen, startNonce)) onNotifyRef.current(`已加载最新修订 v${latestDoc.revision}`);
              }, "读取最新修订失败")}
              onAppendAsNewBlocks={() => runAction(async () => {
                if (!editor) return;
                const startGen = coordRef.current.editGen, startNonce = coordRef.current.nonce;
                const { note: updated, appendedCount } = await appendConflictAsNewBlocks(spaceId, note.id, tiptapDocToNoteBlocks(editor.getJSON()), currentReplayBase());
                if (applyServerDoc(updated, startGen, startNonce)) onNotifyRef.current(`已将 ${appendedCount} 处冲突内容另存为新段落块`);
              }, "另存新段落失败")}
              onResolveShared={(content) => runAction(async () => {
                const c = conflict.sharedConflictCard; if (!c || !content.trim()) return;
                const g = coordRef.current.editGen, n = coordRef.current.nonce, cleanTitle = titleRef.current.trim();
                const res = await editSharedSpaceNote(spaceId, note.id, { baseRevision: c.actualRevision, ...(conflict.targetBlockId ? { blockId: conflict.targetBlockId } : {}), content, ...(cleanTitle ? { title: cleanTitle } : {}) });
                if (res.note && applyServerDoc(res.note, g, n)) onNotifyRef.current(`已基于 v${c.actualRevision} 提交共享空间修订`);
              }, "提交共享空间修订失败")}
            />
          )}
          <NoteEdgeMargins marginNotes={marginNotes} busy={busy} hoveredBlockId={hoveredMarginBlockId} onHoverBlock={setHoveredMarginBlockId} onLocateBlock={handleLocateMarginBlock} onAccept={handleAcceptMargin} onDismiss={handleDismissMargin} />
          <div ref={editorHostRef} className="silan-tiptap relative mt-7">
            {editor && <NoteBlockMenu editor={editor} onNotify={(msg) => onNotifyRef.current(msg)} />}
            {editor && <NoteBubbleMenu editor={editor} />}
            <EditorContent editor={editor} />
          </div>
          <NoteSlashMenuPopover state={slashState} onSelect={(item) => { slashState?.command(item); setSlashState(null); }} />
        </div>
      </div>
    </div>
  );
}
