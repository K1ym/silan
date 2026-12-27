import type { Edge, Node } from "@xyflow/react";
import type {
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  JsonCanvas10File,
  ResolvedRefNoteSummaryView,
  SurfaceSpecV1,
} from "../../transport/w3b-types.ts";
import {
  createDemoPricingSurfaceSpec,
  summarizeSurfaceSpecForWidget,
} from "../personal-software/personal-software-helpers.ts";

export interface SilanFlowNodeData extends Record<string, unknown> {
  readonly nodeId: string;
  readonly nodeType: CanvasNode["type"];
  readonly title: string;
  readonly body: string;
  readonly badgeLabel: string;
  readonly refNote?: ResolvedRefNoteSummaryView | null;
  readonly surfaceSpec?: SurfaceSpecV1 | null;
  readonly surfaceValueLabel?: string;
  readonly surfaceSummary?: string;
  readonly isEvolvableSurface?: boolean;
  readonly linkUrl?: string;
  readonly filePath?: string;
  readonly onOpenEvolution?: (nodeId: string) => void;
  readonly onOpenRefNote?: (noteId: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
}

export type SilanFlowNode = Node<SilanFlowNodeData, "silanCard">;

export function canvasNodeToFlowNode(
  node: CanvasNode,
  refNotes: Readonly<Record<string, ResolvedRefNoteSummaryView>>,
  callbacks: {
    readonly onOpenEvolution?: (nodeId: string) => void;
    readonly onOpenRefNote?: (noteId: string) => void;
    readonly onDeleteNode?: (nodeId: string) => void;
  },
): SilanFlowNode {
  const refNoteId = node.silan?.refNoteId;
  const refNote = refNoteId ? refNotes[refNoteId] ?? null : null;
  const surfaceSpec = node.silan?.surfaceSpec ?? null;

  let title = "画布卡片";
  let body = "";
  let badgeLabel = "便签";
  let surfaceValueLabel: string | undefined;
  let surfaceSummary: string | undefined;
  let isEvolvableSurface = false;
  let linkUrl: string | undefined;
  let filePath: string | undefined;

  if (surfaceSpec) {
    const sum = summarizeSurfaceSpecForWidget(surfaceSpec);
    title = surfaceSpec.title;
    body = sum.summary;
    badgeLabel = "小工具";
    surfaceValueLabel = sum.valueLabel;
    surfaceSummary = sum.summary;
    isEvolvableSurface = sum.isEvolvable;
  } else if (refNote) {
    title = refNote.title;
    body = refNote.tags.length > 0 ? refNote.tags.join(" · ") : "已关联空间文档";
    badgeLabel = "文档";
  } else if (node.type === "text") {
    const lines = node.text.split("\n");
    const firstLine = lines[0]?.replace(/^#+\s*/, "").trim() || "思路卡片";
    title = firstLine.slice(0, 48);
    body = lines.length > 1 ? lines.slice(1).join("\n").trim() : node.text;
    badgeLabel = refNoteId ? "引用文档" : "便签";
  } else if (node.type === "group") {
    title = node.label || "分组";
    body = "将相关卡片归纳在一起";
    badgeLabel = "分组";
  } else if (node.type === "link") {
    title = "参考链接";
    body = node.url;
    linkUrl = node.url;
    badgeLabel = "链接";
  } else if (node.type === "file") {
    title = node.file.split("/").pop() || node.file;
    body = node.subpath ? `${node.file}${node.subpath}` : node.file;
    filePath = node.file;
    badgeLabel = "文件";
  }

  return {
    id: node.id,
    type: "silanCard",
    position: { x: Math.round(node.x), y: Math.round(node.y) },
    style: { width: Math.max(220, Math.min(360, Math.round(node.width))) },
    data: {
      nodeId: node.id,
      nodeType: node.type,
      title,
      body,
      badgeLabel,
      refNote,
      surfaceSpec,
      surfaceValueLabel,
      surfaceSummary,
      isEvolvableSurface,
      linkUrl,
      filePath,
      onOpenEvolution: callbacks.onOpenEvolution,
      onOpenRefNote: callbacks.onOpenRefNote,
      onDeleteNode: callbacks.onDeleteNode,
    },
  };
}

export function canvasEdgeToFlowEdge(edge: CanvasEdge): Edge {
  return {
    id: edge.id,
    source: edge.fromNode,
    target: edge.toNode,
    label: edge.label,
    animated: false,
    type: "smoothstep",
  };
}

export function canvasDocToJsonCanvas10(doc: CanvasDocument): JsonCanvas10File {
  return {
    nodes: doc.nodes,
    edges: doc.edges,
    silan: {
      schemaVersion: 1,
      title: doc.title,
      kind: doc.kind,
      tags: doc.tags,
    },
  };
}

/**
 * [m4] Space-tailored offline demo canvas with generous column spacing (`x: 430`)
 * so orthogonal edge labels never touch card borders.
 */
export function createDemoCanvasDocument(spaceId = "sp_travel_kyoto"): {
  readonly canvas: CanvasDocument;
  readonly refNotes: Readonly<Record<string, ResolvedRefNoteSummaryView>>;
} {
  const now = Date.now();

  if (spaceId === "sp_study_notes" || spaceId === "sp_study_cog") {
    const canvas: CanvasDocument = {
      id: "cnv_demo_study",
      spaceId,
      compartmentId: "cmp_study_cog",
      title: "认知科学核心概念脉络",
      kind: "evidence_board",
      revision: 2,
      tags: ["学习", "概念图"],
      createdAtMs: now - 86_400_000,
      updatedAtMs: now - 1_200_000,
      nodes: [
        {
          id: "node_study_note",
          type: "text",
          x: 40,
          y: 50,
          width: 280,
          height: 155,
          text: "认知科学第 4 讲 · 示能性与心智模型\n示能性描述主体与环境之间自然成立的行动可能，意符把这种可能清晰呈现出来。",
          silan: {
            refNoteId: "note_study_cog_01",
            author: "user",
            actorId: "human:local",
            nodeRevision: 1,
          },
        },
        {
          id: "node_study_model",
          type: "text",
          x: 430,
          y: 50,
          width: 290,
          height: 155,
          text: "心智模型与反馈闭环\n清晰的即时反馈让用户在第一次使用时就能建立正确预期，降低理解负担。",
          silan: { author: "user", actorId: "human:local", nodeRevision: 1 },
        },
        {
          id: "node_study_review",
          type: "text",
          x: 40,
          y: 295,
          width: 280,
          height: 130,
          text: "周末复习自测问题\n对比桌面与移动端的视觉层级差异，整理 3 个代表性案例。",
          silan: { author: "user", actorId: "human:local", nodeRevision: 1 },
        },
      ],
      edges: [
        { id: "edge_study_1", fromNode: "node_study_note", toNode: "node_study_model", label: "延伸框架" },
        { id: "edge_study_2", fromNode: "node_study_note", toNode: "node_study_review", label: "复习卡片" },
      ],
    };
    const refNotes: Record<string, ResolvedRefNoteSummaryView> = {
      note_study_cog_01: {
        id: "note_study_cog_01",
        spaceId,
        title: "认知科学第 4 讲 · 示能性与心智模型",
        revision: 3,
        blockCount: 4,
        tags: ["公开课", "笔记"],
        updatedAtMs: now - 3_600_000,
      },
    };
    return { canvas, refNotes };
  }

  if (spaceId === "sp_personal_life" || spaceId === "sp_life_health") {
    const canvas: CanvasDocument = {
      id: "cnv_demo_life",
      spaceId,
      compartmentId: "cmp_life_health",
      title: "季度健康与作息看板",
      kind: "freeform",
      revision: 1,
      tags: ["健康", "习惯"],
      createdAtMs: now - 86_400_000,
      updatedAtMs: now - 1_800_000,
      nodes: [
        {
          id: "node_life_note",
          type: "text",
          x: 40,
          y: 60,
          width: 280,
          height: 150,
          text: "年度体检与日常习惯备忘\n保持每周三次 30 分钟快走与 23:30 前入睡，下月初复查维生素 D。",
          silan: {
            refNoteId: "note_life_health_01",
            author: "user",
            actorId: "human:local",
            nodeRevision: 1,
          },
        },
        {
          id: "node_life_routine",
          type: "text",
          x: 430,
          y: 60,
          width: 290,
          height: 150,
          text: "晚间舒缓清单\n22:30 远离强光屏幕，阅读纸质书 20 分钟。",
          silan: { author: "user", actorId: "human:local", nodeRevision: 1 },
        },
      ],
      edges: [
        { id: "edge_life_1", fromNode: "node_life_note", toNode: "node_life_routine", label: "日常落实" },
      ],
    };
    const refNotes: Record<string, ResolvedRefNoteSummaryView> = {
      note_life_health_01: {
        id: "note_life_health_01",
        spaceId,
        title: "年度体检与日常习惯备忘",
        revision: 2,
        blockCount: 2,
        tags: ["健康"],
        updatedAtMs: now - 7_200_000,
      },
    };
    return { canvas, refNotes };
  }

  const calcSpec = createDemoPricingSurfaceSpec("surf_canvas_demo_calc");
  const canvas: CanvasDocument = {
    id: "cnv_demo_kyoto",
    spaceId,
    compartmentId: "cmp_travel_kyoto",
    title: "京都 5 日路线与预算规划画布",
    kind: "evidence_board",
    revision: 3,
    tags: ["旅行", "路线", "预算"],
    createdAtMs: now - 86_400_000,
    updatedAtMs: now - 600_000,
    nodes: [
      {
        id: "node_note_pricing",
        type: "text",
        x: 40,
        y: 50,
        width: 280,
        height: 160,
        text: "京都秋季 5 日慢逛手册\n清晨 07:30 走岚山与东山，午后留出自由茶室与散步时段，总预算控制在 ¥8,600。",
        silan: {
          refNoteId: "note_kyoto_01",
          author: "user",
          actorId: "human:local",
          nodeRevision: 2,
        },
      },
      {
        id: "node_surface_calc",
        type: "text",
        x: 430,
        y: 40,
        width: 300,
        height: 190,
        text: calcSpec.title,
        silan: {
          surfaceSpec: calcSpec,
          author: "user",
          actorId: "human:local",
          nodeRevision: 1,
        },
      },
      {
        id: "node_morning_pace",
        type: "text",
        x: 40,
        y: 300,
        width: 280,
        height: 135,
        text: "清晨错峰步行排期\n第 1–2 天 07:30 前到达渡月桥与竹林小径，避开 90% 团队客流。",
        silan: {
          author: "user",
          actorId: "human:local",
          nodeRevision: 1,
        },
      },
      {
        id: "node_transit_cmp",
        type: "text",
        x: 430,
        y: 305,
        width: 300,
        height: 130,
        text: "交通与住宿核对\n5 天内跨城仅 2 次，直接刷 ICOCA 比买周游券节省 ¥320；优先四条河原町含早房型。",
        silan: {
          author: "silan",
          actorId: "silan:brain",
          nodeRevision: 1,
        },
      },
    ],
    edges: [
      {
        id: "edge_note_to_calc",
        fromNode: "node_note_pricing",
        toNode: "node_surface_calc",
        label: "带入预算",
      },
      {
        id: "edge_note_to_morning",
        fromNode: "node_note_pricing",
        toNode: "node_morning_pace",
        label: "错峰时段",
      },
      {
        id: "edge_calc_to_transit",
        fromNode: "node_surface_calc",
        toNode: "node_transit_cmp",
        label: "方案对照",
      },
    ],
  };

  const refNotes: Record<string, ResolvedRefNoteSummaryView> = {
    note_kyoto_01: {
      id: "note_kyoto_01",
      spaceId,
      title: "京都秋季 5 日慢逛手册",
      revision: 5,
      blockCount: 5,
      tags: ["旅行", "预算"],
      updatedAtMs: now - 1_200_000,
    },
  };

  return { canvas, refNotes };
}
