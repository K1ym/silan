import {
  Badge,
  Button,
  DiffPreview,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  Icon,
  IconButton,
  TakeoverBanner,
  Textarea,
  useEditorInstance,
  type DiffHunk,
  type EditorLabels,
  type NoteCoAuthorTab,
} from "@silan/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NoteEditOperationInput } from "../transport/types.ts";
import {
  CRAFT_PAPER_BACKDROPS,
  CraftNoteInspector,
  type CraftFormatBlock,
  type CraftHeadingValue,
  type CraftInlineMark,
  type CraftPaperBackdrop,
  type CraftPaperFont,
} from "./CraftNoteInspector.tsx";
import {
  buildInitialDraftMap,
  buildNoteEditOperations,
  normalizeMd,
  partitionNoteBlocks,
  type ProseSegment,
} from "./note-markdown-codec.ts";
import type { WorkbenchNoteItem } from "./types.ts";

type TiptapEditorHandle = NonNullable<ReturnType<typeof useEditorInstance>>;

export interface RightNoteHeaderState {
  readonly isDirty: boolean;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
}

export interface RightNoteViewProps {
  note: WorkbenchNoteItem;
  spaceName: string;
  isOfflineDemo: boolean;
  inspectorOpen: boolean;
  onToggleInspector: (open?: boolean) => void;
  onHeaderStateChange?: (state: RightNoteHeaderState) => void;
  onTabChange: (tab: NoteCoAuthorTab) => void;
  onSaveOperations: (
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onAcknowledgeReread: () => void;
  onUpdateSurfaceQty: (blockId: string, delta: number) => void;
  onOpenPersonalSoftwareEvolution?: () => void;
  onTriggerSampleConflict: () => void;
  onResolveConflict: (
    blockId: string,
    choice: "kept_human" | "accepted_agent" | "merged_manually",
    mergedText?: string,
  ) => void;
  onNotify?: (message: string) => void;
}

const SILAN_EDITOR_LABELS: Partial<EditorLabels> = {
  content: "纸面文档编辑器",
  toolbar: "文本格式工具栏",
  bold: "加粗",
  italic: "斜体",
  underline: "下划线",
  strike: "删除线",
  code: "行内代码",
  paragraph: "正文",
  heading1: "一级标题",
  heading2: "二级标题",
  heading3: "三级标题",
  bulletList: "无序列表",
  orderedList: "有序列表",
  taskList: "待办清单",
  blockquote: "引用块",
  codeBlock: "代码块",
  horizontalRule: "分割线",
  blockType: "块类型",
  link: "链接",
  linkUrl: "链接地址",
  linkPlaceholder: "粘贴链接地址…",
  applyLink: "应用链接",
  removeLink: "移除链接",
  undo: "撤销",
  redo: "重做",
  commands: "斜杠命令",
  noResults: "没有匹配的块类型",
};

function readStoredString<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) {
      return raw as T;
    }
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return fallback;
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function readEditorFormatState(editor: TiptapEditorHandle): {
  heading: CraftHeadingValue;
  marks: CraftInlineMark[];
} {
  const heading: CraftHeadingValue = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : "body";
  const marks: CraftInlineMark[] = [];
  if (editor.isActive("bold")) marks.push("bold");
  if (editor.isActive("italic")) marks.push("italic");
  if (editor.isActive("underline")) marks.push("underline");
  if (editor.isActive("code")) marks.push("code");
  return { heading, marks };
}

/**
 * Renderless bridge mounted inside each `@silan/ui` `<Editor>` to expose its live
 * Tiptap v3 instance to `CraftNoteInspector` without touching `packages/ui/*`.
 */
function EditorInstanceBridge({
  segKey,
  onRegister,
  onFocusEditor,
  onStateSync,
}: {
  segKey: string;
  onRegister: (segKey: string, editor: TiptapEditorHandle | null) => void;
  onFocusEditor: (editor: TiptapEditorHandle) => void;
  onStateSync: (editor: TiptapEditorHandle) => void;
}) {
  const editor = useEditorInstance();

  useEffect(() => {
    onRegister(segKey, editor);
    if (!editor) return;

    const handleFocus = () => {
      onFocusEditor(editor);
      onStateSync(editor);
    };
    const handleSync = () => {
      onStateSync(editor);
    };

    editor.on("focus", handleFocus);
    editor.on("selectionUpdate", handleSync);
    editor.on("transaction", handleSync);
    return () => {
      editor.off("focus", handleFocus);
      editor.off("selectionUpdate", handleSync);
      editor.off("transaction", handleSync);
      onRegister(segKey, null);
    };
  }, [editor, segKey, onRegister, onFocusEditor, onStateSync]);

  return null;
}

