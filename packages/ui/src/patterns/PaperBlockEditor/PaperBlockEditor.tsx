import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
  buildTransformedBlockFromInputRule, matchEnterBlockInputRule, matchLiveBlockInputRule,
  restoreBlockFromInputRuleUndo, type InputRuleMatch, type InputRuleUndoRecord,
} from "./block-input-rules.ts";
import {
  buildBlockActionMenuItems, buildBlockFromPreset, buildDragGhostLabel, computeContiguousBlockSelection,
  computeDropSlotFromPointerY, deleteSelectedBlocksWithFallback, describeBlockLabel,
  exceedsBlockDragSlop, mintBlockId, moveBlockByDirection, pushStructuralUndoSnapshot,
  reorderBlocksForDrop, serializeBlocksToMarkdown, stripBlockBodyText, type BlockLayoutMetric,
} from "./block-selection-drag.ts";
import {
  PAPER_SLASH_COMMANDS, filterSlashCommands, formatListBlockContent, inlineMarkdownToHtml,
  parseListBlockContent, tiptapJsonToMarkdown, type PaperSlashCommandSpec, type SlashBlockPresetId,
} from "./markdown-inline.ts";
import type { ActiveSlashSession, RichBlockCallbacks } from "./PaperBlockContent.tsx";
import { PaperBlockRow } from "./PaperBlockRow.tsx";
import {
  SelectionFormattingToolbar, SlashCommandMenu, type BlockActionMenuItem,
  type InlineFormatAction, type QuickTurnIntoPreset, type SelectionToolbarState,
} from "./PaperFloatingMenus.tsx";
import { PaperConflictBanner } from "./PaperSpecialBlocks.tsx";

export type PaperBlockKind =
  | "heading" | "paragraph" | "list" | "code" | "quote" | "table" | "divider" | "surface";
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

interface ActiveDragVisualState {
  readonly draggedIds: ReadonlySet<string>;
  readonly dropIndex: number;
  readonly indicatorTopPx: number;
  readonly ghostLeftPx: number;
  readonly ghostTopPx: number;
  readonly ghostLabel: string;
}

