import type {
  BestEmbeddingResolutionView,
  HybridRetrievalAvailabilityView,
  MarginNote,
  MemoryLayer,
  MemoryListEntryView,
  NoteBacklinkSummary,
  NoteDocument,
  PreferenceDimension,
  PreferenceSampleSet,
  ReflectionDigest,
  RetrievalMode,
  TensionCard,
  TensionPredicate,
  WikiLintReport,
  WikiPageStatus,
} from "../../transport/w3a-types.ts";

export interface WikiLinkSegment {
  readonly kind: "text" | "link";
  readonly text: string;
  readonly target?: string;
}

export function parseWikiLinkSegments(input: string): WikiLinkSegment[] {
  const segments: WikiLinkSegment[] = [];
  const rx = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let lastIdx = 0;
  for (const match of input.matchAll(rx)) {
    const start = match.index ?? 0;
    if (start > lastIdx) {
      segments.push({ kind: "text", text: input.slice(lastIdx, start) });
    }
    const rawTarget = (match[1] ?? "").trim();
    const alias = (match[2] ?? "").trim();
    segments.push({
      kind: "link",
      text: alias || rawTarget,
      target: rawTarget,
    });
    lastIdx = start + match[0].length;
  }
  if (lastIdx < input.length) {
    segments.push({ kind: "text", text: input.slice(lastIdx) });
  }
  return segments;
}

export function formatRetrievalModeLabel(mode: RetrievalMode): string {
  return mode === "hybrid" ? "语义 + 关键词联合检索" : "本机关键词检索";
}

export function formatRetrievalExplanation(
  availability: HybridRetrievalAvailabilityView | null,
  bestEmbedding: BestEmbeddingResolutionView | null,
): string {
  if (!availability) return "正在检测本机检索能力…";
  if (availability.retrievalMode === "hybrid") {
    return `已启用语义理解与关键词联合查找，当前已建立 ${availability.vectorCount} 条记忆语义索引，换个说法也能找回历史依据。`;
  }
  if (bestEmbedding?.retrievalMode === "hybrid") {
    return "当前先以本机快速关键词检索运行；待有新记忆完成后台整理后，会自动补充语义联想索引。";
  }
  return "当前使用本机关键词精确检索（离线可用、零额外开销）；如后续在模型设置中启用语义索引模型，可获得更强的跨措辞找回能力。";
}

export function formatMemoryLayerLabel(layer: MemoryLayer): string {
  if (layer === "L0") return "长期核心偏好";
  if (layer === "L1") return "空间常用经验";
  return "历史归档参考";
}

export function formatProvenanceLabel(provenance: string): string {
  if (provenance === "stated") return "你明确说过";
  if (provenance === "verified") return "已核验依据";
  if (provenance === "inferred") return "整理提炼";
  return "外部参考";
}

export function formatWikiStatusLabel(status?: WikiPageStatus): string {
  if (status === "evergreen") return "常青沉淀";
  if (status === "growing") return "持续生长";
  if (status === "seed") return "萌芽页";
  if (status === "archived") return "已归档";
  return "活跃";
}

export const PREFERENCE_DIMENSION_LABELS: Readonly<Record<PreferenceDimension, string>> = {
  density: "信息详略",
  directness: "表达直接度",
  tone: "交流语气",
  structure: "内容结构",
};

export const PREFERENCE_LEVEL_LABELS: Readonly<Record<string, string>> = {
  concise: "精炼扼要",
  balanced: "详略适中",
  detailed: "展开详尽",
  blunt: "直给结论",
  diplomatic: "温和铺垫",
  exploratory: "多方案启发",
  analytical: "理性分析",
  warm: "自然亲切",
  formal: "正式书面",
  bullets: "要点列表",
  narrative: "连贯叙述",
  decision_matrix: "对比矩阵",
};

export function formatTensionPredicateLabel(predicate: TensionPredicate): string {
  const map: Partial<Record<TensionPredicate, string>> = {
    local_opt_vs_global_opt: "局部省事 vs 整体最优",
    speed_vs_reversibility: "推进速度 vs 可撤回余地",
    precision_vs_recall: "精准聚焦 vs 全面覆盖",
    autonomy_vs_oversight: "省心托付 vs 关键把关",
    privacy_vs_utility: "隐私隔离 vs 共享便利",
    short_term_relief_vs_long_term_debt: "眼前省力 vs 长期负担",
    hidden_assumption_vs_observable_fact: "隐含前提 vs 实测事实",
    silent_drift_vs_explicit_invalidation: "条件暗变 vs 显式重核",
  };
  return map[predicate] ?? "跨场景结构张力";
}

