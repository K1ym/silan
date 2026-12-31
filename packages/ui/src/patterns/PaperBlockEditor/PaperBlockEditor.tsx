import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import {
  PAPER_SLASH_COMMANDS,
  filterSlashCommands,
  formatListBlockContent,
  inlineMarkdownToHtml,
  parseListBlockContent,
  tiptapJsonToMarkdown,
  type PaperSlashCommandSpec,
  type SlashBlockPresetId,
} from "./markdown-inline.ts";
import {
  StructuredDataTable,
  TiptapRichBlock,
  parseMarkdownTable,
  parseSurfaceSummary,
  type ActiveSlashSession,
  type RichBlockCallbacks,
} from "./PaperBlockContent.tsx";
import {
  BlockActionMenu,
  GripSixDotsGlyph,
  SelectionFormattingToolbar,
  SlashCommandMenu,
  type BlockActionMenuItem,
  type InlineFormatAction,
  type QuickTurnIntoPreset,
  type SelectionToolbarState,
} from "./PaperFloatingMenus.tsx";

export type PaperBlockKind =
  | "heading"
  | "paragraph"
  | "list"
  | "code"
  | "quote"
  | "table"
  | "divider"
  | "surface";

export type PaperBlockAuthor = "user" | "silan" | "persona";

export interface PaperBlockItem {
  readonly id: string;
  readonly kind: PaperBlockKind;
  readonly headingLevel: number | null;
  readonly content: string;
  readonly author: PaperBlockAuthor;
}

export interface PaperConflictItem {
  readonly blockId: string;
  readonly humanContent: string;
  readonly agentContent: string;
  readonly reason: string;
}

export interface PaperBlockEditorProps {
  readonly title: string;
  readonly onTitleChange: (title: string) => void;
  readonly blocks: readonly PaperBlockItem[];
  readonly onChangeBlock: (blockId: string, content: string) => void;
  readonly onAddBlock: (kind: PaperBlockKind, afterBlockId?: string) => void;
  readonly onDeleteBlock: (blockId: string) => void;
  readonly onBlocksChange?: (nextBlocks: readonly PaperBlockItem[]) => void;
  readonly conflict?: PaperConflictItem | null;
  readonly onResolveConflict?: (mode: "keep_mine" | "accept_agent" | "merge_both") => void;
  readonly onAskSilanAboutBlock?: (block: PaperBlockItem) => void;
  readonly readOnly?: boolean;
}

let localBlockCounter = 0;
function mintBlockId(): string {
  localBlockCounter += 1;
  return `blk_${Date.now().toString(36)}_${localBlockCounter.toString(36)}`;
}

function describeBlockLabel(block: PaperBlockItem): string {
  if (block.kind === "heading") {
    if (block.headingLevel === 1) return "H1";
    if (block.headingLevel === 3) return "H3";
    return "H2";
  }
  if (block.kind === "quote") return "引用";
  if (block.kind === "list") {
    const parsed = parseListBlockContent(block.content);
    if (parsed.variant === "todo") return "待办";
    if (parsed.variant === "numbered") return "编号";
    return "列表";
  }
  return "正文";
}

