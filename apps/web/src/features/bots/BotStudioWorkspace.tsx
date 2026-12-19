import { useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  ChatText,
  Check,
  MagnifyingGlass,
  Plus,
  X,
} from "@/ui/icons";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import type { ActionOutcome, BotRecord, Persona, SpaceItem } from "@/types/domain";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { SilanLogo } from "@/ui/SilanLogo";
import { AgentTotem } from "@/ui/AgentTotem";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

/**
 * Calm Hairline Collaborators Directory (`BotStudioWorkspace.tsx`):
 * - Shallow tray controls + single-column `1px` hairline directory (zero heavy card grid).
 * - Inline expandable isolation/disclosure & mounted-space controls per collaborator row.
 */
export function BotStudioWorkspace({
  bots,
  spaces,
  onCreateBot,
  onUpdateBotPolicy,
  onToggleSpaceMount,
  onArchiveOrWakeBot,
  onStartChatWithPersona,
  onNotify,
}: {
  bots: BotRecord[];
  spaces: SpaceItem[];
  onCreateBot: (input: { name: string; specialty: string }) => Promise<ActionOutcome<BotRecord>>;
  onUpdateBotPolicy: (
    botId: string,
    patch: { shareWithBrain?: boolean; shareOwnPrivateInSpaces?: boolean; allowCrossSpaceRecall?: boolean },
  ) => Promise<ActionOutcome>;
  onToggleSpaceMount: (botId: string, spaceId: string, currentlyMounted: boolean) => Promise<ActionOutcome>;
  onArchiveOrWakeBot: (botId: string, next: "active" | "archived") => Promise<ActionOutcome>;
  onStartChatWithPersona: (persona: Persona, preferredSpaceId?: string | null) => void;
  onNotify: (msg: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSpecialty, setNewSpecialty] = useState("");

  const archivedCount = bots.filter((b) => b.lifecycleState === "archived").length;
  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");

  const visibleBots = bots.filter((b) => {
    if (!showArchived && b.lifecycleState === "archived") return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      b.name.toLowerCase().includes(q) ||
      b.handle.toLowerCase().includes(q) ||
      b.specialty.toLowerCase().includes(q)
    );
  });

  const handleCreateBot = async () => {
    const cleanName = newName.trim();
    const cleanSpec = newSpecialty.trim();
    if (!cleanName) {
      onNotify("请填写协作者名称");
      return;
    }
    if (redactAllSecrets(`${cleanName}\n${cleanSpec}`).redactedCount > 0) {
      setNewName("");
      setNewSpecialty("");
      onNotify("检测到疑似凭据密钥，请勿粘贴进协作者名称或说明");
      return;
    }
    const res = await onCreateBot({ name: cleanName, specialty: cleanSpec });
    onNotify(res.message);
    if (!res.ok) return;
    setNewName("");
    setNewSpecialty("");
    setCreating(false);
  };

  const copyHandle = (handle: string) => {
    if (!navigator.clipboard?.writeText) {
      onNotify(`当前浏览器环境不支持自动复制，请手动输入 ${handle}`);
      return;
    }
    void navigator.clipboard
      .writeText(handle)
      .then(() => onNotify(`已复制 ${handle}，在任意空间输入即可自动挂载并对话`))
      .catch(() => onNotify(`剪贴板写入被拒绝，请手动输入 ${handle}`));
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page px-5 py-8 md:px-10 md:py-10">
      <div className="anim-fade-up mx-auto w-full max-w-[740px]">
        <header className="mb-6">
          <h1 className="font-display text-display font-title tracking-display leading-display text-ink">
            协作者
          </h1>
          <p className="mt-1.5 text-ui text-ink-3">
            与空间并列的专职协作者：可 1v1 直接对话，或在任意空间内 <code className="font-mono text-ink-2">@</code> 随时唤起，隐私与披露边界按位可控。
          </p>
        </header>

        {/* Shallow Neutral Control Tray */}
        <div className="mat-card-subtle mb-6 flex flex-wrap items-center justify-between gap-2 rounded-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-7.5 w-48 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 focus-within:border-line-strong">
              <MagnifyingGlass size={13} className="shrink-0 text-ink-3" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选协作者…"
                aria-label="搜索协作者"
                className="palette-input min-w-0 flex-1 bg-transparent text-ui text-ink placeholder:text-ink-3"
              />
            </div>
            {archivedCount > 0 && (
              <button
                type="button"
                aria-pressed={showArchived}
                onClick={() => setShowArchived((v) => !v)}
                className={cn(
                  "inline-flex h-7.5 items-center gap-1.5 rounded-control px-2.5 text-meta transition-colors",
                  showArchived ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
                )}
              >
                <Archive size={12.5} />
                <span>{showArchived ? `隐藏已归档 (${archivedCount})` : `已归档 (${archivedCount})`}</span>
              </button>
            )}
          </div>
          <Button variant="primary" size="sm" onClick={() => setCreating((v) => !v)}>
            {creating ? <X size={13} /> : <Plus size={13} />}
            <span>{creating ? "收起" : "新建协作者"}</span>
          </Button>
        </div>

        {/* Inline Creation Disclosure */}
        {creating && (
          <div className="mat-card-subtle mb-6 rounded-card p-4">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-row bg-surface">
                <AgentTotem seed={newName.trim() || "new-silan-bot"} size={34} state="idle" />
              </div>
              <div className="grid flex-1 gap-2.5 sm:grid-cols-2">
                <Input
                  uiSize="sm"
                  tone="surface"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === "Enter") void handleCreateBot();
                  }}
                  placeholder="协作者名称（例：写作编辑、财务复算）"
                />
                <Input
                  uiSize="sm"
                  tone="surface"
                  value={newSpecialty}
                  onChange={(e) => setNewSpecialty(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === "Enter") void handleCreateBot();
                  }}
                  placeholder="一句话专长与工作方法…"
                />
              </div>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>取消</Button>
              <Button variant="primary" size="sm" onClick={() => void handleCreateBot()}>创建并启用</Button>
            </div>
          </div>
        )}

        {/* Pure Single-Column Hairline Directory */}
        <div className="divide-y divide-line-soft border-y border-line-soft">
          {visibleBots.map((bot) => {
            const targetPersona = botRecordToPersona(bot);
            const isExpanded = expandedId === bot.id;
            const isArchived = bot.lifecycleState === "archived";
            return (
              <div key={bot.id} className="py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {bot.isMainBrain ? (
                      <SilanLogo size={32} variant="cobalt" />
                    ) : (
                      <AgentTotem seed={bot.id} size={34} state="idle" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-medium text-ink">{bot.name}</span>
                        <span className="font-mono text-meta text-ink-4">{bot.handle}</span>
                        <span className="inline-flex items-center gap-1.5 text-meta text-ink-3">
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 rounded-full",
                              isArchived ? "bg-line-strong" : bot.blindReview ? "bg-amber" : "bg-green",
                            )}
                          />
                          <span>{isArchived ? "已归档" : `${bot.activeSpaceIds.length} 个空间`}</span>
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-ui text-ink-3">{bot.specialty}</p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isArchived ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void onArchiveOrWakeBot(bot.id, "active").then((r) => onNotify(r.message))}
                      >
                        <ArrowCounterClockwise size={12.5} />
                        <span>唤醒</span>
                      </Button>
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onStartChatWithPersona(targetPersona, bot.isMainBrain ? undefined : null)}
                        >
                          <ChatText size={12.5} />
                          <span>{bot.isMainBrain ? "对话" : "1v1"}</span>
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => copyHandle(bot.handle)}>
                          复制 @
                        </Button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId((cur) => (cur === bot.id ? null : bot.id))}
                      className={cn(
                        "inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta transition-colors",
                        isExpanded ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
                      )}
                    >
                      <span>边界与切片</span>
                      {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
                    </button>
                  </div>
                </div>

                {/* Inline Expandable Isolation / Disclosure & Space Mount Controls */}
                {isExpanded && (
                  <div className="mat-card-subtle anim-fade-in mt-3 rounded-card p-3.5">
                    <div className="divide-y divide-line-soft">
                      <div className="flex items-center justify-between gap-3 pb-2.5">
                        <div>
                          <div className="text-ui font-medium text-ink">向 Silan 主脑披露</div>
                          <div className="text-meta text-ink-3">允许主脑汇总其承诺与跨空间洞察</div>
                        </div>
                        <Switch
                          checked={bot.discloseToBrain}
                          disabled={bot.isMainBrain}
                          onChange={(v) =>
                            void onUpdateBotPolicy(bot.id, { shareWithBrain: v }).then((r) => {
                              if (!r.ok) onNotify(r.message);
                            })
                          }
                          label="切换向主脑披露"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2.5">
                        <div>
                          <div className="text-ui font-medium text-ink">在空间内带入私有经验</div>
                          <div className="text-meta text-ink-3">被 @ 召唤入场时携带自身工作法</div>
                        </div>
                        <Switch
                          checked={bot.shareOwnPrivateInSpaces ?? true}
                          disabled={bot.isMainBrain || bot.blindReview}
                          onChange={(v) =>
                            void onUpdateBotPolicy(bot.id, { shareOwnPrivateInSpaces: v }).then((r) => {
                              if (!r.ok) onNotify(r.message);
                            })
                          }
                          label="切换带入私有经验"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2.5">
                        <div>
                          <div className="text-ui font-medium text-ink">跨空间自动带入项目事实</div>
                          <div className="text-meta text-ink-3">默认关闭，防止空间 A 细节串进空间 B</div>
                        </div>
                        <Switch
                          checked={bot.crossSpaceFacts}
                          disabled={bot.isMainBrain || bot.blindReview}
                          onChange={(v) =>
                            void onUpdateBotPolicy(bot.id, { allowCrossSpaceRecall: v }).then((r) => {
                              if (!r.ok) onNotify(r.message);
                            })
                          }
                          label="切换跨空间带入"
                        />
                      </div>
                    </div>

                    <div className="mt-3 border-t border-line-soft pt-3">
                      <div className="mb-2 flex items-center justify-between text-meta text-ink-3">
                        <span>参与空间</span>
                        {bot.capPreset && (
                          <span className="font-mono text-micro tabular-nums">
                            {bot.defaultHarness ?? "model"} · 单轮上限 ${bot.capPreset.maxSpendUsdPerTurn}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeSpaces.map((sp) => {
                          const mounted = bot.activeSpaceIds.includes(sp.id);
                          return (
                            <button
                              key={sp.id}
                              type="button"
                              disabled={bot.isMainBrain || isArchived}
                              aria-pressed={mounted}
                              onClick={() =>
                                void onToggleSpaceMount(bot.id, sp.id, mounted).then((r) => {
                                  if (!r.ok) onNotify(r.message);
                                })
                              }
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-meta transition-colors disabled:opacity-45",
                                mounted ? "border-line-selected bg-hover-2 font-medium text-ink" : "border-line text-ink-3 hover:text-ink",
                              )}
                            >
                              {mounted && <Check size={11} weight="bold" />}
                              <span>{sp.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {!bot.isMainBrain && (
                      <div className="mt-3 flex justify-end border-t border-line-soft pt-2.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void onArchiveOrWakeBot(bot.id, isArchived ? "active" : "archived").then((r) => {
                              onNotify(r.message);
                              if (!isArchived) setExpandedId(null);
                            })
                          }
                        >
                          {isArchived ? <ArrowCounterClockwise size={12.5} /> : <Archive size={12.5} />}
                          <span>{isArchived ? "唤醒协作者" : "归档降权"}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
