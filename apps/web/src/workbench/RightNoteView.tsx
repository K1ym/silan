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
  type DiffHunk,
  type EditorLabels,
  type NoteCoAuthorTab,
} from "@silan/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { NoteEditOperationInput } from "../transport/types.ts";
import {
  CRAFT_PAPER_BACKDROPS,
  CraftNoteInspector,
  type CraftPaperBackdrop,
  type CraftPaperFont,
} from "./CraftNoteInspector.tsx";
import type { WorkbenchNoteBlock, WorkbenchNoteItem } from "./types.ts";

export interface RightNoteViewProps {
  note: WorkbenchNoteItem;
  spaceName: string;
  isOfflineDemo: boolean;
  inspectorOpen: boolean;
  onToggleInspector: (open?: boolean) => void;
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

interface ProseSegment {
  readonly type: "prose";
  readonly key: string;
  readonly blocks: readonly WorkbenchNoteBlock[];
  readonly afterBlockId?: string;
  readonly initialMarkdown: string;
}

interface SurfaceSegment {
  readonly type: "surface";
  readonly key: string;
  readonly block: WorkbenchNoteBlock;
}

type NoteSegment = ProseSegment | SurfaceSegment;

function normalizeMd(md: string): string {
  return md.replace(/\r\n/g, "\n").trim();
}

function serializeProseBlocks(blocks: readonly WorkbenchNoteBlock[]): string {
  return blocks
    .map((block) => {
      if (block.kind === "heading") {
        const clean = block.content.replace(/^#{1,6}\s+/, "").trim();
        return `## ${clean}`;
      }
      if (block.kind === "list") {
        return block.content
          .split("\n")
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return "";
            if (/^([-*+]|\d+\.)\s/.test(trimmed)) return trimmed;
            return `- ${trimmed}`;
          })
          .filter(Boolean)
          .join("\n");
      }
      return block.content;
    })
    .filter((chunk) => chunk.trim().length > 0)
    .join("\n\n");
}

function parseMarkdownBlocks(
  markdown: string,
): Array<{ kind: "heading" | "paragraph" | "list"; content: string }> {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const chunks: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const joined = buf.join("\n").trim();
    if (joined) chunks.push(joined);
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence && trimmed === "") {
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();

  return chunks.map((chunk) => {
    const chunkLines = chunk.split("\n");
    if (chunkLines.length === 1 && /^#{1,6}\s+/.test(chunkLines[0]!)) {
      return {
        kind: "heading",
        content: chunkLines[0]!.replace(/^#{1,6}\s+/, "").trim(),
      };
    }
    const isList = chunkLines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l));
    if (isList) {
      return { kind: "list", content: chunk };
    }
    return { kind: "paragraph", content: chunk };
  });
}

function partitionNoteBlocks(blocks: readonly WorkbenchNoteBlock[]): NoteSegment[] {
  const segments: NoteSegment[] = [];
  let proseBuf: WorkbenchNoteBlock[] = [];
  let segIndex = 0;
  let lastBlockId: string | undefined;

  const flushProse = (afterId: string | undefined) => {
    if (proseBuf.length === 0) return;
    segments.push({
      type: "prose",
      key: `prose_${segIndex}`,
      blocks: proseBuf,
      afterBlockId: afterId,
      initialMarkdown: serializeProseBlocks(proseBuf),
    });
    segIndex += 1;
    proseBuf = [];
  };

  let segmentStartAfterId: string | undefined;
  for (const block of blocks) {
    if (block.kind === "surface") {
      flushProse(segmentStartAfterId);
      segments.push({
        type: "surface",
        key: `surface_${block.id}`,
        block,
      });
      lastBlockId = block.id;
      segmentStartAfterId = block.id;
    } else {
      if (proseBuf.length === 0) {
        segmentStartAfterId = lastBlockId;
      }
      proseBuf.push(block);
      lastBlockId = block.id;
    }
  }
  flushProse(segmentStartAfterId);

  if (!segments.some((s) => s.type === "prose")) {
    segments.unshift({
      type: "prose",
      key: "prose_empty",
      blocks: [],
      afterBlockId: undefined,
      initialMarkdown: "",
    });
  }

  return segments;
}

function buildInitialDraftMap(segments: readonly NoteSegment[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const seg of segments) {
    if (seg.type === "prose") {
      map[seg.key] = seg.initialMarkdown;
    }
  }
  return map;
}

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

