import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  CollapsibleSection,
  Combobox,
  Dialog,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  Switch,
  Textarea,
  Tooltip,
} from "@silan/ui/components";
import { BotAvatar, type SilanBotRole, type SilanBotShape } from "@silan/ui/ai";
import { cognitionApi, type BotDetail } from "../transport/cognition-api.ts";
import type { BotItem } from "../transport/types.ts";
import { BotWorkbenchPanel } from "./BotWorkbenchPanel.tsx";
import { useRightRailShellChrome } from "./RightRailPortal.tsx";

export interface BotsViewProps {
  readonly bots: readonly BotItem[];
  readonly onBotsRefresh: () => Promise<void>;
  readonly onSummonBot: (bot: BotItem) => void;
  readonly onWorkbenchOpenChange?: (open: boolean) => void;
  readonly onToast: (msg: string) => void;
}

interface HarnessProfile {
  readonly label: string;
  readonly description?: string;
}

const HARNESS_PROFILES: Readonly<Record<string, HarnessProfile>> = {
  s2: { label: "Silan 通用执行", description: "通用文件核查与整理" },
  model: { label: "纯对话模型", description: "轻量文字讨论与建议" },
  codex: { label: "Codex", description: "代码与复杂脚本任务" },
  claude: { label: "Claude Code", description: "长文与多文件编辑" },
  pi: { label: "Pi", description: "轻量外部执行器" },
  acp: { label: "ACP", description: "协议化执行器" },
  antigravity: { label: "Antigravity", description: "智能体执行器" },
  browser: { label: "托管浏览器", description: "网页核查与资料检索" },
};

const HARNESS_OPTIONS = Object.entries(HARNESS_PROFILES).map(([value, profile]) => ({
  value,
  label: profile.label,
  description: profile.description,
}));

const DISTINCT_ROLES: readonly SilanBotRole[] = [
  "researcher",
  "planner",
  "verifier",
  "coder",
  "writer",
];
const DISTINCT_SHAPES: readonly SilanBotShape[] = [
  "circle",
  "cloud",
  "drop",
  "hexagon",
  "squircle",
  "flower",
];

function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function getHarnessLabel(harness?: string): string {
  const key = harness?.trim().toLowerCase();
  if (!key) return HARNESS_PROFILES.model?.label ?? "模型";
  return HARNESS_PROFILES[key]?.label ?? harness ?? "模型";
}

export function resolveDistinctBotAvatar(
  bot: { readonly id?: string; readonly handle?: string; readonly name?: string },
  ordinalOffset = 0,
): { readonly seed: string; readonly role: SilanBotRole; readonly shape: SilanBotShape } {
  const seed = bot.id?.trim() || bot.handle?.trim() || bot.name?.trim() || "new-assistant";
  const h = hashSeed(seed);
  const role = DISTINCT_ROLES[(h + ordinalOffset) % DISTINCT_ROLES.length]!;
  const shape = DISTINCT_SHAPES[((h >>> 3) + ordinalOffset) % DISTINCT_SHAPES.length]!;
  return { seed, role, shape };
}

