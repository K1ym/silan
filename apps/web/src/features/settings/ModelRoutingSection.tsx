import { useEffect, useMemo, useRef, useState } from "react";
import { CaretDown, CaretRight, Plus, Trash } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import type {
  ModelGatewayConfig, ProviderProbeEntry, ProviderProbeOverview, RuntimeModelSettings, RuntimeModelSettingsResponse,
} from "@/api/silanTypes";
import { ModelOnboardingPanel, toggleCapabilityLevel } from "@/features/settings/ModelOnboardingPanel";
import { findScopedVaultSecret } from "@/features/settings/PrivacyModals";
import { translateModelError } from "@/lib/modelErrorTranslator";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  DEFAULT_DECLARED_EFFORTS, makeModelCapKey, THINKING_EFFORT_LABELS, useModelThinkingCapsStore,
} from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { ActionOutcome, BotRecord, VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

type ProviderSpec = { id: string; name: string; kind: "cloud" | "local"; secretName?: string; endpoint: string; contextWindow: number; offlineHint?: string; models: { id: string; tier: "轻量快速" | "日常推荐" | "深度思考" }[] };

const BUILTIN_IDS = new Set(["openai", "anthropic", "google", "deepseek", "openrouter", "xai"]);
const PROVIDERS: ProviderSpec[] = [
  { id: "openai", name: "OpenAI", kind: "cloud", secretName: "OPENAI_API_KEY", endpoint: "https://api.openai.com/v1", contextWindow: 128000, models: [{ id: "gpt-5", tier: "深度思考" }, { id: "gpt-4.1-mini", tier: "轻量快速" }] },
  { id: "anthropic", name: "Anthropic", kind: "cloud", secretName: "ANTHROPIC_API_KEY", endpoint: "https://api.anthropic.com/v1", contextWindow: 200000, models: [{ id: "claude-sonnet-4-5", tier: "日常推荐" }, { id: "claude-haiku-4-5", tier: "轻量快速" }] },
  { id: "google", name: "Google Gemini", kind: "cloud", secretName: "GEMINI_API_KEY", endpoint: "https://generativelanguage.googleapis.com/v1beta/openai", contextWindow: 1000000, models: [{ id: "gemini-2.5-pro", tier: "深度思考" }, { id: "gemini-2.5-flash", tier: "轻量快速" }] },
  { id: "deepseek", name: "DeepSeek", kind: "cloud", secretName: "DEEPSEEK_API_KEY", endpoint: "https://api.deepseek.com/v1", contextWindow: 128000, models: [{ id: "deepseek-chat", tier: "日常推荐" }, { id: "deepseek-reasoner", tier: "深度思考" }] },
  { id: "openrouter", name: "OpenRouter", kind: "cloud", secretName: "OPENROUTER_API_KEY", endpoint: "https://openrouter.ai/api/v1", contextWindow: 128000, models: [{ id: "anthropic/claude-sonnet-4.5", tier: "日常推荐" }] },
  { id: "ollama", name: "本机 Ollama (11434)", kind: "local", endpoint: "http://127.0.0.1:11434/v1", contextWindow: 32768, offlineHint: "未检测到本机 Ollama，请先运行 ollama serve 后重新探测。", models: [{ id: "qwen2.5:14b", tier: "日常推荐" }, { id: "qwen2.5:7b", tier: "轻量快速" }, { id: "deepseek-r1:14b", tier: "深度思考" }] },
  { id: "lmstudio", name: "LM Studio (1234)", kind: "local", endpoint: "http://127.0.0.1:1234/v1", contextWindow: 32768, offlineHint: "未检测到 LM Studio，请在 LM Studio 开启 Local Server 后重新探测。", models: [{ id: "gemma-3-12b-it", tier: "日常推荐" }] },
];

type ProviderProbeEntryWithReachability = ProviderProbeEntry & { reachable?: boolean; latencyMs?: number; plainMessage?: string };
export type ProviderProbeStatus = "reachable" | "unreachable" | "unverified" | null | undefined;
export type ProviderStatusBadge = { state: "connected" | "failed" | "enabled" | "saved" | "unconfigured"; label: "已连接" | "连接失败" | "已启用" | "已保存" | "未配置"; dotClass: string };
export type DefaultModelResolution = { defaultProvider: string | null; defaultModelId: string | null; changed: boolean; fallbackLabel: string | null };
export type ProbeTarget = { providerId: string; baseUrl: string; modelId: string };
export type SerializedModelSettingsState = { defaultProvider: string | null; defaultModelId: string | null; defaultThinkingEffort?: ThinkingEffort; customGateways: ModelGatewayConfig[] };

const normalizeProbeUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();
const matchesLocalFamily = (providerId: string, specId: string) => providerId === specId || providerId.startsWith(`${specId}-`);

export function makeProbeBindingKey(target: ProbeTarget): string {
  return `${target.providerId.trim()}::${normalizeProbeUrl(target.baseUrl)}::${target.modelId.trim()}`;
}

export function invalidateProbeEntriesByProvider(cache: Readonly<Record<string, ProviderProbeStatus>>, providerIds: readonly string[]): Record<string, ProviderProbeStatus> {
  const prefixes = providerIds.map((p) => `${p.trim()}::`).filter((p) => p.length > 2);
  if (!prefixes.length) return { ...cache };
  const next: Record<string, ProviderProbeStatus> = {};
  for (const [key, val] of Object.entries(cache)) if (!prefixes.some((pre) => key.startsWith(pre))) next[key] = val;
  return next;
}

export function shouldAcceptProbeResult(startGen: number, curGen: number, startNonce: number, curNonce: number): boolean {
  return startGen === curGen && startNonce === curNonce;
}

export function resolveProviderProbeTarget(params: { spec: Pick<ProviderSpec, "id" | "kind" | "endpoint" | "models">; gateways: readonly ModelGatewayConfig[]; defaultProvider?: string | null; defaultModelId?: string | null }): { target: ProbeTarget; enabledLocalGateway: ModelGatewayConfig | null } {
  const enabledLocalGateway = params.spec.kind === "local" ? (params.gateways.find((g) => g.enabled && matchesLocalFamily(g.providerId, params.spec.id)) ?? null) : null;
  const providerId = enabledLocalGateway?.providerId ?? params.spec.id;
  const baseUrl = enabledLocalGateway?.baseUrl ?? params.spec.endpoint;
  const modelId = params.defaultProvider === providerId && params.defaultModelId ? params.defaultModelId : (enabledLocalGateway?.models[0]?.id ?? params.spec.models[0]?.id ?? "");
  return { target: { providerId, baseUrl, modelId }, enabledLocalGateway };
}

export function createSerializedSettingsQueue(getState: () => SerializedModelSettingsState, setState: (next: SerializedModelSettingsState) => void) {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enqueue<T>(step: (cur: SerializedModelSettingsState) => Promise<{ nextState?: SerializedModelSettingsState; result: T }>): Promise<T> {
      const run = tail.then(async () => { const out = await step(getState()); if (out.nextState) setState(out.nextState); return out.result; });
      tail = run.catch(() => {});
      return run;
    },
  };
}