export function RightNoteView({
  note,
  spaceName,
  isOfflineDemo,
  inspectorOpen,
  onToggleInspector,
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

  const handleSave = () => {
    if (!isDirty) return;
    const ops: NoteEditOperationInput[] = [];

    for (const seg of segments) {
      if (seg.type !== "prose") continue;
      const currentMd = drafts[seg.key] ?? "";
      const baseMd = baselineDrafts[seg.key] ?? "";
      if (normalizeMd(currentMd) === normalizeMd(baseMd)) continue;

      const parsed = parseMarkdownBlocks(currentMd);
      const orig = seg.blocks;
      const sharedLen = Math.min(orig.length, parsed.length);

      for (let i = 0; i < sharedLen; i += 1) {
        const prevBlock = orig[i]!;
        const nextBlock = parsed[i]!;
        if (prevBlock.content !== nextBlock.content || prevBlock.kind !== nextBlock.kind) {
          ops.push({
            op: "update",
            blockId: prevBlock.id,
            kind: nextBlock.kind,
            content: nextBlock.content,
          });
        }
      }

      if (parsed.length > orig.length) {
        const afterBlockId = orig.length > 0 ? orig[orig.length - 1]!.id : seg.afterBlockId;
        for (let i = orig.length; i < parsed.length; i += 1) {
          const nextBlock = parsed[i]!;
          ops.push({
            op: "insert",
            afterBlockId,
            kind: nextBlock.kind,
            content: nextBlock.content,
          });
        }
      } else if (parsed.length < orig.length) {
        for (let i = parsed.length; i < orig.length; i += 1) {
          ops.push({
            op: "delete",
            blockId: orig[i]!.id,
          });
        }
      }
    }

    if (ops.length === 0) {
      const fresh = buildInitialDraftMap(segments);
      setBaselineDrafts(fresh);
      setDrafts(fresh);
      setCapturedBaseRevision(null);
      return;
    }

    saveSubmittedRef.current = true;
    onSaveOperations(ops, capturedBaseRevision ?? note.revision);
  };

  const handleDiscard = () => {
    const fresh = buildInitialDraftMap(segments);
    setBaselineDrafts(fresh);
    setDrafts(fresh);
    setCapturedBaseRevision(null);
    onNotify?.("已放弃未保存的纸面修改");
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
      {/* Clean Craft-style quiet note subheader (no cluttered toolbar) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/65 bg-background px-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-1" role="tablist" aria-label="笔记视图切换">
            {(
              [
                { id: "body", label: "纸面正文" },
                { id: "history", label: "版本历史" },
              ] as const
            ).map((sub) => {
              const selected = note.activeTab === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onTabChange(sub.id)}
                  className={`cursor-pointer rounded-md px-2 py-1 text-xs transition-colors ${
                    selected
                      ? "bg-fill-active font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {sub.label}
                </button>
              );
            })}
          </div>
          <span className="hidden truncate font-mono text-[11px] tabular-nums text-muted-foreground sm:inline">
            v{note.revision}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isDirty ? (
            <>
              <Button size="sm" variant="ghost" onClick={handleDiscard}>
                放弃
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-save-note-btn=""
                onClick={handleSave}
              >
                保存更改
              </Button>
            </>
          ) : null}

          <IconButton
            size="sm"
            variant={inspectorOpen ? "secondary" : "ghost"}
            aria-label={inspectorOpen ? "收起纸面检查器" : "展开纸面检查器"}
            aria-pressed={inspectorOpen}
            tooltip={inspectorOpen ? "收起检查器" : "纸面检查器"}
            data-craft-inspector-toggle=""
            onClick={() => onToggleInspector()}
          >
            <Icon name="sliders" size="xs" />
          </IconButton>
        </div>
      </div>

      {/* Main split: Atmospheric Craft paper sheet + collapsible Craft RightInspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {note.activeTab === "history" ? (
          <div
            className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto bg-background p-5"
            data-note-history=""
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-sm font-semibold text-foreground">
                修订快照 · {note.title}
              </h2>
              <span className="font-mono text-xs text-muted-foreground">
                当前第 {note.revision} 版
              </span>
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
            className={`flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 transition-colors sm:p-6 ${activeBackdrop.className}`}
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

            {/* Real 409 revision_conflict three-way merge using low-chroma DiffPreview */}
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

                <DiffPreview
                  title="本机手改 vs 服务端新版"
                  metaLabel={`v${note.conflict409.baseRevision} → v${note.conflict409.currentRevision}`}
                  hunks={conflictHunks}
                  defaultView="inline"
                  onDecision={(hunkId, decision) => {
                    onResolveConflict(
                      hunkId,
                      decision === "kept" ? "kept_human" : "accepted_agent",
                    );
                  }}
                />

                {/* Clean unified per-block resolution bar directly beneath DiffPreview (zero raw block IDs) */}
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

            {/* Floating Craft rounded white/dark paper page */}
            <article
              data-craft-paper=""
              className={`mx-auto flex w-full flex-1 flex-col rounded-2xl bg-background px-6 py-6 shadow-md transition-all sm:px-8 sm:py-7 dark:border dark:border-white/8 dark:bg-card ${
                paperWidth === "wide" ? "max-w-3xl" : "max-w-xl"
              } ${
                paperFont === "mono" ? "font-mono" : paperFont === "serif" ? "font-serif" : ""
              }`}
            >
              {showPathHeader ? (
                <div className="mb-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <Icon name="folder" size="xs" />
                    <span className="truncate">{spaceName}</span>
                    <span aria-hidden="true">/</span>
                    <span className="shrink-0 text-foreground">动态笔记</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5">
                    <Icon name="lock" size="xs" />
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
                          <div className="flex items-center gap-1.5">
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
                              <span className="min-w-10 text-center font-mono text-xs tabular-nums text-foreground">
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
                            <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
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
                <span className="tabular-nums">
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

        <CraftNoteInspector
          open={inspectorOpen}
          onClose={() => onToggleInspector(false)}
          paperWidth={paperWidth}
          onPaperWidthChange={updatePaperWidth}
          paperFont={paperFont}
          onPaperFontChange={updatePaperFont}
          paperBackdrop={paperBackdrop}
          onPaperBackdropChange={updatePaperBackdrop}
          showPathHeader={showPathHeader}
          onShowPathHeaderChange={setShowPathHeader}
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
          onNotify={onNotify}
        />
      </div>
    </div>
  );
}
