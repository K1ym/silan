import { useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import type { CanvasDocument, ModelGatewayConfig, NoteDocument, Space } from "@silan/contracts";
import type { SilanMentionItem } from "@silan/ui/ai";
import type {
  BotItem,
  ModelCatalogEntry,
  ModelsStatusProviderView,
  SpaceMountRootView,
} from "../transport/api.ts";

export const SHELL_LAYOUT_STORAGE_KEY = "silan.shell.layout.v1";

export const DEFAULT_LEFT_RAIL_W = 248;
export const MIN_LEFT_RAIL_W = 200;
export const MAX_LEFT_RAIL_W = 380;
export const SNAP_COLLAPSE_LEFT_W = 132;

export const DEFAULT_RIGHT_RAIL_W = 324;
export const MIN_RIGHT_RAIL_W = 280;
export const MAX_RIGHT_RAIL_W = 520;
export const SNAP_CLOSE_RIGHT_W = 180;

export const DEFAULT_RIGHT_SPLIT_PCT = 50;
export const MIN_RIGHT_SPLIT_PCT = 24;
export const MAX_RIGHT_SPLIT_PCT = 76;
export const SHORT_WINDOW_ACCORDION_HEIGHT = 460;

export interface ShellLayoutPrefs {
  readonly leftRailWidth: number;
  readonly rightRailWidth: number;
  readonly rightSplitPct: number;
  readonly sidebarCollapsed: boolean;
}

const DEFAULT_SHELL_LAYOUT: ShellLayoutPrefs = {
  leftRailWidth: DEFAULT_LEFT_RAIL_W,
  rightRailWidth: DEFAULT_RIGHT_RAIL_W,
  rightSplitPct: DEFAULT_RIGHT_SPLIT_PCT,
  sidebarCollapsed: false,
};

export function clampLeftRailWidth(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_LEFT_RAIL_W;
  return Math.round(Math.min(MAX_LEFT_RAIL_W, Math.max(MIN_LEFT_RAIL_W, px)));
}

export function clampRightRailWidth(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_RIGHT_RAIL_W;
  return Math.round(Math.min(MAX_RIGHT_RAIL_W, Math.max(MIN_RIGHT_RAIL_W, px)));
}

export function clampRightSplitPct(pct: number): number {
  if (!Number.isFinite(pct)) return DEFAULT_RIGHT_SPLIT_PCT;
  return Math.round(Math.min(MAX_RIGHT_SPLIT_PCT, Math.max(MIN_RIGHT_SPLIT_PCT, pct)) * 10) / 10;
}

export function loadShellLayoutPrefs(): ShellLayoutPrefs {
  if (typeof window === "undefined") return DEFAULT_SHELL_LAYOUT;
  try {
    const raw = localStorage.getItem(SHELL_LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_SHELL_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<ShellLayoutPrefs>;
    return {
      leftRailWidth:
        typeof parsed.leftRailWidth === "number"
          ? clampLeftRailWidth(parsed.leftRailWidth)
          : DEFAULT_LEFT_RAIL_W,
      rightRailWidth:
        typeof parsed.rightRailWidth === "number"
          ? clampRightRailWidth(parsed.rightRailWidth)
          : DEFAULT_RIGHT_RAIL_W,
      rightSplitPct:
        typeof parsed.rightSplitPct === "number"
          ? clampRightSplitPct(parsed.rightSplitPct)
          : DEFAULT_RIGHT_SPLIT_PCT,
      sidebarCollapsed: parsed.sidebarCollapsed === true,
    };
  } catch {
    return DEFAULT_SHELL_LAYOUT;
  }
}

export function saveShellLayoutPrefs(patch: Partial<ShellLayoutPrefs>): ShellLayoutPrefs {
  const prev = loadShellLayoutPrefs();
  const next: ShellLayoutPrefs = {
    leftRailWidth:
      patch.leftRailWidth !== undefined ? clampLeftRailWidth(patch.leftRailWidth) : prev.leftRailWidth,
    rightRailWidth:
      patch.rightRailWidth !== undefined ? clampRightRailWidth(patch.rightRailWidth) : prev.rightRailWidth,
    rightSplitPct:
      patch.rightSplitPct !== undefined ? clampRightSplitPct(patch.rightSplitPct) : prev.rightSplitPct,
    sidebarCollapsed:
      patch.sidebarCollapsed !== undefined ? Boolean(patch.sidebarCollapsed) : prev.sidebarCollapsed,
  };
  try {
    localStorage.setItem(SHELL_LAYOUT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore private-mode / quota failures
  }
  return next;
}

export function useShellResizableLayout(onSnapCloseRightSidebar: () => void) {
  const initialRef = useRef(loadShellLayoutPrefs());
  const [leftRailWidth, setLeftRailWidth] = useState(initialRef.current.leftRailWidth);
  const [rightRailWidth, setRightRailWidth] = useState(initialRef.current.rightRailWidth);
  const [rightSplitPct, setRightSplitPct] = useState(initialRef.current.rightSplitPct);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialRef.current.sidebarCollapsed);

  const leftDragStartRef = useRef(leftRailWidth);
  const rightDragStartRef = useRef(rightRailWidth);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((v) => {
      const next = !v;
      saveShellLayoutPrefs({ sidebarCollapsed: next });
      return next;
    });
  }, []);

  const shellCssVars = useMemo(
    () =>
      ({
        "--left-rail-w": `${leftRailWidth}px`,
        "--right-rail-w": `${rightRailWidth}px`,
        "--right-split-ratio": `${rightSplitPct}%`,
      }) as CSSProperties,
    [leftRailWidth, rightRailWidth, rightSplitPct],
  );

  const leftSplitterHandlers = useMemo(
    () => ({
      onDragStart: () => {
        leftDragStartRef.current = leftRailWidth;
      },
      onDragDelta: (delta: number) => {
        const raw = leftDragStartRef.current + delta;
        if (raw < SNAP_COLLAPSE_LEFT_W) {
          setSidebarCollapsed(true);
          saveShellLayoutPrefs({ sidebarCollapsed: true });
          return;
        }
        setLeftRailWidth(clampLeftRailWidth(raw));
      },
      onDragEnd: (delta: number) => {
        const raw = leftDragStartRef.current + delta;
        if (raw < SNAP_COLLAPSE_LEFT_W) {
          setSidebarCollapsed(true);
          saveShellLayoutPrefs({ sidebarCollapsed: true });
          return;
        }
        const nextW = clampLeftRailWidth(raw);
        setLeftRailWidth(nextW);
        saveShellLayoutPrefs({ leftRailWidth: nextW, sidebarCollapsed: false });
      },
      onDoubleClickReset: () => {
        setLeftRailWidth(DEFAULT_LEFT_RAIL_W);
        saveShellLayoutPrefs({ leftRailWidth: DEFAULT_LEFT_RAIL_W });
      },
    }),
    [leftRailWidth],
  );

  const rightSplitterHandlers = useMemo(
    () => ({
      onDragStart: () => {
        rightDragStartRef.current = rightRailWidth;
      },
      onDragDelta: (delta: number) => {
        const raw = rightDragStartRef.current - delta;
        if (raw < SNAP_CLOSE_RIGHT_W) {
          onSnapCloseRightSidebar();
          return;
        }
        setRightRailWidth(clampRightRailWidth(raw));
      },
      onDragEnd: (delta: number) => {
        const raw = rightDragStartRef.current - delta;
        if (raw < SNAP_CLOSE_RIGHT_W) {
          onSnapCloseRightSidebar();
          return;
        }
        const nextW = clampRightRailWidth(raw);
        setRightRailWidth(nextW);
        saveShellLayoutPrefs({ rightRailWidth: nextW });
      },
      onDoubleClickReset: () => {
        setRightRailWidth(DEFAULT_RIGHT_RAIL_W);
        saveShellLayoutPrefs({ rightRailWidth: DEFAULT_RIGHT_RAIL_W });
      },
    }),
    [onSnapCloseRightSidebar, rightRailWidth],
  );

  const handleSplitRatioChange = useCallback((pct: number) => {
    setRightSplitPct(pct);
    saveShellLayoutPrefs({ rightSplitPct: pct });
  }, []);

  const handleSplitRatioReset = useCallback(() => {
    setRightSplitPct(DEFAULT_RIGHT_SPLIT_PCT);
    saveShellLayoutPrefs({ rightSplitPct: DEFAULT_RIGHT_SPLIT_PCT });
  }, []);

  return {
    sidebarCollapsed,
    toggleSidebarCollapsed,
    rightSplitPct,
    handleSplitRatioChange,
    handleSplitRatioReset,
    shellCssVars,
    leftSplitterHandlers,
    rightSplitterHandlers,
  };
}