const REASONING_MODEL_RX = /(?:^|[/:_-])(o1|o3|o4|gpt-5|deepseek-r1|deepseek-reasoner|claude-sonnet-4|claude-opus|gemini-2\.5|qwq)(?:$|[/:._-])/i;
export function inferModelReasoning(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return normalized.length > 0 && REASONING_MODEL_RX.test(normalized);
}

export function resolveProviderStatusBadge(params: {
  kind: "cloud" | "local"; hasSavedKey?: boolean; configured?: boolean; localGatewayEnabled?: boolean; probeStatus?: ProviderProbeStatus;
}): ProviderStatusBadge {
  if (params.probeStatus === "reachable") return { state: "connected", label: "已连接", dotClass: "bg-green" };
  if (params.probeStatus === "unreachable") return { state: "failed", label: "连接失败", dotClass: "bg-red" };
  if (params.kind === "local" && params.localGatewayEnabled) return { state: "enabled", label: "已启用", dotClass: "bg-accent" };
  if (params.hasSavedKey || params.configured) return { state: "saved", label: "已保存", dotClass: "bg-ink-3" };
  return { state: "unconfigured", label: "未配置", dotClass: "bg-line-strong" };
}

function isProviderConfigured(configuredProviders: ReadonlyMap<string, boolean> | ReadonlySet<string> | readonly string[] | undefined, providerId: string): boolean {
  if (!configuredProviders) return false;
  if ("get" in configuredProviders) return Boolean(configuredProviders.get(providerId));
  if ("has" in configuredProviders) return configuredProviders.has(providerId);
  return configuredProviders.includes(providerId);
}

export function resolveNextDefaultAfterGatewayToggle(params: {
  currentDefaultProvider: string | null | undefined; currentDefaultModelId: string | null | undefined;
  gateways: readonly ModelGatewayConfig[]; toggledGatewayId: string; nextEnabled: boolean;
  configuredProviders?: ReadonlyMap<string, boolean> | ReadonlySet<string> | readonly string[];
}): DefaultModelResolution {
  const curProvider = params.currentDefaultProvider ?? null;
  const curModelId = params.currentDefaultModelId ?? null;
  const toggled = params.gateways.find((g) => g.id === params.toggledGatewayId);
  if (params.nextEnabled || !toggled || !curProvider || curProvider !== toggled.providerId) {
    return { defaultProvider: curProvider, defaultModelId: curModelId, changed: false, fallbackLabel: null };
  }
  const nextGateways = params.gateways.map((g) => (g.id === params.toggledGatewayId ? { ...g, enabled: false } : g));
  const disabledProviderIds = new Set(nextGateways.filter((g) => !g.enabled).map((g) => g.providerId));
  const hit = (defaultProvider: string, defaultModelId: string, label: string): DefaultModelResolution => ({
    defaultProvider, defaultModelId, changed: true, fallbackLabel: `${defaultModelId} (${label})`,
  });
  for (const sp of PROVIDERS) {
    if (sp.kind === "local") {
      const localGw = nextGateways.find((g) => g.enabled && matchesLocalFamily(g.providerId, sp.id) && g.models.length > 0);
      if (localGw) return hit(localGw.providerId, localGw.models[0].id, localGw.label);
    }
    if (isProviderConfigured(params.configuredProviders, sp.id) && !disabledProviderIds.has(sp.id) && sp.models[0]) {
      return hit(sp.id, sp.models[0].id, sp.name);
    }
  }
  const fallbackGw = nextGateways.find((g) => g.enabled && g.models.length > 0);
  if (fallbackGw) return hit(fallbackGw.providerId, fallbackGw.models[0].id, fallbackGw.label);
  return { defaultProvider: null, defaultModelId: null, changed: true, fallbackLabel: null };
}

