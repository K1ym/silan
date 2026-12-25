import { evaluateSafeSurfaceFormula } from "@silan/contracts";
import type {
  PersonalSoftwareArtifactLayers,
  PersonalSoftwareDerivedOutputMap,
  PersonalSoftwareHistoricalRecord,
  PersonalSoftwareParamMap,
  SurfaceRuleEvolutionPreview,
  SurfaceRuleEvolutionProposal,
  SurfaceSpecV1,
  TodayPinnedWidget,
} from "../../transport/w3b-types.ts";

export const TODAY_WIDGET_SOFT_CAP = 4;

/** Creates a domain-neutral, declarative, zero-JS SurfaceSpecV1 parameter_tuner for live C1 personal software. */
export function buildDefaultPricingSurfaceSpec(id = "surf_cost_calc"): SurfaceSpecV1 {
  return {
    version: 1,
    id,
    title: "通用成本测算器",
    summary: "单价 × 数量 × (1 + 浮动比例)，全部规则在本地声明式计算。",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "unit_price", label: "单价", value: 120, min: 1, max: 100000, step: 5, unit: "元" },
        { id: "qty", label: "数量", value: 10, min: 1, max: 10000, step: 1, unit: "份" },
        { id: "loss_rate", label: "浮动比例", value: 0.05, min: 0, max: 1, step: 0.01 },
      ],
      derived: [
        {
          id: "subtotal",
          label: "基础总价",
          formula: "round(unit_price * qty * (1 + loss_rate), 2)",
          unit: "元",
          precision: 2,
        },
        {
          id: "effective_unit",
          label: "折合单份成本",
          formula: "round(unit_price * (1 + loss_rate), 2)",
          unit: "元/份",
          precision: 2,
        },
      ],
    },
    state: {
      unit_price: 120,
      qty: 10,
      loss_rate: 0.05,
    },
    pinnedToToday: true,
  };
}

/** Demo-only offline experience fixture for the flower-shop sample space. */
export function createDemoPricingSurfaceSpec(id = "surf_demo_pricing"): SurfaceSpecV1 {
  return {
    version: 1,
    id,
    title: "鲜花冷链补货核价器",
    summary: "单价 × 扎数 × (1 + 冷链损耗率)，全部规则在本地声明式计算。",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "unit_price", label: "单价", value: 240, min: 10, max: 2000, step: 5, unit: "元/扎" },
        { id: "qty", label: "扎数", value: 12, min: 1, max: 200, step: 1, unit: "扎" },
        { id: "loss_rate", label: "冷链损耗率", value: 0.03, min: 0, max: 0.25, step: 0.005 },
      ],
      derived: [
        {
          id: "subtotal",
          label: "含损货款",
          formula: "round(unit_price * qty * (1 + loss_rate), 2)",
          unit: "元",
          precision: 2,
        },
        {
          id: "effective_unit",
          label: "折合单扎成本",
          formula: "round(unit_price * (1 + loss_rate), 2)",
          unit: "元/扎",
          precision: 2,
        },
      ],
    },
    state: {
      unit_price: 240,
      qty: 12,
      loss_rate: 0.03,
    },
    pinnedToToday: true,
  };
}

/**
 * Builds a domain-neutral, zero-privilege-escalation rule evolution proposal adding an extra-fee parameter.
 * Dynamically inspects `baseSpec.primitive.inputs` & `derived` when provided so arbitrary parameter_tuner
 * schemas can evolve cleanly without hardcoding `unit_price`/`qty`/`loss_rate`.
 */