export interface ParsedMarkdownNoteBlock {
  readonly kind: "heading" | "paragraph" | "list" | "quote" | "code" | "table" | "divider";
  readonly content: string;
  readonly headingLevel?: number | null;
}

function cleanInlineMarkdownForTitle(raw: string): string {
  return raw
    .replace(/^#+\s*/, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractNoteTitleFromMarkdown(markdown: string, fallback = "沉淀笔记"): string {
  const lines = markdown.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return fallback;

  const headingLine = lines.find((l) => /^#{1,3}\s+\S/.test(l));
  if (headingLine) {
    const cleaned = cleanInlineMarkdownForTitle(headingLine);
    if (cleaned) return cleaned.length > 28 ? `${cleaned.slice(0, 27)}…` : cleaned;
  }

  const firstTextLine = lines.find((l) => !l.startsWith("```")) ?? lines[0]!;
  const cleanedFirst = cleanInlineMarkdownForTitle(firstTextLine.replace(/^[-*>]\s+/, ""));
  if (!cleanedFirst) return fallback;
  const firstSentence = cleanedFirst.split(/[。！？.!?\n]/)[0]?.trim() || cleanedFirst;
  return firstSentence.length > 28 ? `${firstSentence.slice(0, 27)}…` : firstSentence;
}

export function markdownToNotePayload(
  markdown: string,
  explicitTitle?: string,
): {
  readonly title: string;
  readonly blocks: ParsedMarkdownNoteBlock[];
} {
  const title = explicitTitle?.trim() || extractNoteTitleFromMarkdown(markdown);
  const rawLines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ParsedMarkdownNoteBlock[] = [];
  let idx = 0;

  while (idx < rawLines.length) {
    const line = rawLines[idx] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      idx += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      idx += 1;
      while (idx < rawLines.length && !(rawLines[idx] ?? "").trim().startsWith("```")) {
        codeLines.push(rawLines[idx] ?? "");
        idx += 1;
      }
      if (idx < rawLines.length) idx += 1;
      blocks.push({ kind: "code", content: codeLines.join("\n"), headingLevel: null });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, Math.max(1, headingMatch[1]!.length));
      const headingText = headingMatch[2]!.trim();
      if (blocks.length === 0 && cleanInlineMarkdownForTitle(headingText) === title) {
        idx += 1;
        continue;
      }
      blocks.push({ kind: "heading", headingLevel: level, content: headingText });
      idx += 1;
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ kind: "divider", content: "", headingLevel: null });
      idx += 1;
      continue;
    }

    if (
      trimmed.startsWith("|") &&
      idx + 1 < rawLines.length &&
      /^\|?[\s:-]+\|[\s|:-]*$/.test((rawLines[idx + 1] ?? "").trim())
    ) {
      const tableLines: string[] = [];
      while (idx < rawLines.length && (rawLines[idx] ?? "").trim().startsWith("|")) {
        tableLines.push((rawLines[idx] ?? "").trim());
        idx += 1;
      }
      blocks.push({ kind: "table", content: tableLines.join("\n"), headingLevel: null });
      continue;
    }

    if (/^(?:[-*+]|\d+\.)\s+/.test(trimmed)) {
      blocks.push({ kind: "list", content: trimmed, headingLevel: null });
      idx += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (idx < rawLines.length && (rawLines[idx] ?? "").trim().startsWith(">")) {
        quoteLines.push((rawLines[idx] ?? "").trim().replace(/^>\s?/, ""));
        idx += 1;
      }
      blocks.push({ kind: "quote", content: quoteLines.join("\n"), headingLevel: null });
      continue;
    }

    const paraLines: string[] = [trimmed];
    idx += 1;
    while (idx < rawLines.length) {
      const next = (rawLines[idx] ?? "").trim();
      if (
        !next ||
        next.startsWith("```") ||
        /^(#{1,3})\s+/.test(next) ||
        /^(?:---+|\*\*\*+|___+)$/.test(next) ||
        (next.startsWith("|") &&
          idx + 1 < rawLines.length &&
          /^\|?[\s:-]+\|[\s|:-]*$/.test((rawLines[idx + 1] ?? "").trim())) ||
        /^(?:[-*+]|\d+\.)\s+/.test(next) ||
        next.startsWith(">")
      ) {
        break;
      }
      paraLines.push(next);
      idx += 1;
    }
    blocks.push({ kind: "paragraph", content: paraLines.join("\n"), headingLevel: null });
  }

  if (blocks.length === 0) {
    blocks.push({ kind: "paragraph", content: markdown.trim(), headingLevel: null });
  }

  return { title, blocks };
}