export function extractTrialPreferenceFromMemory(
  entry: MemoryListEntryView,
): { dimension: PreferenceDimension; level: string } | null {
  const tags = entry.tags ?? [];
  if (tags.includes("preference:promoted") || (entry.layer === "L0" && entry.pinned)) {
    return null;
  }
  if (!tags.includes("preference:trial")) {
    return null;
  }
  let dim: PreferenceDimension | null = null;
  let level: string | null = null;
  for (const tag of tags) {
    if (tag.startsWith("dimension:")) {
      const candidate = tag.slice("dimension:".length);
      if (candidate === "density" || candidate === "directness" || candidate === "tone" || candidate === "structure") {
        dim = candidate;
      }
    }
    if (tag.startsWith("level:")) {
      level = tag.slice("level:".length);
    }
  }
  if (dim && level) return { dimension: dim, level };
  return null;
}

// ── Offline Demo Fixtures (strictly NEVER used in live mode) ────────────────

export function createDemoWikiPages(): NoteDocument[] {
  const now = Date.now();
  return [
    {
      id: "wiki_travel_pace",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      title: "京都慢逛路线与错峰习惯",
      revision: 3,
      pageKind: "wiki",
      canonicalSlug: "京都慢逛路线与错峰习惯",
      wikiStatus: "evergreen",
      tags: ["旅行规划", "慢逛"],
      createdAtMs: now - 5 * 86_400_000,
      updatedAtMs: now - 3_600_000,
      sections: [],
      blocks: [
        {
          id: "wb_1",
          noteId: "wiki_travel_pace",
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "岚山竹林与东山寺社在 09:00 后团客明显增加，因此清晨 07:30 前抵达可参考 [[关西交通与住宿偏好档案]] 中的步行衔接方式。",
          contentHash: "11223344",
          author: "user",
          attribution: { author: "user", actorId: "human:local", createdAtMs: now - 86_400_000, updatedAtMs: now - 3_600_000, revision: 3 },
        },
        {
          id: "wb_2",
          noteId: "wiki_travel_pace",
          sectionId: null,
          position: 1,
          kind: "paragraph",
          headingLevel: null,
          content: "跨城频次低于 3 次时直接刷 IC 卡比买周游券更灵活省钱，午后茶室备选名单见 [[红叶季茶室预约清单]]。",
          contentHash: "22334455",
          author: "silan",
          attribution: { author: "silan", actorId: "silan:wiki", createdAtMs: now - 3_600_000, updatedAtMs: now - 3_600_000, revision: 3 },
        },
      ],
    },
    {
      id: "wiki_transit_prefs",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      title: "关西交通与住宿偏好档案",
      revision: 2,
      pageKind: "wiki",
      canonicalSlug: "关西交通与住宿偏好档案",
      wikiStatus: "growing",
      tags: ["交通", "住宿"],
      createdAtMs: now - 10 * 86_400_000,
      updatedAtMs: now - 7_200_000,
      sections: [],
      blocks: [
        {
          id: "wb_v1",
          noteId: "wiki_transit_prefs",
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "优先选择步行可达鸭川与地铁站的安静片区，并确认 48 小时免费取消政策，作为 [[京都慢逛路线与错峰习惯]] 的住宿落脚点。",
          contentHash: "33445566",
          author: "user",
          attribution: { author: "user", actorId: "human:local", createdAtMs: now - 10 * 86_400_000, updatedAtMs: now - 7_200_000, revision: 2 },
        },
      ],
    },
  ];
}