export function buildFreightTierEvolutionProposal(
  extraFeeDefault = 50,
  baseSpec?: SurfaceSpecV1,
): SurfaceRuleEvolutionProposal {
  const tuner = baseSpec?.primitive.kind === "parameter_tuner" ? baseSpec.primitive : null;
  const existingInputs = tuner?.inputs ?? [];
  const existingDerived = tuner?.derived ?? [];
  const hasStdTriple =
    !tuner ||
    (existingInputs.some((i) => i.id === "unit_price") &&
      existingInputs.some((i) => i.id === "qty") &&
      existingInputs.some((i) => i.id === "loss_rate"));

  const feeId = existingInputs.some((i) => i.id === "extra_fee") ? "extra_fee_v2" : "extra_fee";
  const addInputs = [
    {
      id: feeId,
      label: "附加费用",
      value: extraFeeDefault,
      min: 0,
      max: 100000,
      step: 1,
      unit: "元",
    },
  ];

  let updateDerived: SurfaceRuleEvolutionProposal["updateDerived"];
  if (hasStdTriple) {
    const baseSubLabel = existingDerived.find((d) => d.id === "subtotal")?.label ?? "基础总价";
    const unitSuffix = existingInputs.find((i) => i.id === "qty")?.unit ?? "份";
    updateDerived = [
      {
        id: "subtotal",
        label: baseSubLabel,
        formula: "round(unit_price * qty * (1 + loss_rate), 2)",
        unit: "元",
        precision: 2,
      },
      {
        id: "grand_total",
        label: "含附加费总成本",
        formula: `round(unit_price * qty * (1 + loss_rate) + ${feeId}, 2)`,
        unit: "元",
        precision: 2,
      },
      {
        id: "effective_unit",
        label: `摊薄单${unitSuffix}成本`,
        formula: `round((unit_price * qty * (1 + loss_rate) + ${feeId}) / qty, 2)`,
        unit: `元/${unitSuffix}`,
        precision: 2,
      },
    ];
  } else {
    const primaryDerived = existingDerived[0];
    const baseExpr = primaryDerived
      ? `(${primaryDerived.formula})`
      : existingInputs.length > 0
        ? existingInputs.map((i) => i.id).join(" + ")
        : "0";
    const denomInput = existingInputs.find((i) => i.id === "qty" || i.id === "count") ?? existingInputs[1];
    updateDerived = [
      ...existingDerived.filter((d) => d.id !== "grand_total"),
      {
        id: "grand_total",
        label: "含附加费总计",
        formula: `round(${baseExpr} + ${feeId}, 2)`,
        unit: primaryDerived?.unit ?? "元",
        precision: primaryDerived?.precision ?? 2,
      },
      ...(denomInput
        ? [
            {
              id: "effective_unit",
              label: "摊薄单位值",
              formula: `round((${baseExpr} + ${feeId}) / ${denomInput.id}, 2)`,
              unit: primaryDerived?.unit ?? "元",
              precision: 2,
            },
          ]
        : []),
    ];
  }

  return {
    proposalId: `prop_extra_fee_${feeId}`,
    title: "新增附加费用公式",
    summary: "新增「附加费用」参数，总成本自动叠加附加费用；历史留存记录与人工覆盖参数保持原样不变。",
    addInputs,
    updateDerived,
    privilegeDelta: "none",
    grantedNewCapabilities: [],
    requestsDirectoryAccess: false,
    requestsExternalEgress: false,
    requestsScriptExecution: false,
  };
}

/** Summarizes any SurfaceSpecV1 into a crisp value & formula caption for Today pinned widget cards. */
export function summarizeSurfaceSpecForWidget(spec: SurfaceSpecV1): {
  readonly valueLabel: string;
  readonly summary: string;
  readonly isEvolvable: boolean;
} {
  const p = spec.primitive;
  if (p.kind === "parameter_tuner") {
    const vars: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const inp of p.inputs) {
      const stateVal = spec.state?.[inp.id];
      vars[inp.id] = typeof stateVal === "number" && Number.isFinite(stateVal) ? stateVal : inp.value;
    }
    const primaryDerived = p.derived[p.derived.length - 1] ?? p.derived[0];
    const computed = primaryDerived ? evaluateSafeSurfaceFormula(primaryDerived.formula, vars) : null;
    const formatted =
      computed === null
        ? "本地计算就绪"
        : `${primaryDerived?.unit === "元" ? "¥" : ""}${computed.toLocaleString("zh-CN", {
            minimumFractionDigits: primaryDerived?.precision ?? 0,
            maximumFractionDigits: primaryDerived?.precision ?? 2,
          })}${primaryDerived?.unit && primaryDerived.unit !== "元" ? ` ${primaryDerived.unit}` : ""}`;
    const inputBits = p.inputs.slice(0, 3).map((inp) => `${inp.label} ${vars[inp.id]}${inp.unit ?? ""}`);
    return {
      valueLabel: formatted,
      summary: spec.summary ?? inputBits.join(" · "),
      isEvolvable: true,
    };
  }
  if (p.kind === "metric_strip") {
    const first = p.metrics[0];
    return {
      valueLabel: first ? `${first.value}${first.unit ? ` ${first.unit}` : ""}` : "已就绪",
      summary: spec.summary ?? p.metrics.map((m) => `${m.label} ${m.value}${m.unit ?? ""}`).join(" · "),
      isEvolvable: false,
    };
  }
  if (p.kind === "checklist_plan") {
    const done = p.items.filter((i) => i.checked).length;
    return {
      valueLabel: `${done} / ${p.items.length} 项`,
      summary: spec.summary ?? p.items[0]?.label ?? "待办核对清单",
      isEvolvable: false,
    };
  }
  if (p.kind === "structured_table") {
    return {
      valueLabel: `${p.rows.length} 条记录`,
      summary: spec.summary ?? p.caption ?? `${p.columns.length} 列结构化数据`,
      isEvolvable: false,
    };
  }
  return {
    valueLabel: "模块就绪",
    summary: spec.summary ?? "离线声明式小工具",
    isEvolvable: false,
  };
}

