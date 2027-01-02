import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BotAllowedRight, Space, SpaceBot, SpaceBotStatus } from "@silan/contracts";
import {
  Badge,
  Button,
  CollapsibleSection,
  Combobox,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Switch,
  Tabs,
  Textarea,
} from "@silan/ui/components";
import {
  BotAvatar,
  SourceCitations,
  type SilanBotRole,
  type SilanBotShape,
  type SilanThinkingEffort,
} from "@silan/ui/ai";
import { formatRelativeTime } from "../lib/note-ops.ts";
import {
  cognitionApi,
  type BotConversationSummary,
  type BotDetail,
  type BotDirectTurnRecord,
} from "../transport/cognition-api.ts";
import type { BotItem } from "../transport/types.ts";

export interface BotWorkbenchPanelProps {
  readonly botId: string;
  readonly initialBot?: BotItem;
  readonly avatarOverride?: {
    readonly seed: string;
    readonly role: SilanBotRole;
    readonly shape: SilanBotShape;
  };
  readonly onBack: () => void;
  readonly onBotUpdated: () => Promise<void>;
  readonly onSummonInSpace: (bot: BotItem) => void;
  readonly onToast: (msg: string) => void;
}

type WorkbenchTab = "chat" | "profile" | "mounts";

const HARNESS_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  s2: "Silan 通用执行",
  model: "纯对话模型",
  codex: "Codex",
  claude: "Claude Code",
  pi: "Pi",
  acp: "ACP",
  antigravity: "Antigravity",
  browser: "托管浏览器",
};

function formatHarnessLabel(harness?: string | null): string {
  const key = harness?.trim().toLowerCase();
  if (!key) return HARNESS_DISPLAY_LABELS.s2!;
  return HARNESS_DISPLAY_LABELS[key] ?? harness ?? "通用执行";
}

const WELL_KNOWN_HARNESS_OPTIONS = [
  { value: "s2", label: "Silan 通用执行", description: "多步骤核查与文件协作" },
  { value: "model", label: "纯对话模型", description: "轻量文字讨论与建议" },
  { value: "codex", label: "Codex", description: "代码与脚本任务" },
  { value: "claude", label: "Claude Code", description: "长文与多文件编辑" },
  { value: "pi", label: "Pi", description: "轻量外部执行器" },
  { value: "acp", label: "ACP", description: "协议化协作执行器" },
  { value: "antigravity", label: "Antigravity", description: "智能体协作执行器" },
  { value: "browser", label: "托管浏览器", description: "网页核验与检索" },
];

const THINKING_EFFORT_OPTIONS: ReadonlyArray<{
  readonly value: SilanThinkingEffort;
  readonly label: string;
}> = [
  { value: "off", label: "关闭" },
  { value: "low", label: "轻量" },
  { value: "medium", label: "均衡" },
  { value: "high", label: "深度" },
];

const WORKBENCH_ROLES: readonly SilanBotRole[] = ["researcher", "planner", "verifier", "coder", "writer"];
const WORKBENCH_SHAPES: readonly SilanBotShape[] = ["circle", "cloud", "drop", "hexagon", "squircle", "flower"];

function hashAvatarSeed(raw: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function resolveAvatar(bot?: { id?: string; handle?: string; name?: string }): {
  readonly seed: string;
  readonly role: SilanBotRole;
  readonly shape: SilanBotShape;
} {
  const seed = bot?.id?.trim() || bot?.handle?.trim() || bot?.name?.trim() || "silan-bot";
  const h = hashAvatarSeed(seed);
  return {
    seed,
    role: WORKBENCH_ROLES[h % WORKBENCH_ROLES.length]!,
    shape: WORKBENCH_SHAPES[(h >>> 3) % WORKBENCH_SHAPES.length]!,
  };
}

const ALLOWED_RIGHT_META: ReadonlyArray<{ readonly value: BotAllowedRight; readonly label: string }> = [
  { value: "ReadPlain", label: "读取正文" },
  { value: "ReadTelemetry", label: "读取状态" },
  { value: "Propose", label: "提出建议" },
  { value: "Commit", label: "提交变更" },
  { value: "Export", label: "对外导出" },
];

function CapToggleChip({
  label,
  checked,
  disabled,
  ariaLabel,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} ariaLabel={ariaLabel} />
      <span className="text-caption text-ink-secondary">{label}</span>
    </div>
  );
}