export function createDemoBacklinks(noteId: string): NoteBacklinkSummary {
  const now = Date.now();
  if (noteId === "wiki_travel_pace") {
    return {
      noteId,
      incoming: [
        {
          id: "wl_in_1",
          srcNoteId: "wiki_transit_prefs",
          srcBlockId: "wb_v1",
          srcCompartmentId: "cmp_personal",
          rawTarget: "京都慢逛路线与错峰习惯",
          normalizedTarget: "京都慢逛路线与错峰习惯",
          targetHeading: null,
          displayAlias: null,
          relationKind: "references",
          dstNoteId: "wiki_travel_pace",
          dstCompartmentId: "cmp_personal",
          resolved: true,
          updatedAtMs: now - 3_600_000,
        },
      ],
      outgoing: [
        {
          id: "wl_out_1",
          srcNoteId: "wiki_travel_pace",
          srcBlockId: "wb_1",
          srcCompartmentId: "cmp_personal",
          rawTarget: "关西交通与住宿偏好档案",
          normalizedTarget: "关西交通与住宿偏好档案",
          targetHeading: null,
          displayAlias: null,
          relationKind: "references",
          dstNoteId: "wiki_transit_prefs",
          dstCompartmentId: "cmp_personal",
          resolved: true,
          updatedAtMs: now - 3_600_000,
        },
      ],
      unresolvedTargets: ["红叶季茶室预约清单"],
    };
  }
  return {
    noteId,
    incoming: [
      {
        id: "wl_in_2",
        srcNoteId: "wiki_travel_pace",
        srcBlockId: "wb_1",
        srcCompartmentId: "cmp_personal",
        rawTarget: "关西交通与住宿偏好档案",
        normalizedTarget: "关西交通与住宿偏好档案",
        targetHeading: null,
        displayAlias: null,
        relationKind: "references",
        dstNoteId: "wiki_transit_prefs",
        dstCompartmentId: "cmp_personal",
        resolved: true,
        updatedAtMs: now - 3_600_000,
      },
    ],
    outgoing: [],
    unresolvedTargets: [],
  };
}

export function createDemoMarginNotes(noteId: string): MarginNote[] {
  const now = Date.now();
  if (noteId !== "wiki_travel_pace") return [];
  return [
    {
      id: "mn_demo_1",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      noteId: "wiki_travel_pace",
      sectionId: null,
      blockId: "wb_2",
      trigger: "folder_new_material",
      collisionFingerprint: "ab12cd34",
      title: "新交通备忘提到机场快线可提前在线选座",
      body: "关西机场快线 HARUKA 支持电子票提前选靠窗座位，建议补充到本页的出发前核对清单中。",
      evidenceQuote: "关西交通卡备忘.txt · 提前换领电子票可节省排队 20 分钟",
      status: "open",
      ignoreCount: 0,
      estimatedCostUsd: 0,
      createdAtMs: now - 1_200_000,
      updatedAtMs: now - 1_200_000,
    },
  ];
}

export function createDemoWikiLint(): WikiLintReport {
  return {
    scannedPages: 2,
    totalLinks: 3,
    unresolvedCount: 1,
    orphanCount: 0,
    brokenSourceRefCount: 0,
    issues: [
      {
        kind: "unresolved_link",
        noteId: "wiki_travel_pace",
        noteTitle: "京都慢逛路线与错峰习惯",
        detail: "尚待创建的关联页：红叶季茶室预约清单",
        target: "红叶季茶室预约清单",
      },
    ],
  };
}

export function createDemoMemories(): MemoryListEntryView[] {
  const now = Date.now();
  return [
    {
      id: "mem_demo_1",
      compartmentId: "cmp_travel_kyoto",
      scope: "space",
      spaceId: "sp_travel_kyoto",
      layer: "L0",
      title: "旅行偏好舒缓步行节奏，早晨 07:30 错峰避开人流",
      content: "热门景点优先安排在清晨时段，午后保留至少 1.5 小时自由休憩与咖啡茶室阅读时间。",
      validFromMs: now - 14 * 86_400_000,
      validToMs: null,
      recordedAtMs: now - 2 * 86_400_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "来自「京都秋季 5 日慢逛手册」与历次旅行复盘",
      confidence: 1,
      pinned: true,
      decayScore: 1,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["旅行", "行程节奏"],
    },
    {
      id: "mem_demo_trial_1",
      compartmentId: "cmp_travel_kyoto",
      scope: "space",
      spaceId: "sp_travel_kyoto",
      layer: "L1",
      title: "表达偏好试跑：对比矩阵优先",
      content: "多方案比选时先用对比矩阵呈现核心差异，再补充两句实操建议。",
      validFromMs: now - 86_400_000,
      validToMs: null,
      recordedAtMs: now - 3_600_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "最近一次酒店与交通对比回复选择了对比矩阵样式",
      confidence: 0.9,
      pinned: false,
      decayScore: 0.95,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["preference:trial", "dimension:structure", "level:decision_matrix", "trial:count:1"],
    },
    {
      id: "mem_demo_2",
      compartmentId: "cmp_study_notes",
      scope: "space",
      spaceId: "sp_study_notes",
      layer: "L1",
      title: "课程笔记偏好三段式摘要 + 3 条自测问题",
      content: "整理公开课讲义时默认输出概念定义、反例辨析与 3 条待复习自测问。",
      validFromMs: now - 5 * 86_400_000,
      validToMs: null,
      recordedAtMs: now - 3 * 86_400_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "公开课学习资料 · 个人学习习惯",
      confidence: 1,
      pinned: false,
      decayScore: 0.96,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["学习", "复习卡片"],
    },
  ];
}