export function createDemoPersonalSoftwareLayers(spaceId = "sp_flower_shop"): {
  readonly spec: SurfaceSpecV1;
  readonly layers: PersonalSoftwareArtifactLayers;
} {
  const now = Date.now();
  const baseSpec = createDemoPricingSurfaceSpec("surf_demo_pricing");
  const manualOverrides: PersonalSoftwareParamMap = { unit_price: 235 };
  const records: PersonalSoftwareHistoricalRecord[] = [
    {
      recordId: "rec_demo_w1",
      label: "上周五 · 青禾白玫瑰入库核价",
      ruleVersionUsed: 1,
      inputsSnapshot: { unit_price: 240, qty: 10, loss_rate: 0.03 },
      derivedOutputs: { subtotal: 2472, effective_unit: 247.2 },
      manualOverridesSnapshot: {},
      immutable: true,
      note: "历史按 v1 规则留存，后续规则升级不改写此笔账单。",
      savedByActorId: "human:local",
      savedAtMs: now - 3 * 86_400_000,
    },
    {
      recordId: "rec_demo_w2",
      label: "本周二 · 老客团购手改单价",
      ruleVersionUsed: 1,
      inputsSnapshot: { unit_price: 235, qty: 12, loss_rate: 0.03 },
      derivedOutputs: { subtotal: 2904.6, effective_unit: 242.05 },
      manualOverridesSnapshot: manualOverrides,
      immutable: true,
      note: "店主手动把白玫瑰单价锁定为 ¥235/扎。",
      savedByActorId: "human:local",
      savedAtMs: now - 86_400_000,
    },
  ];
  const layers: PersonalSoftwareArtifactLayers = {
    version: 1,
    artifactId: baseSpec.id,
    spaceId,
    canvasId: "cnv_demo_shop",
    nodeId: "node_surface_calc",
    ruleLayer: {
      ruleVersion: 1,
      extraInputs: baseSpec.primitive.kind === "parameter_tuner" ? [...baseSpec.primitive.inputs] : [],
      derivedFormulas: baseSpec.primitive.kind === "parameter_tuner" ? [...baseSpec.primitive.derived] : [],
      privilegeDelta: "none",
      grantedNewCapabilities: [],
      updatedAtMs: now - 86_400_000,
    },
    humanOverrideLayer: {
      manualOverrides,
      lockedByHuman: true,
      lockedByActorId: "human:local",
      lockedAtMs: now - 86_400_000,
    },
    historicalRecordsLayer: { records },
  };
  return { spec: baseSpec, layers };
}

export function simulateDemoEvolutionPreview(
  layers: PersonalSoftwareArtifactLayers,
  spec: SurfaceSpecV1,
  proposal: SurfaceRuleEvolutionProposal,
): SurfaceRuleEvolutionPreview {
  const beforeVars: Record<string, number> = Object.create(null) as Record<string, number>;
  const afterVars: Record<string, number> = Object.create(null) as Record<string, number>;
  const curInputs = spec.primitive.kind === "parameter_tuner" ? spec.primitive.inputs : [];
  for (const inp of curInputs) {
    const manual = layers.humanOverrideLayer.manualOverrides[inp.id];
    const effective = typeof manual === "number" ? manual : inp.value;
    beforeVars[inp.id] = effective;
    afterVars[inp.id] = effective;
  }
  for (const add of proposal.addInputs) {
    const manual = layers.humanOverrideLayer.manualOverrides[add.id];
    afterVars[add.id] = typeof manual === "number" ? manual : add.value;
  }
  const activeBeforeOutputs: PersonalSoftwareDerivedOutputMap = {};
  for (const der of layers.ruleLayer.derivedFormulas) {
    const val = evaluateSafeSurfaceFormula(der.formula, beforeVars);
    activeBeforeOutputs[der.id] = val === null ? null : Number(val.toFixed(der.precision ?? 2));
  }
  const activeAfterOutputs: PersonalSoftwareDerivedOutputMap = {};
  for (const der of proposal.updateDerived) {
    const val = evaluateSafeSurfaceFormula(der.formula, afterVars);
    activeAfterOutputs[der.id] = val === null ? null : Number(val.toFixed(der.precision ?? 2));
  }

  const mergedInputs = [...curInputs];
  for (const add of proposal.addInputs) {
    if (!mergedInputs.some((i) => i.id === add.id)) mergedInputs.push(add);
  }
  const previewSpec: SurfaceSpecV1 = {
    ...spec,
    primitive: {
      kind: "parameter_tuner",
      inputs: mergedInputs,
      derived: proposal.updateDerived,
    },
    state: { ...(spec.state ?? {}), ...layers.humanOverrideLayer.manualOverrides },
  };
  return {
    proposalId: proposal.proposalId ?? "prop_demo_1",
    canvasId: layers.canvasId ?? "cnv_demo_shop",
    nodeId: layers.nodeId ?? "node_surface_calc",
    currentRuleVersion: layers.ruleLayer.ruleVersion,
    proposedRuleVersion: layers.ruleLayer.ruleVersion + 1,
    privilegeDelta: "none",
    grantedNewCapabilities: [],
    preservedHumanOverrides: { ...layers.humanOverrideLayer.manualOverrides },
    untouchedHistoricalRecordIds: layers.historicalRecordsLayer.records.map((r) => r.recordId),
    activeBeforeOutputs,
    activeAfterOutputs,
    previewSpec,
    previewMarkdown: `规则演进预览 v${layers.ruleLayer.ruleVersion} -> v${layers.ruleLayer.ruleVersion + 1}`,
    persistedToDisk: false,
  };
}