export function PaperBlockEditor({
  title, onTitleChange, blocks, onChangeBlock, onAddBlock, onDeleteBlock, onBlocksChange,
  conflict, onResolveConflict, onAskSilanAboutBlock, readOnly = false,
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
  const [isTypingQuiet, setIsTypingQuiet] = useState(false);
  const [selectedBlockIds, setSelectedBlockIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dragVisual, setDragVisual] = useState<ActiveDragVisualState | null>(null);

  const selectedBlockIdsRef = useRef<ReadonlySet<string>>(selectedBlockIds);
  selectedBlockIdsRef.current = selectedBlockIds;
  const selectionAnchorIdRef = useRef<string | null>(blocks[0]?.id ?? null);
  const inputRuleUndoRef = useRef<InputRuleUndoRecord | null>(null);
  const undoStackRef = useRef<Array<readonly PaperBlockItem[]>>([]);
  const structuralUndoArmedRef = useRef(false);
  const handledGripPointerClickRef = useRef(false);
  const pendingFocusRef = useRef<{ blockId: string; edge: "start" | "end"; charOffset?: number } | null>(null);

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

  const focusBlock = useCallback((targetId: string, edge: "start" | "end" = "start", charOffset?: number) => {
    selectionAnchorIdRef.current = targetId;
    const ed = editorsMapRef.current.get(targetId);
    if (ed && !ed.isDestroyed) {
      if (typeof charOffset === "number" && charOffset >= 0) {
        const doc = ed.state.doc;
        const maxPos = doc.content.size;
        let targetPos = Math.max(1, maxPos - 1);
        for (let pos = 1; pos <= maxPos; pos += 1) {
          if (doc.textBetween(0, pos, "\n", "\0").length >= charOffset) { targetPos = pos; break; }
        }
        ed.chain().focus().setTextSelection(targetPos).run();
      } else {
        ed.commands.focus(edge);
      }
      return true;
    }
    const ta = rootRef.current?.querySelector<HTMLTextAreaElement>(`[data-block-id="${targetId}"] textarea`);
    if (ta) {
      ta.focus();
      const pos = typeof charOffset === "number" ? Math.min(ta.value.length, Math.max(0, charOffset)) : edge === "end" ? ta.value.length : 0;
      ta.setSelectionRange(pos, pos);
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending && focusBlock(pending.blockId, pending.edge, pending.charOffset)) pendingFocusRef.current = null;
  }, [blocks, focusBlock]);

  useEffect(() => {
    if (!slashSession && !selectionToolbar && !activeMenuBlockId && selectedBlockIds.size === 0) return;
    const onDocMouseDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (activeMenuBlockId && !target.closest("[data-testid='paper-block-menu']") && !target.closest("[data-gutter-grip]")) setActiveMenuBlockId(null);
      if (slashSession && !target.closest("[data-testid='paper-slash-menu']") && !target.closest("[data-gutter-plus]")) setSlashSession(null);
      if (selectionToolbar && !target.closest("[data-testid='paper-selection-toolbar']") && !target.closest(".silan-tiptap")) setSelectionToolbar(null);
      if (selectedBlockIds.size > 0 && !target.closest("[data-gutter-grip]")) setSelectedBlockIds(new Set());
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [activeMenuBlockId, selectedBlockIds.size, selectionToolbar, slashSession]);

  const commitStructuralBlocks = useCallback(
    (
      nextBlocks: PaperBlockItem[],
      fallback?: { kind?: "add" | "delete" | "update"; blockId?: string; addKind?: PaperBlockKind; afterId?: string; content?: string },
    ) => {
      if (onBlocksChange) return onBlocksChange(nextBlocks);
      if (fallback?.kind === "delete" && fallback.blockId) onDeleteBlock(fallback.blockId);
      else if (fallback?.kind === "add" && fallback.addKind) onAddBlock(fallback.addKind, fallback.afterId);
      else if (fallback?.kind === "update" && fallback.blockId && fallback.content !== undefined) onChangeBlock(fallback.blockId, fallback.content);
    },
    [onAddBlock, onBlocksChange, onChangeBlock, onDeleteBlock],
  );

  const recordStructuralSnapshot = useCallback(() => {
    undoStackRef.current = pushStructuralUndoSnapshot(undoStackRef.current, blocksRef.current);
    structuralUndoArmedRef.current = true;
  }, []);

  const applyInputRuleTransformation = useCallback((blockId: string, rule: InputRuleMatch): boolean => {
    const curList = blocksRef.current;
    const idx = curList.findIndex((b) => b.id === blockId);
    if (idx === -1) return false;
    const source = curList[idx]!;
    const prevListVariant = source.kind === "list" ? parseListBlockContent(source.content).variant : undefined;

    if (rule.targetKind === "divider") {
      const dividerBlock: PaperBlockItem = { ...source, kind: "divider", headingLevel: null, content: "---" };
      const followPara = buildBlockFromPreset("paragraph", rule.restBody);
      const nextBlocks = [...curList.slice(0, idx), dividerBlock, followPara, ...curList.slice(idx + 1)];
      inputRuleUndoRef.current = {
        blockId: followPara.id, rawPrefix: rule.rawPrefix, previousKind: source.kind,
        previousHeadingLevel: source.headingLevel, previousListVariant: prevListVariant, createdDividerId: dividerBlock.id,
      };
      pendingFocusRef.current = { blockId: followPara.id, edge: "start", charOffset: 0 };
      commitStructuralBlocks(nextBlocks, { kind: "add", addKind: "paragraph", afterId: blockId });
      return true;
    }

    const transformed = buildTransformedBlockFromInputRule(source, rule);
    const nextBlocks = [...curList];
    nextBlocks[idx] = transformed;
    inputRuleUndoRef.current = {
      blockId: transformed.id, rawPrefix: rule.rawPrefix, previousKind: source.kind,
      previousHeadingLevel: source.headingLevel, previousListVariant: prevListVariant,
    };
    const ed = editorsMapRef.current.get(blockId);
    if (ed && !ed.isDestroyed && transformed.kind !== "code") {
      ed.commands.setContent(inlineMarkdownToHtml(rule.restBody), { emitUpdate: false });
    }
    pendingFocusRef.current = { blockId: transformed.id, edge: "start", charOffset: 0 };
    commitStructuralBlocks(nextBlocks, { kind: "update", blockId: transformed.id, content: transformed.content });
    return true;
  }, [commitStructuralBlocks]);

  const applyPresetTransform = useCallback((blockId: string, preset: SlashBlockPresetId, cleanedBody?: string) => {
    inputRuleUndoRef.current = null;
    const curList = blocksRef.current;
    const idx = curList.findIndex((b) => b.id === blockId);
    if (idx === -1) return;
    const target = curList[idx]!;
    const body = cleanedBody !== undefined ? cleanedBody : stripBlockBodyText(target);

    if (cleanedBody !== undefined && body.trim().length > 0) {
      const trimmedPrefix = body.trimEnd();
      const parsed = target.kind === "list" ? parseListBlockContent(target.content) : null;
      const updatedCurrent: PaperBlockItem = parsed
        ? { ...target, content: formatListBlockContent(parsed.variant, trimmedPrefix, parsed.checked) }
        : { ...target, content: trimmedPrefix };
      const ed = editorsMapRef.current.get(blockId);
      if (ed && !ed.isDestroyed) ed.commands.setContent(inlineMarkdownToHtml(trimmedPrefix), { emitUpdate: false });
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
  }, [commitStructuralBlocks]);

  const handleSelectSlashItem = useCallback((item: PaperSlashCommandSpec) => {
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
  }, [applyPresetTransform]);

  const updateSelectionToolbarFromEditor = useCallback((blockId: string, ed: Editor | null) => {
    if (!ed || ed.isDestroyed || readOnly || selectedBlockIdsRef.current.size > 0) return setSelectionToolbar(null);
    const { selection } = ed.state;
    if (selection.empty || selection.from === selection.to) return setSelectionToolbar(null);
    const targetBlock = blocksRef.current.find((b) => b.id === blockId);
    if (!targetBlock) return setSelectionToolbar(null);

    const hostRect = rootRef.current?.getBoundingClientRect();
    const blockIdx = blocksRef.current.findIndex((b) => b.id === blockId);
    let offsetTop = blockIdx === 0 ? 76 : 0;
    let offsetLeft = 0;
    try {
      const startCoords = ed.view.coordsAtPos(selection.from);
      const endCoords = ed.view.coordsAtPos(selection.to);
      if (hostRect && (startCoords.top !== 0 || endCoords.top !== 0)) {
        const selTop = Math.min(startCoords.top, endCoords.top);
        const selBottom = Math.max(startCoords.bottom, endCoords.bottom);
        const titleEl = rootRef.current?.querySelector<HTMLElement>('[aria-label="文档标题"]');
        const titleBottomRel = titleEl ? titleEl.getBoundingClientRect().bottom - hostRect.top : 64;
        const nearTop = blockIdx === 0 || selTop - hostRect.top - 46 < titleBottomRel || selTop < 120;
        offsetTop = nearTop ? Math.max(0, Math.round(selBottom - hostRect.top + 8)) : Math.max(0, Math.round(selTop - hostRect.top - 44));
        const midX = (startCoords.left + endCoords.right) / 2 - hostRect.left - 130;
        offsetLeft = Math.max(0, Math.min(Math.round(midX), Math.max(0, Math.round(hostRect.width - 280))));
      }
    } catch { offsetTop = blockIdx === 0 ? 76 : 0; }

    const linkAttrs = ed.getAttributes("link");
    setSelectionToolbar({
      blockId, currentBlockLabel: describeBlockLabel(targetBlock), offsetTop, offsetLeft,
      activeMarks: {
        bold: ed.isActive("bold"), italic: ed.isActive("italic"), strike: ed.isActive("strike"),
        code: ed.isActive("code"), linkHref: typeof linkAttrs?.href === "string" ? linkAttrs.href : null,
      },
    });
  }, [readOnly]);

  const handleUserBlockBodyEdit = useCallback((blockId: string, nextContent: string) => {
    if (inputRuleUndoRef.current?.blockId === blockId) inputRuleUndoRef.current = null;
    structuralUndoArmedRef.current = false;
    onChangeBlock(blockId, nextContent);
  }, [onChangeBlock]);

  const tryUndoRecentInputRule = useCallback((blockId: string, currentBodyMd: string): boolean => {
    const undoRec = inputRuleUndoRef.current;
    if (!undoRec || undoRec.blockId !== blockId) return false;
    inputRuleUndoRef.current = null;

    const curList = blocksRef.current;
    if (undoRec.createdDividerId) {
      const divIdx = curList.findIndex((b) => b.id === undoRec.createdDividerId);
      const followIdx = curList.findIndex((b) => b.id === blockId);
      if (divIdx !== -1 && followIdx !== -1) {
        const divBlock = curList[divIdx]!;
        const restored = restoreBlockFromInputRuleUndo(divBlock, currentBodyMd, undoRec);
        const nextBlocks = curList.filter((b) => b.id !== blockId).map((b) => (b.id === divBlock.id ? restored : b));
        pendingFocusRef.current = { blockId: restored.id, edge: "end", charOffset: undoRec.rawPrefix.length };
        commitStructuralBlocks(nextBlocks, { kind: "update", blockId: restored.id, content: restored.content });
        return true;
      }
    }

    const idx = curList.findIndex((b) => b.id === blockId);
    if (idx === -1) return false;
    const restored = restoreBlockFromInputRuleUndo(curList[idx]!, currentBodyMd, undoRec);
    const nextBlocks = [...curList];
    nextBlocks[idx] = restored;

    const ed = editorsMapRef.current.get(blockId);
    if (ed && !ed.isDestroyed && restored.kind !== "code") {
      const displayBody = restored.kind === "list" ? parseListBlockContent(restored.content).body : restored.content;
      ed.commands.setContent(inlineMarkdownToHtml(displayBody), { emitUpdate: false });
    }
    pendingFocusRef.current = { blockId: restored.id, edge: "end", charOffset: undoRec.rawPrefix.length };
    commitStructuralBlocks(nextBlocks, { kind: "update", blockId: restored.id, content: restored.content });
    return true;
  }, [commitStructuralBlocks]);

  const richCallbacksRef = useRef<RichBlockCallbacks>({
    onEnterSplit: () => {}, onBackspaceAtStart: () => false, onFocusNeighbor: () => false,
    onLiveInputRule: () => false, onSlashSessionChange: () => {}, onSlashKeyDown: () => false,
    onSelectionChange: () => {}, registerEditor: () => {},
  });

  richCallbacksRef.current = {
    registerEditor(blockId, ed) { if (ed) editorsMapRef.current.set(blockId, ed); else editorsMapRef.current.delete(blockId); },
    onLiveInputRule(blockId, nextMd, textBeforeCaret, prevMd) {
      const target = blocksRef.current.find((b) => b.id === blockId);
      if (!target) return false;
      const match = matchLiveBlockInputRule({ block: target, nextMarkdown: nextMd, textBeforeCaret, previousMarkdown: prevMd });
      return match ? applyInputRuleTransformation(blockId, match) : false;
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
      if (key === "Escape") { setSlashSession(null); return true; }
      if (key === "ArrowDown") { if (list.length > 0) setSlashActiveIdx((idx) => (idx + 1) % list.length); return true; }
      if (key === "ArrowUp") { if (list.length > 0) setSlashActiveIdx((idx) => (idx - 1 + list.length) % list.length); return true; }
      if (key === "Enter") {
        const chosen = list[slashIdxRef.current] ?? list[0];
        if (chosen) { handleSelectSlashItem(chosen); return true; }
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
      const enterRule = matchEnterBlockInputRule(cur, beforeMd, afterMd);
      if (enterRule && applyInputRuleTransformation(blockId, enterRule)) return;

      inputRuleUndoRef.current = null;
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
        nextBlock = { id: mintBlockId(), kind: "list", headingLevel: null, content: formatListBlockContent(parsed.variant, afterMd, false, 2), author: "user" };
      } else {
        nextBlock = { id: mintBlockId(), kind: "paragraph", headingLevel: null, content: afterMd, author: "user" };
      }
      const nextBlocks = [...curList.slice(0, idx), { ...cur, content: updatedCurrentContent }, nextBlock, ...curList.slice(idx + 1)];
      pendingFocusRef.current = { blockId: nextBlock.id, edge: "start" };
      commitStructuralBlocks(nextBlocks, { kind: "add", addKind: nextBlock.kind, afterId: blockId });
    },
    onBackspaceAtStart(blockId, currentMd) {
      if (tryUndoRecentInputRule(blockId, currentMd)) return true;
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
      if (cur.kind === "paragraph" && currentMd.length > 0 && idx > 0) {
        const prev = curList[idx - 1]!;
        if (prev.kind === "paragraph" || prev.kind === "heading" || prev.kind === "list" || prev.kind === "quote") {
          const prevEd = editorsMapRef.current.get(prev.id);
          const prevParsed = prev.kind === "list" ? parseListBlockContent(prev.content) : null;
          const prevBody = prevParsed ? prevParsed.body : prev.content;
          const boundaryCharOffset = prevEd && !prevEd.isDestroyed
            ? prevEd.state.doc.textBetween(0, prevEd.state.doc.content.size, "\n", "\0").length
            : prevBody.replace(/[*_`~]/g, "").length;
          const mergedBody = `${prevBody}${currentMd}`;
          const mergedContent = prevParsed ? formatListBlockContent(prevParsed.variant, mergedBody, prevParsed.checked) : mergedBody;
          if (prevEd && !prevEd.isDestroyed) prevEd.commands.setContent(inlineMarkdownToHtml(mergedBody), { emitUpdate: false });
          pendingFocusRef.current = { blockId: prev.id, edge: "end", charOffset: boundaryCharOffset };
          commitStructuralBlocks([...curList.slice(0, idx - 1), { ...prev, content: mergedContent }, ...curList.slice(idx + 1)]);
          return true;
        }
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

  const collectBlockLayoutMetrics = useCallback((): BlockLayoutMetric[] => {
    const host = rootRef.current;
    if (!host) return [];
    const metrics: BlockLayoutMetric[] = [];
    host.querySelectorAll<HTMLElement>("[data-block-id]").forEach((node, idx) => {
      const id = node.dataset.blockId;
      if (!id) return;
      const rect = node.getBoundingClientRect();
      const hasRealRect = rect.height > 0 || rect.top !== 0 || rect.bottom !== 0;
      const top = hasRealRect ? rect.top : idx * 36;
      metrics.push({ id, top, bottom: hasRealRect ? rect.bottom : top + 32 });
    });
    return metrics;
  }, []);

  const handleGripPointerDown = (e: React.PointerEvent<HTMLButtonElement>, block: PaperBlockItem) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault();
    handledGripPointerClickRef.current = false;

    const startX = e.clientX;
    const startY = e.clientY;
    const shiftPressed = e.shiftKey;
    const pointerId = e.pointerId;
    const btnEl = e.currentTarget;
    try { btnEl.setPointerCapture?.(pointerId); } catch { /* virtual pointer */ }

    let isDragging = false;
    let latestDropIndex = blocksRef.current.findIndex((b) => b.id === block.id);
    const activeDraggedIds: ReadonlySet<string> =
      selectedBlockIdsRef.current.has(block.id) && selectedBlockIdsRef.current.size > 1
        ? new Set(selectedBlockIdsRef.current)
        : new Set([block.id]);

    const onPointerMoveWindow = (ev: PointerEvent) => {
      if (!isDragging && !exceedsBlockDragSlop(startX, startY, ev.clientX, ev.clientY)) return;
      if (!isDragging) {
        isDragging = true;
        setActiveMenuBlockId(null);
        setSlashSession(null);
        setSelectionToolbar(null);
      }
      const hostRect = rootRef.current?.getBoundingClientRect();
      const slot = computeDropSlotFromPointerY(collectBlockLayoutMetrics(), ev.clientY);
      latestDropIndex = slot.dropIndex;
      setDragVisual({
        draggedIds: activeDraggedIds, dropIndex: slot.dropIndex,
        indicatorTopPx: Math.max(0, Math.round(slot.indicatorViewportY - (hostRect?.top ?? 0))),
        ghostLeftPx: Math.max(0, Math.round(ev.clientX - (hostRect?.left ?? 0) + 12)),
        ghostTopPx: Math.max(0, Math.round(ev.clientY - (hostRect?.top ?? 0) - 14)),
        ghostLabel: buildDragGhostLabel(block, activeDraggedIds.size),
      });
    };

    const cleanupListeners = () => {
      window.removeEventListener("pointermove", onPointerMoveWindow);
      window.removeEventListener("pointerup", onPointerUpWindow);
      window.removeEventListener("pointercancel", onPointerCancelWindow);
      try { btnEl.releasePointerCapture?.(pointerId); } catch { /* ignore */ }
    };

    const onPointerUpWindow = () => {
      cleanupListeners();
      handledGripPointerClickRef.current = true;
      window.setTimeout(() => { handledGripPointerClickRef.current = false; }, 0);

      if (!isDragging) {
        if (shiftPressed) {
          setSelectedBlockIds(computeContiguousBlockSelection(blocksRef.current, selectionAnchorIdRef.current, block.id));
          setActiveMenuBlockId(null);
          rootRef.current?.focus({ preventScroll: true });
        } else {
          selectionAnchorIdRef.current = block.id;
          setSelectedBlockIds(new Set());
          setActiveMenuBlockId((cur) => (cur === block.id ? null : block.id));
        }
        return;
      }
      setDragVisual(null);
      const reordered = reorderBlocksForDrop(blocksRef.current, activeDraggedIds, latestDropIndex);
      if (reordered) { recordStructuralSnapshot(); commitStructuralBlocks(reordered); }
    };

    const onPointerCancelWindow = () => { cleanupListeners(); setDragVisual(null); };
    window.addEventListener("pointermove", onPointerMoveWindow);
    window.addEventListener("pointerup", onPointerUpWindow);
    window.addEventListener("pointercancel", onPointerCancelWindow);
  };

  const handleGripClickFallback = (e: React.MouseEvent<HTMLButtonElement>, block: PaperBlockItem) => {
    if (handledGripPointerClickRef.current) { handledGripPointerClickRef.current = false; return; }
    if (e.shiftKey) {
      setSelectedBlockIds(computeContiguousBlockSelection(blocksRef.current, selectionAnchorIdRef.current, block.id));
      setActiveMenuBlockId(null);
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    selectionAnchorIdRef.current = block.id;
    setSelectedBlockIds(new Set());
    setActiveMenuBlockId((cur) => (cur === block.id ? null : block.id));
  };

  const handleMoveSingleBlock = useCallback((blockId: string, direction: -1 | 1) => {
    const moved = moveBlockByDirection(blocksRef.current, blockId, direction);
    if (!moved) return false;
    recordStructuralSnapshot();
    pendingFocusRef.current = { blockId, edge: "end" };
    commitStructuralBlocks(moved);
    return true;
  }, [commitStructuralBlocks, recordStructuralSnapshot]);

  const copySelectedBlocksToClipboard = useCallback((clipboardData?: DataTransfer | null) => {
    if (selectedBlockIdsRef.current.size === 0) return;
    const selected = blocksRef.current.filter((b) => selectedBlockIdsRef.current.has(b.id));
    if (selected.length === 0) return;
    const md = serializeBlocksToMarkdown(selected);
    clipboardData?.setData("text/plain", md);
    if (typeof navigator !== "undefined") void navigator.clipboard?.writeText(md);
  }, []);

  const handleRootKeyDownCapture = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const lowerKey = e.key.toLowerCase();
    const targetEl = e.target as HTMLElement | null;

    if (!mod && !e.altKey && !activeMenuBlockId && (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter")) {
      if (!isTypingQuiet) setIsTypingQuiet(true);
    }

    if (!readOnly && mod && !e.shiftKey && !e.altKey && lowerKey === "z" && structuralUndoArmedRef.current && undoStackRef.current.length > 0) {
      e.preventDefault(); e.stopPropagation();
      const previousBlocks = undoStackRef.current[undoStackRef.current.length - 1]!;
      undoStackRef.current = undoStackRef.current.slice(0, -1);
      structuralUndoArmedRef.current = undoStackRef.current.length > 0;
      setSelectedBlockIds(new Set());
      if (previousBlocks[0]) pendingFocusRef.current = { blockId: previousBlocks[0].id, edge: "start" };
      commitStructuralBlocks([...previousBlocks]);
      return;
    }

    if (selectedBlockIds.size > 0) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSelectedBlockIds(new Set()); return; }
      if (mod && !e.shiftKey && !e.altKey && lowerKey === "a") {
        e.preventDefault(); e.stopPropagation();
        setSelectedBlockIds(new Set(blocksRef.current.map((b) => b.id)));
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && lowerKey === "c") {
        e.preventDefault(); e.stopPropagation(); copySelectedBlocksToClipboard(); return;
      }
      if (!readOnly && (e.key === "Backspace" || e.key === "Delete")) {
        e.preventDefault(); e.stopPropagation();
        recordStructuralSnapshot();
        const { nextBlocks, focusBlockId } = deleteSelectedBlocksWithFallback(
          blocksRef.current, selectedBlockIds, () => buildBlockFromPreset("paragraph", ""),
        );
        setSelectedBlockIds(new Set());
        pendingFocusRef.current = { blockId: focusBlockId, edge: "start" };
        commitStructuralBlocks(nextBlocks);
        return;
      }
    }

    if (targetEl?.getAttribute("aria-label") === "文档标题") return;
    const activeBlockId = targetEl?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
    if (!activeBlockId) return;

    if (!readOnly && e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault(); e.stopPropagation();
      handleMoveSingleBlock(activeBlockId, e.key === "ArrowUp" ? -1 : 1);
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && lowerKey === "a") {
      if (targetEl instanceof HTMLTextAreaElement) {
        const len = targetEl.value.length;
        const alreadyAll = len === 0 || (targetEl.selectionStart === 0 && targetEl.selectionEnd === len);
        e.preventDefault(); e.stopPropagation();
        if (!alreadyAll) targetEl.setSelectionRange(0, len);
        else { setSelectionToolbar(null); setSelectedBlockIds(new Set(blocksRef.current.map((b) => b.id))); rootRef.current?.focus({ preventScroll: true }); }
        return;
      }
      const ed = editorsMapRef.current.get(activeBlockId);
      if (ed && !ed.isDestroyed) {
        const fullText = ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n", "\0");
        const selText = ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to, "\n", "\0");
        const alreadyAll = fullText.length === 0 || selText.length >= fullText.length;
        e.preventDefault(); e.stopPropagation();
        if (!alreadyAll) { ed.commands.selectAll(); updateSelectionToolbarFromEditor(activeBlockId, ed); }
        else { setSelectionToolbar(null); setSelectedBlockIds(new Set(blocksRef.current.map((b) => b.id))); rootRef.current?.focus({ preventScroll: true }); }
      }
    }
  };

  const handleGutterPlusClick = (block: PaperBlockItem, idx: number) => {
    const hostRect = rootRef.current?.getBoundingClientRect();
    const blockRect = rootRef.current?.querySelector<HTMLElement>(`[data-block-id="${block.id}"]`)?.getBoundingClientRect();
    const offsetTop = hostRect && blockRect ? Math.max(24, Math.round(blockRect.bottom - hostRect.top + 4)) : 36;
    if (block.kind === "paragraph" && block.content.trim().length === 0) {
      focusBlock(block.id, "start");
      setSlashActiveIdx(0);
      setSlashSession({ blockId: block.id, query: "", slashDocFrom: null, slashDocTo: null, offsetTop, offsetLeft: 0 });
      return;
    }
    const newPara = buildBlockFromPreset("paragraph", "");
    pendingFocusRef.current = { blockId: newPara.id, edge: "start" };
    commitStructuralBlocks([...blocks.slice(0, idx + 1), newPara, ...blocks.slice(idx + 1)], { kind: "add", addKind: "paragraph", afterId: block.id });
    setSlashActiveIdx(0);
    setSlashSession({ blockId: newPara.id, query: "", slashDocFrom: null, slashDocTo: null, offsetTop: offsetTop + 28, offsetLeft: 0 });
  };

  const handleDeleteBlock = (blockId: string, idx: number) => {
    recordStructuralSnapshot();
    if (blocks.length <= 1) {
      commitStructuralBlocks([{ id: blockId, kind: "paragraph", headingLevel: null, content: "", author: "user" }], { kind: "update", blockId, content: "" });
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
    else ed.chain().focus().setLink({ href: /^(?:https?:\/\/|mailto:|\/|#)/.test(href) ? href : `https://${href}` }).run();
    updateSelectionToolbarFromEditor(selectionToolbar.blockId, ed);
  };

  const buildBlockMenuItems = (block: PaperBlockItem, idx: number): BlockActionMenuItem[] =>
    buildBlockActionMenuItems({
      block, index: idx, total: blocks.length,
      onTransform: (preset) => applyPresetTransform(block.id, preset),
      onDuplicate: () => {
        const clone: PaperBlockItem = { ...block, id: mintBlockId(), author: "user" };
        pendingFocusRef.current = { blockId: clone.id, edge: "end" };
        commitStructuralBlocks([...blocks.slice(0, idx + 1), clone, ...blocks.slice(idx + 1)], { kind: "add", addKind: clone.kind, afterId: block.id });
      },
      onMove: (dir) => { handleMoveSingleBlock(block.id, dir); },
      onAskSilan: onAskSilanAboutBlock ? () => onAskSilanAboutBlock(block) : undefined,
      onDelete: () => handleDeleteBlock(block.id, idx),
    });

  const numberedOrdinals = useMemo(() => {
    const map = new Map<string, number>();
    let run = 0;
    for (const blk of blocks) {
      if (blk.kind === "list" && parseListBlockContent(blk.content).variant === "numbered") { run += 1; map.set(blk.id, run); }
      else run = 0;
    }
    return map;
  }, [blocks]);

  const handlePaperTailClick = () => {
    if (readOnly) return;
    const last = blocks[blocks.length - 1];
    if (!last) {
      const created = buildBlockFromPreset("paragraph", "");
      pendingFocusRef.current = { blockId: created.id, edge: "start" };
      commitStructuralBlocks([created], { kind: "add", addKind: "paragraph" });
      return;
    }
    if (last.kind === "paragraph" || last.kind === "heading" || last.kind === "list" || last.kind === "quote" || last.kind === "code") {
      focusBlock(last.id, "end");
      return;
    }
    const trailing = buildBlockFromPreset("paragraph", "");
    pendingFocusRef.current = { blockId: trailing.id, edge: "start" };
    commitStructuralBlocks([...blocks, trailing], { kind: "add", addKind: "paragraph", afterId: last.id });
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-typing-quiet={isTypingQuiet ? "true" : "false"}
      onPointerMove={() => { if (isTypingQuiet) setIsTypingQuiet(false); }}
      onKeyDownCapture={handleRootKeyDownCapture}
      onCopy={(e) => { if (selectedBlockIds.size > 0) { e.preventDefault(); copySelectedBlocksToClipboard(e.clipboardData); } }}
      className="relative flex-1 flex flex-col outline-none"
    >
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
        className="w-full mb-5 bg-transparent font-editorial text-paper-title font-medium tracking-tight text-ink placeholder:text-ink-muted outline-none resize-none overflow-hidden field-sizing-content"
      />

      {conflict && onResolveConflict ? <PaperConflictBanner conflict={conflict} onResolveConflict={onResolveConflict} /> : null}

      {selectionToolbar && !readOnly ? (
        <SelectionFormattingToolbar
          state={selectionToolbar}
          onToggleMark={handleToggleMark}
          onApplyLink={handleApplyLink}
          onTurnInto={(preset: QuickTurnIntoPreset) => { applyPresetTransform(selectionToolbar.blockId, preset); setSelectionToolbar(null); }}
          onAskSilan={
            onAskSilanAboutBlock
              ? () => {
                  const target = blocks.find((b) => b.id === selectionToolbar.blockId);
                  if (!target) return;
                  const ed = editorsMapRef.current.get(selectionToolbar.blockId);
                  const selectedSlice = ed && !ed.isDestroyed ? ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to, " ").trim() : "";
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

      {dragVisual ? (
        <>
          <div
            data-testid="paper-drop-indicator"
            data-drop-index={dragVisual.dropIndex}
            aria-hidden="true"
            className="absolute inset-x-0 z-30 h-[2px] rounded-pill bg-accent pointer-events-none"
            style={{ top: `${dragVisual.indicatorTopPx}px` }}
          >
            <span className="absolute -left-1 -top-[2px] w-[6px] h-[6px] rounded-pill bg-accent" />
          </div>
          <div
            data-testid="paper-drag-ghost"
            aria-hidden="true"
            className="absolute z-40 rounded-sm bg-surface/90 px-2.5 py-1 text-micro font-medium text-ink pointer-events-none select-none whitespace-nowrap"
            style={{ top: `${dragVisual.ghostTopPx}px`, left: `${dragVisual.ghostLeftPx}px`, boxShadow: "var(--shadow-popover)" }}
          >
            {dragVisual.ghostLabel}
          </div>
        </>
      ) : null}

      <div className="space-y-1">
        {blocks.map((block, idx) => (
          <PaperBlockRow
            key={block.id}
            block={block}
            index={idx}
            totalBlocks={blocks.length}
            readOnly={readOnly}
            isMenuActive={activeMenuBlockId === block.id}
            isMultiSelected={selectedBlockIds.has(block.id)}
            isBeingDragged={dragVisual?.draggedIds.has(block.id) ?? false}
            isTypingQuiet={isTypingQuiet}
            isEditingSurface={editingSurfaceId === block.id}
            isEditingTable={editingTableId === block.id}
            numberedOrdinal={numberedOrdinals.get(block.id) ?? 1}
            containerRef={rootRef}
            callbacksRef={richCallbacksRef}
            menuItems={buildBlockMenuItems(block, idx)}
            onFocusBlockRow={(id) => { selectionAnchorIdRef.current = id; }}
            onGutterPlusClick={() => handleGutterPlusClick(block, idx)}
            onGripPointerDown={(e) => handleGripPointerDown(e, block)}
            onGripClickFallback={(e) => handleGripClickFallback(e, block)}
            onCloseMenu={() => setActiveMenuBlockId(null)}
            onToggleSurfaceEdit={() => setEditingSurfaceId(editingSurfaceId === block.id ? null : block.id)}
            onToggleTableEdit={() => setEditingTableId(editingTableId === block.id ? null : block.id)}
            onEditBlockContent={(next) => handleUserBlockBodyEdit(block.id, next)}
            onCodeBackspaceAtStart={() => {
              if (tryUndoRecentInputRule(block.id, block.content)) return true;
              if (block.content.length === 0) { applyPresetTransform(block.id, "paragraph", ""); return true; }
              return false;
            }}
          />
        ))}
      </div>

      {!readOnly ? <div data-testid="paper-sheet-tail-zone" aria-hidden="true" onClick={handlePaperTailClick} className="flex-1 min-h-[160px] w-full cursor-text" /> : null}
    </div>
  );
}
