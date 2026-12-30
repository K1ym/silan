import { useEffect, useState } from "react";
import { Button, Dialog, Icon, SelectField } from "@silan/ui";
import { silanApi, type BotItem } from "../transport/api.ts";

export interface BotsViewProps {
  readonly bots: readonly BotItem[];
  readonly onBotsRefresh: () => Promise<void>;
  readonly onSummonBot: (bot: BotItem) => void;
  readonly onToast: (msg: string) => void;
}

const HARNESS_LABELS: Readonly<Record<string, string>> = {
  s2: "Silan S2",
  model: "纯对话模型",
  codex: "Codex",
  claude: "Claude Code",
  pi: "Pi",
  acp: "ACP",
  browser: "托管浏览器",
};

export function BotsView({
  bots,
  onBotsRefresh,
  onSummonBot,
  onToast,
}: BotsViewProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [description, setDescription] = useState("");
  const [personaPrompt, setPersonaPrompt] = useState("");
  const [harness, setHarness] = useState("s2");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void onBotsRefresh();
  }, [onBotsRefresh]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !personaPrompt.trim()) {
      onToast("请填写协作者名称与职责说明");
      return;
    }
    setSaving(true);
    try {
      await silanApi.createBot({
        name: name.trim(),
        handle: handle.trim() || undefined,
        description: description.trim() || undefined,
        personaPrompt: personaPrompt.trim(),
        defaultHarness: harness,
      });
      await onBotsRefresh();
      setName("");
      setHandle("");
      setDescription("");
      setPersonaPrompt("");
      setCreateOpen(false);
      onToast("已创建具名协作者");
    } catch (err) {
      onToast(`创建失败：${err instanceof Error ? err.message : "请检查输入"}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-h-0 px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6">
          <div className="flex items-start sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-display font-semibold text-ink tracking-tight">Bot</h1>
              <p className="hidden sm:block text-caption text-ink-muted mt-1">
                具名协作者拥有独立记忆舱与权限上限，可 1v1 对话或在空间中用 @ 召唤
              </p>
            </div>

            <button
              type="button"
              aria-label="新建 Bot"
              onClick={() => setCreateOpen(true)}
              className="sm:hidden size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <Icon name="plus" size="md" strokeWidth={2} />
            </button>
            <Button variant="solid" size="sm" className="hidden sm:inline-flex shrink-0" onClick={() => setCreateOpen(true)}>
              <Icon name="plus" size="sm" />
              新建 Bot
            </Button>
          </div>

          {bots.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <div className="size-12 rounded-pill bg-recessed mx-auto flex items-center justify-center text-ink-muted">
                <Icon name="bot" size="lg" />
              </div>
              <p className="text-ui font-medium text-ink">还没有自定义协作者</p>
              <p className="text-caption text-ink-muted max-w-[384px] mx-auto">
                日常可以直接找 Silan；当某类工作需要长期固定视角（如文字校对、报价核查、代码评审）时，可以新建一位专属 Bot。
              </p>
              <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                创建第一位 Bot
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-hairline sm:divide-y-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 sm:gap-4">
              {bots.map((bot) => (
                <div
                  key={bot.id}
                  className="py-4 sm:p-4 sm:rounded-card bg-surface flex flex-col justify-between gap-3 sm:gap-4 sm:shadow-[var(--shadow-card)] sm:transition-shadow sm:hover:shadow-[var(--shadow-card-hover)]"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="size-10 rounded-control bg-accent-soft text-accent-text flex items-center justify-center shrink-0">
                          <Icon name="bot" size="lg" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-heading sm:text-ui font-semibold text-ink truncate">{bot.name}</div>
                          <div className="text-micro text-ink-muted truncate">
                            @{bot.handle} · {HARNESS_LABELS[bot.defaultHarness ?? "model"] ?? bot.defaultHarness ?? "模型"}
                          </div>
                        </div>
                      </div>
                      <Button variant="secondary" size="xs" className="shrink-0" onClick={() => onSummonBot(bot)}>
                        <Icon name="message" size="sm" />
                        对话
                      </Button>
                    </div>

                    {bot.description ? (
                      <p className="text-caption text-ink-secondary line-clamp-2">
                        {bot.description}
                      </p>
                    ) : null}

                    <div className="text-micro text-ink-muted flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
                      <span>{bot.capPreset?.allowFileWrite ? "可按授权改稿" : "默认只读建议"}</span>
                      <span>·</span>
                      <span>{bot.capPreset?.allowExternalEgress ? "允许外发确认" : "禁止外发"}</span>
                      <span>·</span>
                      <span className="truncate">{bot.defaultModel ?? "跟随默认模型"}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新建具名协作者（Bot）"
        subtitle="新 Bot 默认仅拥有只读建议权限与独立私有记忆舱。"
      >
        <form onSubmit={(e) => void handleCreate(e)} className="p-6 space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="space-y-2 block">
              <span className="text-caption font-medium text-ink-secondary">名称</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：印务校对员"
                className="w-full h-10 px-3 rounded-sm bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
              />
            </label>
            <label className="space-y-2 block">
              <span className="text-caption font-medium text-ink-secondary">@ 召唤代号（可选）</span>
              <input
                type="text"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="例如：校对员"
                className="w-full h-10 px-3 rounded-sm bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
              />
            </label>
          </div>

          <label className="space-y-2 block">
            <span className="text-caption font-medium text-ink-secondary">一句话简介</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="专门核对排期、纸张规格与对外邮件措辞"
              className="w-full h-10 px-3 rounded-sm bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
            />
          </label>

          <label className="space-y-2 block">
            <span className="text-caption font-medium text-ink-secondary">执行方式</span>
            <SelectField
              value={harness}
              onValueChange={setHarness}
              ariaLabel="选择执行方式"
              options={[
                { value: "s2", label: "Silan S2", description: "通用文件核查与整理" },
                { value: "model", label: "纯对话模型", description: "轻量文字讨论与建议" },
                { value: "codex", label: "Codex", description: "代码与复杂脚本任务" },
                { value: "claude", label: "Claude Code", description: "长文与多文件编辑" },
              ]}
            />
          </label>

          <label className="space-y-2 block">
            <span className="text-caption font-medium text-ink-secondary">协作风格与原则</span>
            <textarea
              value={personaPrompt}
              onChange={(e) => setPersonaPrompt(e.target.value)}
              rows={3}
              placeholder="描述这位协作者的专注方向、语气以及不能越界的原则…"
              className="w-full p-3 rounded-sm bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent resize-y"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? "创建中…" : "创建协作者"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