export function BotsView({
  bots,
  onBotsRefresh,
  onSummonBot,
  onWorkbenchOpenChange,
  onToast,
}: BotsViewProps) {
  const shellChrome = useRightRailShellChrome();
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [archivedInclusiveBots, setArchivedInclusiveBots] = useState<BotDetail[] | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [showAdvancedEngine, setShowAdvancedEngine] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [description, setDescription] = useState("");
  const [discipline, setDiscipline] = useState("");
  const [personaPrompt, setPersonaPrompt] = useState("");
  const [harness, setHarness] = useState("s2");
  const [defaultProvider, setDefaultProvider] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [allowFileWrite, setAllowFileWrite] = useState(false);
  const [allowBrowser, setAllowBrowser] = useState(false);
  const [allowExternalEgress, setAllowExternalEgress] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    setLoadError(null);
    try {
      await onBotsRefresh();
      if (includeArchived) {
        const full = await cognitionApi.listBots(true);
        setArchivedInclusiveBots(full);
      } else {
        setArchivedInclusiveBots(null);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "无法读取 AI 助手列表");
    }
  }, [includeArchived, onBotsRefresh]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    onWorkbenchOpenChange?.(selectedBotId !== null);
  }, [onWorkbenchOpenChange, selectedBotId]);

  useEffect(() => {
    return () => {
      onWorkbenchOpenChange?.(false);
    };
  }, [onWorkbenchOpenChange]);

  const displayedBots: readonly BotItem[] = useMemo(() => {
    if (includeArchived && archivedInclusiveBots) return archivedInclusiveBots;
    return bots;
  }, [archivedInclusiveBots, bots, includeArchived]);

  const selectedBot = useMemo(
    () => displayedBots.find((b) => b.id === selectedBotId),
    [displayedBots, selectedBotId],
  );

  // Deterministically assign distinct visual identities across the roster (zero collision for small rosters)
  const avatarByBotId = useMemo(() => {
    const usedPairs = new Set<string>();
    const map = new Map<string, { readonly seed: string; readonly role: SilanBotRole; readonly shape: SilanBotShape }>();
    for (const bot of displayedBots) {
      let chosen = resolveDistinctBotAvatar(bot, 0);
      for (let attempt = 1; attempt < DISTINCT_ROLES.length * DISTINCT_SHAPES.length; attempt += 1) {
        const pairKey = `${chosen.role}:${chosen.shape}`;
        if (!usedPairs.has(pairKey)) break;
        chosen = resolveDistinctBotAvatar(bot, attempt);
      }
      usedPairs.add(`${chosen.role}:${chosen.shape}`);
      map.set(bot.id, chosen);
    }
    return map;
  }, [displayedBots]);

  const previewAvatar = resolveDistinctBotAvatar({ handle, name });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !personaPrompt.trim()) {
      onToast("请填写 AI 助手名称与职责说明");
      return;
    }
    const cleanHarness = harness.trim() || "s2";
    setSaving(true);
    try {
      const created = await cognitionApi.createBot({
        name: name.trim(),
        handle: handle.trim() || undefined,
        description: description.trim() || undefined,
        discipline: discipline.trim() || undefined,
        personaPrompt: personaPrompt.trim(),
        defaultHarness: cleanHarness,
        defaultProvider: defaultProvider.trim() || undefined,
        defaultModel: defaultModel.trim() || undefined,
        capPreset: {
          allowedRights: ["ReadPlain", "Propose"],
          allowFileWrite,
          allowBrowser,
          allowExternalEgress,
        },
      });
      await refreshAll();
      setName("");
      setHandle("");
      setDescription("");
      setDiscipline("");
      setPersonaPrompt("");
      setHarness("s2");
      setDefaultProvider("");
      setDefaultModel("");
      setAllowFileWrite(false);
      setAllowBrowser(false);
      setAllowExternalEgress(false);
      setCreateOpen(false);
      setSelectedBotId(created.id);
      onToast(`已创建 AI 助手「${created.name}」`);
    } catch (err) {
      onToast(`创建失败：${err instanceof Error ? err.message : "请检查输入"}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div
        data-tauri-drag-region=""
        className={`h-10 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0 select-none ${
          shellChrome.reserveCenterWindowControlsInset ? "md:pr-[140px]" : ""
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="bot" size="sm" className="text-ink-muted shrink-0" />
          <span className="text-caption font-medium text-ink-secondary truncate">
            {selectedBot ? `AI 助手 · ${selectedBot.name}` : "AI 助手"}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!selectedBotId ? (
            <div className="hidden sm:flex items-center gap-1.5">
              <Switch
                checked={includeArchived}
                onCheckedChange={setIncludeArchived}
                ariaLabel="显示已归档 AI 助手"
              />
              <span className="text-micro text-ink-secondary">已归档</span>
            </div>
          ) : null}
          <Tooltip
            content={shellChrome.rightRailEffectiveOpen ? "收起右侧栏" : "展开右侧栏"}
            side="bottom"
          >
            <Button
              variant="ghost"
              size="iconSm"
              aria-label={
                shellChrome.rightRailEffectiveOpen ? "收起右侧协作栏" : "展开右侧协作栏"
              }
              onClick={shellChrome.toggleRightRail}
              className="hidden md:inline-flex"
            >
              <Icon name="panelRight" size="sm" />
            </Button>
          </Tooltip>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="w-full max-w-[1080px] mx-auto px-6 md:px-10 pt-8 pb-12 space-y-6">
          {selectedBotId ? (
            <BotWorkbenchPanel
              botId={selectedBotId}
              initialBot={selectedBot}
              avatarOverride={avatarByBotId.get(selectedBotId)}
              onBack={() => setSelectedBotId(null)}
              onBotUpdated={refreshAll}
              onSummonInSpace={onSummonBot}
              onToast={onToast}
            />
          ) : (
            <>
              <header className="flex items-center justify-between gap-3">
                <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">
                  AI 助手
                </h1>

                {displayedBots.length > 0 ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                      <Icon name="plus" size="sm" />
                      <span>新建 AI 助手</span>
                    </Button>
                  </div>
                ) : null}
              </header>

              {loadError ? (
                <ErrorBanner
                  title="读取 AI 助手列表失败"
                  message={loadError}
                  onRetry={() => void refreshAll()}
                />
              ) : null}

              {displayedBots.length === 0 ? (
                <div className="rounded-card border border-hairline bg-surface">
                  <EmptyState
                    visual={<BotAvatar role="core" size={64} material="flocked" decorative />}
                    title="还没有自定义 AI 助手"
                    action={
                      <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                        创建第一位 AI 助手
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {displayedBots.map((bot) => {
                    const avatar = avatarByBotId.get(bot.id) ?? resolveDistinctBotAvatar(bot);
                    const isArchived = bot.lifecycleState === "archived";
                    return (
                      <div
                        key={bot.id}
                        className="p-4 rounded-card border border-hairline hover:border-subtle bg-surface flex flex-col justify-between gap-4 transition-colors"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedBotId(bot.id)}
                              className="flex items-center gap-3 min-w-0 text-left cursor-pointer group"
                            >
                              <BotAvatar
                                seed={bot.id}
                                role={avatar.role}
                                shape={avatar.shape}
                                size={40}
                                decorative
                              />
                              <div className="min-w-0">
                                <div className="text-ui font-semibold text-ink group-hover:text-accent transition-colors truncate">
                                  {bot.name}
                                </div>
                                <div className="text-micro text-ink-muted truncate">
                                  @{bot.handle} · {getHarnessLabel(bot.defaultHarness)}
                                </div>
                              </div>
                            </button>
                            {isArchived ? (
                              <Badge tone="confirm" size="xs">
                                已归档
                              </Badge>
                            ) : null}
                          </div>

                          {bot.description ? (
                            <p className="text-caption text-ink-secondary line-clamp-2">
                              {bot.description}
                            </p>
                          ) : null}

                          {bot.capPreset?.allowFileWrite ||
                          bot.capPreset?.allowExternalEgress ||
                          bot.defaultModel ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {bot.capPreset?.allowFileWrite ? (
                                <Badge tone="accent" size="xs">
                                  可按授权改稿
                                </Badge>
                              ) : null}
                              {bot.capPreset?.allowExternalEgress ? (
                                <Badge tone="confirm" size="xs">
                                  允许外发确认
                                </Badge>
                              ) : null}
                              {bot.defaultModel ? (
                                <Badge tone="neutral" size="xs" className="max-w-[160px] truncate">
                                  {bot.defaultModel}
                                </Badge>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-hairline">
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => setSelectedBotId(bot.id)}
                          >
                            <Icon name="sliders" size="sm" />
                            打开工作台
                          </Button>
                          {!isArchived ? (
                            <Button variant="ghost" size="xs" onClick={() => onSummonBot(bot)}>
                              <Icon name="message" size="sm" />
                              空间 @ 召唤
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setShowAdvancedEngine(false);
        }}
        title="新建 AI 助手"
      >
        <form onSubmit={(e) => void handleCreate(e)} className="p-6 space-y-4">
          <div className="flex items-start gap-4">
            <div className="pt-6 shrink-0">
              <BotAvatar
                seed={previewAvatar.seed}
                role={previewAvatar.role}
                shape={previewAvatar.shape}
                size={48}
                decorative
              />
            </div>
            <div className="flex-1 min-w-0 grid sm:grid-cols-2 gap-3">
              <Input
                label="名称"
                value={name}
                onValueChange={setName}
                placeholder="例如：印务校对员"
              />
              <Input
                label="@ 召唤代号（可选）"
                value={handle}
                onValueChange={setHandle}
                placeholder="例如：校对员"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <Input
              label="一句话简介"
              value={description}
              onValueChange={setDescription}
              placeholder="专门核对排期、纸张规格与对外邮件措辞"
            />
            <Input
              label="专业领域（可选）"
              value={discipline}
              onValueChange={setDiscipline}
              placeholder="例如：排版审校 / 数据核验"
            />
          </div>

          <Textarea
            label="工作风格与原则"
            value={personaPrompt}
            onValueChange={setPersonaPrompt}
            rows={3}
            placeholder="描述这位 AI 助手的专注方向、语气以及不能越界的原则…"
          />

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
            panelClassName="pt-3"
          >
            <div className="grid sm:grid-cols-3 gap-3">
              <Combobox
                label="运行引擎"
                value={harness}
                onValueChange={setHarness}
                options={HARNESS_OPTIONS}
                allowCustomValue
                placeholder="选择运行引擎"
              />
              <Input
                label="默认服务商（可选）"
                value={defaultProvider}
                onValueChange={setDefaultProvider}
                placeholder="留空跟随默认"
              />
              <Input
                label="默认模型（可选）"
                value={defaultModel}
                onValueChange={setDefaultModel}
                placeholder="留空跟随默认"
              />
            </div>
          </CollapsibleSection>

          <div className="grid sm:grid-cols-3 gap-3">
            <div className="flex items-center justify-between gap-2 rounded-control bg-recessed px-3 py-2">
              <span className="text-caption text-ink">允许按授权改稿</span>
              <Switch
                checked={allowFileWrite}
                onCheckedChange={setAllowFileWrite}
                ariaLabel="新助手允许按授权改稿"
              />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-control bg-recessed px-3 py-2">
              <span className="text-caption text-ink">允许托管浏览器</span>
              <Switch
                checked={allowBrowser}
                onCheckedChange={setAllowBrowser}
                ariaLabel="新助手允许托管浏览器"
              />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-control bg-recessed px-3 py-2">
              <span className="text-caption text-ink">允许外发确认</span>
              <Switch
                checked={allowExternalEgress}
                onCheckedChange={setAllowExternalEgress}
                ariaLabel="新助手允许外发确认"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? "创建中…" : "创建 AI 助手"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
