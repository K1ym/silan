import type { CanvasDocument, GlobalSearchEntityKind, NoteDocument, Space } from "@silan/contracts";
import type { CommandPaletteItem, IconName } from "@silan/ui";
import type { GlobalSearchHit } from "../transport/api.ts";

export function isMacPlatform(platformOverride?: string): boolean {
  const source =
    platformOverride ??
    (typeof navigator !== "undefined" ? navigator.platform || navigator.userAgent || "" : "");
  return /mac|iphone|ipad|ipod/i.test(source);
}

export function formatPlatformShortcut(key: string, platformOverride?: string): string {
  const cleanKey = key.trim().toUpperCase();
  return isMacPlatform(platformOverride) ? `⌘${cleanKey}` : `Ctrl+${cleanKey}`;
}

export function stripWikiLinkBrackets(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, (_match, _target, alias: string) => alias.trim())
    .replace(/\[\[([^[\]]+)\]\]/g, (_match, target: string) => target.trim());
}

export interface BuildCommandPaletteInput {
  readonly activeSpace: Space | null;
  readonly spaces: readonly Space[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly searchHits: readonly GlobalSearchHit[];
  readonly query?: string;
  readonly labMode?: boolean;
  readonly platform?: string;
  readonly onSelectSpace?: (spaceId: string) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onOpenQuickCapture?: () => void;
  readonly onOpenArtifacts?: () => void;
  readonly onOpenChat?: () => void;
  readonly onOpenBots?: () => void;
  readonly onSummonSilan: () => void;
  readonly onOpenConversationHistory?: () => void;
  readonly onOpenSpaceCognition?: () => void;
  readonly onOpenSpaceAuthority?: () => void;
  readonly onOpenSpaceAutomation?: () => void;
  readonly onOpenConnectorsMcp?: () => void;
  readonly onOpenSharedSpaces?: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenToday: () => void;
  readonly onOpenMemory?: (hit: GlobalSearchHit) => void;
  readonly onOpenDeliberation?: (hit: GlobalSearchHit) => void;
  readonly onOpenCommitment?: (hit: GlobalSearchHit) => void;
  readonly onOpenKnowledge?: () => void;
}

const SEARCH_KIND_LABEL: Readonly<Record<GlobalSearchEntityKind, string>> = {
  note: "笔记",
  memory: "记忆",
  commitment: "跟进",
  deliberation: "决策推演",
};

const SEARCH_KIND_ICON: Readonly<Record<GlobalSearchEntityKind, IconName>> = {
  note: "fileText",
  memory: "brain",
  commitment: "checkCircle",
  deliberation: "gitCompare",
};

export function buildCommandPaletteItems({
  activeSpace,
  spaces,
  allNotes,
  allCanvases,
  searchHits,
  query = "",
  labMode = false,
  platform,
  onSelectSpace,
  onCreateNote,
  onCreateCanvas,
  onOpenQuickCapture,
  onOpenArtifacts,
  onOpenChat,
  onOpenBots,
  onSummonSilan,
  onOpenConversationHistory,
  onOpenSpaceCognition,
  onOpenSpaceAuthority,
  onOpenSpaceAutomation,
  onOpenConnectorsMcp,
  onOpenSharedSpaces,
  onOpenSettings,
  onOpenNote,
  onOpenNoteById,
  onOpenCanvas,
  onOpenToday,
  onOpenMemory,
  onOpenDeliberation,
  onOpenCommitment,
  onOpenKnowledge,
}: BuildCommandPaletteInput): CommandPaletteItem[] {
  const spaceNameMap = new Map(spaces.map((s) => [s.id, s.name]));
  const normalizedQuery = stripWikiLinkBrackets(query).trim().toLowerCase();
  const summonShortcut = formatPlatformShortcut("J", platform);

  const items: CommandPaletteItem[] = [
    ...(onOpenChat
      ? [
          {
            id: "cmd:chat",
            label: "对话",
            subtitle: "进入统一对话流",
            group: "常用操作",
            icon: "message" as IconName,
            onSelect: onOpenChat,
          },
        ]
      : []),
    ...(onOpenBots
      ? [
          {
            id: "cmd:bots",
            label: "AI 助手",
            subtitle: "查看与配置专属 AI 助手",
            group: "常用操作",
            icon: "bot" as IconName,
            onSelect: onOpenBots,
          },
        ]
      : []),
    {
      id: "cmd:new-note",
      label: "新建笔记",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "filePlus",
      onSelect: onCreateNote,
    },
    {
      id: "cmd:new-canvas",
      label: "新建画布",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "layers",
      onSelect: onCreateCanvas,
    },
    ...(onOpenQuickCapture
      ? [
          {
            id: "cmd:quick-capture",
            label: "快速录入（语音/文件）",
            subtitle: "录制语音纪要或解析表格、PDF、Markdown 与图片",
            group: "常用操作",
            icon: "sparkles" as IconName,
            onSelect: onOpenQuickCapture,
          },
        ]
      : []),
    ...(onOpenArtifacts
      ? [
          {
            id: "cmd:artifacts",
            label: "成果（全部作品）",
            subtitle: "跨空间浏览全部笔记、画布与个人工具",
            group: "常用操作",
            icon: "layoutGrid" as IconName,
            onSelect: onOpenArtifacts,
          },
        ]
      : []),
    {
      id: "cmd:silan",
      label: "呼出 Silan",
      subtitle: `输入指令或展开对话队列（${summonShortcut}）`,
      group: "常用操作",
      icon: "message",
      onSelect: onSummonSilan,
    },
    ...(onOpenConversationHistory
      ? [
          {
            id: "cmd:conversation-history",
            label: "对话历史",
            subtitle: activeSpace
              ? `切换或管理「${activeSpace.name}」历史会话`
              : "切换或管理当前空间历史会话",
            group: "常用操作",
            icon: "clock" as IconName,
            onSelect: onOpenConversationHistory,
          },
        ]
      : []),
    ...(onOpenSpaceCognition
      ? [
          {
            id: "cmd:space-cognition",
            label: "空间摘要与复盘",
            subtitle: activeSpace
              ? `查看「${activeSpace.name}」活态摘要、结构张力与偏好校准`
              : "查看空间活态摘要、结构张力与偏好校准",
            group: "空间治理",
            icon: "brain" as IconName,
            onSelect: onOpenSpaceCognition,
          },
        ]
      : []),
    ...(onOpenSpaceAuthority
      ? [
          {
            id: "cmd:space-authority",
            label: "空间权限与边界",
            subtitle: activeSpace
              ? `管理「${activeSpace.name}」权限边界、持续托付与归档`
              : "管理空间权限边界、持续托付与归档",
            group: "空间治理",
            icon: "shield" as IconName,
            onSelect: onOpenSpaceAuthority,
          },
        ]
      : []),
    ...(onOpenSpaceAutomation
      ? [
          {
            id: "cmd:space-automation",
            label: labMode ? "常用流程与演化（含实验室）" : "常用流程与计划",
            subtitle: activeSpace
              ? `管理「${activeSpace.name}」常用流程、空间配方与主动提醒`
              : "管理常用流程、空间配方与主动提醒",
            group: "空间治理",
            icon: "sliders" as IconName,
            onSelect: onOpenSpaceAutomation,
          },
        ]
      : []),
    ...(onOpenConnectorsMcp
      ? [
          {
            id: "cmd:connectors-mcp",
            label: "连接与扩展",
            subtitle: "邮箱、日历连接器与本机扩展工具",
            group: "系统与 AI 助手",
            icon: "wrench" as IconName,
            onSelect: onOpenConnectorsMcp,
          },
        ]
      : []),
    ...(onOpenSharedSpaces
      ? [
          {
            id: "cmd:shared-spaces",
            label: "共享空间",
            subtitle: "3–5 人端到端加密共享空间与选定片段发布",
            group: "系统与 AI 助手",
            icon: "users" as IconName,
            onSelect: onOpenSharedSpaces,
          },
        ]
      : []),
    {
      id: "cmd:settings",
      label: "打开设置",
      subtitle: "模型配置、费用预算与设备权限",
      group: "常用操作",
      icon: "settings",
      onSelect: onOpenSettings,
    },
  ];

  if (onSelectSpace && spaces.length > 0) {
    for (const sp of spaces) {
      items.push({
        id: `space:${sp.id}`,
        label: sp.name,
        subtitle:
          sp.id === activeSpace?.id
            ? "当前空间"
            : sp.description || (sp.spaceKind === "shared" ? "切换到该共享空间" : "切换到该空间"),
        group: "切换空间",
        icon: sp.id === activeSpace?.id ? "folderOpen" : sp.spaceKind === "shared" ? "users" : "folder",
        onSelect: () => onSelectSpace(sp.id),
      });
    }
  }

  const seenNoteIds = new Set<string>();
  const seenHitKeys = new Set<string>();

  for (const hit of searchHits.slice(0, 16)) {
    const entityKind = hit.entityKind ?? hit.kind;
    const entityId = hit.entityId ?? hit.id;
    const hitKey = `${entityKind}:${entityId}`;
    if (seenHitKeys.has(hitKey)) continue;
    seenHitKeys.add(hitKey);
    if (entityKind === "note") {
      if (seenNoteIds.has(entityId)) continue;
      seenNoteIds.add(entityId);
    }

    const kindLabel = SEARCH_KIND_LABEL[entityKind] ?? "搜索结果";
    const spaceLabel = hit.spaceId ? spaceNameMap.get(hit.spaceId) : undefined;
    const cleanTitle = stripWikiLinkBrackets(hit.title).trim() || "未命名条目";
    const cleanSnippet = stripWikiLinkBrackets(hit.snippet).trim();
    const subtitleParts = [kindLabel, spaceLabel, cleanSnippet].filter(
      (part): part is string => Boolean(part && part.length > 0),
    );

    items.push({
      id: `hit:${entityKind}:${entityId}`,
      label: cleanTitle,
      subtitle: subtitleParts.join(" · "),
      group: "搜索结果",
      icon: SEARCH_KIND_ICON[entityKind] ?? "search",
      onSelect: () => {
        if (entityKind === "note") {
          onOpenNoteById(entityId);
        } else if (entityKind === "commitment") {
          if (onOpenCommitment) onOpenCommitment(hit);
          else onOpenToday();
        } else if (entityKind === "memory") {
          if (onOpenMemory) onOpenMemory(hit);
          else onOpenKnowledge?.();
        } else if (entityKind === "deliberation") {
          if (onOpenDeliberation) onOpenDeliberation(hit);
          else onOpenKnowledge?.();
        }
      },
    });
  }

  const deduplicatedNotes: NoteDocument[] = [];
  for (const note of allNotes) {
    if (seenNoteIds.has(note.id)) continue;
    const cleanTitle = stripWikiLinkBrackets(note.title);
    const spaceName = spaceNameMap.get(note.spaceId) ?? "";
    if (
      normalizedQuery &&
      !cleanTitle.toLowerCase().includes(normalizedQuery) &&
      !spaceName.toLowerCase().includes(normalizedQuery)
    ) {
      continue;
    }
    seenNoteIds.add(note.id);
    deduplicatedNotes.push(note);
    if (!normalizedQuery && deduplicatedNotes.length >= 12) break;
  }

  for (const n of deduplicatedNotes) {
    items.push({
      id: `note:${n.id}`,
      label: stripWikiLinkBrackets(n.title).trim() || "未命名笔记",
      subtitle: spaceNameMap.get(n.spaceId),
      group: "笔记",
      icon: "fileText",
      onSelect: () => onOpenNote(n),
    });
  }

  const seenCanvasIds = new Set<string>();
  const matchedCanvases: CanvasDocument[] = [];
  for (const c of allCanvases) {
    if (seenCanvasIds.has(c.id)) continue;
    const cleanTitle = stripWikiLinkBrackets(c.title);
    const spaceName = spaceNameMap.get(c.spaceId) ?? "";
    if (
      normalizedQuery &&
      !cleanTitle.toLowerCase().includes(normalizedQuery) &&
      !spaceName.toLowerCase().includes(normalizedQuery)
    ) {
      continue;
    }
    seenCanvasIds.add(c.id);
    matchedCanvases.push(c);
    if (!normalizedQuery && matchedCanvases.length >= 8) break;
  }

  for (const c of matchedCanvases) {
    items.push({
      id: `canvas:${c.id}`,
      label: stripWikiLinkBrackets(c.title).trim() || "未命名画布",
      subtitle: spaceNameMap.get(c.spaceId),
      group: "画布",
      icon: "layers",
      onSelect: () => onOpenCanvas(c),
    });
  }

  return items;
}