export function ModelRoutingSection({
  daemonReady, modelSettings, providerOverview, vaultKeys, sectionError, bots, onSaveModelSettings, onRefreshDaemon, onNotify,
}: {
  daemonReady: boolean;
  modelSettings: RuntimeModelSettingsResponse | null;
  providerOverview: ProviderProbeOverview | null;
  vaultKeys: VaultKeyRecord[];
  sectionError?: string;
  bots?: BotRecord[];
  onSaveModelSettings: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const persisted = modelSettings?.settings;
  const gateways = persisted?.customGateways ?? [];
  const capOverrides = useModelThinkingCapsStore((s) => s.overrides);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedGwId, setExpandedGwId] = useState<string | null>(null);
  const [advOpen, setAdvOpen] = useState<Record<string, boolean>>({});
  const [botsOpen, setBotsOpen] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [customUrlDraft, setCustomUrlDraft] = useState("");
  const [customModelsDraft, setCustomModelsDraft] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [probeStates, setProbeStates] = useState<Record<string, ProviderProbeStatus>>({});
  const configGenRef = useRef(0);
  const probeNonceByKeyRef = useRef(new Map<string, number>());
  const pendingWritesRef = useRef(0);
  const settingsStateRef = useRef<SerializedModelSettingsState>({
    defaultProvider: persisted?.defaultProvider ?? null,
    defaultModelId: persisted?.defaultModelId ?? null,
    defaultThinkingEffort: persisted?.defaultThinkingEffort,
    customGateways: gateways,
  });
  const settingsQueueRef = useRef(createSerializedSettingsQueue(() => settingsStateRef.current, (next) => { settingsStateRef.current = next; }));
  const configFingerprint = useMemo(
    () => JSON.stringify({ p: persisted?.defaultProvider ?? null, m: persisted?.defaultModelId ?? null, g: gateways.map((g) => [g.id, g.providerId, g.baseUrl, g.enabled, g.models.map((m) => [m.id, m.reasoning, m.thinkingEfforts ?? null])]) }),
    [gateways, persisted?.defaultModelId, persisted?.defaultProvider],
  );
  const lastFingerprintRef = useRef(configFingerprint);
  useEffect(() => {
    if (pendingWritesRef.current === 0) settingsStateRef.current = { defaultProvider: persisted?.defaultProvider ?? null, defaultModelId: persisted?.defaultModelId ?? null, defaultThinkingEffort: persisted?.defaultThinkingEffort, customGateways: gateways };
    if (lastFingerprintRef.current !== configFingerprint) { lastFingerprintRef.current = configFingerprint; configGenRef.current += 1; }
  }, [configFingerprint, gateways, persisted?.defaultModelId, persisted?.defaultProvider, persisted?.defaultThinkingEffort]);

  const bumpConfigAndInvalidate = (providerIds: readonly string[]) => { configGenRef.current += 1; setProbeStates((cur) => invalidateProbeEntriesByProvider(cur, providerIds)); };
  const enqueueSettingsWrite = <T,>(step: (cur: SerializedModelSettingsState) => Promise<{ nextState?: SerializedModelSettingsState; result: T }>): Promise<T> => {
    pendingWritesRef.current += 1;
    return settingsQueueRef.current.enqueue(step).finally(() => { pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1); });
  };

  const configuredMap = useMemo(() => { const map = new Map<string, boolean>(); for (const entry of providerOverview?.providers ?? []) map.set(entry.provider, entry.configured); return map; }, [providerOverview?.providers]);
  const overviewProbeMap = useMemo(() => {
    const map = new Map<string, ProviderProbeStatus>();
    for (const raw of providerOverview?.providers ?? []) {
      const entry = raw as ProviderProbeEntryWithReachability;
      if (entry.reachable === true) map.set(entry.provider, "reachable");
      else if (entry.reachable === false) map.set(entry.provider, "unreachable");
    }
    return map;
  }, [providerOverview?.providers]);
  const disabledGatewayProviderIds = useMemo(() => new Set(gateways.filter((g) => !g.enabled).map((g) => g.providerId)), [gateways]);

  const modelOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    const addOpt = (pid: string, mid: string, name: string) => { const v = `${pid}::${mid}`; if (!seen.has(v)) { seen.add(v); out.push({ value: v, label: `${mid} (${name})` }); } };
    for (const sp of PROVIDERS) {
      const localGw = sp.kind === "local" ? gateways.find((g) => g.enabled && matchesLocalFamily(g.providerId, sp.id)) : null;
      const ready = sp.kind === "local" ? Boolean(localGw || (configuredMap.get(sp.id) && !disabledGatewayProviderIds.has(sp.id))) : Boolean(configuredMap.get(sp.id));
      if (ready) for (const m of localGw ? localGw.models : sp.models) addOpt(localGw?.providerId ?? sp.id, m.id, sp.name);
    }
    for (const gw of gateways) if (gw.enabled) for (const m of gw.models) addOpt(gw.providerId, m.id, gw.label);
    if (persisted?.defaultProvider && persisted?.defaultModelId && !disabledGatewayProviderIds.has(persisted.defaultProvider)) {
      addOpt(persisted.defaultProvider, persisted.defaultModelId, persisted.defaultProvider);
    }
    return out;
  }, [configuredMap, disabledGatewayProviderIds, gateways, persisted]);

  const hasAnyConfigured = modelOptions.length > 0 || gateways.length > 0;
  const showOnboarding = onboardingOpen || !hasAnyConfigured;
  const selectedValue = persisted?.defaultProvider && persisted?.defaultModelId && !disabledGatewayProviderIds.has(persisted.defaultProvider)
    ? `${persisted.defaultProvider}::${persisted.defaultModelId}` : "";
  const collaborators = useMemo(() => (bots ?? []).filter((b) => !b.isMainBrain && b.lifecycleState !== "archived"), [bots]);

  const preserveEffort = (cur: SerializedModelSettingsState) =>
    cur.defaultThinkingEffort ? { defaultThinkingEffort: cur.defaultThinkingEffort } : {};

  const handleDefaultSelect = async (val: string) => {
    if (!daemonReady) return;
    await enqueueSettingsWrite(async (cur) => {
      const [defaultProvider, defaultModelId] = val ? val.split("::") : [null, null];
      const next: RuntimeModelSettings = { defaultProvider: defaultProvider ?? null, defaultModelId: defaultModelId ?? null, ...preserveEffort(cur), customGateways: cur.customGateways };
      const res = await onSaveModelSettings(next);
      onNotify(res.message);
      if (res.ok) configGenRef.current += 1;
      return { nextState: res.ok ? next : undefined, result: res.ok };
    });
  };

  const handleOnboardingComplete = async (payload: { gateway: ModelGatewayConfig; defaultModelId: string }) => {
    const ok = await enqueueSettingsWrite(async (cur) => {
      const next: RuntimeModelSettings = { defaultProvider: payload.gateway.providerId, defaultModelId: payload.defaultModelId, ...preserveEffort(cur), customGateways: [...cur.customGateways, payload.gateway] };
      const res = await onSaveModelSettings(next);
      onNotify(res.message);
      if (res.ok) bumpConfigAndInvalidate([payload.gateway.providerId]);
      return { nextState: res.ok ? next : undefined, result: res.ok };
    });
    if (ok) { await onRefreshDaemon(); setOnboardingOpen(false); }
    return ok;
  };

  const handleUpdateGatewayModelCap = async (gw: ModelGatewayConfig, modelId: string, nextThinking: boolean, nextLevels: ThinkingEffort[]) => {
    useModelThinkingCapsStore.getState().setModelCapability(gw.providerId, modelId, { supportsThinking: nextThinking, efforts: nextThinking ? nextLevels : [] });
    if (!daemonReady) return;
    await enqueueSettingsWrite(async (cur) => {
      const nextGateways = cur.customGateways.map((g) => g.id !== gw.id ? g : {
        ...g,
        models: g.models.map((m) => {
          if (m.id !== modelId) return m;
          const { thinkingEfforts: _drop, ...rest } = m;
          return nextThinking && nextLevels.length > 0 ? { ...rest, reasoning: true, thinkingEfforts: nextLevels } : { ...rest, reasoning: nextThinking };
        }),
      });
      const next: RuntimeModelSettings = { defaultProvider: cur.defaultProvider, defaultModelId: cur.defaultModelId, ...preserveEffort(cur), customGateways: nextGateways };
      const res = await onSaveModelSettings(next);
      if (!res.ok) onNotify(res.message);
      return { nextState: res.ok ? next : undefined, result: res.ok };
    });
  };

  const handleSaveCloudKey = async (spec: ProviderSpec) => {
    const raw = keyDraft.trim();
    if (!daemonReady || !spec.secretName || raw.length < 8) { onNotify("请输入完整的 API 密钥"); return; }
    const existingGlobal = findScopedVaultSecret(vaultKeys, spec.secretName, null);
    setKeyDraft(""); setBusyId(spec.id);
    try {
      let rotated = false;
      if (existingGlobal) { await silanClient.rotateSecret(existingGlobal.id, { value: raw, callerSpaceId: null }); rotated = true; }
      else {
        try { await silanClient.storeSecret({ name: spec.secretName, value: raw, kind: "api_key", spaceId: null }); }
        catch (storeErr) {
          if (storeErr instanceof SilanApiError && storeErr.status === 409) {
            const liveGlobal = findScopedVaultSecret((await silanClient.listSecrets(null)).secrets, spec.secretName, null);
            if (!liveGlobal) throw storeErr;
            await silanClient.rotateSecret(liveGlobal.id, { value: raw, callerSpaceId: null }); rotated = true;
          } else throw storeErr;
        }
      }
      await onRefreshDaemon();
      bumpConfigAndInvalidate([spec.id, ...gateways.filter((g) => g.secretName === spec.secretName).map((g) => g.providerId)]);
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: true, text: rotated ? `全局密钥已加密轮换（${spec.secretName}，永不回显明文）。` : `密钥已加密存入本机安全箱（${spec.secretName}，永不回显明文）。` } }));
      onNotify(rotated ? `已更新 ${spec.name} 密钥` : `已保存 ${spec.name} 密钥`);
    } catch (err) { setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: translateModelError(err).message } })); }
    finally { setBusyId((cur) => (cur === spec.id ? null : cur)); }
  };

  const handleProbeProvider = async (spec: ProviderSpec) => {
    if (!daemonReady) return;
    const { target } = resolveProviderProbeTarget({ spec, gateways: settingsStateRef.current.customGateways, defaultProvider: settingsStateRef.current.defaultProvider, defaultModelId: settingsStateRef.current.defaultModelId });
    const probeKey = makeProbeBindingKey(target);
    const startGen = configGenRef.current;
    const nextNonce = (probeNonceByKeyRef.current.get(probeKey) ?? 0) + 1;
    probeNonceByKeyRef.current.set(probeKey, nextNonce);
    setBusyId(spec.id);
    try {
      const res = await silanClient.probeProviders({ checkReachability: true, provider: target.providerId, modelId: target.modelId });
      await onRefreshDaemon();
      if (!shouldAcceptProbeResult(startGen, configGenRef.current, nextNonce, probeNonceByKeyRef.current.get(probeKey) ?? 0)) return;
      const hit = (res.providers ?? []).find((p) => p.provider === target.providerId) as ProviderProbeEntryWithReachability | undefined;
      const gwHit = (res.customGateways ?? []).find((g) => g.providerId === target.providerId && g.enabled);
      setProbeStates((cur) => ({ ...cur, [probeKey]: hit?.reachable === true ? "reachable" : hit?.reachable === false ? "unreachable" : "unverified" }));
      setFeedback((cur) => ({
        ...cur,
        [spec.id]: hit?.reachable === true
          ? { ok: true, text: `连接探活通过${typeof hit.latencyMs === "number" ? `（${hit.latencyMs}ms）` : ""}，模型 ${target.modelId} 可正常响应。` }
          : hit?.reachable === false
            ? { ok: false, text: hit.plainMessage || `连接探活失败：${target.providerId} / ${target.modelId} 当前不可达，请检查密钥、服务地址或模型名称。` }
            : hit?.configured || gwHit?.configured
              ? { ok: true, text: "凭据配置有效（宿主未返回实时连通回执，请确认上游服务可达）。" }
              : { ok: false, text: spec.kind === "local" ? (spec.offlineHint ?? "未检测到本机服务") : "尚未检测到有效密钥绑定，请先保存密钥后重试。" },
      }));
    } catch (err) {
      if (!shouldAcceptProbeResult(startGen, configGenRef.current, nextNonce, probeNonceByKeyRef.current.get(probeKey) ?? 0)) return;
      setProbeStates((cur) => ({ ...cur, [probeKey]: "unreachable" }));
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: translateModelError(err).message } }));
    } finally { setBusyId((cur) => (cur === spec.id ? null : cur)); }
  };

  const handleDeriveCustomGateway = async (spec: ProviderSpec) => {
    if (!daemonReady) return;
    const isBuiltin = BUILTIN_IDS.has(spec.id);
    const baseUrl = isBuiltin ? customUrlDraft.trim() : (customUrlDraft.trim() || spec.endpoint);
    let parsedUrl: URL | null = null;
    try { parsedUrl = baseUrl ? new URL(baseUrl) : null; } catch { parsedUrl = null; }
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: "请输入有效的自定义网关 Base URL（需以 http:// 或 https:// 开头）。" } }));
      onNotify("请输入有效的自定义网关 Base URL"); return;
    }
    if (isBuiltin && normalizeProbeUrl(baseUrl) === normalizeProbeUrl(spec.endpoint)) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: "内置官方端点不可直接覆写，请输入区别于官方地址的自定义代理或私有兼容网关地址。" } }));
      onNotify("自定义代理地址需区别于官方内置端点"); return;
    }
    const modelIds = (customModelsDraft.trim() ? customModelsDraft.split(/[,\n]/) : spec.models.map((m) => m.id)).map((s) => s.trim()).filter(Boolean);
    if (redactAllSecrets(`${baseUrl}\n${modelIds.join(",")}`).redactedCount > 0) { onNotify("检测到疑似明文密钥，请仅在密钥栏粘贴密钥原文"); return; }
    const baseSlug = spec.kind === "local" ? `${spec.id}-local` : `${spec.id}-custom`;
    setBusyId(spec.id);
    const derived = await enqueueSettingsWrite(async (cur) => {
      const providerId = `${baseSlug}${cur.customGateways.some((g) => g.providerId === baseSlug) ? `-${Date.now().toString(36).slice(-3)}` : ""}`;
      if (BUILTIN_IDS.has(providerId)) return { result: null as string | null };
      const entry: ModelGatewayConfig = {
        id: `gw-${providerId}-${Date.now().toString(36).slice(-4)}`, providerId,
        label: spec.kind === "local" ? spec.name : `${spec.name} 自定义网关`, baseUrl,
        secretName: spec.kind === "local" ? null : (spec.secretName ?? null), enabled: true,
        models: modelIds.map((id) => ({ id, contextWindow: spec.contextWindow, maxTokens: 16384, reasoning: inferModelReasoning(id), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
      };
      const next: RuntimeModelSettings = { defaultProvider: cur.defaultProvider, defaultModelId: cur.defaultModelId, ...preserveEffort(cur), customGateways: [...cur.customGateways, entry] };
      const res = await onSaveModelSettings(next);
      onNotify(res.message);
      if (res.ok) bumpConfigAndInvalidate([providerId, spec.id]);
      return { nextState: res.ok ? next : undefined, result: res.ok ? providerId : null };
    });
    setBusyId((cur) => (cur === spec.id ? null : cur));
    if (derived) { setCustomUrlDraft(""); setCustomModelsDraft(""); setFeedback((cur) => ({ ...cur, [spec.id]: { ok: true, text: `已派生并挂载自定义网关 ${derived}（费用按上游实际计费）。` } })); }
  };

  const mutateGateway = (gw: ModelGatewayConfig, kind: "toggle" | "delete", nextEnabled: boolean) => {
    void enqueueSettingsWrite(async (cur) => {
      const targetGw = cur.customGateways.find((g) => g.id === gw.id) ?? gw;
      const nextGateways = kind === "delete" ? cur.customGateways.filter((g) => g.id !== gw.id) : cur.customGateways.map((g) => (g.id === gw.id ? { ...g, enabled: nextEnabled } : g));
      const resolution = resolveNextDefaultAfterGatewayToggle({ currentDefaultProvider: cur.defaultProvider, currentDefaultModelId: cur.defaultModelId, gateways: cur.customGateways, toggledGatewayId: gw.id, nextEnabled, configuredProviders: configuredMap });
      const nextSettings: RuntimeModelSettings = { defaultProvider: resolution.defaultProvider, defaultModelId: resolution.defaultModelId, ...preserveEffort(cur), customGateways: nextGateways };
      const res = await onSaveModelSettings(nextSettings);
      if (!res.ok) { onNotify(res.message); return { result: false }; }
      const localSpec = PROVIDERS.find((p) => p.kind === "local" && matchesLocalFamily(targetGw.providerId, p.id));
      bumpConfigAndInvalidate(localSpec ? [targetGw.providerId, localSpec.id] : [targetGw.providerId]);
      const verb = kind === "delete" ? "删除" : "停用";
      if (!nextEnabled && resolution.changed) {
        onNotify(resolution.fallbackLabel ? `已${verb}网关「${targetGw.label}」，默认模型已切换为 ${resolution.fallbackLabel}` : `已${verb}网关「${targetGw.label}」，默认模型已恢复自动选择`);
      } else onNotify(res.message);
      return { nextState: nextSettings, result: true };
    });
  };

  return (
    <div>
      {sectionError && <div className="mb-3 rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-red">读取模型配置失败（{sectionError}）</div>}

      {showOnboarding ? (
        <ModelOnboardingPanel daemonReady={daemonReady} vaultKeys={vaultKeys} existingProviderIds={gateways.map((g) => g.providerId)} onComplete={handleOnboardingComplete} onCancel={hasAnyConfigured ? () => setOnboardingOpen(false) : undefined} onNotify={onNotify} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft py-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">默认对话模型</div>
            <div className="mt-0.5 text-meta text-ink-3">思考深度在对话输入框按轮次切换；协作者可单独指定模型</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="默认对话模型" disabled={!daemonReady} value={selectedValue} onChange={(e) => void handleDefaultSelect(e.target.value)} className="h-8 min-w-[180px] max-w-[220px] rounded-control border border-line-strong bg-surface px-2.5 text-ui text-ink outline-none focus:border-accent">
              <option value="">自动选择已就绪模型</option>
              {modelOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
            <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setOnboardingOpen(true)}><Plus size={12.5} /><span>连接新模型服务</span></Button>
          </div>
        </div>
      )}

      {gateways.length > 0 && (
        <>
          <div className="pt-5 pb-1.5 text-meta font-medium text-ink-4">已连接模型服务 ({gateways.length})</div>
          <div className="divide-y divide-line-soft">
            {gateways.map((gw) => {
              const reasoningCount = gw.models.filter((m) => m.reasoning).length;
              const capOpen = expandedGwId === gw.id;
              return (
                <div key={gw.id} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-ui font-medium text-ink">
                        <span>{gw.label}</span><span className="font-mono text-micro text-ink-4">{gw.providerId}</span>
                        {!gw.enabled && <span className="text-micro text-ink-4">已停用</span>}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-micro text-ink-3">{gw.baseUrl}</div>
                      <div className="mt-0.5 text-micro text-ink-4">{gw.models.length} 个模型{reasoningCount > 0 ? ` · 含 ${reasoningCount} 个支持思考` : ""} · 费用按上游实际计费</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button type="button" aria-expanded={capOpen} onClick={() => setExpandedGwId(capOpen ? null : gw.id)} className={cn("rounded-control px-2 py-1 text-meta transition-colors", capOpen ? "bg-hover-2 text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}>能力</button>
                      <Switch checked={gw.enabled} disabled={!daemonReady} onChange={(v) => mutateGateway(gw, "toggle", v)} label={`启停 ${gw.label}`} />
                      <button type="button" aria-label={`删除 ${gw.label}`} disabled={!daemonReady} onClick={() => mutateGateway(gw, "delete", false)} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-red disabled:opacity-40"><Trash size={13.5} /></button>
                    </div>
                  </div>
                  {capOpen && (
                    <div className="mt-2.5 ml-2 divide-y divide-line-soft border-l border-line-strong pl-3">
                      {gw.models.map((m) => {
                        const ov = capOverrides[makeModelCapKey(gw.providerId, m.id)];
                        const thinking = m.thinkingEfforts?.length ? m.reasoning : (ov ? ov.supportsThinking : m.reasoning);
                        const activeLevels: ThinkingEffort[] = m.thinkingEfforts?.filter((e) => e !== "off").length
                          ? m.thinkingEfforts.filter((e) => e !== "off")
                          : (ov?.efforts.length ? ov.efforts : (thinking ? [...DEFAULT_DECLARED_EFFORTS] : []));
                        return (
                          <div key={m.id} className="flex flex-col gap-2 py-2.5 text-meta">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono text-ink">{m.name || m.id}</span>
                              <div className="flex items-center gap-2"><span className="text-micro text-ink-4">支持思考</span><Switch checked={thinking} label={`切换 ${m.id} 支持思考`} onChange={(v) => void handleUpdateGatewayModelCap(gw, m.id, v, v ? (activeLevels.length ? activeLevels : [...DEFAULT_DECLARED_EFFORTS]) : [])} /></div>
                            </div>
                            {thinking && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {DEFAULT_DECLARED_EFFORTS.map((lvl) => {
                                  const on = activeLevels.includes(lvl);
                                  return <button key={lvl} type="button" data-cap-model-id={m.id} data-cap-level={lvl} aria-pressed={on} onClick={() => void handleUpdateGatewayModelCap(gw, m.id, true, toggleCapabilityLevel(activeLevels, lvl))} className={cn("h-6 rounded-control border px-2 text-micro transition-colors", on ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line-strong bg-surface text-ink-3 hover:text-ink")}>{THINKING_EFFORT_LABELS[lvl]}</button>;
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="pt-5 pb-1.5 text-meta font-medium text-ink-4">内置服务商与本机引擎</div>
      <div className="divide-y divide-line-soft">
        {PROVIDERS.map((spec) => {
          const isExpanded = expandedId === spec.id;
          const isBuiltin = BUILTIN_IDS.has(spec.id);
          const { target: probeTarget, enabledLocalGateway: localGw } = resolveProviderProbeTarget({ spec, gateways, defaultProvider: persisted?.defaultProvider, defaultModelId: persisted?.defaultModelId });
          const keyRec = spec.secretName ? findScopedVaultSecret(vaultKeys, spec.secretName, null) : null;
          const probeKey = makeProbeBindingKey(probeTarget);
          const hasLocalDisabledOnly = spec.kind === "local" && !localGw && gateways.some((g) => !g.enabled && matchesLocalFamily(g.providerId, spec.id));
          const probeStatus = Object.prototype.hasOwnProperty.call(probeStates, probeKey) ? probeStates[probeKey] : hasLocalDisabledOnly ? undefined : overviewProbeMap.get(probeTarget.providerId);
          const badge = resolveProviderStatusBadge({ kind: spec.kind, hasSavedKey: Boolean(keyRec), configured: Boolean(configuredMap.get(spec.id)) && !hasLocalDisabledOnly, localGatewayEnabled: Boolean(localGw?.enabled), probeStatus });
          const fb = feedback[spec.id];
          const isBusy = busyId === spec.id;
          return (
            <div key={spec.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-base text-ink">{spec.name}</span>
                  <span className="inline-flex items-center gap-1.5 text-meta text-ink-3"><span aria-hidden className={cn("size-1.5 rounded-full", badge.dotClass)} /><span>{badge.label}</span></span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {badge.state !== "unconfigured" && <Button variant="ghost" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>{isBusy ? "检测中…" : "测试"}</Button>}
                  <Button variant="secondary" size="sm" onClick={() => { setKeyDraft(""); setCustomUrlDraft(isBuiltin ? "" : spec.endpoint); setCustomModelsDraft(spec.models.map((m) => m.id).join(", ")); setExpandedId(isExpanded ? null : spec.id); }}>{isExpanded ? "收起" : "配置"}</Button>
                </div>
              </div>
              {!isExpanded && fb && <div className={cn("mt-1.5 text-meta", fb.ok ? "text-green" : "text-red")}>{fb.text}</div>}
              {isExpanded && (
                <div className="mat-card-subtle anim-fade-in mt-3 flex flex-col gap-3 rounded-card p-3.5">
                  {spec.kind === "local" ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-ink-2">
                      <span>{badge.state === "connected" ? `本机端点 ${spec.endpoint} 已连通` : badge.state === "failed" ? `本机端点 ${spec.endpoint} 连接失败，请检查服务后重试` : badge.state === "enabled" || badge.state === "saved" ? `本机端点 ${spec.endpoint} 已配置（点击测试确认实时可达）` : spec.offlineHint}</span>
                      <div className="flex items-center gap-1.5">
                        {!localGw && <Button variant="primary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleDeriveCustomGateway(spec)}>启用本机网关</Button>}
                        <Button variant="secondary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>测试连接</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input type="password" uiSize="sm" tone="surface" mono autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder={keyRec ? `已存 ${keyRec.masked}，输入新密钥替换…` : `粘贴 ${spec.name} API 密钥…`} aria-label={`${spec.name} API 密钥`} className="min-w-[180px] flex-1" />
                      <Button variant="primary" size="sm" disabled={!daemonReady || isBusy || keyDraft.trim().length < 8} onClick={() => void handleSaveCloudKey(spec)}>保存</Button>
                      <Button variant="secondary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>测试连接</Button>
                    </div>
                  )}
                  {fb && <div className={cn("text-meta", fb.ok ? "text-green" : "text-red")}>{fb.text}</div>}
                  <button type="button" onClick={() => setAdvOpen((cur) => ({ ...cur, [spec.id]: !cur[spec.id] }))} className="inline-flex items-center gap-1 self-start text-meta text-ink-3 hover:text-ink">
                    {advOpen[spec.id] ? <CaretDown size={12} /> : <CaretRight size={12} />}<span>高级：自定义兼容网关</span>
                  </button>
                  {advOpen[spec.id] && (
                    <div className="flex flex-col gap-2.5 border-t border-line-soft pt-2.5">
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div><label className="mb-1 block text-micro text-ink-3">{isBuiltin ? "自定义代理 Base URL" : "Base URL"}</label><Input uiSize="sm" tone="surface" mono value={customUrlDraft} onChange={(e) => setCustomUrlDraft(e.target.value)} placeholder={isBuiltin ? "https://your-proxy.example.com/v1" : spec.endpoint} aria-label={isBuiltin ? `${spec.name} 自定义代理 Base URL` : `${spec.name} Base URL`} /></div>
                        <div><label className="mb-1 block text-micro text-ink-3">派生兼容网关模型列表</label><Input uiSize="sm" tone="surface" mono value={customModelsDraft} onChange={(e) => setCustomModelsDraft(e.target.value)} placeholder="model-a, model-b" /></div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-micro text-ink-3">{isBuiltin ? `官方端点 ${spec.endpoint} 保持直连；保存将派生 ${spec.id}-custom 网关。` : "免密钥直连本机兼容服务。"}</span>
                        <Button variant="secondary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleDeriveCustomGateway(spec)}>另存为自定义兼容网关</Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {collaborators.length > 0 && (
        <div className="mt-4 border-t border-line-soft pt-3">
          <button type="button" aria-expanded={botsOpen} onClick={() => setBotsOpen((v) => !v)} className="flex w-full items-center justify-between py-1.5 text-meta font-medium text-ink-4 hover:text-ink">
            <span>协作者模型与路由概览 ({collaborators.length})</span>
            {botsOpen ? <CaretDown size={12} /> : <CaretRight size={12} />}
          </button>
          {botsOpen && (
            <div className="divide-y divide-line-soft">
              {collaborators.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-3 py-2.5 text-meta">
                  <div className="min-w-0 flex-1"><span className="text-ui text-ink">{c.name}</span> <span className="font-mono text-micro text-ink-4">{c.handle}</span></div>
                  <span className="text-micro text-ink-3">{c.defaultHarness && c.defaultHarness !== "model" ? `专用通道 · ${c.defaultHarness}` : "跟随默认对话模型"}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