export function createDemoPreferenceSampleSet(spaceId: string): PreferenceSampleSet {
  const now = Date.now();
  return {
    id: "pset_demo_1",
    spaceId,
    compartmentId: "cmp_travel_kyoto",
    dimension: "density",
    fixedAxes: { directness: "diplomatic", tone: "warm", structure: "bullets" },
    promptContext: "京都 5 日行程与预算摘要汇报",
    createdAtMs: now - 600_000,
    samples: [
      {
        id: "smp_concise",
        label: "A · 精炼扼要",
        dimension: "density",
        level: "concise",
        text: "建议 11/14–11/18 走岚山+东山+宇治 5 日慢逛线，刷 IC 卡省 ¥320，总预算 ¥8,600。",
        dimensionSummary: "一屏看清结论与预算，省略展开推导",
      },
      {
        id: "smp_balanced",
        label: "B · 详略适中",
        dimension: "density",
        level: "balanced",
        text: "综合步行节奏与住宿取消政策，建议住四条河原町含早酒店（¥3,480）、跨城刷 IC 卡节省 ¥320，总预算控制在 ¥8,600 并留出 ¥600 机动余量。",
        dimensionSummary: "给出结论并附带 2 条关键核算依据",
      },
    ],
  };
}

export function createDemoTensions(spaceId: string): TensionCard[] {
  return [
    {
      id: "ten_demo_1",
      spaceId,
      compartmentId: "cmp_travel_kyoto",
      predicate: "hidden_assumption_vs_observable_fact",
      deNounedSkeleton: "表面看起来更划算的通票方案，在低频次跨城场景下反而总花费更高且限制线路。",
      anchor: "关西交通周游券与单次刷 IC 卡成本权衡",
      evidenceQuote: "5 天内跨城仅 2 次，直接刷 ICOCA 比买周游券节省 ¥320 且不限制车次。",
      confidence: 0.88,
      silenceThreshold: 0.72,
      createdAtMs: Date.now() - 2 * 86_400_000,
    },
  ];
}

export function createDemoReflection(spaceId: string | null): ReflectionDigest {
  const now = Date.now();
  return {
    id: "ref_demo_1",
    spaceId,
    windowKind: "weekly",
    windowStartMs: now - 7 * 86_400_000,
    windowEndMs: now,
    generatedAtMs: now,
    deliberations: {
      total: 4,
      active: 3,
      flipped: 1,
      validatedAssumptions: 5,
      falsifiedAssumptions: 1,
      validationRatio: 0.83,
      keyDecisions: [
        {
          id: "delib_1",
          question: "京都 5 日住宿片区与交通卡方案选择",
          chosenOption: "四条河原町含早酒店 + 单次刷 ICOCA",
          status: "active",
          updatedAtMs: now - 3_600_000,
        },
      ],
    },
    commitments: {
      total: 6,
      fulfilled: 4,
      open: 2,
      overdue: 0,
      disputed: 0,
      cancelled: 0,
      fulfillmentRate: 0.67,
      overdueRate: 0,
    },
    recurringTensions: [
      {
        predicate: "hidden_assumption_vs_observable_fact",
        count: 2,
        canonicalSkeleton: "表面看起来更划算的通票方案，在低频次跨城场景下反而总花费更高且限制线路。",
        spaceCount: 2,
      },
    ],
    summaryLines: [
      "本周关键判断前提验证通过率 83%，及时发现 1 项交通通票假设不成立并重算预算。",
      "跟进承诺零超期，旅行清单整理与公开课阅读复盘节奏保持稳定。",
    ],
  };
}