export function PaperBlockEditor({
  title,
  onTitleChange,
  blocks,
  onChangeBlock,
  onAddBlock,
  onDeleteBlock,
  onBlocksChange,
  conflict,
  onResolveConflict,
  onAskSilanAboutBlock,
  readOnly = false,
}: PaperBlockEditorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const editorsMapRef = useRef<Map<string, Editor>>(new Map());
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;

  const [editingSurfaceId, setEditingSurfaceId] = useState<string | null>(null);
  const [editingTableId, setEditingTableId] = useState<string | null>(null);
  const [activeMenuBlockId, setActiveMenuBlockId] = useState<string | null>(null);
  const [slashSession, setSlashSession] = useState<ActiveSlashSession | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionToolbarState | null>(null);
  const pendingFocusRef = useRef<{ blockId: string; edge: "start" | "end" } | null>(null);

  const slashSessionRef = useRef<ActiveSlashSession | null>(null);
  slashSessionRef.current = slashSession;
  const slashIdxRef = useRef(0);
  slashIdxRef.current = slashActiveIdx;

  const filteredSlashItems = useMemo(
    () => (slashSession ? filterSlashCommands(slashSession.query) : PAPER_SLASH_COMMANDS),
    [slashSession],
  );
  const filteredSlashRef = useRef(filteredSlashItems);
  filteredSlashRef.current = filteredSlashItems;

  const focusBlock = useCallback((targetId: string, edge: "start" | "end" = "start") => {
    const ed = editorsMapRef.current.get(targetId);
    if (ed && !ed.isDestroyed) {
      ed.commands.focus(edge);
      return true;
    }
    const ta = rootRef.current?.querySelector<HTMLTextAreaElement>(`[data-block-id="${targetId}"] textarea`);
    if (ta) {
      ta.focus();
      const pos = edge === "end" ? ta.value.length : 0;
      ta.setSelectionRange(pos, pos);
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (focusBlock(pending.blockId, pending.edge)) pendingFocusRef.current = null;
  }, [blocks, focusBlock]);

  useEffect(() => {
    if (!slashSession && !selectionToolbar && !activeMenuBlockId) return;
    const onDocMouseDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (activeMenuBlockId && !target.closest("[data-testid='paper-block-menu']") && !target.closest("[data-gutter-grip]")) {
        setActiveMenuBlockId(null);
      }
      if (slashSession && !target.closest("[data-testid='paper-slash-menu']") && !target.closest("[data-gutter-plus]")) {
        setSlashSession(null);
      }
      if (selectionToolbar && !target.closest("[data-testid='paper-selection-toolbar']") && !target.closest(".silan-tiptap")) {
        setSelectionToolbar(null);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [activeMenuBlockId, selectionToolbar, slashSession]);

  const commitStructuralBlocks = useCallback(
    (
      nextBlocks: PaperBlockItem[],
      fallback?: { kind?: "add" | "delete" | "update"; blockId?: string; addKind?: PaperBlockKind; afterId?: string; content?: string },
    ) => {
      if (onBlocksChange) {
        onBlocksChange(nextBlocks);
        return;
      }
      if (fallback?.kind === "delete" && fallback.blockId) onDeleteBlock(fallback.blockId);
      else if (fallback?.kind === "add" && fallback.addKind) onAddBlock(fallback.addKind, fallback.afterId);
      else if (fallback?.kind === "update" && fallback.blockId && fallback.content !== undefined) {
        onChangeBlock(fallback.blockId, fallback.content);
      }
    },
    [onAddBlock, onBlocksChange, onChangeBlock, onDeleteBlock],
  );

  const buildBlockFromPreset = useCallback(
    (preset: SlashBlockPresetId, seedBody: string, baseId?: string, author: PaperBlockAuthor = "user"): PaperBlockItem => {
      const id = baseId ?? mintBlockId();
      if (preset === "h1") return { id, kind: "heading", headingLevel: 1, content: seedBody, author };
      if (preset === "h2") return { id, kind: "heading", headingLevel: 2, content: seedBody, author };
      if (preset === "h3") return { id, kind: "heading", headingLevel: 3, content: seedBody, author };
      if (preset === "todo") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("todo", seedBody, false), author };
      if (preset === "bullet") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("bullet", seedBody), author };
      if (preset === "numbered") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("numbered", seedBody, false, 1), author };
      if (preset === "quote") return { id, kind: "quote", headingLevel: null, content: seedBody, author };
      if (preset === "code") return { id, kind: "code", headingLevel: null, content: seedBody, author };
      if (preset === "divider") return { id, kind: "divider", headingLevel: null, content: "---", author };
      if (preset === "table") {
        return {
          id,
          kind: "table",
          headingLevel: null,
          content: seedBody.includes("|") ? seedBody : "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |",
          author,
        };
      }
      return { id, kind: "paragraph", headingLevel: null, content: seedBody, author };
    },
    [],
  );

  const stripBlockBodyText = (blk: PaperBlockItem): string => {
    if (blk.kind === "list") return parseListBlockContent(blk.content).body;
    if (blk.kind === "divider") return "";
    return blk.content;
  };

  const applyPresetTransform = useCallback(
    (blockId: string, preset: SlashBlockPresetId, cleanedBody?: string) => {
      const curList = blocksRef.current;
      const idx = curList.findIndex((b) => b.id === blockId);
      if (idx === -1) return;
      const target = curList[idx]!;
      const body = cleanedBody !== undefined ? cleanedBody : stripBlockBodyText(target);

      if ((preset === "divider" || preset === "table") && body.trim().length > 0 && cleanedBody !== undefined) {
        const parsed = target.kind === "list" ? parseListBlockContent(target.content) : null;
        const updatedCurrent: PaperBlockItem = parsed
          ? { ...target, content: formatListBlockContent(parsed.variant, body.trimEnd(), parsed.checked) }
          : { ...target, content: body.trimEnd() };
        const inserted = buildBlockFromPreset(preset, "");
        const trailingPara = preset === "divider" ? [buildBlockFromPreset("paragraph", "")] : [];
        const nextBlocks = [...curList.slice(0, idx), updatedCurrent, inserted, ...trailingPara, ...curList.slice(idx + 1)];
        pendingFocusRef.current = { blockId: trailingPara[0]?.id ?? inserted.id, edge: "start" };
        commitStructuralBlocks(nextBlocks, { kind: "add", addKind: inserted.kind, afterId: blockId });
        return;
      }

      const transformed = buildBlockFromPreset(preset, body, target.id, target.author);
      const nextBlocks = [...curList];
      nextBlocks[idx] = transformed;

      if (preset === "divider") {
        const follow = buildBlockFromPreset("paragraph", "");
        nextBlocks.splice(idx + 1, 0, follow);
        pendingFocusRef.current = { blockId: follow.id, edge: "start" };
      } else {
        pendingFocusRef.current = { blockId: transformed.id, edge: "end" };
      }

      const ed = editorsMapRef.current.get(blockId);
      if (ed && !ed.isDestroyed && transformed.kind !== "code" && transformed.kind !== "table" && transformed.kind !== "divider") {
        const displayValue = transformed.kind === "list" ? parseListBlockContent(transformed.content).body : transformed.content;
        ed.commands.setContent(inlineMarkdownToHtml(displayValue), { emitUpdate: false });
      }

      commitStructuralBlocks(nextBlocks, { kind: "update", blockId: transformed.id, content: transformed.content });
    },
    [buildBlockFromPreset, commitStructuralBlocks],
  );

  const handleSelectSlashItem = useCallback(
    (item: PaperSlashCommandSpec) => {
      const session = slashSessionRef.current;
      setSlashSession(null);
      setSlashActiveIdx(0);
      if (!session) return;
      const targetBlock = blocksRef.current.find((b) => b.id === session.blockId);
      if (!targetBlock) return;

      let cleanedBody = stripBlockBodyText(targetBlock);
      const ed = editorsMapRef.current.get(session.blockId);
      if (ed && !ed.isDestroyed && session.slashDocFrom !== null && session.slashDocTo !== null) {
        const maxPos = ed.state.doc.content.size;
        const from = Math.max(1, Math.min(session.slashDocFrom, maxPos));
        const to = Math.max(from, Math.min(session.slashDocTo, maxPos));
        ed.chain().focus().deleteRange({ from, to }).run();
        cleanedBody = tiptapJsonToMarkdown(ed.getJSON());
      } else if (cleanedBody.endsWith(`/${session.query}`)) {
        cleanedBody = cleanedBody.slice(0, -(session.query.length + 1));
      }
      applyPresetTransform(session.blockId, item.id, cleanedBody);
    },
    [applyPresetTransform],
  );

  const updateSelectionToolbarFromEditor = useCallback(
    (blockId: string, ed: Editor | null) => {
      if (!ed || ed.isDestroyed || readOnly) return setSelectionToolbar(null);
      const { selection } = ed.state;
      if (selection.empty || selection.from === selection.to) return setSelectionToolbar(null);
      const targetBlock = blocksRef.current.find((b) => b.id === blockId);
      if (!targetBlock) return setSelectionToolbar(null);

      const host = rootRef.current;
      const hostRect = host?.getBoundingClientRect();
      let offsetTop = 0;
      let offsetLeft = 0;
      try {
        const startCoords = ed.view.coordsAtPos(selection.from);
        const endCoords = ed.view.coordsAtPos(selection.to);
        if (hostRect && (startCoords.top !== 0 || endCoords.top !== 0)) {
          offsetTop = Math.max(0, Math.round(Math.min(startCoords.top, endCoords.top) - hostRect.top - 42));
          const midX = (startCoords.left + endCoords.right) / 2 - hostRect.left - 130;
          offsetLeft = Math.max(0, Math.min(Math.round(midX), Math.max(0, Math.round(hostRect.width - 280))));
        }
      } catch {
        offsetTop = 0;
      }

      const linkAttrs = ed.getAttributes("link");
      setSelectionToolbar({
        blockId,
        currentBlockLabel: describeBlockLabel(targetBlock),
        offsetTop,
        offsetLeft,
        activeMarks: {
          bold: ed.isActive("bold"),
          italic: ed.isActive("italic"),
          strike: ed.isActive("strike"),
          code: ed.isActive("code"),
          linkHref: typeof linkAttrs?.href === "string" ? linkAttrs.href : null,
        },
      });
    },
    [readOnly],
  );

  const richCallbacksRef = useRef<RichBlockCallbacks>({
    onEnterSplit: () => {},
    onBackspaceAtStart: () => false,
    onFocusNeighbor: () => false,
    onSlashSessionChange: () => {},
    onSlashKeyDown: () => false,
    onSelectionChange: () => {},
    registerEditor: () => {},
  });

  richCallbacksRef.current = {
    registerEditor(blockId, ed) {
      if (ed) editorsMapRef.current.set(blockId, ed);
      else editorsMapRef.current.delete(blockId);
    },
    onSlashSessionChange(next) {
      setSlashSession((prev) => {
        if (!next) return null;
        if (!prev || prev.blockId !== next.blockId || prev.query !== next.query) setSlashActiveIdx(0);
        return next;
      });
    },
    onSlashKeyDown(key) {
      const session = slashSessionRef.current;
      if (!session) return false;
      const list = filteredSlashRef.current;
      if (key === "Escape") {
        setSlashSession(null);
        return true;
      }
      if (key === "ArrowDown") {
        if (list.length > 0) setSlashActiveIdx((idx) => (idx + 1) % list.length);
        return true;
      }
      if (key === "ArrowUp") {
        if (list.length > 0) setSlashActiveIdx((idx) => (idx - 1 + list.length) % list.length);
        return true;
      }
      if (key === "Enter") {
        const chosen = list[slashIdxRef.current] ?? list[0];
        if (chosen) {
          handleSelectSlashItem(chosen);
          return true;
        }
        setSlashSession(null);
      }
      return false;
    },
    onSelectionChange: updateSelectionToolbarFromEditor,
    onEnterSplit(blockId, beforeMd, afterMd) {
      const curList = blocksRef.current;
      const idx = curList.findIndex((b) => b.id === blockId);
      if (idx === -1) return;
      const cur = curList[idx]!;

      if (cur.kind === "list" && beforeMd.trim().length === 0 && afterMd.trim().length === 0) {
        const nextBlocks = [...curList];
        nextBlocks[idx] = { ...cur, kind: "paragraph", headingLevel: null, content: "" };
        pendingFocusRef.current = { blockId: cur.id, edge: "start" };
        commitStructuralBlocks(nextBlocks, { kind: "update", blockId: cur.id, content: "" });
        return;
      }

      const ed = editorsMapRef.current.get(blockId);
      if (ed && !ed.isDestroyed) ed.commands.setContent(inlineMarkdownToHtml(beforeMd), { emitUpdate: false });

      let updatedCurrentContent = beforeMd;
      let nextBlock: PaperBlockItem;
      if (cur.kind === "list") {
        const parsed = parseListBlockContent(cur.content);
        updatedCurrentContent = formatListBlockContent(parsed.variant, beforeMd, parsed.checked, 1);
        nextBlock = {
          id: mintBlockId(),
          kind: "list",
          headingLevel: null,
          content: formatListBlockContent(parsed.variant, afterMd, false, 2),
          author: "user",
        };
      } else {
        nextBlock = { id: mintBlockId(), kind: "paragraph", headingLevel: null, content: afterMd, author: "user" };
      }

      const nextBlocks = [...curList.slice(0, idx), { ...cur, content: updatedCurrentContent }, nextBlock, ...curList.slice(idx + 1)];
      pendingFocusRef.current = { blockId: nextBlock.id, edge: "start" };
      commitStructuralBlocks(nextBlocks, { kind: "add", addKind: nextBlock.kind, afterId: blockId });
    },
    onBackspaceAtStart(blockId, currentMd) {
      const curList = blocksRef.current;
      const idx = curList.findIndex((b) => b.id === blockId);
      if (idx === -1) return false;
      const cur = curList[idx]!;

      if (cur.kind === "heading" || cur.kind === "list" || cur.kind === "quote") {
        const nextBlocks = [...curList];
        nextBlocks[idx] = { ...cur, kind: "paragraph", headingLevel: null, content: currentMd };
        pendingFocusRef.current = { blockId: cur.id, edge: "start" };
        commitStructuralBlocks(nextBlocks, { kind: "update", blockId: cur.id, content: currentMd });
        return true;
      }

      if (currentMd.length === 0 && curList.length > 1) {
        const prev = curList[idx - 1] ?? curList[idx + 1];
        if (prev) pendingFocusRef.current = { blockId: prev.id, edge: "end" };
        commitStructuralBlocks(curList.filter((b) => b.id !== blockId), { kind: "delete", blockId });
        return true;
      }
      return false;
    },
    onFocusNeighbor(blockId, direction, edge) {
      const curList = blocksRef.current;
      const idx = curList.findIndex((b) => b.id === blockId);
      if (idx === -1) return false;
      for (let cursor = idx + direction; cursor >= 0 && cursor < curList.length; cursor += direction) {
        const cand = curList[cursor]!;
        if (cand.kind !== "divider" && focusBlock(cand.id, edge)) return true;
      }
      return false;
    },
  };

  const handleGutterPlusClick = (block: PaperBlockItem, idx: number) => {
    const hostRect = rootRef.current?.getBoundingClientRect();
    const blockEl = rootRef.current?.querySelector<HTMLElement>(`[data-block-id="${block.id}"]`);
    const blockRect = blockEl?.getBoundingClientRect();
    const offsetTop = hostRect && blockRect ? Math.max(24, Math.round(blockRect.bottom - hostRect.top + 4)) : 36;

    if (block.kind === "paragraph" && block.content.trim().length === 0) {
      focusBlock(block.id, "start");
      setSlashActiveIdx(0);
      setSlashSession({ blockId: block.id, query: "", slashDocFrom: null, slashDocTo: null, offsetTop, offsetLeft: 0 });
      return;
    }

    const newPara: PaperBlockItem = { id: mintBlockId(), kind: "paragraph", headingLevel: null, content: "", author: "user" };
    const nextBlocks = [...blocks.slice(0, idx + 1), newPara, ...blocks.slice(idx + 1)];
    pendingFocusRef.current = { blockId: newPara.id, edge: "start" };
    commitStructuralBlocks(nextBlocks, { kind: "add", addKind: "paragraph", afterId: block.id });
    setSlashActiveIdx(0);
    setSlashSession({ blockId: newPara.id, query: "", slashDocFrom: null, slashDocTo: null, offsetTop: offsetTop + 28, offsetLeft: 0 });
  };

  const handleDuplicateBlock = (block: PaperBlockItem, idx: number) => {
    const clone: PaperBlockItem = { ...block, id: mintBlockId(), author: "user" };
    pendingFocusRef.current = { blockId: clone.id, edge: "end" };
    commitStructuralBlocks([...blocks.slice(0, idx + 1), clone, ...blocks.slice(idx + 1)], {
      kind: "add",
      addKind: clone.kind,
      afterId: block.id,
    });
  };

  const handleDeleteBlock = (blockId: string, idx: number) => {
    if (blocks.length <= 1) {
      commitStructuralBlocks([{ id: blockId, kind: "paragraph", headingLevel: null, content: "", author: "user" }], {
        kind: "update",
        blockId,
        content: "",
      });
      return;
    }
    const neighbor = blocks[idx - 1] ?? blocks[idx + 1];
    if (neighbor) pendingFocusRef.current = { blockId: neighbor.id, edge: "end" };
    commitStructuralBlocks(blocks.filter((b) => b.id !== blockId), { kind: "delete", blockId });
  };

  const handleToggleMark = (mark: InlineFormatAction) => {
    if (!selectionToolbar) return;
    const ed = editorsMapRef.current.get(selectionToolbar.blockId);
    if (!ed || ed.isDestroyed) return;
    const chain = ed.chain().focus();
    if (mark === "bold") chain.toggleBold().run();
    else if (mark === "italic") chain.toggleItalic().run();
    else if (mark === "strike") chain.toggleStrike().run();
    else if (mark === "code") chain.toggleCode().run();
    updateSelectionToolbarFromEditor(selectionToolbar.blockId, ed);
  };

  const handleApplyLink = (href: string | null) => {
    if (!selectionToolbar) return;
    const ed = editorsMapRef.current.get(selectionToolbar.blockId);
    if (!ed || ed.isDestroyed) return;
    if (!href) ed.chain().focus().unsetLink().run();
    else {
      const normalized = /^(?:https?:\/\/|mailto:|\/|#)/.test(href) ? href : `https://${href}`;
      ed.chain().focus().setLink({ href: normalized }).run();
    }
    updateSelectionToolbarFromEditor(selectionToolbar.blockId, ed);
  };

  const handleToolbarTurnInto = (preset: QuickTurnIntoPreset) => {
    if (!selectionToolbar) return;
    applyPresetTransform(selectionToolbar.blockId, preset);
    setSelectionToolbar(null);
  };

  const renderAuthorBadge = (block: PaperBlockItem) => {
    if (block.author === "silan") {
      return (
        <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-accent-soft text-accent-text font-medium whitespace-nowrap shrink-0">
          Silan
        </span>
      );
    }
    if (block.author === "persona") {
      return (
        <span className="h-5 px-2 inline-flex items-center text-micro rounded-pill bg-recessed text-ink-secondary font-medium whitespace-nowrap shrink-0">
          协作者
        </span>
      );
    }
    return null;
  };

  const buildBlockMenuItems = (block: PaperBlockItem, idx: number): BlockActionMenuItem[] => {
    const items: BlockActionMenuItem[] = [
      { id: "turn-p", label: "转为正文", badgeText: "T", onSelect: () => applyPresetTransform(block.id, "paragraph") },
      { id: "turn-h1", label: "转为一级标题", badgeText: "H1", onSelect: () => applyPresetTransform(block.id, "h1") },
      { id: "turn-h2", label: "转为二级标题", badgeText: "H2", onSelect: () => applyPresetTransform(block.id, "h2") },
      { id: "turn-h3", label: "转为三级标题", badgeText: "H3", onSelect: () => applyPresetTransform(block.id, "h3") },
      { id: "turn-todo", label: "转为待办事项", icon: "checkCircle", onSelect: () => applyPresetTransform(block.id, "todo") },
      { id: "turn-bullet", label: "转为项目列表", icon: "list", onSelect: () => applyPresetTransform(block.id, "bullet") },
      { id: "turn-num", label: "转为编号列表", badgeText: "1.", onSelect: () => applyPresetTransform(block.id, "numbered") },
      { id: "turn-quote", label: "转为引用", icon: "quote", onSelect: () => applyPresetTransform(block.id, "quote") },
      { id: "turn-code", label: "转为代码块", icon: "code", onSelect: () => applyPresetTransform(block.id, "code") },
      { id: "duplicate", label: "复制此块", icon: "copy", separatorBefore: true, onSelect: () => handleDuplicateBlock(block, idx) },
    ];
    if (onAskSilanAboutBlock) {
      items.push({ id: "ask", label: "问思岚", icon: "sparkles", onSelect: () => onAskSilanAboutBlock(block) });
    }
    items.push({
      id: "delete",
      label: "删除此块",
      icon: "trash",
      danger: true,
      separatorBefore: true,
      onSelect: () => handleDeleteBlock(block.id, idx),
    });
    return items;
  };

  const numberedOrdinals = useMemo(() => {
    const map = new Map<string, number>();
    let run = 0;
    for (const blk of blocks) {
      if (blk.kind === "list" && parseListBlockContent(blk.content).variant === "numbered") {
        run += 1;
        map.set(blk.id, run);
      } else {
        run = 0;
      }
    }
    return map;
  }, [blocks]);

  return (
    <div ref={rootRef} className="relative space-y-4">
      <textarea
        rows={1}
        value={title}
        readOnly={readOnly}
        onChange={(e) => onTitleChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === "ArrowDown") && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (blocks[0]) focusBlock(blocks[0].id, "start");
          }
        }}
        placeholder="无标题"
        aria-label="文档标题"
        className="w-full bg-transparent font-editorial text-display font-semibold tracking-tight text-ink placeholder:text-ink-muted outline-none resize-none overflow-hidden field-sizing-content"
      />

      {conflict && onResolveConflict ? (
        <div className="rounded-control bg-accent-soft p-4 space-y-3">
          <div className="flex items-center gap-2 text-caption font-semibold text-accent-text">
            <Icon name="alert" size="sm" />
            <span>检测到同步改写分歧 · 已保留你的手改</span>
          </div>
          <p className="text-caption text-ink-secondary">{conflict.reason}</p>
          <div className="grid sm:grid-cols-2 gap-3 text-caption">
            <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
              <div className="font-medium text-accent-text">你的版本</div>
              <div className="text-ink whitespace-pre-wrap">{conflict.humanContent}</div>
            </div>
            <div className="rounded-control bg-surface p-3 space-y-1" style={{ boxShadow: "var(--shadow-card)" }}>
              <div className="font-medium text-ink-secondary">Silan 建议</div>
              <div className="text-ink whitespace-pre-wrap">{conflict.agentContent}</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" size="xs" onClick={() => onResolveConflict("keep_mine")}>保留我的</Button>
            <Button variant="secondary" size="xs" onClick={() => onResolveConflict("accept_agent")}>采用 Silan</Button>
            <Button variant="primary" size="xs" onClick={() => onResolveConflict("merge_both")}>合并两版</Button>
          </div>
        </div>
      ) : null}

      {selectionToolbar && !readOnly ? (
        <SelectionFormattingToolbar
          state={selectionToolbar}
          onToggleMark={handleToggleMark}
          onApplyLink={handleApplyLink}
          onTurnInto={handleToolbarTurnInto}
          onAskSilan={
            onAskSilanAboutBlock
              ? () => {
                  const target = blocks.find((b) => b.id === selectionToolbar.blockId);
                  if (!target) return;
                  const ed = editorsMapRef.current.get(selectionToolbar.blockId);
                  const selectedSlice =
                    ed && !ed.isDestroyed
                      ? ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to, " ").trim()
                      : "";
                  onAskSilanAboutBlock(selectedSlice ? { ...target, content: selectedSlice } : target);
                  setSelectionToolbar(null);
                }
              : undefined
          }
        />
      ) : null}

      {slashSession && !readOnly ? (
        <SlashCommandMenu
          items={filteredSlashItems}
          activeIndex={slashActiveIdx}
          anchor={{ offsetTop: slashSession.offsetTop, offsetLeft: slashSession.offsetLeft }}
          query={slashSession.query}
          onHoverIndex={setSlashActiveIdx}
          onSelect={handleSelectSlashItem}
        />
      ) : null}

      <div className="space-y-1">
        {blocks.map((block, idx) => {
          const isSilanBlock = block.author !== "user";
          const isCardBlock = block.kind === "table" || block.kind === "surface";
          const isMenuActive = activeMenuBlockId === block.id;

          return (
            <div
              key={block.id}
              data-block-id={block.id}
              data-block-kind={block.kind}
              className={cn("group relative rounded-sm py-1 transition-colors", isMenuActive && "bg-accent-soft")}
            >
              {!readOnly ? (
                <div
                  className={cn(
                    "flex items-center gap-1 absolute right-0 -top-6 sm:right-auto sm:-left-12 sm:top-1 z-20 select-none transition-opacity",
                    isMenuActive ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                  )}
                >
                  <button
                    type="button"
                    data-gutter-plus="true"
                    aria-label="在下方插入块"
                    title="点击插入内容块"
                    onClick={() => handleGutterPlusClick(block, idx)}
                    className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <Icon name="plus" size="sm" />
                  </button>
                  <div className="relative">
                    <button
                      type="button"
                      data-gutter-grip="true"
                      aria-label="块操作菜单"
                      aria-haspopup="menu"
                      aria-expanded={isMenuActive}
                      title="转换、复制或删除此块"
                      onClick={() => setActiveMenuBlockId((cur) => (cur === block.id ? null : block.id))}
                      className={cn(
                        "size-6 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer",
                        isMenuActive ? "bg-accent-soft text-accent-text" : "text-ink-muted hover:text-ink hover:bg-surface-hover",
                      )}
                    >
                      <GripSixDotsGlyph />
                    </button>
                    {isMenuActive ? (
                      <BlockActionMenu items={buildBlockMenuItems(block, idx)} onClose={() => setActiveMenuBlockId(null)} />
                    ) : null}
                  </div>
                </div>
              ) : null}

              {!isCardBlock && isSilanBlock ? <div className="mb-1 flex items-center gap-2">{renderAuthorBadge(block)}</div> : null}

              {block.kind === "divider" ? (
                <div className="py-3"><hr className="border-t border-hairline" /></div>
              ) : block.kind === "surface" ? (
                (() => {
                  const parsed = parseSurfaceSummary(block.content);
                  const isEditing = editingSurfaceId === block.id;
                  return (
                    <div className="my-2 rounded-control bg-recessed p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Icon name="wrench" size="sm" className="text-accent shrink-0" />
                          <span className="text-ui font-semibold text-ink truncate">{parsed?.title ?? "个人工具"}</span>
                          {renderAuthorBadge(block)}
                        </div>
                        {!readOnly ? (
                          <Button variant="ghost" size="xs" onClick={() => setEditingSurfaceId(isEditing ? null : block.id)}>
                            {isEditing ? "完成" : "编辑配置"}
                          </Button>
                        ) : null}
                      </div>
                      {!isEditing && parsed && parsed.rows.length > 0 ? (
                        <div className="divide-y divide-hairline">
                          {parsed.rows.map(([k, v]) => (
                            <div key={k} className="py-2 flex items-baseline justify-between gap-4 text-caption">
                              <span className="text-ink-muted shrink-0">{k}</span>
                              <span className="text-ink font-medium text-right tabular-nums">{v}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <textarea
                          value={block.content}
                          readOnly={readOnly}
                          onChange={(e) => onChangeBlock(block.id, e.target.value)}
                          rows={Math.min(10, Math.max(3, block.content.split("\n").length))}
                          aria-label="交互工具块配置"
                          className="w-full rounded-sm bg-code p-3 text-micro text-ink outline-none resize-y"
                          style={{ fontFamily: "var(--font-mono)" }}
                        />
                      )}
                    </div>
                  );
                })()
              ) : block.kind === "table" ? (
                (() => {
                  const rows = parseMarkdownTable(block.content);
                  const isEditing = editingTableId === block.id || !rows;
                  return (
                    <div className="my-2 rounded-control bg-surface border border-hairline overflow-hidden">
                      {!readOnly || isSilanBlock ? (
                        <div className="px-3 py-1 flex items-center justify-between gap-2 text-micro text-ink-muted border-b border-hairline">
                          <div className="flex items-center gap-2">{renderAuthorBadge(block)}</div>
                          {!readOnly && rows ? (
                            <button
                              type="button"
                              onClick={() => setEditingTableId(isEditing ? null : block.id)}
                              className="text-accent-text hover:underline cursor-pointer whitespace-nowrap px-2 py-1 shrink-0"
                            >
                              {isEditing ? "预览" : "编辑"}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {isEditing ? (
                        <textarea
                          value={block.content}
                          readOnly={readOnly}
                          onChange={(e) => onChangeBlock(block.id, e.target.value)}
                          rows={Math.min(10, Math.max(3, block.content.split("\n").length))}
                          aria-label="表格内容"
                          className="w-full p-3 text-micro text-ink bg-surface outline-none resize-y"
                          style={{ fontFamily: "var(--font-mono)" }}
                        />
                      ) : (
                        <StructuredDataTable rows={rows} />
                      )}
                    </div>
                  );
                })()
              ) : block.kind === "heading" ? (
                <TiptapRichBlock
                  blockId={block.id}
                  value={block.content}
                  placeholder={block.headingLevel === 1 ? "一级标题" : block.headingLevel === 3 ? "三级标题" : "二级标题"}
                  readOnly={readOnly}
                  containerRef={rootRef}
                  callbacksRef={richCallbacksRef}
                  onChange={(next) => onChangeBlock(block.id, next)}
                  className={cn(
                    "font-semibold text-ink text-pretty tracking-tight",
                    block.headingLevel === 1 ? "text-display pt-4 pb-1" : block.headingLevel === 3 ? "text-heading pt-2" : "text-title pt-3",
                  )}
                />
              ) : block.kind === "list" ? (
                (() => {
                  const parsedList = parseListBlockContent(block.content);
                  const ordinal = numberedOrdinals.get(block.id) ?? 1;
                  return (
                    <div className="flex items-start gap-2">
                      {parsedList.variant === "todo" ? (
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={parsedList.checked}
                          aria-label={parsedList.checked ? "标为未完成" : "标为已完成"}
                          disabled={readOnly}
                          onClick={() => onChangeBlock(block.id, formatListBlockContent("todo", parsedList.body, !parsedList.checked))}
                          className={cn(
                            "mt-1 size-4 rounded-xs border inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                            parsedList.checked ? "bg-accent border-accent text-accent-fg" : "border-strong bg-surface hover:border-accent",
                          )}
                        >
                          {parsedList.checked ? <Icon name="check" size={12} strokeWidth={2} /> : null}
                        </button>
                      ) : parsedList.variant === "numbered" ? (
                        <span className="w-5 pt-0 text-body text-ink-muted tabular-nums text-right shrink-0 select-none">{ordinal}.</span>
                      ) : (
                        <span className="w-4 pt-0 text-body text-ink-secondary text-center shrink-0 select-none">•</span>
                      )}
                      <TiptapRichBlock
                        blockId={block.id}
                        value={parsedList.body}
                        placeholder={parsedList.variant === "todo" ? "待办事项" : parsedList.variant === "numbered" ? "列表项" : "要点"}
                        readOnly={readOnly}
                        containerRef={rootRef}
                        callbacksRef={richCallbacksRef}
                        onChange={(nextBody) => onChangeBlock(block.id, formatListBlockContent(parsedList.variant, nextBody, parsedList.checked, ordinal))}
                        className={cn("text-body text-pretty", parsedList.variant === "todo" && parsedList.checked ? "line-through text-ink-muted" : "text-ink")}
                      />
                    </div>
                  );
                })()
              ) : block.kind === "code" ? (
                <div className="my-1 rounded-control bg-code border border-hairline p-3">
                  <textarea
                    value={block.content}
                    readOnly={readOnly}
                    aria-label="代码块内容"
                    placeholder="输入代码…"
                    onChange={(e) => onChangeBlock(block.id, e.target.value)}
                    rows={Math.min(14, Math.max(3, block.content.split("\n").length))}
                    className="w-full bg-transparent text-caption text-ink placeholder:text-ink-muted outline-none resize-y"
                    style={{ fontFamily: "var(--font-mono)" }}
                  />
                </div>
              ) : block.kind === "quote" ? (
                <div className="my-1 rounded-control bg-callout px-4 py-3">
                  <TiptapRichBlock
                    blockId={block.id}
                    value={block.content}
                    placeholder="引述或重点摘要…"
                    readOnly={readOnly}
                    containerRef={rootRef}
                    callbacksRef={richCallbacksRef}
                    onChange={(next) => onChangeBlock(block.id, next)}
                    className="w-full text-body text-ink-secondary text-pretty"
                  />
                </div>
              ) : (
                <TiptapRichBlock
                  blockId={block.id}
                  value={block.content}
                  placeholder={idx === 0 && blocks.length === 1 ? "输入「/」呼出内容块命令，或直接开始书写…" : ""}
                  readOnly={readOnly}
                  containerRef={rootRef}
                  callbacksRef={richCallbacksRef}
                  onChange={(next) => onChangeBlock(block.id, next)}
                  className="text-body text-ink text-pretty"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