export function BotWorkbenchPanel({
  botId,
  initialBot,
  avatarOverride,
  onBack,
  onBotUpdated,
  onSummonInSpace,
  onToast,
}: BotWorkbenchPanelProps) {
  const [tab, setTab] = useState<WorkbenchTab>("chat");
  const [bot, setBot] = useState<BotDetail | null>(null);
  const [mountedSpaces, setMountedSpaces] = useState<SpaceBot[]>([]);
  const [archivedMemoryCount, setArchivedMemoryCount] = useState(0);
  const [allSpaces, setAllSpaces] = useState<Space[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [togglingLifecycle, setTogglingLifecycle] = useState(false);

  const [conversations, setConversations] = useState<BotConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState("");
  const [turns, setTurns] = useState<BotDirectTurnRecord[]>([]);
  const [loadingTurns, setLoadingTurns] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [thinkingEffort, setThinkingEffort] = useState<SilanThinkingEffort>("medium");
  const [sendingTurn, setSendingTurn] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [streamingReply, setStreamingReply] = useState("");
  const [deletingConv, setDeletingConv] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [profile, setProfile] = useState({
    name: "",
    handle: "",
    description: "",
    discipline: "",
    harness: "s2",
    provider: "",
    model: "",
    persona: "",
    tags: "",
    rights: ["ReadPlain", "Propose"] as BotAllowedRight[],
    fileWrite: false,
    browser: false,
    egress: false,
    maxSpend: "",
    shareBrain: true,
    shareOwn: true,
    crossSpace: false,
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [showAdvancedEngine, setShowAdvancedEngine] = useState(false);

  const [attach, setAttach] = useState({ spaceId: "", roleLabel: "", fileWrite: false, browser: false, egress: false });
  const [attaching, setAttaching] = useState(false);
  const [mountEdit, setMountEdit] = useState<{
    spaceId: string;
    roleLabel: string;
    status: SpaceBotStatus;
    fileWrite: boolean;
    browser: boolean;
    egress: boolean;
  } | null>(null);
  const [savingMount, setSavingMount] = useState(false);

  const hydrateEditForm = useCallback((d: BotDetail) => {
    setProfile({
      name: d.name,
      handle: d.handle,
      description: d.description ?? "",
      discipline: d.discipline ?? "",
      harness: d.defaultHarness ?? "s2",
      provider: d.defaultProvider ?? "",
      model: d.defaultModel ?? "",
      persona: d.personaPrompt ?? "",
      tags: (d.tags ?? []).join(", "),
      rights: d.capPreset?.allowedRights?.length ? [...d.capPreset.allowedRights] : ["ReadPlain", "Propose"],
      fileWrite: d.capPreset?.allowFileWrite === true,
      browser: d.capPreset?.allowBrowser === true,
      egress: d.capPreset?.allowExternalEgress === true,
      maxSpend: d.capPreset?.maxSpendUsdPerTurn != null ? String(d.capPreset.maxSpendUsdPerTurn) : "",
      shareBrain: d.disclosurePolicy?.shareWithBrain ?? true,
      shareOwn: d.disclosurePolicy?.shareOwnPrivateInSpaces ?? true,
      crossSpace: d.disclosurePolicy?.allowCrossSpaceRecall ?? false,
    });
  }, []);

  const loadBotBundle = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [detailRes, spaceList, convList] = await Promise.all([
        cognitionApi.getBotDetail(botId),
        cognitionApi.listSpaces(false).catch(() => []),
        cognitionApi.listBotConversations(botId).catch(() => []),
      ]);
      setBot(detailRes.bot);
      setMountedSpaces(detailRes.spaces ?? []);
      setArchivedMemoryCount(detailRes.archivedMemoryCount ?? 0);
      setAllSpaces(spaceList);
      setConversations(convList);
      hydrateEditForm(detailRes.bot);
      setActiveConvId((prev) => (prev && convList.some((c) => c.conversationId === prev) ? prev : convList[0]?.conversationId ?? ""));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "读取 AI 助手详情失败");
    } finally {
      setLoading(false);
    }
  }, [botId, hydrateEditForm]);

  useEffect(() => {
    void loadBotBundle();
    return () => { abortRef.current?.abort(); };
  }, [loadBotBundle]);

  const loadTurnsForConv = useCallback(async (convId: string) => {
    if (!convId) { setTurns([]); return; }
    setLoadingTurns(true);
    setChatError(null);
    try {
      setTurns(await cognitionApi.listBotTurns(botId, { conversationId: convId, limit: 100 }));
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "读取 1v1 对话历史失败");
    } finally {
      setLoadingTurns(false);
    }
  }, [botId]);

  useEffect(() => { void loadTurnsForConv(activeConvId); }, [activeConvId, loadTurnsForConv]);

  const spaceNameMap = useMemo(() => new Map(allSpaces.map((s) => [s.id, s.name])), [allSpaces]);
  const mountedSpaceIds = useMemo(() => new Set(mountedSpaces.map((s) => s.spaceId)), [mountedSpaces]);
  const attachableSpaces = useMemo(
    () => allSpaces.filter((s) => !mountedSpaceIds.has(s.id) && s.spaceKind !== "shared" && s.lifecycleState !== "archived"),
    [allSpaces, mountedSpaceIds],
  );

  useEffect(() => {
    setAttach((prev) => (prev.spaceId && attachableSpaces.some((s) => s.id === prev.spaceId) ? prev : { ...prev, spaceId: attachableSpaces[0]?.id ?? "" }));
  }, [attachableSpaces]);

  const handleToggleArchive = async () => {
    if (!bot) return;
    setTogglingLifecycle(true);
    try {
      if (bot.lifecycleState === "archived") {
        const res = await cognitionApi.wakeBot(bot.id);
        setBot(res.bot);
        hydrateEditForm(res.bot);
        onToast(`已唤醒「${res.bot.name}」，同步恢复 ${res.wokenMemories} 条记忆`);
      } else {
        const res = await cognitionApi.archiveBot(bot.id);
        setBot(res.bot);
        hydrateEditForm(res.bot);
        onToast(`已归档「${res.bot.name}」，记忆已安全降权休眠`);
      }
      await onBotUpdated();
    } catch (err) {
      onToast(`切换状态失败：${err instanceof Error ? err.message : "请重试"}`);
    } finally {
      setTogglingLifecycle(false);
    }
  };

  const handleSendTurn = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const prompt = draft.trim();
    if (!prompt || !bot || sendingTurn) return;
    if (bot.lifecycleState === "archived") { onToast("该 AI 助手已归档，请先唤醒后再发起对话"); return; }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSendingTurn(true);
    setChatError(null);
    setPendingPrompt(prompt);
    setStreamingReply("");
    setDraft("");
    try {
      const res = await cognitionApi.runBotDirectTurn(bot.id, {
        conversationId: activeConvId || undefined,
        prompt,
        thinkingEffort,
        stream: true,
        signal: controller.signal,
        onTextDelta: (delta) => setStreamingReply((prev) => prev + delta),
      });
      setPendingPrompt(null);
      setStreamingReply("");
      const [convList, turnList] = await Promise.all([
        cognitionApi.listBotConversations(bot.id).catch(() => conversations),
        cognitionApi.listBotTurns(bot.id, { conversationId: res.conversationId, limit: 100 }).catch(() => null),
      ]);
      setConversations(convList);
      setActiveConvId(res.conversationId);
      setTurns(
        turnList && turnList.length > 0
          ? turnList
          : [
              ...turns,
              {
                id: res.turnId,
                conversationId: res.conversationId,
                turnWeight: res.turnWeight,
                userPrompt: prompt,
                assistantReply: res.replyText,
                provider: res.speaker?.provider ?? null,
                modelId: res.speaker?.model ?? null,
                harness: res.executedHarness ?? bot.defaultHarness,
                speaker: res.speaker ?? null,
                mode: res.mode,
                citations: res.citations,
                createdAtMs: Date.now(),
              },
            ],
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : "发送对话失败";
        setChatError(msg);
        setDraft(prompt);
        onToast(`对话失败：${msg}`);
      }
      setPendingPrompt(null);
      setStreamingReply("");
    } finally {
      setSendingTurn(false);
    }
  };

  const handleDeleteConversation = async () => {
    if (!bot || !activeConvId) return;
    setDeletingConv(true);
    try {
      await cognitionApi.deleteBotConversation(bot.id, activeConvId);
      const rest = conversations.filter((c) => c.conversationId !== activeConvId);
      setConversations(rest);
      setActiveConvId(rest[0]?.conversationId ?? "");
      setTurns([]);
      onToast("已删除当前 1v1 对话记录");
    } catch (err) {
      onToast(`删除对话失败：${err instanceof Error ? err.message : "请重试"}`);
    } finally {
      setDeletingConv(false);
    }
  };

  const toggleRight = (right: BotAllowedRight) => {
    setProfile((p) => {
      if (p.rights.includes(right)) {
        if (p.rights.length <= 1) return p;
        return { ...p, rights: p.rights.filter((r) => r !== right) };
      }
      return { ...p, rights: [...p.rights, right] };
    });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bot) return;
    if (!profile.name.trim() || !profile.persona.trim()) { onToast("AI 助手名称与人设原则不能为空"); return; }
    const maxSpendNum = profile.maxSpend.trim() ? Number(profile.maxSpend.trim()) : null;
    if (maxSpendNum !== null && (!Number.isFinite(maxSpendNum) || maxSpendNum <= 0)) { onToast("单轮消费上限需为大于 0 的数字"); return; }
    setSavingProfile(true);
    try {
      const updated = await cognitionApi.updateBot(bot.id, {
        name: profile.name.trim(),
        handle: profile.handle.trim() || undefined,
        description: profile.description.trim() ? profile.description.trim() : null,
        discipline: profile.discipline.trim() ? profile.discipline.trim() : null,
        defaultHarness: profile.harness.trim() || "s2",
        defaultProvider: profile.provider.trim() ? profile.provider.trim() : null,
        defaultModel: profile.model.trim() ? profile.model.trim() : null,
        personaPrompt: profile.persona.trim(),
        tags: profile.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        capPreset: {
          allowedRights: profile.rights.length > 0 ? profile.rights : ["ReadPlain"],
          allowFileWrite: profile.fileWrite,
          allowBrowser: profile.browser,
          allowExternalEgress: profile.egress,
          maxSpendUsdPerTurn: maxSpendNum,
          allowedFallbackProviders: bot.capPreset?.allowedFallbackProviders ?? [],
        },
        disclosurePolicy: {
          shareWithBrain: profile.shareBrain,
          shareOwnPrivateInSpaces: profile.shareOwn,
          allowCrossSpaceRecall: profile.crossSpace,
        },
      });
      setBot(updated);
      hydrateEditForm(updated);
      await onBotUpdated();
      onToast("已保存 AI 助手配置");
    } catch (err) {
      onToast(`保存配置失败：${err instanceof Error ? err.message : "请检查输入"}`);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAttachSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bot || !attach.spaceId) return;
    setAttaching(true);
    try {
      const attached = await cognitionApi.attachBotToSpace(attach.spaceId, {
        botId: bot.id,
        roleLabel: attach.roleLabel.trim() || undefined,
        status: "active",
        capCeiling: {
          allowedRights: bot.capPreset?.allowedRights ?? ["ReadPlain", "Propose"],
          allowFileWrite: attach.fileWrite && Boolean(bot.capPreset?.allowFileWrite),
          allowBrowser: attach.browser && Boolean(bot.capPreset?.allowBrowser),
          allowExternalEgress: attach.egress && Boolean(bot.capPreset?.allowExternalEgress),
        },
      });
      setMountedSpaces((prev) => [...prev.filter((s) => s.spaceId !== attached.spaceId), attached]);
      setAttach((p) => ({ ...p, roleLabel: "" }));
      onToast(`已挂载到「${spaceNameMap.get(attached.spaceId) ?? attached.spaceId}」`);
    } catch (err) {
      onToast(`挂载失败：${err instanceof Error ? err.message : "请重试"}`);
    } finally {
      setAttaching(false);
    }
  };

  const handleSaveMount = async (sb: SpaceBot) => {
    if (!bot || !mountEdit) return;
    setSavingMount(true);
    try {
      const updated = await cognitionApi.updateSpaceBot(sb.spaceId, bot.id, {
        roleLabel: mountEdit.roleLabel.trim() ? mountEdit.roleLabel.trim() : null,
        status: mountEdit.status,
        capCeiling: {
          allowedRights: sb.capCeiling.allowedRights,
          allowFileWrite: mountEdit.fileWrite,
          allowBrowser: mountEdit.browser,
          allowExternalEgress: mountEdit.egress,
          maxSpendUsdPerTurn: sb.capCeiling.maxSpendUsdPerTurn ?? null,
          allowedFallbackProviders: sb.capCeiling.allowedFallbackProviders ?? [],
        },
      });
      setMountedSpaces((prev) => prev.map((m) => (m.spaceId === updated.spaceId ? updated : m)));
      setMountEdit(null);
      onToast("已更新空间挂载边界");
    } catch (err) {
      onToast(`更新挂载失败：${err instanceof Error ? err.message : "请重试"}`);
    } finally {
      setSavingMount(false);
    }
  };

  const handleDetachSpace = async (spaceId: string) => {
    if (!bot) return;
    try {
      await cognitionApi.detachBotFromSpace(spaceId, bot.id);
      setMountedSpaces((prev) => prev.filter((m) => m.spaceId !== spaceId));
      if (mountEdit?.spaceId === spaceId) setMountEdit(null);
      onToast(`已从「${spaceNameMap.get(spaceId) ?? spaceId}」卸载`);
    } catch (err) {
      onToast(`卸载失败：${err instanceof Error ? err.message : "请重试"}`);
    }
  };

  const displayBot = bot ?? initialBot;
  const avatar = avatarOverride ?? resolveAvatar(displayBot);
  const isArchived = displayBot?.lifecycleState === "archived";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-hairline pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <Button variant="ghost" size="icon" aria-label="返回 AI 助手列表" onClick={onBack}>
            <Icon name="arrowLeft" size="md" />
          </Button>
          <BotAvatar seed={avatar.seed} role={avatar.role} shape={avatar.shape} size={48} status={sendingTurn ? "running" : "idle"} decorative />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-editorial text-display font-semibold tracking-tight text-ink truncate">{displayBot?.name ?? "AI 助手工作台"}</h1>
              <Badge tone={isArchived ? "confirm" : "success"} size="xs" dot>{isArchived ? "已归档" : "活跃"}</Badge>
              {archivedMemoryCount > 0 ? <Badge tone="neutral" size="xs">休眠记忆 {archivedMemoryCount}</Badge> : null}
            </div>
            <div className="text-micro text-ink-muted truncate">
              @{displayBot?.handle ?? botId} · {formatHarnessLabel(displayBot?.defaultHarness)}{displayBot?.defaultModel ? ` · ${displayBot.defaultModel}` : ""}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {displayBot && !isArchived ? (
            <Button variant="secondary" size="sm" onClick={() => onSummonInSpace(displayBot)}><Icon name="message" size="sm" />在空间 @ 召唤</Button>
          ) : null}
          {bot ? (
            <Button variant={isArchived ? "primary" : "ghost"} size="sm" disabled={togglingLifecycle} onClick={() => void handleToggleArchive()}>
              {togglingLifecycle ? "处理中…" : isArchived ? "唤醒助手" : "归档休眠"}
            </Button>
          ) : null}
        </div>
      </div>

      {loadError ? <ErrorBanner title="读取 AI 助手详情失败" message={loadError} onRetry={() => void loadBotBundle()} /> : null}

      <Tabs
        ariaLabel="AI 助手工作台标签"
        variant="underline"
        size="md"
        value={tab}
        onValueChange={(v) => setTab(v as WorkbenchTab)}
        items={[
          { value: "chat", label: "1v1 对话", icon: "message", count: conversations.length },
          { value: "profile", label: "人设与能力", icon: "sliders" },
          { value: "mounts", label: "空间挂载", icon: "layers", count: mountedSpaces.length },
        ]}
      />

      {loading && !bot ? (
        <div className="py-12 text-center text-caption text-ink-muted">正在加载 AI 助手工作台…</div>
      ) : tab === "chat" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
              {conversations.length > 0 ? (
                <div className="w-full sm:w-[280px]">
                  <SelectField
                    ariaLabel="选择 1v1 对话记录"
                    value={activeConvId}
                    onValueChange={setActiveConvId}
                    placeholder="选择历史对话"
                    options={conversations.map((c) => ({ value: c.conversationId, label: `${c.preview || c.conversationId} (${c.turnCount} 轮)` }))}
                  />
                </div>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => { setActiveConvId(""); setTurns([]); setChatError(null); }}>
                <Icon name="plus" size="sm" />新对话
              </Button>
            </div>
            {activeConvId ? (
              <Button variant="ghost" size="xs" disabled={deletingConv} onClick={() => void handleDeleteConversation()} className="text-ink-muted hover:text-danger hover:bg-danger-surface">
                <Icon name="trash" size="sm" />{deletingConv ? "删除中…" : "删除此对话"}
              </Button>
            ) : null}
          </div>

          {chatError ? <ErrorBanner title="对话出错" message={chatError} onDismiss={() => setChatError(null)} /> : null}

          <div className="rounded-card border border-hairline bg-surface p-4 min-h-[280px] max-h-[520px] overflow-y-auto space-y-5">
            {loadingTurns ? (
              <div className="py-12 text-center text-caption text-ink-muted">正在加载历史对话…</div>
            ) : turns.length === 0 && !pendingPrompt ? (
              <EmptyState
                visual={<BotAvatar seed={avatar.seed} role={avatar.role} shape={avatar.shape} size={48} decorative />}
                title={`与「${displayBot?.name ?? "AI 助手"}」开始 1v1 对话`}
              />
            ) : (
              <>
                {turns.map((t) => (
                  <div key={t.id} className="space-y-3">
                    <div className="flex justify-end">
                      <div className="max-w-[82%] rounded-control bg-recessed text-ink px-4 py-2.5 text-ui whitespace-pre-wrap break-words">{t.userPrompt}</div>
                    </div>
                    <div className="flex items-start gap-3">
                      <BotAvatar seed={avatar.seed} role={avatar.role} shape={avatar.shape} size={28} decorative className="mt-1" />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                          <span className="font-medium text-ink">{displayBot?.name}</span>
                          <Badge tone="neutral" size="xs">{formatHarnessLabel(t.harness)}</Badge>
                          {t.mode === "local_context_only" ? <Badge tone="confirm" size="xs">本地上下文就绪</Badge> : null}
                          <span>{formatRelativeTime(t.createdAtMs)}</span>
                        </div>
                        <p className="text-body text-ink whitespace-pre-wrap break-words">{t.assistantReply}</p>
                        {t.citations.length > 0 ? <SourceCitations items={t.citations} /> : null}
                      </div>
                    </div>
                  </div>
                ))}
                {pendingPrompt ? (
                  <div className="space-y-3">
                    <div className="flex justify-end">
                      <div className="max-w-[82%] rounded-control bg-recessed text-ink px-4 py-2.5 text-ui whitespace-pre-wrap break-words">{pendingPrompt}</div>
                    </div>
                    <div className="flex items-start gap-3">
                      <BotAvatar seed={avatar.seed} role={avatar.role} shape={avatar.shape} size={28} status="running" decorative className="mt-1" />
                      <div className="flex-1 min-w-0 space-y-2">
                        <span className="text-micro text-ink-muted">正在思考与整理…</span>
                        {streamingReply ? <p className="text-body text-ink whitespace-pre-wrap break-words">{streamingReply}</p> : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {/* Canonical 1v1 Prompt Composer with unified thinking-effort labels 关闭 / 轻量 / 均衡 / 深度 */}
          <form
            onSubmit={(e) => void handleSendTurn(e)}
            className="rounded-composer border border-hairline bg-surface p-3 space-y-2.5"
          >
            <Textarea
              aria-label="发送 1v1 消息"
              variant="ghost"
              autoGrow
              value={draft}
              onValueChange={setDraft}
              rows={2}
              disabled={sendingTurn || isArchived}
              placeholder={isArchived ? "该 AI 助手已归档，请先唤醒后再发起 1v1 对话…" : `直接向 ${displayBot?.name ?? "AI 助手"} 提问或交代任务…`}
              textareaClassName="px-1"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSendTurn();
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-hairline">
              <div className="flex items-center gap-2">
                <span className="text-micro text-ink-muted">思考深度</span>
                <SegmentedControl
                  ariaLabel="选择思考深度"
                  value={thinkingEffort}
                  onValueChange={(next) => setThinkingEffort(next as SilanThinkingEffort)}
                  options={THINKING_EFFORT_OPTIONS}
                />
              </div>
              <div className="flex items-center gap-2">
                {sendingTurn ? (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => abortRef.current?.abort()}
                  >
                    停止
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={sendingTurn || isArchived || !draft.trim()}
                >
                  <Icon name="arrowUp" size="sm" strokeWidth={2} />
                  {sendingTurn ? "回复中…" : "发送消息"}
                </Button>
              </div>
            </div>
          </form>
        </div>
      ) : tab === "profile" && bot ? (
        <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-6 max-w-[760px]">
          <div className="grid sm:grid-cols-2 gap-4">
            <Input label="名称" value={profile.name} onValueChange={(v) => setProfile((p) => ({ ...p, name: v }))} />
            <Input label="@ 召唤代号" value={profile.handle} onValueChange={(v) => setProfile((p) => ({ ...p, handle: v }))} />
            <Input label="一句话简介" value={profile.description} onValueChange={(v) => setProfile((p) => ({ ...p, description: v }))} />
            <Input label="专业领域（可选）" value={profile.discipline} onValueChange={(v) => setProfile((p) => ({ ...p, discipline: v }))} placeholder="例如：法务审阅 / 财务核算 / 文案校对" />
          </div>

          <Textarea label="人设与协作原则" value={profile.persona} onValueChange={(v) => setProfile((p) => ({ ...p, persona: v }))} rows={4} />

          <Input label="标签（逗号分隔）" value={profile.tags} onValueChange={(v) => setProfile((p) => ({ ...p, tags: v }))} placeholder="校对, 排期" />

          <CollapsibleSection
            open={showAdvancedEngine}
            onOpenChange={setShowAdvancedEngine}
            triggerClassName="w-full py-2 flex items-center justify-between text-caption font-medium text-ink-secondary hover:text-ink border-t border-hairline cursor-pointer"
            trigger={
              <span className="inline-flex items-center gap-2">
                <Icon name="sliders" size="sm" />
                <span>高级引擎设置</span>
              </span>
            }
            panelClassName="pt-3 space-y-4"
          >
            <div className="grid sm:grid-cols-3 gap-4">
              <Combobox label="默认运行引擎" value={profile.harness} onValueChange={(v) => setProfile((p) => ({ ...p, harness: v }))} options={WELL_KNOWN_HARNESS_OPTIONS} allowCustomValue placeholder="选择运行引擎" />
              <Input label="默认服务商（可选）" value={profile.provider} onValueChange={(v) => setProfile((p) => ({ ...p, provider: v }))} placeholder="留空跟随工作区默认" />
              <Input label="默认模型（可选）" value={profile.model} onValueChange={(v) => setProfile((p) => ({ ...p, model: v }))} placeholder="例如：claude-sonnet-4-5" />
            </div>
            <Input label="单轮消费上限（USD，留空不设）" value={profile.maxSpend} onValueChange={(v) => setProfile((p) => ({ ...p, maxSpend: v }))} placeholder="例如：0.5" />
          </CollapsibleSection>

          <section className="rounded-control bg-recessed p-4 space-y-4">
            <h3 className="text-heading font-semibold text-ink">能力权限上限</h3>
            <div className="flex flex-wrap gap-2">
              {ALLOWED_RIGHT_META.map((item) => (
                <Button key={item.value} variant={profile.rights.includes(item.value) ? "primary" : "secondary"} size="xs" onClick={() => toggleRight(item.value)}>
                  {item.label}
                </Button>
              ))}
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="flex items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2">
                <span className="text-caption text-ink">允许改写文件</span>
                <Switch checked={profile.fileWrite} onCheckedChange={(v) => setProfile((p) => ({ ...p, fileWrite: v }))} ariaLabel="允许改写文件" />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2">
                <span className="text-caption text-ink">允许托管浏览器</span>
                <Switch checked={profile.browser} onCheckedChange={(v) => setProfile((p) => ({ ...p, browser: v }))} ariaLabel="允许托管浏览器" />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2">
                <span className="text-caption text-ink">允许外发确认</span>
                <Switch checked={profile.egress} onCheckedChange={(v) => setProfile((p) => ({ ...p, egress: v }))} ariaLabel="允许外发确认" />
              </div>
            </div>
          </section>

          <section className="rounded-control bg-recessed p-4 space-y-3">
            <h3 className="text-heading font-semibold text-ink">记忆披露边界</h3>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">允许 Silan 统筹检索该 Bot 的专业记忆</span>
                <Switch checked={profile.shareBrain} onCheckedChange={(v) => setProfile((p) => ({ ...p, shareBrain: v }))} ariaLabel="允许 Silan 统筹检索" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">进入空间协作时携带自身私有方法论</span>
                <Switch checked={profile.shareOwn} onCheckedChange={(v) => setProfile((p) => ({ ...p, shareOwn: v }))} ariaLabel="携带私有方法论" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption text-ink-secondary">允许在无显式授权时跨空间召回事实</span>
                <Switch checked={profile.crossSpace} onCheckedChange={(v) => setProfile((p) => ({ ...p, crossSpace: v }))} ariaLabel="允许跨空间召回" />
              </div>
            </div>
          </section>

          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="md" disabled={savingProfile}>{savingProfile ? "保存中…" : "保存人设与权限"}</Button>
          </div>
        </form>
      ) : bot ? (
        <div className="space-y-6 max-w-[780px]">
          <form onSubmit={(e) => void handleAttachSpace(e)} className="rounded-control bg-recessed p-4 space-y-3">
            <h3 className="text-heading font-semibold text-ink">挂载到个人工作空间</h3>
            {attachableSpaces.length === 0 ? (
              <p className="text-caption text-ink-muted">暂无可挂载的个人空间。</p>
            ) : (
              <>
                <div className="grid sm:grid-cols-2 gap-3">
                  <SelectField ariaLabel="选择挂载目标空间" value={attach.spaceId} onValueChange={(v) => setAttach((p) => ({ ...p, spaceId: v }))} options={attachableSpaces.map((s) => ({ value: s.id, label: s.name }))} />
                  <Input aria-label="空间内角色名" value={attach.roleLabel} onValueChange={(v) => setAttach((p) => ({ ...p, roleLabel: v }))} placeholder="空间内职责称呼（可选，如：法务复核）" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4">
                    <CapToggleChip label="改稿" ariaLabel="挂载允许改稿" checked={attach.fileWrite && Boolean(bot.capPreset?.allowFileWrite)} disabled={!bot.capPreset?.allowFileWrite} onChange={(v) => setAttach((p) => ({ ...p, fileWrite: v }))} />
                    <CapToggleChip label="浏览器" ariaLabel="挂载允许浏览器" checked={attach.browser && Boolean(bot.capPreset?.allowBrowser)} disabled={!bot.capPreset?.allowBrowser} onChange={(v) => setAttach((p) => ({ ...p, browser: v }))} />
                    <CapToggleChip label="外发" ariaLabel="挂载允许外发" checked={attach.egress && Boolean(bot.capPreset?.allowExternalEgress)} disabled={!bot.capPreset?.allowExternalEgress} onChange={(v) => setAttach((p) => ({ ...p, egress: v }))} />
                  </div>
                  <Button type="submit" variant="primary" size="sm" disabled={attaching || isArchived}>{attaching ? "挂载中…" : "挂载到空间"}</Button>
                </div>
              </>
            )}
          </form>

          {mountedSpaces.length === 0 ? (
            <EmptyState icon="layers" title="尚未挂载到任何空间" />
          ) : (
            <div className="divide-y divide-hairline border-t border-hairline">
              {mountedSpaces.map((sb) => {
                const isEditing = mountEdit?.spaceId === sb.spaceId;
                return (
                  <div key={sb.spaceId} className="py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-ui font-semibold text-ink">{spaceNameMap.get(sb.spaceId) ?? sb.spaceId}</span>
                          {sb.roleLabel ? <Badge tone="accent" size="xs">{sb.roleLabel}</Badge> : null}
                          <Badge tone={sb.status === "muted" ? "confirm" : "success"} size="xs">{sb.status === "muted" ? "已静音" : "协作中"}</Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-micro text-ink-muted">
                          <span>
                            {[
                              sb.capCeiling.allowFileWrite ? "允许改稿" : "",
                              sb.capCeiling.allowBrowser ? "可用浏览器" : "",
                              sb.capCeiling.allowExternalEgress ? "允许外发确认" : "",
                            ].filter(Boolean).join(" · ") || "只读建议"}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            isEditing
                              ? setMountEdit(null)
                              : setMountEdit({
                                  spaceId: sb.spaceId,
                                  roleLabel: sb.roleLabel ?? "",
                                  status: sb.status,
                                  fileWrite: sb.capCeiling.allowFileWrite,
                                  browser: sb.capCeiling.allowBrowser,
                                  egress: sb.capCeiling.allowExternalEgress,
                                })
                          }
                        >
                          {isEditing ? "取消编辑" : "调整边界"}
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => void handleDetachSpace(sb.spaceId)} className="text-ink-muted hover:text-danger hover:bg-danger-surface">卸载</Button>
                      </div>
                    </div>

                    {isEditing && mountEdit ? (
                      <div className="rounded-control bg-recessed p-4 space-y-3">
                        <div className="grid sm:grid-cols-2 gap-3">
                          <Input label="空间职责标签" value={mountEdit.roleLabel} onValueChange={(v) => setMountEdit((p) => (p ? { ...p, roleLabel: v } : p))} />
                          <div className="space-y-1">
                            <span className="block text-caption font-medium text-ink-secondary">挂载状态</span>
                            <SelectField ariaLabel="空间挂载状态" value={mountEdit.status} onValueChange={(v) => setMountEdit((p) => (p ? { ...p, status: v as SpaceBotStatus } : p))} options={[{ value: "active", label: "协作中" }, { value: "muted", label: "静音暂停" }]} />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-4">
                            <CapToggleChip label="改稿" ariaLabel="编辑改稿权限" checked={mountEdit.fileWrite} disabled={!bot.capPreset?.allowFileWrite} onChange={(v) => setMountEdit((p) => (p ? { ...p, fileWrite: v } : p))} />
                            <CapToggleChip label="浏览器" ariaLabel="编辑浏览器权限" checked={mountEdit.browser} disabled={!bot.capPreset?.allowBrowser} onChange={(v) => setMountEdit((p) => (p ? { ...p, browser: v } : p))} />
                            <CapToggleChip label="外发" ariaLabel="编辑外发权限" checked={mountEdit.egress} disabled={!bot.capPreset?.allowExternalEgress} onChange={(v) => setMountEdit((p) => (p ? { ...p, egress: v } : p))} />
                          </div>
                          <Button variant="primary" size="xs" disabled={savingMount} onClick={() => void handleSaveMount(sb)}>{savingMount ? "保存中…" : "保存边界"}</Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
