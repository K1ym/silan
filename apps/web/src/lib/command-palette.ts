import type { CanvasDocument, GlobalSearchEntityKind, NoteDocument, Space } from "@silan/contracts";
import type { CommandPaletteItem, IconName } from "@silan/ui";
import type { GlobalSearchHit } from "../transport/api.ts";

export interface BuildCommandPaletteInput {
  readonly activeSpace: Space | null;
  readonly spaces: readonly Space[];
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly searchHits: readonly GlobalSearchHit[];
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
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
  note: "动态笔记",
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
  onCreateNote,
  onCreateCanvas,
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

  const items: CommandPaletteItem[] = [
    {
      id: "cmd:new-note",
      label: "新建动态笔记",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "filePlus",
      onSelect: onCreateNote,
    },
    {
      id: "cmd:new-canvas",
      label: "新建无边画布",
      subtitle: activeSpace ? `在「${activeSpace.name}」中创建` : undefined,
      group: "常用操作",
      icon: "layers",
      onSelect: onCreateCanvas,
    },
    {
      id: "cmd:silan",
      label: "呼出 Silan",
      subtitle: "输入指令或展开对话队列（⌘J）",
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
            label: "空间态势与复盘",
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
              ? `管理「${activeSpace.name}」TrustCell、持续授权与生命周期`
              : "管理空间 TrustCell、持续授权与边界策略",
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
            label: "流程与演化台（Playbook / SEAMS）",
            subtitle: activeSpace
              ? `管理「${activeSpace.name}」Playbook、SEAMS 演化与主动触发`
              : "管理 Playbook 配方、SEAMS 演化与联邦收件箱",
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
            label: "连接器与 MCP",
            subtitle: "邮箱/日历连接器、一键 MCP 工具与对外 Memory MCP",
            group: "系统与协作",
            icon: "wrench" as IconName,
            onSelect: onOpenConnectorsMcp,
          },
        ]
      : []),
    ...(onOpenSharedSpaces
      ? [
          {
            id: "cmd:shared-spaces",
            label: "共享空间（E2EE）",
            subtitle: "3–5 人端到端加密共享空间与 Mode-B 摘录发布",
            group: "系统与协作",
            icon: "users" as IconName,
            onSelect: onOpenSharedSpaces,
          },
        ]
      : []),
    {
      id: "cmd:settings",
      label: "打开设置",
      subtitle: "模型路由、本机密钥与设备权限",
      group: "常用操作",
      icon: "settings",
      onSelect: onOpenSettings,
    },
  ];

  for (const hit of searchHits.slice(0, 12)) {
    const entityKind = hit.entityKind ?? hit.kind;
    const entityId = hit.entityId ?? hit.id;
    const kindLabel = SEARCH_KIND_LABEL[entityKind] ?? "搜索结果";
    const spaceLabel = hit.spaceId ? spaceNameMap.get(hit.spaceId) : undefined;
    const cleanSnippet = hit.snippet?.trim();
    const subtitleParts = [kindLabel, spaceLabel, cleanSnippet].filter(
      (part): part is string => Boolean(part && part.length > 0),
    );

    items.push({
      id: `hit:${entityKind}:${entityId}`,
      label: hit.title,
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

  for (const n of allNotes.slice(0, 12)) {
    items.push({
      id: `note:${n.id}`,
      label: n.title,
      subtitle: spaceNameMap.get(n.spaceId),
      group: "动态笔记",
      icon: "fileText",
      onSelect: () => onOpenNote(n),
    });
  }

  for (const c of allCanvases.slice(0, 8)) {
    items.push({
      id: `canvas:${c.id}`,
      label: c.title,
      subtitle: spaceNameMap.get(c.spaceId),
      group: "无边画布",
      icon: "layers",
      onSelect: () => onOpenCanvas(c),
    });
  }

  return items;
}