export interface PromptCascadeModelItem {
  readonly id: string;
  readonly label: string;
  readonly reasoning?: boolean;
}

export interface PromptCascadeProviderItem {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
  readonly isCustomGateway?: boolean;
  readonly models: readonly PromptCascadeModelItem[];
}

const PROVIDER_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google Gemini",
  gemini: "Google Gemini",
  qwen: "通义千问 Qwen",
  xai: "xAI",
  openrouter: "OpenRouter",
  ollama: "Ollama 本地",
};

function formatProviderLabel(providerId: string): string {
  const lower = providerId.toLowerCase();
  return PROVIDER_DISPLAY_LABELS[lower] ?? providerId;
}

export function buildPromptCascadeProviders(input: {
  readonly statusProviders?: readonly ModelsStatusProviderView[];
  readonly catalog: readonly ModelCatalogEntry[];
  readonly customGateways: readonly ModelGatewayConfig[];
  readonly configuredMap: Readonly<Record<string, boolean>>;
}): PromptCascadeProviderItem[] {
  const byId = new Map<string, PromptCascadeProviderItem>();

  if (input.statusProviders && input.statusProviders.length > 0) {
    for (const p of input.statusProviders) {
      byId.set(p.providerId, {
        id: p.providerId,
        label: p.label,
        configured: p.configured,
        isCustomGateway: p.isCustomGateway,
        models: p.models,
      });
    }
  } else {
    const grouped = new Map<string, PromptCascadeModelItem[]>();
    for (const entry of input.catalog) {
      if (entry.modelType !== "chat") continue;
      const pid = entry.providerFamily.trim();
      if (!pid) continue;
      const list = grouped.get(pid) ?? [];
      if (!list.some((m) => m.id === entry.id)) {
        list.push({
          id: entry.id,
          label: entry.displayName || entry.id,
          reasoning: /reasoner|r1|thinking|o1|o3/i.test(entry.id),
        });
      }
      grouped.set(pid, list);
    }

    const fallbackBuiltin: ReadonlyArray<{
      readonly id: string;
      readonly models: readonly PromptCascadeModelItem[];
    }> = [
      {
        id: "deepseek",
        models: [
          { id: "deepseek-chat", label: "DeepSeek Chat" },
          { id: "deepseek-reasoner", label: "DeepSeek Reasoner", reasoning: true },
        ],
      },
      {
        id: "anthropic",
        models: [
          { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", reasoning: true },
          { id: "claude-haiku-3-5", label: "Claude Haiku 3.5" },
        ],
      },
      {
        id: "openai",
        models: [
          { id: "gpt-4.1", label: "GPT-4.1" },
          { id: "o3-mini", label: "o3-mini", reasoning: true },
        ],
      },
    ];

    for (const fb of fallbackBuiltin) {
      if (!grouped.has(fb.id)) grouped.set(fb.id, [...fb.models]);
    }

    for (const [pid, models] of grouped) {
      if (models.length === 0) continue;
      byId.set(pid, {
        id: pid,
        label: formatProviderLabel(pid),
        configured: input.configuredMap[pid] ?? false,
        models,
      });
    }
  }

  for (const gw of input.customGateways) {
    if (!gw.enabled) continue;
    const models: PromptCascadeModelItem[] = gw.models.map((m) => ({
      id: m.id,
      label: m.name || m.id,
      reasoning: m.reasoning,
    }));
    if (models.length === 0) continue;
    byId.set(gw.providerId, {
      id: gw.providerId,
      label: gw.label || gw.providerId,
      configured: true,
      isCustomGateway: true,
      models,
    });
  }

  return [...byId.values()];
}

export function resolveSupersededSpaceIds(spaces: readonly Space[]): Set<string> {
  const presentIds = new Set(spaces.map((s) => s.id));
  const superseded = new Set<string>();
  for (const sp of spaces) {
    if (sp.spaceKind === "shared" || sp.id.startsWith("shspc_")) continue;
    const ext = sp as Space & { readonly upgradedToSharedSpaceId?: string | null };
    if (ext.upgradedToSharedSpaceId && presentIds.has(ext.upgradedToSharedSpaceId)) {
      superseded.add(sp.id);
      continue;
    }
    const upgradedTag = sp.tags?.find((t) => t.startsWith("upgraded_to_shared:"));
    if (upgradedTag) {
      const targetSharedId = upgradedTag.slice("upgraded_to_shared:".length).trim();
      if (targetSharedId && presentIds.has(targetSharedId)) {
        superseded.add(sp.id);
      }
    }
  }
  return superseded;
}

export function deduplicateUpgradedArtifacts<
  T extends { readonly id: string; readonly spaceId: string; readonly title: string },
>(items: readonly T[], spaces: readonly Space[], supersededSpaceIds: ReadonlySet<string>): T[] {
  const sharedSpacesByName = new Map<string, string>();
  const personalSpaceNames = new Map<string, string>();
  for (const sp of spaces) {
    const key = sp.name.trim().toLowerCase();
    if (sp.spaceKind === "shared" || sp.id.startsWith("shspc_")) {
      sharedSpacesByName.set(key, sp.id);
    } else {
      personalSpaceNames.set(sp.id, key);
    }
  }

  const sharedTitlesBySpace = new Map<string, Set<string>>();
  for (const item of items) {
    const sp = spaces.find((s) => s.id === item.spaceId);
    if (sp && (sp.spaceKind === "shared" || sp.id.startsWith("shspc_"))) {
      let set = sharedTitlesBySpace.get(sp.id);
      if (!set) {
        set = new Set<string>();
        sharedTitlesBySpace.set(sp.id, set);
      }
      set.add(item.title.trim());
    }
  }

  const byId = new Map<string, T>();
  for (const item of items) {
    if (supersededSpaceIds.has(item.spaceId)) continue;
    const pName = personalSpaceNames.get(item.spaceId);
    const matchingSharedId = pName ? sharedSpacesByName.get(pName) : undefined;
    if (matchingSharedId && sharedTitlesBySpace.get(matchingSharedId)?.has(item.title.trim())) {
      continue;
    }
    byId.set(item.id, item);
  }
  return [...byId.values()];
}

export function buildSilanMentionItems(input: {
  readonly spaces: readonly Space[];
  readonly bots: readonly BotItem[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly mounts?: readonly SpaceMountRootView[];
}): SilanMentionItem[] {
  const items: SilanMentionItem[] = [];
  const spaceNameById = new Map(input.spaces.map((s) => [s.id, s.name]));
  for (const bot of input.bots) {
    items.push({
      id: `bot:${bot.id}`,
      kind: "bot",
      label: bot.name,
      subtitle: `@${bot.handle}`,
      insertText: `@${bot.handle} `,
    });
  }
  for (const note of input.allNotes.slice(0, 40)) {
    items.push({
      id: `note:${note.id}`,
      kind: "note",
      label: note.title || "未命名笔记",
      subtitle: spaceNameById.get(note.spaceId),
    });
  }
  for (const cv of input.allCanvases.slice(0, 20)) {
    items.push({
      id: `canvas:${cv.id}`,
      kind: "canvas",
      label: cv.title || "未命名画布",
      subtitle: spaceNameById.get(cv.spaceId),
    });
  }
  for (const mnt of input.mounts ?? []) {
    items.push({
      id: `mount:${mnt.snapshotRef}`,
      kind: "file",
      label: mnt.name,
      subtitle: "关联本地目录",
    });
  }
  return items;
}

export function buildContextualQuickPrompts(input: {
  readonly hasActiveNote: boolean;
  readonly hasActiveCanvas: boolean;
  readonly activeSpaceName?: string | null;
}): readonly string[] {
  if (input.hasActiveNote) {
    return ["提炼这篇笔记的核心结论", "润色行文并检查逻辑漏洞", "基于当前内容拆解下一步行动"];
  }
  if (input.hasActiveCanvas) {
    return ["梳理画布卡片之间的脉络关系", "将画布要点整理成结构化文稿"];
  }
  if (input.activeSpaceName) {
    return [`梳理「${input.activeSpaceName}」近期要点`, "起草一篇新笔记提纲", "拆解待跟进事项"];
  }
  return ["帮我起草一份清晰的结构化方案", "梳理今天的重点工作安排", "总结并提炼一段资料"];
}