export function RightNoteView({
  note,
  spaceName,
  isOfflineDemo,
  inspectorOpen,
  onToggleInspector,
  onHeaderStateChange,
  onTabChange,
  onSaveOperations,
  onAcknowledgeReread,
  onUpdateSurfaceQty,
  onOpenPersonalSoftwareEvolution,
  onTriggerSampleConflict,
  onResolveConflict,
  onNotify,
}: RightNoteViewProps) {
  const segments = useMemo(() => partitionNoteBlocks(note.blocks), [note.blocks]);

  const [baselineDrafts, setBaselineDrafts] = useState<Record<string, string>>(() =>
    buildInitialDraftMap(segments),
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    buildInitialDraftMap(segments),
  );
  const [capturedBaseRevision, setCapturedBaseRevision] = useState<number | null>(null);
  const [manualMergeBlockId, setManualMergeBlockId] = useState<string | null>(null);
  const [manualMergeText, setManualMergeText] = useState("");

  // Persisted Craft paper preferences
  const [paperBackdrop, setPaperBackdrop] = useState<CraftPaperBackdrop>(() =>
    readStoredString("silan.craft.backdrop", ["mist", "warm", "slate"] as const, "mist"),
  );
  const [paperFont, setPaperFont] = useState<CraftPaperFont>(() =>
    readStoredString("silan.craft.font", ["sans", "serif", "mono"] as const, "sans"),
  );
  const [paperWidth, setPaperWidth] = useState<"comfortable" | "wide">(() =>
    readStoredString("silan.craft.width", ["comfortable", "wide"] as const, "comfortable"),
  );
  const [showPathHeader, setShowPathHeader] = useState(true);
  const [tabularNums, setTabularNums] = useState<boolean>(() =>
    readStoredBool("silan.craft.tabularNums", true),
  );

  // Live Tiptap editor registry & formatting state for CraftNoteInspector
  const editorsBySegRef = useRef<Map<string, TiptapEditorHandle>>(new Map());
  const activeEditorRef = useRef<TiptapEditorHandle | null>(null);
  const [activeHeading, setActiveHeading] = useState<CraftHeadingValue>("body");
  const [activeMarks, setActiveMarks] = useState<CraftInlineMark[]>([]);

  // [M1] Measure note pane width so CraftNoteInspector overlays cleanly when < 720px
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [paneWidthPx, setPaneWidthPx] = useState<number>(0);

  useEffect(() => {
    const el = splitContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setPaneWidthPx(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const useOverlayInspector = paneWidthPx > 0 && paneWidthPx < 720;

  const prevNoteIdRef = useRef(note.id);
  const prevRevisionRef = useRef(note.revision);
  const saveSubmittedRef = useRef(false);

  const isDirty = useMemo(() => {
    for (const seg of segments) {
      if (seg.type !== "prose") continue;
      if (normalizeMd(drafts[seg.key] ?? "") !== normalizeMd(baselineDrafts[seg.key] ?? "")) {
        return true;
      }
    }
    return false;
  }, [segments, drafts, baselineDrafts]);

  const hasConflict = Boolean(note.conflict409 && note.conflict409.blocks.length > 0);

  // Re-sync editor drafts cleanly when note switches, save completes, conflict arrives, or remote update arrives while clean
  useEffect(() => {
    const noteSwitched = prevNoteIdRef.current !== note.id;
    const revChanged = prevRevisionRef.current !== note.revision;
    prevNoteIdRef.current = note.id;
    prevRevisionRef.current = note.revision;

    const shouldReset =
      noteSwitched ||
      hasConflict ||
      (!isDirty && revChanged) ||
      (saveSubmittedRef.current && revChanged);

    if (shouldReset) {
      const fresh = buildInitialDraftMap(segments);
      setBaselineDrafts(fresh);
      setDrafts(fresh);
      setCapturedBaseRevision(null);
      saveSubmittedRef.current = false;
    }
  }, [note.id, note.revision, hasConflict, isDirty, segments]);

  const handleSegmentChange = (segKey: string, nextMd: string) => {
    setDrafts((prev) => {
      if (prev[segKey] === nextMd) return prev;
      return { ...prev, [segKey]: nextMd };
    });
    if (
      capturedBaseRevision === null &&
      normalizeMd(nextMd) !== normalizeMd(baselineDrafts[segKey] ?? "")
    ) {
      setCapturedBaseRevision(note.revision);
    }
  };

  const handleSave = useCallback(() => {
    if (!isDirty) return;
    const ops = buildNoteEditOperations(segments, drafts, baselineDrafts);

    if (ops.length === 0) {
      const fresh = buildInitialDraftMap(segments);
      setBaselineDrafts(fresh);
      setDrafts(fresh);
      setCapturedBaseRevision(null);
      return;
    }

    saveSubmittedRef.current = true;
    onSaveOperations(ops, capturedBaseRevision ?? note.revision);
  }, [isDirty, segments, drafts, baselineDrafts, onSaveOperations, capturedBaseRevision, note.revision]);

  const handleDiscard = useCallback(() => {
    const fresh = buildInitialDraftMap(segments);
    setBaselineDrafts(fresh);
    setDrafts(fresh);
    setCapturedBaseRevision(null);
    onNotify?.("已放弃未保存的纸面修改");
  }, [segments, onNotify]);

  // Expose live Save/Discard controls to RightWorkbench's unified 48px single-row header ([M6])
  const saveRef = useRef(handleSave);
  const discardRef = useRef(handleDiscard);
  saveRef.current = handleSave;
  discardRef.current = handleDiscard;

  useEffect(() => {
    onHeaderStateChange?.({
      isDirty,
      onSave: () => saveRef.current(),
      onDiscard: () => discardRef.current(),
    });
  }, [isDirty, onHeaderStateChange]);

  useEffect(() => {
    return () => {
      onHeaderStateChange?.({
        isDirty: false,
        onSave: () => {},
        onDiscard: () => {},
      });
    };
  }, [onHeaderStateChange]);

  const registerEditor = useCallback((segKey: string, editor: TiptapEditorHandle | null) => {
    if (editor) {
      editorsBySegRef.current.set(segKey, editor);
      if (!activeEditorRef.current) {
        activeEditorRef.current = editor;
      }
    } else {
      const existing = editorsBySegRef.current.get(segKey);
      editorsBySegRef.current.delete(segKey);
      if (existing && activeEditorRef.current === existing) {
        activeEditorRef.current = editorsBySegRef.current.values().next().value ?? null;
      }
    }
  }, []);

  const handleFocusEditor = useCallback((editor: TiptapEditorHandle) => {
    activeEditorRef.current = editor;
  }, []);

  const syncFormatFromEditor = useCallback((editor: TiptapEditorHandle) => {
    if (activeEditorRef.current && activeEditorRef.current !== editor) return;
    const { heading, marks } = readEditorFormatState(editor);
    setActiveHeading((prev) => (prev === heading ? prev : heading));
    setActiveMarks((prev) =>
      prev.length === marks.length && prev.every((m, idx) => m === marks[idx]) ? prev : marks,
    );
  }, []);

  const getActiveEditor = (): TiptapEditorHandle | null => {
    if (activeEditorRef.current && !activeEditorRef.current.isDestroyed) {
      return activeEditorRef.current;
    }
    for (const ed of editorsBySegRef.current.values()) {
      if (!ed.isDestroyed) {
        activeEditorRef.current = ed;
        return ed;
      }
    }
    return null;
  };

  const handleInsertBlock = (snippet: string, label: string) => {
    const proseSegments = segments.filter((s): s is ProseSegment => s.type === "prose");
    const target = proseSegments[proseSegments.length - 1];
    if (!target) return;
    if (capturedBaseRevision === null) {
      setCapturedBaseRevision(note.revision);
    }
    setDrafts((prev) => {
      const existing = (prev[target.key] ?? target.initialMarkdown).trimEnd();
      const next = existing ? `${existing}\n\n${snippet}` : snippet;
      return { ...prev, [target.key]: next };
    });
    onNotify?.(`已向纸面插入「${label}」，点击保存后写入本机版本`);
  };

  const handleSetHeadingLevel = (level: CraftHeadingValue) => {
    const editor = getActiveEditor();
    if (!editor) {
      if (level === "h1") handleInsertBlock("# 一级标题", "一级标题");
      else if (level === "h2") handleInsertBlock("## 二级标题", "二级标题");
      else if (level === "h3") handleInsertBlock("### 三级标题", "三级标题");
      return;
    }
    if (level === "body") {
      editor.chain().focus().setParagraph().run();
    } else {
      const num = level === "h1" ? 1 : level === "h2" ? 2 : 3;
      editor.chain().focus().setHeading({ level: num }).run();
    }
    syncFormatFromEditor(editor);
  };

  const handleToggleMark = (mark: CraftInlineMark) => {
    const editor = getActiveEditor();
    if (!editor) return;
    const chain = editor.chain().focus();
    if (mark === "bold") chain.toggleBold().run();
    else if (mark === "italic") chain.toggleItalic().run();
    else if (mark === "underline") chain.toggleUnderline().run();
    else chain.toggleCode().run();
    syncFormatFromEditor(editor);
  };

  const handleToggleBlock = (block: CraftFormatBlock) => {
    const editor = getActiveEditor();
    if (!editor) {
      if (block === "bulletList") handleInsertBlock("- 要点一\n- 要点二", "无序清单");
      else if (block === "taskList") handleInsertBlock("- [ ] 待办事项", "待办清单");
      else handleInsertBlock("> 补充备忘或摘录要点。", "引用块");
      return;
    }
    const chain = editor.chain().focus();
    if (block === "bulletList") chain.toggleBulletList().run();
    else if (block === "taskList") chain.toggleTaskList().run();
    else chain.toggleBlockquote().run();
    syncFormatFromEditor(editor);
  };

  const fullMarkdown = useMemo(() => {
    const parts: string[] = [`# ${note.title}`];
    for (const seg of segments) {
      if (seg.type === "prose") {
        const md = (drafts[seg.key] ?? seg.initialMarkdown).trim();
        if (md) parts.push(md);
      } else {
        const title = seg.block.surfaceMeta?.title ?? "可运行模块";
        parts.push(`> [${title}] ${seg.block.surfaceMeta?.formulaSummary ?? seg.block.content}`);
      }
    }
    return parts.join("\n\n");
  }, [note.title, segments, drafts]);

  const noteStats = useMemo(() => {
    const plain = fullMarkdown.replace(/[#>*`[\]-]/g, "").trim();
    const chars = plain.replace(/\s+/g, "").length;
    const todos = (fullMarkdown.match(/-\s+\[[ xX]\]/g) ?? []).length;
    return { chars, blocks: note.blocks.length, todos };
  }, [fullMarkdown, note.blocks.length]);

  const activeBackdrop =
    CRAFT_PAPER_BACKDROPS.find((b) => b.id === paperBackdrop) ?? CRAFT_PAPER_BACKDROPS[0]!;
  const adjacentSurfaceBlock = note.blocks.find((b) => b.kind === "surface");

  const conflictHunks = useMemo<DiffHunk[]>(() => {
    if (!note.conflict409) return [];
    return note.conflict409.blocks.map((blk, idx) => ({
      id: blk.blockId,
      heading: `冲突段落 ${idx + 1} · 本机手改 (v${note.conflict409!.baseRevision}) vs 服务端新版 (v${note.conflict409!.currentRevision})`,
      beforeLines: blk.humanVersion.text.split("\n"),
      afterLines: blk.agentProposal.text.split("\n"),
      status:
        blk.resolutionState === "kept_human"
          ? "kept"
          : blk.resolutionState === "accepted_agent"
            ? "accepted"
            : "pending",
    }));
  }, [note.conflict409]);

  const updatePaperBackdrop = (next: CraftPaperBackdrop) => {
    setPaperBackdrop(next);
    try {
      window.localStorage.setItem("silan.craft.backdrop", next);
    } catch {
      // Ignore storage errors.
    }
  };

  const updatePaperFont = (next: CraftPaperFont) => {
    setPaperFont(next);
    try {
      window.localStorage.setItem("silan.craft.font", next);
    } catch {
      // Ignore storage errors.
    }
  };

  const updatePaperWidth = (next: "comfortable" | "wide") => {
    setPaperWidth(next);
    try {
      window.localStorage.setItem("silan.craft.width", next);
    } catch {
      // Ignore storage errors.
    }
  };

  const updateTabularNums = (next: boolean) => {
    setTabularNums(next);
    try {
      window.localStorage.setItem("silan.craft.tabularNums", String(next));
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          if (isDirty) {
            e.preventDefault();
            handleSave();
          }
        }
      }}
    >
      {/* Main split: Atmospheric Craft paper sheet + collapsible Craft RightInspector */}
      <div ref={splitContainerRef} className="relative flex min-h-0 flex-1 overflow-hidden">
        {note.activeTab === "history" ? (
          <div
            className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto bg-background p-5"
            data-note-history=""
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="m-0 text-sm font-semibold text-foreground">
                  修订快照 · {note.title}
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  当前第 {note.revision} 版
                </span>
              </div>
              <Button size="sm" variant="secondary" onClick={() => onTabChange("body")}>
                返回纸面正文
              </Button>
            </div>
            <div className="flex flex-col divide-y divide-border/70 rounded-xl border border-border/80 bg-card shadow-card">
              {note.history.map((h) => (
                <div key={h.revision} className="flex flex-col gap-1 px-4 py-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">
                      第 {h.revision} 版 · {h.authorLabel}
                    </span>
                    <span className="text-muted-foreground">{h.atLabel}</span>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">{h.summary}</p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div
            data-craft-backdrop=""
            data-note-body=""
            className={`flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 pb-8 transition-colors sm:p-6 sm:pb-8 ${activeBackdrop.className}`}
          >
            {/* Honest TakeoverBanner when human edited and agent has not re-read yet */}
            {note.syncState.kind === "manual_edit_unread" && !hasConflict ? (
              <div className={`mx-auto w-full ${paperWidth === "wide" ? "max-w-3xl" : "max-w-xl"}`}>
                <TakeoverBanner
                  mode="manual_edit_unread"
                  title="你刚刚保存了新的手动修改"
                  description="在 Silan 继续整理前，请确认让它重读最新版，避免基于旧稿判断。"
                  primaryAction={{
                    label: "让 Silan 重读最新版",
                    onClick: onAcknowledgeReread,
                  }}
                />
              </div>
            ) : null}

            {/* Real 409 revision_conflict three-way merge: pure DiffPreview + single unified decision bar ([M4]) */}
            {hasConflict && note.conflict409 ? (
              <section
                data-three-way-conflict=""
                data-three-way-conflict-panel=""
                data-presentation="inline"
                data-current-revision={String(note.conflict409.currentRevision)}
                aria-label="版本冲突三方合并"
                className={`mx-auto flex w-full flex-col gap-3 ${
                  paperWidth === "wide" ? "max-w-3xl" : "max-w-xl"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card px-4 py-2.5 text-xs shadow-xs">
                  <span className="font-medium text-foreground">
                    检测到并发编辑冲突（已安全保留两版，未覆盖任何段落）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" tone="neutral">
                      保留 {note.conflict409.preservedCleanBlockCount} 个无冲突块
                    </Badge>
                    {adjacentSurfaceBlock ? (
                      <Badge variant="outline" tone="success">
                        {adjacentSurfaceBlock.surfaceMeta?.title ?? "可运行模块"}零降级
                      </Badge>
                    ) : null}
                  </div>
                </div>

                <div
                  data-conflict-diff-view=""
                  className="[&_[data-hunk-state]>div:first-child>div:last-child]:hidden [&_[data-slot=diff-preview]>div:first-child>div:last-child>button]:hidden"
                >
                  <DiffPreview
                    title="本机手改 vs 服务端新版"
                    metaLabel={`v${note.conflict409.baseRevision} → v${note.conflict409.currentRevision}`}
                    hunks={conflictHunks}
                    defaultView="inline"
                  />
                </div>

                {/* Single unified per-block decision bar beneath DiffPreview (zero duplicate buttons) */}
                <div className="flex flex-col gap-2">
                  {note.conflict409.blocks.map((blk, idx) => (
                    <div
                      key={blk.blockId}
                      data-conflict-block={blk.blockId}
                      className="flex flex-col gap-2.5 rounded-xl border border-border/75 bg-card/95 px-4 py-2.5 shadow-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-muted-foreground">
                          {note.conflict409!.blocks.length > 1
                            ? `第 ${idx + 1} 处差异决策`
                            : "选择保留版本或手动融合"}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="primary"
                            data-conflict-action="keep-human"
                            onClick={() => onResolveConflict(blk.blockId, "kept_human")}
                          >
                            保留我的手改
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-conflict-action="accept-agent"
                            onClick={() => onResolveConflict(blk.blockId, "accepted_agent")}
                          >
                            采纳服务端版
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            data-conflict-action="manual-merge"
                            onClick={() => {
                              setManualMergeBlockId(blk.blockId);
                              setManualMergeText(
                                `${blk.humanVersion.text}\n${blk.agentProposal.text}`.trim(),
                              );
                            }}
                          >
                            手动合并
                          </Button>
                        </div>
                      </div>

                      {manualMergeBlockId === blk.blockId ? (
                        <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
                          <Textarea
                            aria-label="手动合并两版文字"
                            value={manualMergeText}
                            onValueChange={setManualMergeText}
                            rows={3}
                          />
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setManualMergeBlockId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => {
                                onResolveConflict(blk.blockId, "merged_manually", manualMergeText);
                                setManualMergeBlockId(null);
                              }}
                            >
                              保存合并版本
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Floating Craft rounded white/dark paper page ([M1] min-h-full flex-none prevents footer clip) */}
            <article
              data-craft-paper=""
              data-tabular-nums={tabularNums ? "true" : "false"}
              className={`mx-auto flex min-h-full w-full flex-none flex-col rounded-2xl bg-background px-6 py-6 shadow-md transition-all sm:px-8 sm:py-7 dark:border dark:border-white/8 dark:bg-card ${
                paperWidth === "wide" ? "max-w-3xl" : "max-w-xl"
              } ${
                paperFont === "mono" ? "font-mono" : paperFont === "serif" ? "font-serif" : ""
              } ${tabularNums ? "tabular-nums" : "normal-nums"}`}
            >
              {showPathHeader ? (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <Icon name="folder" size="xs" className="shrink-0" />
                    <span className="truncate">{spaceName}</span>
                    <span aria-hidden="true">/</span>
                    <span className="shrink-0 text-foreground">动态笔记</span>
                  </span>
                  <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
                    <Icon name="lock" size="xs" className="shrink-0" />
                    <span>{isDirty ? "有未保存更改" : "本机加密保存"}</span>
                  </span>
                </div>
              ) : null}

              <h1 className="m-0 mb-4 text-[21px] font-semibold tracking-tight text-foreground">
                {note.title}
              </h1>

              {/* Interleaved frameless Tiptap v3 Editor segments & intact Surface module cards */}
              <div className="flex flex-col gap-4">
                {segments.map((seg) => {
                  if (seg.type === "surface") {
                    const block = seg.block;
                    const meta = block.surfaceMeta ?? {
                      title: "离线可运行模块",
                      formulaSummary: block.content,
                      unitPrice: 0,
                      quantity: 0,
                      lossRate: 0,
                      totalLabel: "",
                      offlineReady: true,
                    };
                    const hasCalcStepper = meta.unitPrice > 0 && meta.quantity > 0;

                    return (
                      <section
                        key={seg.key}
                        aria-label={meta.title}
                        data-surface-block={block.id}
                        className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-surface-subtle/70 p-4 shadow-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[13.5px] font-semibold text-foreground">
                            {meta.title}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" tone="success">
                              ✓ 模块完好 · 离线可用
                            </Badge>
                            {onOpenPersonalSoftwareEvolution ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                data-note-surface-evolve={block.id}
                                onClick={onOpenPersonalSoftwareEvolution}
                              >
                                规则演进
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <div className="text-xs leading-relaxed text-muted-foreground">
                          {meta.formulaSummary}
                        </div>
                        {hasCalcStepper ? (
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <div
                              className="inline-flex items-center gap-2 rounded-lg border border-border/75 bg-background px-2 py-1"
                              role="group"
                              aria-label="调整数量"
                            >
                              <IconButton
                                size="sm"
                                aria-label="减少数量"
                                onClick={() => onUpdateSurfaceQty(block.id, -1)}
                              >
                                <Icon name="minus" size="xs" />
                              </IconButton>
                              <span className="min-w-10 text-center font-mono text-xs text-foreground">
                                {meta.quantity}
                              </span>
                              <IconButton
                                size="sm"
                                aria-label="增加数量"
                                onClick={() => onUpdateSurfaceQty(block.id, 1)}
                              >
                                <Icon name="plus" size="xs" />
                              </IconButton>
                            </div>
                            <span className="font-mono text-sm font-semibold text-foreground">
                              {meta.totalLabel}
                            </span>
                          </div>
                        ) : null}
                      </section>
                    );
                  }

                  return (
                    <div key={seg.key} data-note-editor-segment={seg.key}>
                      <Editor
                        format="markdown"
                        value={drafts[seg.key] ?? seg.initialMarkdown}
                        onValueChange={(next) => handleSegmentChange(seg.key, next)}
                        labels={SILAN_EDITOR_LABELS}
                        placeholder="直接书写，划选文字可调格式，或输入 / 插入内容块…"
                        className="border-0 bg-transparent shadow-none focus-within:ring-0 dark:bg-transparent"
                      >
                        <EditorInstanceBridge
                          segKey={seg.key}
                          onRegister={registerEditor}
                          onFocusEditor={handleFocusEditor}
                          onStateSync={syncFormatFromEditor}
                        />
                        <EditorContent className="silan-editor-prose min-h-24 *:px-0 *:py-0" />
                        <EditorBubbleMenu>
                          <EditorMark mark="bold" />
                          <EditorMark mark="italic" />
                          <EditorMark mark="underline" />
                          <EditorToolbarSeparator />
                          <EditorMark mark="code" />
                        </EditorBubbleMenu>
                        <EditorSlashMenu />
                      </Editor>
                    </div>
                  );
                })}
              </div>

              {/* Quiet Craft paper footer */}
              <footer
                data-note-footer=""
                className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4 text-xs text-muted-foreground"
              >
                <span>
                  第 {note.revision} 版 · {note.updatedAtLabel}
                </span>
                <div className="flex items-center gap-3">
                  {isOfflineDemo && !hasConflict ? (
                    <button
                      type="button"
                      data-demo-conflict-btn=""
                      onClick={onTriggerSampleConflict}
                      className="cursor-pointer border-0 bg-transparent p-0 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      演练版本合并
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onTabChange("history")}
                    className="cursor-pointer border-0 bg-transparent p-0 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    查看历史
                  </button>
                </div>
              </footer>
            </article>
          </div>
        )}

        {/* Click-outside scrim when inspector opens in narrow-pane overlay mode ([M1]) */}
        {inspectorOpen && useOverlayInspector ? (
          <button
            type="button"
            aria-label="点击遮罩收起检查器"
            onClick={() => onToggleInspector(false)}
            className="absolute inset-0 z-10 cursor-default border-0 bg-foreground/8 p-0"
          />
        ) : null}

        <CraftNoteInspector
          open={inspectorOpen}
          overlay={useOverlayInspector}
          onClose={() => onToggleInspector(false)}
          paperWidth={paperWidth}
          onPaperWidthChange={updatePaperWidth}
          paperFont={paperFont}
          onPaperFontChange={updatePaperFont}
          paperBackdrop={paperBackdrop}
          onPaperBackdropChange={updatePaperBackdrop}
          showPathHeader={showPathHeader}
          onShowPathHeaderChange={setShowPathHeader}
          tabularNums={tabularNums}
          onTabularNumsChange={updateTabularNums}
          activeHeading={activeHeading}
          activeMarks={activeMarks}
          onSetHeadingLevel={handleSetHeadingLevel}
          onToggleMark={handleToggleMark}
          onToggleBlock={handleToggleBlock}
          revision={note.revision}
          updatedAtLabel={note.updatedAtLabel}
          locationLabel={spaceName}
          stats={noteStats}
          onInsertBlock={handleInsertBlock}
          onCopyMarkdown={() => {
            if (typeof navigator !== "undefined" && navigator.clipboard) {
              void navigator.clipboard.writeText(fullMarkdown).catch(() => {});
            }
            onNotify?.("已复制 Markdown 正文");
          }}
          onOpenHistory={() => onTabChange("history")}
        />
      </div>
    </div>
  );
}
