import { useMemo, useState } from "react";
import { CaretDown, CaretRight, Trash } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import type {
  ModelGatewayConfig, ProviderProbeEntry, ProviderProbeOverview, RuntimeModelSettings, RuntimeModelSettingsResponse,
} from "@/api/silanTypes";
import { findScopedVaultSecret } from "@/features/settings/PrivacyModals";
import { translateModelError } from "@/lib/modelErrorTranslator";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

type ProviderSpec = {
  id: string;
  name: string;
  kind: "cloud" | "local";
  secretName?: string;
  endpoint: string;
  contextWindow: number;
  offlineHint?: string;
  models: { id: string; tier: "轻量快速" | "日常推荐" | "深度思考" }[];
};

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

export function ModelRoutingSection({
  daemonReady, modelSettings, providerOverview, vaultKeys, sectionError, onSaveModelSettings, onRefreshDaemon, onNotify,
}: {
  daemonReady: boolean;
  modelSettings: RuntimeModelSettingsResponse | null;
  providerOverview: ProviderProbeOverview | null;
  vaultKeys: VaultKeyRecord[];
  sectionError?: string;
  onSaveModelSettings: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const persisted = modelSettings?.settings;
  const gateways = persisted?.customGateways ?? [];
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [advOpen, setAdvOpen] = useState<Record<string, boolean>>({});
  const [keyDraft, setKeyDraft] = useState("");
  const [customUrlDraft, setCustomUrlDraft] = useState("");
  const [customModelsDraft, setCustomModelsDraft] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});

  const configuredMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const entry of providerOverview?.providers ?? []) map.set(entry.provider, entry.configured);
    return map;
  }, [providerOverview?.providers]);

  const modelOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    const addOpt = (pid: string, mid: string, name: string) => {
      const value = `${pid}::${mid}`;
      if (!seen.has(value)) { seen.add(value); out.push({ value, label: `${mid} (${name})` }); }
    };
    for (const sp of PROVIDERS) {
      const localGw = sp.kind === "local" ? gateways.find((g) => g.enabled && g.providerId.startsWith(sp.id)) : null;
      const ready = sp.kind === "local" ? Boolean(localGw || configuredMap.get(sp.id)) : Boolean(configuredMap.get(sp.id));
      if (!ready) continue;
      for (const m of localGw ? localGw.models : sp.models) addOpt(localGw?.providerId ?? sp.id, m.id, sp.name);
    }
    for (const gw of gateways) if (gw.enabled) for (const m of gw.models) addOpt(gw.providerId, m.id, gw.label);
    if (persisted?.defaultProvider && persisted?.defaultModelId) {
      addOpt(persisted.defaultProvider, persisted.defaultModelId, persisted.defaultProvider);
    }
    return out;
  }, [configuredMap, gateways, persisted]);

  const selectedValue = persisted?.defaultProvider && persisted?.defaultModelId
    ? `${persisted.defaultProvider}::${persisted.defaultModelId}` : "";

  const commit = async (next: RuntimeModelSettings) => {
    const res = await onSaveModelSettings(next);
    onNotify(res.message);
    return res.ok;
  };

  const handleDefaultSelect = async (val: string) => {
    if (!daemonReady) return;
    if (!val) { await commit({ defaultProvider: null, defaultModelId: null, customGateways: gateways }); return; }
    const [defaultProvider, defaultModelId] = val.split("::");
    await commit({ defaultProvider, defaultModelId, customGateways: gateways });
  };

  const handleSaveCloudKey = async (spec: ProviderSpec) => {
    const raw = keyDraft.trim();
    if (!daemonReady || !spec.secretName || raw.length < 8) { onNotify("请输入完整的 API 密钥"); return; }
    const existingGlobal = findScopedVaultSecret(vaultKeys, spec.secretName, null);
    setKeyDraft("");
    setBusyId(spec.id);
    try {
      let rotated = false;
      if (existingGlobal) {
        await silanClient.rotateSecret(existingGlobal.id, { value: raw, callerSpaceId: null });
        rotated = true;
      } else {
        try {
          await silanClient.storeSecret({ name: spec.secretName, value: raw, kind: "api_key", spaceId: null });
        } catch (storeErr) {
          if (storeErr instanceof SilanApiError && storeErr.status === 409) {
            const listed = await silanClient.listSecrets(null);
            const liveGlobal = findScopedVaultSecret(listed.secrets, spec.secretName, null);
            if (!liveGlobal) throw storeErr;
            await silanClient.rotateSecret(liveGlobal.id, { value: raw, callerSpaceId: null });
            rotated = true;
          } else {
            throw storeErr;
          }
        }
      }
      await onRefreshDaemon();
      setFeedback((cur) => ({
        ...cur,
        [spec.id]: {
          ok: true,
          text: rotated
            ? `全局密钥已加密轮换（${spec.secretName}，永不回显明文）。`
            : `密钥已加密存入本机安全箱（${spec.secretName}，永不回显明文）。`,
        },
      }));
      onNotify(rotated ? `已更新 ${spec.name} 密钥` : `已保存 ${spec.name} 密钥`);
    } catch (err) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: translateModelError(err).message } }));
    } finally { setBusyId(null); }
  };

  const handleProbeProvider = async (spec: ProviderSpec) => {
    if (!daemonReady) return;
    const localGw = spec.kind === "local" ? gateways.find((g) => g.enabled && g.providerId.startsWith(spec.id)) : null;
    const probeProvider = localGw?.providerId ?? spec.id;
    const probeModelId =
      (persisted?.defaultProvider === probeProvider && persisted?.defaultModelId)
        ? persisted.defaultModelId
        : (localGw?.models[0]?.id ?? spec.models[0]?.id);
    setBusyId(spec.id);
    try {
      const res = await silanClient.probeProviders({
        checkReachability: true,
        provider: probeProvider,
        modelId: probeModelId,
      });
      await onRefreshDaemon();
      type ProbeHitWithReachability = ProviderProbeEntry & {
        reachable?: boolean;
        latencyMs?: number;
        plainMessage?: string;
      };
      const hit = (res.providers ?? []).find(
        (p) => p.provider === probeProvider || p.provider === spec.id || p.provider.startsWith(`${spec.id}-`),
      ) as ProbeHitWithReachability | undefined;
      const gwHit = (res.customGateways ?? []).find((g) => g.providerId === probeProvider && g.enabled);
      setFeedback((cur) => ({
        ...cur,
        [spec.id]: hit?.reachable === true
          ? {
              ok: true,
              text: `连接探活通过${typeof hit.latencyMs === "number" ? `（${hit.latencyMs}ms）` : ""}，模型 ${probeModelId} 可正常响应。`,
            }
          : hit?.reachable === false
            ? {
                ok: false,
                text: hit.plainMessage || `连接探活失败：${probeProvider} / ${probeModelId} 当前不可达，请检查密钥、服务地址或模型名称。`,
              }
            : hit?.configured || gwHit?.configured
              ? { ok: true, text: "凭据配置有效（宿主未返回实时连通回执，请确认上游服务可达）。" }
              : { ok: false, text: spec.kind === "local" ? (spec.offlineHint ?? "未检测到本机服务") : "尚未检测到有效密钥绑定，请先保存密钥后重试。" },
      }));
    } catch (err) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: translateModelError(err).message } }));
    } finally { setBusyId(null); }
  };

  const handleDeriveCustomGateway = async (spec: ProviderSpec) => {
    if (!daemonReady) return;
    const isBuiltin = BUILTIN_IDS.has(spec.id);
    const rawUrl = customUrlDraft.trim();
    const baseUrl = isBuiltin ? rawUrl : (rawUrl || spec.endpoint);
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = baseUrl ? new URL(baseUrl) : null;
    } catch {
      parsedUrl = null;
    }
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: "请输入有效的自定义网关 Base URL（需以 http:// 或 https:// 开头）。" } }));
      onNotify("请输入有效的自定义网关 Base URL");
      return;
    }
    const normalizeUrl = (u: string) => u.replace(/\/+$/, "").toLowerCase();
    if (isBuiltin && normalizeUrl(baseUrl) === normalizeUrl(spec.endpoint)) {
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: false, text: "内置官方端点不可直接覆写，请输入区别于官方地址的自定义代理或私有兼容网关地址。" } }));
      onNotify("自定义代理地址需区别于官方内置端点");
      return;
    }
    const modelIds = (customModelsDraft.trim() ? customModelsDraft.split(/[,\n]/) : spec.models.map((m) => m.id)).map((s) => s.trim()).filter(Boolean);
    if (redactAllSecrets(`${baseUrl}\n${modelIds.join(",")}`).redactedCount > 0) {
      onNotify("检测到疑似明文密钥，请仅在密钥栏粘贴密钥原文");
      return;
    }
    const baseSlug = spec.kind === "local" ? `${spec.id}-local` : `${spec.id}-custom`;
    const suffix = gateways.some((g) => g.providerId === baseSlug) ? `-${Date.now().toString(36).slice(-3)}` : "";
    const providerId = `${baseSlug}${suffix}`;
    if (BUILTIN_IDS.has(providerId)) return;
    const entry: ModelGatewayConfig = {
      id: `gw-${providerId}-${Date.now().toString(36).slice(-4)}`,
      providerId,
      label: spec.kind === "local" ? spec.name : `${spec.name} 自定义网关`,
      baseUrl,
      secretName: spec.kind === "local" ? null : (spec.secretName ?? null),
      enabled: true,
      models: modelIds.map((id) => ({ id, contextWindow: spec.contextWindow, maxTokens: 16384, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
    };
    setBusyId(spec.id);
    const ok = await commit({ defaultProvider: persisted?.defaultProvider ?? null, defaultModelId: persisted?.defaultModelId ?? null, customGateways: [...gateways, entry] });
    setBusyId(null);
    if (ok) {
      setCustomUrlDraft("");
      setCustomModelsDraft("");
      setFeedback((cur) => ({ ...cur, [spec.id]: { ok: true, text: `已派生并挂载自定义网关 ${providerId}。` } }));
    }
  };

  const toggleGateway = (id: string, enabled: boolean) =>
    void commit({ defaultProvider: persisted?.defaultProvider ?? null, defaultModelId: persisted?.defaultModelId ?? null, customGateways: gateways.map((g) => (g.id === id ? { ...g, enabled } : g)) });

  const deleteGateway = (gw: ModelGatewayConfig) => {
    const clearDef = persisted?.defaultProvider === gw.providerId;
    void commit({ defaultProvider: clearDef ? null : (persisted?.defaultProvider ?? null), defaultModelId: clearDef ? null : (persisted?.defaultModelId ?? null), customGateways: gateways.filter((g) => g.id !== gw.id) });
  };

  return (
    <div>
      {sectionError && <div className="mb-3 rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-red">读取模型配置失败（{sectionError}）</div>}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">默认对话模型</div>
          <div className="mt-0.5 text-meta text-ink-3">单个协作者可在协作者名录指定专属模型</div>
        </div>
        <select aria-label="默认对话模型" disabled={!daemonReady} value={selectedValue} onChange={(e) => void handleDefaultSelect(e.target.value)} className="h-8 min-w-[200px] max-w-[240px] rounded-control border border-line-strong bg-surface px-2.5 text-ui text-ink outline-none focus:border-accent">
          <option value="">自动选择已就绪模型</option>
          {modelOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </div>

      <div className="pt-5 pb-1.5 text-meta font-medium text-ink-4">服务商与连接</div>
      <div className="divide-y divide-line-soft">
        {PROVIDERS.map((spec) => {
          const isExpanded = expandedId === spec.id;
          const isBuiltin = BUILTIN_IDS.has(spec.id);
          const localGw = spec.kind === "local" ? gateways.find((g) => g.providerId.startsWith(spec.id)) : null;
          const keyRec = spec.secretName ? findScopedVaultSecret(vaultKeys, spec.secretName, null) : null;
          const ready = spec.kind === "local" ? Boolean(localGw?.enabled || configuredMap.get(spec.id)) : Boolean(keyRec || configuredMap.get(spec.id));
          const fb = feedback[spec.id];
          const isBusy = busyId === spec.id;

          return (
            <div key={spec.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-base text-ink">{spec.name}</span>
                  <span className="inline-flex items-center gap-1.5 text-meta text-ink-3">
                    <span aria-hidden className={cn("size-1.5 rounded-full", ready ? "bg-green" : "bg-line-strong")} />
                    <span>{ready ? (spec.kind === "local" ? "已挂载本机服务" : "已就绪") : "未配置"}</span>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {ready && <Button variant="ghost" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>{isBusy ? "检测中…" : "测试"}</Button>}
                  <Button variant="secondary" size="sm" onClick={() => { setKeyDraft(""); setCustomUrlDraft(isBuiltin ? "" : spec.endpoint); setCustomModelsDraft(spec.models.map((m) => m.id).join(", ")); setExpandedId(isExpanded ? null : spec.id); }}>
                    {isExpanded ? "收起" : "配置"}
                  </Button>
                </div>
              </div>

              {!isExpanded && fb && <div className={cn("mt-1.5 text-meta", fb.ok ? "text-green" : "text-red")}>{fb.text}</div>}

              {isExpanded && (
                <div className="mat-card-subtle anim-fade-in mt-3 flex flex-col gap-3 rounded-card p-3.5">
                  {spec.kind === "local" ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-ink-2">
                        <span>{ready ? `本机端点 ${spec.endpoint} 已就绪：` : spec.offlineHint}</span>
                        <div className="flex items-center gap-1.5">
                          {!localGw && <Button variant="primary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleDeriveCustomGateway(spec)}>启用本机网关</Button>}
                          <Button variant="secondary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>测试连接</Button>
                        </div>
                      </div>
                      <div className="divide-y divide-line-soft border-t border-line-soft">
                        {spec.models.map((m) => (
                          <div key={m.id} className="flex items-center justify-between py-1.5 text-meta">
                            <span className="font-mono text-ink">{m.id}</span>
                            <span className="text-ink-3">{m.tier}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input type="password" uiSize="sm" tone="surface" mono autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder={keyRec ? `已存 ${keyRec.masked}，输入新密钥替换…` : `粘贴 ${spec.name} API 密钥…`} aria-label={`${spec.name} API 密钥`} className="min-w-[180px] flex-1" />
                      <Button variant="primary" size="sm" disabled={!daemonReady || isBusy || keyDraft.trim().length < 8} onClick={() => void handleSaveCloudKey(spec)}>保存</Button>
                      <Button variant="secondary" size="sm" disabled={!daemonReady || isBusy} onClick={() => void handleProbeProvider(spec)}>测试连接</Button>
                    </div>
                  )}

                  {fb && <div className={cn("text-meta", fb.ok ? "text-green" : "text-red")}>{fb.text}</div>}

                  <button type="button" onClick={() => setAdvOpen((cur) => ({ ...cur, [spec.id]: !cur[spec.id] }))} className="inline-flex items-center gap-1 self-start text-meta text-ink-3 hover:text-ink">
                    {advOpen[spec.id] ? <CaretDown size={12} /> : <CaretRight size={12} />}
                    <span>高级：自定义兼容网关</span>
                  </button>

                  {advOpen[spec.id] && (
                    <div className="flex flex-col gap-2.5 border-t border-line-soft pt-2.5">
                      {isBuiltin && (
                        <div className="flex flex-wrap items-center gap-1.5 text-micro text-ink-3">
                          <span>官方内置端点（只读，不可直接覆写）：</span>
                          <code className="font-mono text-ink-2">{spec.endpoint}</code>
                        </div>
                      )}
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-micro text-ink-3">{isBuiltin ? "自定义代理 Base URL" : "Base URL"}</label>
                          <Input
                            uiSize="sm"
                            tone="surface"
                            mono
                            value={customUrlDraft}
                            onChange={(e) => setCustomUrlDraft(e.target.value)}
                            placeholder={isBuiltin ? "https://your-proxy.example.com/v1" : spec.endpoint}
                            aria-label={isBuiltin ? `${spec.name} 自定义代理 Base URL` : `${spec.name} Base URL`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-micro text-ink-3">派生兼容网关模型列表</label>
                          <Input uiSize="sm" tone="surface" mono value={customModelsDraft} onChange={(e) => setCustomModelsDraft(e.target.value)} placeholder="model-a, model-b" />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-micro text-ink-3">{isBuiltin ? `内置 ${spec.id} 通道保持官方直连；保存将派生 ${spec.id}-custom 自定义兼容网关。` : "免密钥直连本机 OpenAI 兼容服务。"}</span>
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

      {gateways.length > 0 && (
        <>
          <div className="pt-5 pb-1.5 text-meta font-medium text-ink-4">已派生自定义网关 ({gateways.length})</div>
          <div className="divide-y divide-line-soft">
            {gateways.map((gw) => (
              <div key={gw.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-ui font-medium text-ink">
                    <span>{gw.label}</span>
                    <span className="font-mono text-micro text-ink-4">{gw.providerId}</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-micro text-ink-3">{gw.baseUrl}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch checked={gw.enabled} disabled={!daemonReady} onChange={(v) => toggleGateway(gw.id, v)} label={`启停 ${gw.label}`} />
                  <button type="button" aria-label={`删除 ${gw.label}`} disabled={!daemonReady} onClick={() => deleteGateway(gw)} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-red disabled:opacity-40">
                    <Trash size={13.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
