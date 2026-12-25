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
      id: "wiki_cold_chain",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      title: "冬季冷链花材核验习惯",
      revision: 3,
      pageKind: "wiki",
      canonicalSlug: "冬季冷链花材核验习惯",
      wikiStatus: "evergreen",
      tags: ["花店经营", "冷链"],
      createdAtMs: now - 5 * 86_400_000,
      updatedAtMs: now - 3_600_000,
      sections: [],
      blocks: [
        {
          id: "wb_1",
          noteId: "wiki_cold_chain",
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "门店早高峰从 08:30 开始，醒花至少预留 45 分钟，因此白玫瑰补货必须优先参考 [[花材供应商口碑档案]] 中 07:30 前到店的档期。",
          contentHash: "11223344",
          author: "user",
          attribution: { author: "user", actorId: "human:local", createdAtMs: now - 86_400_000, updatedAtMs: now - 3_600_000, revision: 3 },
        },
        {
          id: "wb_2",
          noteId: "wiki_cold_chain",
          sectionId: null,
          position: 1,
          kind: "paragraph",
          headingLevel: null,
          content: "冬季保温箱附加费需计入含损单价对比，不能只看标价。相关月度复盘见 [[冬季节庆备货节奏]]。",
          contentHash: "22334455",
          author: "silan",
          attribution: { author: "silan", actorId: "silan:wiki", createdAtMs: now - 3_600_000, updatedAtMs: now - 3_600_000, revision: 3 },
        },
      ],
    },
    {
      id: "wiki_vendor_notes",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      title: "花材供应商口碑档案",
      revision: 2,
      pageKind: "wiki",
      canonicalSlug: "花材供应商口碑档案",
      wikiStatus: "growing",
      tags: ["供应商", "比价"],
      createdAtMs: now - 10 * 86_400_000,
      updatedAtMs: now - 7_200_000,
      sections: [],
      blocks: [
        {
          id: "wb_v1",
          noteId: "wiki_vendor_notes",
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "青禾花艺准点率最高，满 3 扎免冬季保温箱费；森屿洋桔梗花瓣压损仅 2.1%，适合作为 [[冬季冷链花材核验习惯]] 的主力组合。",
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
  if (noteId === "wiki_cold_chain") {
    return {
      noteId,
      incoming: [
        {
          id: "wl_in_1",
          srcNoteId: "wiki_vendor_notes",
          srcBlockId: "wb_v1",
          srcCompartmentId: "cmp_personal",
          rawTarget: "冬季冷链花材核验习惯",
          normalizedTarget: "冬季冷链花材核验习惯",
          targetHeading: null,
          displayAlias: null,
          relationKind: "references",
          dstNoteId: "wiki_cold_chain",
          dstCompartmentId: "cmp_personal",
          resolved: true,
          updatedAtMs: now - 3_600_000,
        },
      ],
      outgoing: [
        {
          id: "wl_out_1",
          srcNoteId: "wiki_cold_chain",
          srcBlockId: "wb_1",
          srcCompartmentId: "cmp_personal",
          rawTarget: "花材供应商口碑档案",
          normalizedTarget: "花材供应商口碑档案",
          targetHeading: null,
          displayAlias: null,
          relationKind: "references",
          dstNoteId: "wiki_vendor_notes",
          dstCompartmentId: "cmp_personal",
          resolved: true,
          updatedAtMs: now - 3_600_000,
        },
      ],
      unresolvedTargets: ["冬季节庆备货节奏"],
    };
  }
  return {
    noteId,
    incoming: [
      {
        id: "wl_in_2",
        srcNoteId: "wiki_cold_chain",
        srcBlockId: "wb_1",
        srcCompartmentId: "cmp_personal",
        rawTarget: "花材供应商口碑档案",
        normalizedTarget: "花材供应商口碑档案",
        targetHeading: null,
        displayAlias: null,
        relationKind: "references",
        dstNoteId: "wiki_vendor_notes",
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
  if (noteId !== "wiki_cold_chain") return [];
  return [
    {
      id: "mn_demo_1",
      spaceId: "personal",
      compartmentId: "cmp_personal",
      noteId: "wiki_cold_chain",
      sectionId: null,
      blockId: "wb_2",
      trigger: "folder_new_material",
      collisionFingerprint: "ab12cd34",
      title: "新报价单提到云栖新增冬季保温箱费",
      body: "12 月 25 日云栖花田报价新增 ¥18/单加温包装费，建议补充到本页的冬季含损核对清单中。",
      evidenceQuote: "云栖花材清单.xlsx · 冬季保温包装另收 ¥18 / 单",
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
        noteId: "wiki_cold_chain",
        noteTitle: "冬季冷链花材核验习惯",
        detail: "尚待创建的关联页：冬季节庆备货节奏",
        target: "冬季节庆备货节奏",
      },
    ],
  };
}

export function createDemoMemories(): MemoryListEntryView[] {
  const now = Date.now();
  return [
    {
      id: "mem_demo_1",
      compartmentId: "cmp_flower_shop",
      scope: "space",
      spaceId: "sp_flower_shop",
      layer: "L0",
      title: "冬季白玫瑰优先保障 07:30 前冷链入库",
      content: "门店早高峰在 08:30 开始，醒花至少预留 45 分钟，因此供应商准点率权重高于 5% 以内价差。",
      validFromMs: now - 14 * 86_400_000,
      validToMs: null,
      recordedAtMs: now - 2 * 86_400_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "来自「花材进货核价单」与 12 月复盘",
      confidence: 1,
      pinned: true,
      decayScore: 1,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["冷链", "花材"],
    },
    {
      id: "mem_demo_trial_1",
      compartmentId: "cmp_flower_shop",
      scope: "space",
      spaceId: "sp_flower_shop",
      layer: "L1",
      title: "表达偏好试跑：对比矩阵优先",
      content: "多供应商比价时先用对比矩阵呈现核心差异，再补充两句实操建议。",
      validFromMs: now - 86_400_000,
      validToMs: null,
      recordedAtMs: now - 3_600_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "最近一次比价回复选择了对比矩阵样式",
      confidence: 0.9,
      pinned: false,
      decayScore: 0.95,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["preference:trial", "dimension:structure", "level:decision_matrix", "trial:count:1"],
    },
    {
      id: "mem_demo_2",
      compartmentId: "cmp_home_reno",
      scope: "space",
      spaceId: "sp_home_reno",
      layer: "L1",
      title: "厨房偏好浅灰哑光砖，拒绝亮面砖",
      content: "后续筛选主材报价时默认过滤抛光亮面规格，优先 400×800 横铺拼缝方案。",
      validFromMs: now - 5 * 86_400_000,
      validToMs: null,
      recordedAtMs: now - 3 * 86_400_000,
      supersededAtMs: null,
      provenance: "stated",
      worldScope: "real",
      evidenceQuote: "家庭相册与装修 · 私人偏好",
      confidence: 1,
      pinned: false,
      decayScore: 0.96,
      lifecycleState: "active",
      archivedAtMs: null,
      tags: ["装修", "主材"],
    },
  ];
}

export function createDemoPreferenceSampleSet(spaceId: string): PreferenceSampleSet {
  const now = Date.now();
  return {
    id: "pset_demo_1",
    spaceId,
    compartmentId: "cmp_flower_shop",
    dimension: "density",
    fixedAxes: { directness: "diplomatic", tone: "warm", structure: "bullets" },
    promptContext: "每周花材报价核对汇报",
    createdAtMs: now - 600_000,
    samples: [
      {
        id: "smp_concise",
        label: "A · 精炼扼要",
        dimension: "density",
        level: "concise",
        text: "本周建议青禾白玫瑰（¥240）+ 森屿洋桔梗（¥135），合计 ¥375，明早 07:30 前达。",
        dimensionSummary: "一屏看清结论与金额，省略展开推导",
      },
      {
        id: "smp_balanced",
        label: "B · 详略适中",
        dimension: "density",
        level: "balanced",
        text: "综合含损单价与准点率，建议白玫瑰选青禾（¥240，损耗 3%）、洋桔梗选森屿（¥135，损耗 2.1%），较上周省 ¥68，已备好核价单第 5 版。",
        dimensionSummary: "给出结论并附带 2 条关键实测依据",
      },
    ],
  };
}

export function createDemoTensions(spaceId: string): TensionCard[] {
  return [
    {
      id: "ten_demo_1",
      spaceId,
      compartmentId: "cmp_flower_shop",
      predicate: "hidden_assumption_vs_observable_fact",
      deNounedSkeleton: "表面报价更低的选项在计入隐性履约损耗后反而总成本更高。",
      anchor: "冬季花材含损核价与冷链准点率权衡",
      evidenceQuote: "云栖名义单价接近，但计入 ¥18 保温箱费与 4.8% 压损后高于青禾。",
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
          question: "本周冬季主单白玫瑰与洋桔梗供应商组合",
          chosenOption: "青禾白玫瑰 + 森屿洋桔梗冷链组合",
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
        canonicalSkeleton: "表面报价更低的选项在计入隐性履约损耗后反而总成本更高。",
        spaceCount: 2,
      },
    ],
    summaryLines: [
      "本周关键判断前提验证通过率 83%，及时发现 1 项报价附加费变动并重算。",
      "跟进承诺零超期，冷链验收与空间协同节奏保持稳定。",
    ],
  };
}
