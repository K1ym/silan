import { useEffect, useMemo, useRef, useState } from "react";
import { CaretDown, Check, Eye, EyeSlash } from "@/ui/icons";
import { fetchUpstreamModels } from "@/api/connectorsNodesApi";
import { SilanApiError, silanClient } from "@/api/silanClient";
import type { GatewayModelEntry, ModelGatewayConfig } from "@/api/silanTypes";
import { findScopedVaultSecret } from "@/features/settings/PrivacyModals";
import { translateModelError } from "@/lib/modelErrorTranslator";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  ALL_ACTIVE_THINKING_EFFORTS, DEFAULT_DECLARED_EFFORTS, inferThinkingSupport, makeModelCapKey,
  THINKING_EFFORT_LABELS, useModelThinkingCapsStore, type ModelThinkingCapOverride,
} from "@/lib/thinkingCatalog";
import type { ModelApiFormat, ThinkingEffort, UpstreamModelDescriptor } from "@/lib/v04Contracts";
import type { VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

export type OnboardingModelItem = { id: string; name: string; thinking: boolean; levels: ThinkingEffort[]; contextWindow: number; maxTokens: number; ctxLabel: string };
export type EndpointPreset = { id: string; name: string; url: string; apiFormat: ModelApiFormat; keyless: boolean; secretName: string | null; fallbackModels: { id: string; ctx: number }[] };

export const ENDPOINT_PRESETS: readonly EndpointPreset[] = [
  { id: "openai", name: "OpenAI", url: "https://api.openai.com/v1", apiFormat: "openai-responses", keyless: false, secretName: "OPENAI_API_KEY", fallbackModels: [{ id: "gpt-5", ctx: 256000 }, { id: "gpt-4.1", ctx: 1000000 }, { id: "gpt-4.1-mini", ctx: 1000000 }] },
  { id: "anthropic", name: "Anthropic", url: "https://api.anthropic.com/v1", apiFormat: "anthropic-messages", keyless: false, secretName: "ANTHROPIC_API_KEY", fallbackModels: [{ id: "claude-sonnet-4-5", ctx: 200000 }, { id: "claude-opus-4", ctx: 200000 }, { id: "claude-haiku-4-5", ctx: 200000 }] },
  { id: "google", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta", apiFormat: "google-generative-ai", keyless: false, secretName: "GEMINI_API_KEY", fallbackModels: [{ id: "gemini-2.5-pro", ctx: 1000000 }, { id: "gemini-2.5-flash", ctx: 1000000 }] },
  { id: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com/v1", apiFormat: "openai-completions", keyless: false, secretName: "DEEPSEEK_API_KEY", fallbackModels: [{ id: "deepseek-chat", ctx: 128000 }, { id: "deepseek-reasoner", ctx: 128000 }] },
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1", apiFormat: "openai-completions", keyless: false, secretName: "OPENROUTER_API_KEY", fallbackModels: [{ id: "anthropic/claude-sonnet-4.5", ctx: 200000 }, { id: "openai/gpt-5", ctx: 256000 }] },
  { id: "ollama", name: "Ollama（本机免密）", url: "http://127.0.0.1:11434/v1", apiFormat: "openai-completions", keyless: true, secretName: null, fallbackModels: [{ id: "qwen3:14b", ctx: 32768 }, { id: "qwen2.5:14b", ctx: 32768 }, { id: "deepseek-r1:14b", ctx: 65536 }] },
  { id: "lmstudio", name: "LM Studio（本机免密）", url: "http://127.0.0.1:1234/v1", apiFormat: "openai-completions", keyless: true, secretName: null, fallbackModels: [{ id: "gemma-3-12b-it", ctx: 32768 }, { id: "qwen3:14b", ctx: 32768 }] },
];
const API_FORMATS: { id: ModelApiFormat; label: string }[] = [
  { id: "openai-completions", label: "OpenAI Completions" }, { id: "openai-responses", label: "OpenAI Responses" },
  { id: "anthropic-messages", label: "Anthropic Messages" }, { id: "google-generative-ai", label: "Google Gemini" },
];

export const normalizeOnboardingUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();
export const hostFromEndpoint = (url: string) => { try { return new URL(url.trim()).host || url.trim(); } catch { return url.trim() || "未命名服务"; } };
export const formatContextLabel = (t?: number) => (!t || !Number.isFinite(t) || t <= 0 ? "" : t >= 1_000_000 ? `${Math.round(t / 100_000) / 10}M` : `${Math.round(t / 1000)}K`);
export function parseContextTokens(label: string, fallback = 128000): number {
  const m = label.trim().toUpperCase().match(/^(\d+(?:\.\d+)?)\s*([KM])?$/);
  const n = m ? Number(m[1]) : 0;
  return !m || !Number.isFinite(n) || n <= 0 ? fallback : Math.round(m[2] === "M" ? n * 1_000_000 : m[2] === "K" ? n * 1000 : n);
}

export function inferEndpointProfile(url: string, currentFormat: ModelApiFormat = "openai-completions") {
  const low = url.trim().toLowerCase();
  if (low.includes("127.0.0.1") || low.includes("localhost") || low.includes(":11434") || low.includes(":1234")) {
    const preset = ENDPOINT_PRESETS.find((p) => p.id === (low.includes("1234") ? "lmstudio" : "ollama")) ?? null;
    return { preset, apiFormat: "openai-completions" as ModelApiFormat, keyless: true, secretName: null as string | null, slug: preset?.id ?? "local" };
  }
  for (const [needle, id] of [["anthropic.com", "anthropic"], ["generativelanguage.googleapis.com", "google"], ["deepseek.com", "deepseek"], ["openrouter.ai", "openrouter"], ["openai.com", "openai"]] as const) {
    if (low.includes(needle)) {
      const preset = ENDPOINT_PRESETS.find((p) => p.id === id) ?? null;
      const inferredFormat = id === "google" && low.includes("/openai") ? ("openai-completions" as ModelApiFormat) : (preset?.apiFormat ?? currentFormat);
      return { preset, apiFormat: inferredFormat, keyless: false, secretName: preset?.secretName ?? null, slug: id };
    }
  }
  const slug = hostFromEndpoint(url).replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 18) || "custom";
  return { preset: null as EndpointPreset | null, apiFormat: currentFormat, keyless: false, secretName: `${slug.toUpperCase().replace(/-/g, "_")}_API_KEY`, slug };
}

export function descriptorToOnboardingModel(d: UpstreamModelDescriptor): OnboardingModelItem {
  const thinking = typeof d.reasoning === "boolean" ? d.reasoning : inferThinkingSupport(d.id);
  const declared = d.thinkingEfforts?.filter((e) => e !== "off") ?? [];
  return { id: d.id, name: d.name?.trim() || d.id, thinking, levels: thinking ? (declared.length ? declared : [...DEFAULT_DECLARED_EFFORTS]) : [], contextWindow: typeof d.contextWindow === "number" && d.contextWindow > 0 ? d.contextWindow : 128000, maxTokens: typeof d.maxTokens === "number" && d.maxTokens > 0 ? d.maxTokens : 16384, ctxLabel: formatContextLabel(d.contextWindow) };
}

export function reconcileFetchedModels(p: { prevModels: readonly OnboardingModelItem[]; prevSelectedIds: ReadonlySet<string>; prevDefaultModelId: string; prevSearch: string; prevExpandedCapId: string | null; incomingModels: readonly OnboardingModelItem[]; providerChanged: boolean }) {
  const prevById = new Map(p.prevModels.map((m) => [m.id, m]));
  const models = p.incomingModels.map((item) => {
    const prev = prevById.get(item.id);
    return prev ? { ...item, thinking: prev.thinking, levels: [...prev.levels], ctxLabel: prev.ctxLabel || item.ctxLabel, contextWindow: prev.contextWindow } : { ...item, levels: [...item.levels] };
  });
  const incomingIds = new Set(models.map((m) => m.id));
  const selectedIds = new Set([...p.prevSelectedIds].filter((id) => incomingIds.has(id)));
  if (selectedIds.size === 0 && models.length > 0) selectedIds.add(models[0].id);
  return { models, selectedIds, defaultModelId: selectedIds.has(p.prevDefaultModelId) ? p.prevDefaultModelId : ([...selectedIds][0] ?? ""), search: p.providerChanged || models.length <= 8 ? "" : p.prevSearch, expandedCapId: p.providerChanged || !p.prevExpandedCapId || !incomingIds.has(p.prevExpandedCapId) ? null : p.prevExpandedCapId };
}

export function toggleCapabilityLevel(levels: readonly ThinkingEffort[], level: ThinkingEffort): ThinkingEffort[] {
  if (levels.includes(level)) return levels.length > 1 ? levels.filter((x) => x !== level) : [...levels];
  return ALL_ACTIVE_THINKING_EFFORTS.filter((e) => e === level || levels.includes(e));
}

async function storeOrRotateVaultKey(vaultKeys: readonly VaultKeyRecord[], secretName: string, rawKey: string) {
  const existing = findScopedVaultSecret(vaultKeys, secretName, null);
  if (existing) { await silanClient.rotateSecret(existing.id, { value: rawKey, callerSpaceId: null }); return; }
  try { await silanClient.storeSecret({ name: secretName, value: rawKey, kind: "api_key", spaceId: null }); }
  catch (err) {
    if (err instanceof SilanApiError && err.status === 409) {
      const live = findScopedVaultSecret((await silanClient.listSecrets(null)).secrets, secretName, null);
      if (live) { await silanClient.rotateSecret(live.id, { value: rawKey, callerSpaceId: null }); return; }
    }
    throw err;
  }
}

export function ModelOnboardingPanel({
  daemonReady, vaultKeys, existingProviderIds, onComplete, onCancel, onNotify,
}: {
  daemonReady: boolean; vaultKeys: VaultKeyRecord[]; existingProviderIds: readonly string[];
  onComplete: (payload: { gateway: ModelGatewayConfig; defaultModelId: string; capabilities: Record<string, ModelThinkingCapOverride> }) => Promise<boolean>;
  onCancel?: () => void; onNotify: (msg: string) => void;
}) {
  const [step, setStep] = useState<"connect" | "select">("connect");
  const [endpoint, setEndpoint] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [apiFormat, setApiFormat] = useState<ModelApiFormat>("openai-completions");
  const [formatOpen, setFormatOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [preE0Hint, setPreE0Hint] = useState(false);
  const [manualDraft, setManualDraft] = useState("");
  const [models, setModels] = useState<OnboardingModelItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [defaultModelId, setDefaultModelId] = useState("");
  const [search, setSearch] = useState("");
  const [expandedCapId, setExpandedCapId] = useState<string | null>(null);
  const lastEndpointRef = useRef("");

  useEffect(() => () => setApiKey(""), []);
  const profile = useMemo(() => inferEndpointProfile(endpoint, apiFormat), [endpoint, apiFormat]);
  const savedKey = useMemo(() => (profile.secretName ? findScopedVaultSecret(vaultKeys, profile.secretName, null) : null), [profile.secretName, vaultKeys]);
  const showSearch = models.length > 8;
  const visibleModels = useMemo(() => {
    const q = showSearch ? search.trim().toLowerCase() : "";
    return q ? models.filter((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) : models;
  }, [models, search, showSearch]);

  const applyCatalog = (incoming: OnboardingModelItem[], url: string, providerChanged: boolean) => {
    const next = reconcileFetchedModels({ prevModels: models, prevSelectedIds: selectedIds, prevDefaultModelId: defaultModelId, prevSearch: search, prevExpandedCapId: expandedCapId, incomingModels: incoming, providerChanged });
    setModels(next.models); setSelectedIds(next.selectedIds); setDefaultModelId(next.defaultModelId);
    setSearch(next.search); setExpandedCapId(next.expandedCapId); lastEndpointRef.current = url; setStep("select");
  };

  const runFetch = async (mergeOnly = false) => {
    const url = endpoint.trim();
    if (!url) { setError({ title: "请先填写接口地址", detail: "可手动输入，或点击左下角「选择常用地址」快速填入。" }); return; }
    try { const u = new URL(url); if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(); }
    catch { setError({ title: "接口地址格式不正确", detail: "请使用以 http:// 或 https:// 开头的服务地址。" }); return; }
    if (!profile.keyless && !apiKey.trim() && !savedKey) { setError({ title: "缺少 API 密钥", detail: "当前为云端地址，请填写密钥；连接本机 Ollama / LM Studio 请使用本机地址。" }); return; }
    if (!daemonReady) { onNotify("本机宿主未就绪，请稍后重试"); return; }
    const providerChanged = !mergeOnly && normalizeOnboardingUrl(lastEndpointRef.current) !== normalizeOnboardingUrl(url);
    setError(null); setPreE0Hint(false); setFetching(true);
    try {
      const res = await fetchUpstreamModels({ baseUrl: url, apiFormat, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : savedKey ? { secretName: savedKey.name } : {}) });
      if (!res.supported) {
        setPreE0Hint(true);
        applyCatalog((profile.preset?.fallbackModels ?? [{ id: "gpt-5", ctx: 128000 }]).map((f) => descriptorToOnboardingModel({ id: f.id, contextWindow: f.ctx })), url, providerChanged);
        return;
      }
      if (res.apiFormat) setApiFormat(res.apiFormat);
      const incoming = res.models.map(descriptorToOnboardingModel);
      if (!incoming.length) { setError({ title: "未拉取到可用模型", detail: "上游返回空列表，请检查接口地址或调整兼容格式后重试。" }); setFormatOpen(true); return; }
      applyCatalog(incoming, url, providerChanged);
      onNotify(mergeOnly ? "已重新拉取并保留已选模型与能力设置" : `已拉取 ${incoming.length} 个可用模型`);
    } catch (err) { setFormatOpen(true); setError({ title: "无法从该地址拉取模型列表", detail: translateModelError(err).message }); }
    finally { setFetching(false); }
  };

  const addManualModels = () => {
    const ids = manualDraft.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    if (!ids.length) return;
    if (redactAllSecrets(ids.join(",")).redactedCount > 0) { onNotify("检测到疑似明文密钥，请勿填入模型列表"); return; }
    const seen = new Set(models.map((m) => m.id));
    const additions = ids.filter((id) => !seen.has(id)).map((id) => descriptorToOnboardingModel({ id }));
    if (additions.length) {
      setModels((cur) => [...additions, ...cur]);
      setSelectedIds((cur) => { const n = new Set(cur); additions.forEach((a) => n.add(a.id)); return n; });
      if (!defaultModelId) setDefaultModelId(additions[0].id);
    }
    setManualDraft("");
  };

  const toggleSelectModel = (id: string) => setSelectedIds((cur) => {
    const next = new Set(cur);
    if (next.has(id)) { next.delete(id); if (defaultModelId === id) setDefaultModelId([...next][0] ?? ""); }
    else { next.add(id); if (!defaultModelId) setDefaultModelId(id); }
    return next;
  });

  const handleFinish = async () => {
    const chosen = models.filter((m) => selectedIds.has(m.id));
    if (saving || !chosen.length || !daemonReady) return;
    const rawKey = apiKey.trim();
    const secretName = profile.keyless ? null : (profile.secretName ?? `MODEL_${Date.now().toString(36).toUpperCase()}_API_KEY`);
    setApiKey(""); setSaving(true);
    try {
      if (!profile.keyless && rawKey.length >= 8 && secretName) await storeOrRotateVaultKey(vaultKeys, secretName, rawKey);
      const baseSlug = profile.keyless ? `${profile.slug}-local` : `${profile.slug}-custom`;
      const providerId = `${baseSlug}${existingProviderIds.includes(baseSlug) ? `-${Date.now().toString(36).slice(-3)}` : ""}`;
      const capabilities: Record<string, ModelThinkingCapOverride> = {};
      const entries: GatewayModelEntry[] = chosen.map((m) => {
        capabilities[makeModelCapKey(providerId, m.id)] = { supportsThinking: m.thinking, efforts: m.thinking ? [...m.levels] : [] };
        return {
          id: m.id, ...(m.name !== m.id ? { name: m.name } : {}), contextWindow: parseContextTokens(m.ctxLabel, m.contextWindow),
          maxTokens: m.maxTokens, reasoning: m.thinking, ...(m.thinking && m.levels.length > 0 ? { thinkingEfforts: [...m.levels] } : {}),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        };
      });
      const gateway: ModelGatewayConfig = {
        id: `gw-${providerId}-${Date.now().toString(36).slice(-4)}`, providerId, label: profile.preset?.name ?? hostFromEndpoint(endpoint),
        baseUrl: endpoint.trim(), ...(apiFormat !== "openai-completions" ? { apiFormat } : {}), secretName, enabled: true, models: entries,
      };
      useModelThinkingCapsStore.getState().setBatchCapabilities(capabilities);
      const ok = await onComplete({ gateway, defaultModelId: selectedIds.has(defaultModelId) ? defaultModelId : chosen[0].id, capabilities });
      if (ok) { setStep("connect"); setEndpoint(""); setModels([]); setSelectedIds(new Set()); setDefaultModelId(""); }
    } catch (err) { onNotify(translateModelError(err).message); }
    finally { setSaving(false); }
  };

  if (step === "connect") {
    const formatLabel = API_FORMATS.find((f) => f.id === apiFormat)?.label ?? "OpenAI Completions";
    return (
      <div className="flex flex-col gap-3.5 border-b border-line-soft py-4">
        <div><h3 className="text-read font-medium text-ink">连接模型服务</h3><p className="mt-1 text-meta text-ink-3">填入接口地址与密钥后直接拉取可用模型，无需预先手工填写模型 ID。</p></div>
        {error && (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-control border-l-2 border-red bg-red-tint px-3 py-2 text-meta">
            <div className="min-w-0"><div className="font-medium text-red">{error.title}</div><div className="mt-0.5 text-ink-2">{error.detail}</div></div>
            <Button variant="secondary" size="xs" onClick={() => void runFetch(false)}>重试</Button>
          </div>
        )}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-meta"><label htmlFor="onboard-endpoint" className="font-medium text-ink-2">接口地址</label>{profile.keyless && <span className="text-ink-4">本机服务 · 免密钥</span>}</div>
            <Input id="onboard-endpoint" tone="surface" mono value={endpoint} onChange={(e) => { if (normalizeOnboardingUrl(e.target.value) !== normalizeOnboardingUrl(endpoint)) setSearch(""); setEndpoint(e.target.value); setError(null); }} placeholder="https://api.openai.com/v1" autoComplete="off" />
          </div>
          {!profile.keyless && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-meta"><label htmlFor="onboard-apikey" className="font-medium text-ink-2">API 密钥</label><span className="text-ink-4">{savedKey ? `已存 ${savedKey.masked}（留空复用）` : "仅存于本机密钥库"}</span></div>
              <div className="relative flex items-center">
                <Input id="onboard-apikey" tone="surface" mono type={showKey ? "text" : "password"} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={savedKey ? "留空复用已存密钥，或粘贴新密钥替换" : "sk-..."} autoComplete="off" className="pr-9" />
                <button type="button" aria-label={showKey ? "隐藏密钥" : "显示密钥"} onClick={() => setShowKey((v) => !v)} className="absolute right-2 flex size-6 items-center justify-center rounded-badge text-ink-3 hover:bg-hover hover:text-ink">{showKey ? <EyeSlash size={13.5} /> : <Eye size={13.5} />}</button>
              </div>
            </div>
          )}
        </div>
        <div className="relative flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" aria-expanded={presetOpen} onClick={() => setPresetOpen((v) => !v)} className="inline-flex items-center gap-1 text-meta text-ink-3 hover:text-ink"><span>选择常用地址</span><CaretDown size={11.5} /></button>
            <button type="button" aria-expanded={formatOpen} onClick={() => setFormatOpen((v) => !v)} className="text-meta text-ink-3 hover:text-ink">兼容格式（高级）· {formatOpen ? "收起" : formatLabel.split(" ")[0]}</button>
          </div>
          <div className="flex items-center gap-2">{onCancel && <Button variant="quiet" size="sm" onClick={onCancel}>取消</Button>}<Button variant="primary" size="sm" disabled={fetching || !daemonReady} onClick={() => void runFetch(false)}>{fetching ? "正在拉取…" : "拉取模型"}</Button></div>
          {presetOpen && (
            <div role="menu" className="absolute top-full left-0 z-20 mt-1.5 w-60 rounded-popover border border-line-strong bg-surface p-1 shadow-overlay">
              {ENDPOINT_PRESETS.map((p) => (
                <button key={p.id} type="button" role="menuitem" onClick={() => { const ch = normalizeOnboardingUrl(endpoint) !== normalizeOnboardingUrl(p.url); setEndpoint(p.url); setApiFormat(p.apiFormat); if (p.keyless) setApiKey(""); if (ch) { setSearch(""); setExpandedCapId(null); } setPresetOpen(false); setError(null); setPreE0Hint(false); }} className="flex w-full items-center justify-between rounded-control px-2.5 py-1.5 text-left text-ui text-ink hover:bg-hover"><span>{p.name}</span><span className="font-mono text-micro text-ink-4">{p.keyless ? "本机" : hostFromEndpoint(p.url).replace("api.", "")}</span></button>
              ))}
            </div>
          )}
        </div>
        {formatOpen && (
          <div className="flex flex-col gap-1.5 border-t border-line-soft pt-3">
            <label htmlFor="onboard-format" className="text-meta text-ink-2">兼容格式（仅在自建或中转接口无法自动识别时调整）</label>
            <select id="onboard-format" value={apiFormat} onChange={(e) => setApiFormat(e.target.value as ModelApiFormat)} className="h-8 rounded-control border border-line-strong bg-surface px-2.5 text-ui text-ink outline-none focus:border-accent">{API_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
          </div>
        )}
      </div>
    );
  }

  const defaultModel = models.find((m) => m.id === defaultModelId && selectedIds.has(m.id));
  return (
    <div className="flex flex-col border-b border-line-soft pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
        <div className="flex min-w-0 items-center gap-2 text-ui">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-green" /><span className="truncate font-mono text-ink">{hostFromEndpoint(endpoint)}</span><span className="text-ink-4">·</span>
          <button type="button" onClick={() => { setStep("connect"); setError(null); }} className="text-meta text-accent-ink hover:underline">修改连接</button>
        </div>
        <button type="button" disabled={fetching} onClick={() => void runFetch(true)} className="text-meta text-ink-3 hover:text-ink disabled:opacity-45">{fetching ? "拉取中…" : "重新拉取"}</button>
      </div>
      {preE0Hint && (
        <div className="mt-3 flex flex-col gap-2 rounded-control border border-line bg-inset px-3 py-2 text-meta text-ink-2">
          <span>当前宿主暂未启用上游自动拉取，可手动输入模型 ID 或从常用推荐中勾选。</span>
          <div className="flex gap-2"><Input uiSize="xs" tone="surface" mono value={manualDraft} onChange={(e) => setManualDraft(e.target.value)} placeholder="手动添加模型 ID（逗号分隔）" className="flex-1" /><Button variant="secondary" size="xs" disabled={!manualDraft.trim()} onClick={addManualModels}>添加</Button></div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 pb-1.5 text-meta text-ink-4"><span className="font-medium">选择要使用的模型（共 {models.length} 个）</span><span>思考深度在对话输入框按轮次切换</span></div>
      {showSearch && <div className="py-1.5"><Input uiSize="sm" tone="surface" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="筛选模型名称…" aria-label="筛选模型" /></div>}
      <div className="divide-y divide-line-soft">
        {visibleModels.map((m) => {
          const checked = selectedIds.has(m.id);
          const isDefault = checked && defaultModelId === m.id;
          const capOpen = expandedCapId === m.id;
          const lvList: ThinkingEffort[] = [...(m.levels.includes("minimal") ? (["minimal"] as ThinkingEffort[]) : []), ...DEFAULT_DECLARED_EFFORTS, ...(m.levels.includes("max") ? (["max"] as ThinkingEffort[]) : [])];
          return (
            <div key={m.id}>
              <div className="flex min-h-11 items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <button type="button" role="checkbox" aria-checked={checked} aria-label={`选择 ${m.name}`} onClick={() => toggleSelectModel(m.id)} className={cn("flex size-4 shrink-0 items-center justify-center rounded-badge border transition-colors", checked ? "border-accent bg-accent text-surface" : "border-line-strong bg-surface")}>{checked && <Check size={11} weight="bold" />}</button>
                  <span className="truncate text-ui font-medium text-ink">{m.name}</span>
                  {m.thinking && <span className="rounded-badge bg-accent-tint px-1.5 py-0.5 text-micro text-accent-ink">支持思考</span>}
                  {m.ctxLabel && <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-3">{m.ctxLabel}</span>}
                  {isDefault && <span className="rounded-badge border border-line-strong px-1.5 py-0.5 text-micro text-ink-2">默认</span>}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {checked && !isDefault && <button type="button" onClick={() => setDefaultModelId(m.id)} className="rounded-control px-2 py-1 text-meta text-ink-3 hover:bg-hover hover:text-ink">设为默认</button>}
                  <button type="button" aria-expanded={capOpen} onClick={() => setExpandedCapId(capOpen ? null : m.id)} className={cn("rounded-control px-2 py-1 text-meta transition-colors", capOpen ? "bg-hover-2 text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}>能力</button>
                </div>
              </div>
              {capOpen && (
                <div className="mb-3 ml-6 flex flex-col gap-2 border-l border-line-strong pl-3.5 text-meta">
                  <div className="flex items-center justify-between gap-3">
                    <div><div className="text-ink-2">支持思考</div><div className="text-micro text-ink-4">声明推理能力；深浅在输入框按轮次切换</div></div>
                    <Switch checked={m.thinking} label={`切换 ${m.name} 支持思考`} onChange={(v) => setModels((cur) => cur.map((x) => (x.id === m.id ? { ...x, thinking: v, levels: v && !x.levels.length ? [...DEFAULT_DECLARED_EFFORTS] : x.levels } : x)))} />
                  </div>
                  {m.thinking && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ink-2">可用档位</span>
                      <div className="flex flex-wrap gap-1.5">
                        {lvList.map((lvl) => {
                          const active = m.levels.includes(lvl);
                          return <button key={lvl} type="button" data-cap-model-id={m.id} data-cap-level={lvl} aria-pressed={active} onClick={() => setModels((cur) => cur.map((x) => (x.id === m.id ? { ...x, levels: toggleCapabilityLevel(x.levels, lvl) } : x)))} className={cn("h-6.5 rounded-control border px-2 text-meta transition-colors", active ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line-strong bg-surface text-ink-3 hover:text-ink")}>{THINKING_EFFORT_LABELS[lvl]}</button>;
                        })}
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3"><span className="text-ink-2">上下文窗口</span><Input uiSize="xs" tone="surface" mono value={m.ctxLabel} onChange={(e) => setModels((cur) => cur.map((x) => (x.id === m.id ? { ...x, ctxLabel: e.target.value } : x)))} placeholder="如 200K" aria-label="上下文窗口" className="w-28" /></div>
                </div>
              )}
            </div>
          );
        })}
        {!visibleModels.length && <div className="py-4 text-meta text-ink-3">未找到匹配「{search}」的模型</div>}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
        <span className="text-meta text-ink-3">已选 {selectedIds.size} 个模型{defaultModel ? ` · 默认 ${defaultModel.name}` : ""}</span>
        <div className="flex items-center gap-2">{onCancel && <Button variant="quiet" size="sm" onClick={onCancel}>取消</Button>}<Button variant="primary" size="sm" disabled={selectedIds.size === 0 || saving || !daemonReady} onClick={() => void handleFinish()}>{saving ? "保存中…" : "完成并使用"}</Button></div>
      </div>
    </div>
  );
}
