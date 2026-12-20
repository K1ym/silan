/**
 * Single-source Thinking Depth capability catalog & local override store (`<= 100 LOC`).
 * Settings declares per-model capabilities (`supportsThinking` + `availableEfforts`), while
 * `PromptBar` switches per-turn thinking effort dynamically without locking a global setting.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ProviderProbeOverview, RuntimeModelSettingsResponse } from "../api/silanTypes.ts";
import type { ThinkingEffort } from "./v04Contracts.ts";

export const THINKING_EFFORT_LABELS: Readonly<Record<ThinkingEffort, string>> = {
  off: "关闭", minimal: "极轻", low: "轻度", medium: "标准", high: "深度", xhigh: "极深", max: "最大",
};

export const DEFAULT_DECLARED_EFFORTS: readonly ThinkingEffort[] = ["low", "medium", "high", "xhigh"];
export const ALL_ACTIVE_THINKING_EFFORTS: readonly ThinkingEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

const REASONING_FAMILY_RX =
  /(?:^|[/:_-])(o1|o3|o4|gpt-5|deepseek-r1|deepseek-reasoner|claude-sonnet-4|claude-opus|gemini-2\.5|qwq|qwen3)(?:$|[/:._-])/i;

export function inferThinkingSupport(modelId: string): boolean {
  const norm = modelId.trim().toLowerCase();
  return norm.length > 0 && REASONING_FAMILY_RX.test(norm);
}

export type ModelThinkingCapOverride = { supportsThinking: boolean; efforts: ThinkingEffort[] };

export type ResolvedThinkingCapability = {
  providerId: string | null;
  modelId: string | null;
  supportsThinking: boolean;
  availableEfforts: ThinkingEffort[];
};

export function makeModelCapKey(providerId: string, modelId: string): string {
  return `${providerId.trim().toLowerCase()}::${modelId.trim()}`;
}

export function normalizeDeclaredEfforts(efforts?: readonly ThinkingEffort[] | null): ThinkingEffort[] {
  if (!efforts || efforts.length === 0) return [...DEFAULT_DECLARED_EFFORTS];
  const seen = new Set<ThinkingEffort>();
  for (const e of efforts) if (e in THINKING_EFFORT_LABELS && e !== "off") seen.add(e);
  return seen.size > 0 ? [...seen] : [...DEFAULT_DECLARED_EFFORTS];
}

export function resolveModelThinkingCapability(params: {
  modelSettings: RuntimeModelSettingsResponse | null | undefined;
  providerOverview: ProviderProbeOverview | null | undefined;
  localOverrides?: Readonly<Record<string, ModelThinkingCapOverride>>;
}): ResolvedThinkingCapability {
  const settings = params.modelSettings?.settings;
  const active = params.modelSettings?.activeDefaultModel ?? params.providerOverview?.activeDefaultModel ?? null;
  let providerId = active?.provider ?? settings?.defaultProvider ?? null;
  let modelId = active?.modelId ?? settings?.defaultModelId ?? null;
  if (!providerId || !modelId) {
    const firstGw = settings?.customGateways.find((g) => g.enabled && g.models.length > 0);
    if (firstGw) { providerId = firstGw.providerId; modelId = firstGw.models[0].id; }
  }
  if (!providerId || !modelId) return { providerId: null, modelId: null, supportsThinking: false, availableEfforts: [] };

  const gw = settings?.customGateways.find((g) => g.providerId === providerId && g.enabled);
  const gwModel = gw?.models.find((m) => m.id === modelId);
  const override = params.localOverrides?.[makeModelCapKey(providerId, modelId)];

  if (gwModel) {
    if (gwModel.thinkingEfforts && gwModel.thinkingEfforts.length > 0) {
      const activeList = gwModel.thinkingEfforts.filter((e) => e !== "off");
      return { providerId, modelId, supportsThinking: gwModel.reasoning && activeList.length > 0, availableEfforts: activeList };
    }
    if (override) {
      return { providerId, modelId, supportsThinking: override.supportsThinking, availableEfforts: override.supportsThinking ? normalizeDeclaredEfforts(override.efforts) : [] };
    }
    return { providerId, modelId, supportsThinking: gwModel.reasoning, availableEfforts: gwModel.reasoning ? [...DEFAULT_DECLARED_EFFORTS] : [] };
  }
  if (override) {
    return { providerId, modelId, supportsThinking: override.supportsThinking, availableEfforts: override.supportsThinking ? normalizeDeclaredEfforts(override.efforts) : [] };
  }
  const inferred = inferThinkingSupport(modelId);
  return { providerId, modelId, supportsThinking: inferred, availableEfforts: inferred ? [...DEFAULT_DECLARED_EFFORTS] : [] };
}

type ModelThinkingCapsStore = {
  overrides: Record<string, ModelThinkingCapOverride>;
  setModelCapability: (providerId: string, modelId: string, cap: ModelThinkingCapOverride) => void;
  setBatchCapabilities: (entries: Record<string, ModelThinkingCapOverride>) => void;
};

export const useModelThinkingCapsStore = create<ModelThinkingCapsStore>()(
  persist(
    (set) => ({
      overrides: {},
      setModelCapability: (providerId, modelId, cap) =>
        set((s) => ({ overrides: { ...s.overrides, [makeModelCapKey(providerId, modelId)]: cap } })),
      setBatchCapabilities: (entries) => set((s) => ({ overrides: { ...s.overrides, ...entries } })),
    }),
    { name: "silan-model-thinking-caps" },
  ),
);