export function createDemoPersistedTodayWidgets(spaceId = "sp_flower_shop"): TodayPinnedWidget[] {
  const now = Date.now();
  return [
    {
      id: "twdg_demo_calc",
      title: "鲜花冷链补货核价器",
      position: 0,
      spaceId,
      compartmentId: "cmp_daily",
      sourceCompartmentId: "cmp_flower_shop",
      canvasId: "cnv_demo_shop",
      noteId: "note_pricing_01",
      nodeId: "node_surface_calc",
      surfaceSpec: createDemoPricingSurfaceSpec("surf_demo_pricing"),
      binding: null,
      pinnedByActorId: "human:local",
      createdAtMs: now - 86_400_000,
      updatedAtMs: now - 1_800_000,
    },
    {
      id: "twdg_demo_arrival",
      title: "明早冷链到货窗口",
      position: 1,
      spaceId,
      compartmentId: "cmp_daily",
      sourceCompartmentId: "cmp_flower_shop",
      canvasId: null,
      noteId: null,
      nodeId: null,
      surfaceSpec: {
        version: 1,
        id: "surf_demo_arrival",
        title: "明早冷链到货窗口",
        summary: "青禾一号车白玫瑰 A 级 · 需预留冷库二号位",
        primitive: {
          kind: "metric_strip",
          metrics: [{ id: "m_win", label: "预计到达", value: "07:15–07:30", trend: "flat" }],
        },
      },
      binding: null,
      pinnedByActorId: "human:local",
      createdAtMs: now - 43_200_000,
      updatedAtMs: now - 3_600_000,
    },
    {
      id: "twdg_demo_loss",
      title: "本周花材实测损耗",
      position: 2,
      spaceId,
      compartmentId: "cmp_daily",
      sourceCompartmentId: "cmp_flower_shop",
      canvasId: null,
      noteId: null,
      nodeId: null,
      surfaceSpec: {
        version: 1,
        id: "surf_demo_loss",
        title: "本周花材实测损耗",
        summary: "森屿洋桔梗 2.1% 最低，青禾白玫瑰稳定 3.0%",
        primitive: {
          kind: "metric_strip",
          metrics: [{ id: "m_loss", label: "损耗区间", value: "2.1% – 3.0%", trend: "down" }],
        },
      },
      binding: null,
      pinnedByActorId: "human:local",
      createdAtMs: now - 21_600_000,
      updatedAtMs: now - 3_600_000,
    },
  ];
}

export function formatFormulaParamLabel(key: string, spec?: SurfaceSpecV1 | null): string {
  if (spec?.primitive.kind === "parameter_tuner") {
    const inp = spec.primitive.inputs.find((i) => i.id === key);
    if (inp) return inp.label;
    const der = spec.primitive.derived.find((d) => d.id === key);
    if (der) return der.label;
  }
  const map: Readonly<Record<string, string>> = {
    unit_price: "单价",
    qty: "数量",
    loss_rate: "浮动比例",
    extra_fee: "附加费用",
    extra_fee_v2: "新增附加费用",
    freight: "附加费用",
    subtotal: "基础总价",
    grand_total: "含附加费总成本",
    effective_unit: "摊薄单份成本",
  };
  return map[key] ?? key;
}
