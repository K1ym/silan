import { useEffect, useMemo, useState } from "react";
import { ShieldWarning } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { deriveStreamPhase } from "@/components/stream/StreamingTurnRow";
import { CleanRoomPanel } from "@/components/workbench/CleanRoomPanel";
import { CollaborationPanel } from "@/components/workbench/CollaborationPanel";
import { ManagedBrowserPanel } from "@/components/workbench/ManagedBrowserPanel";
import { PlanStepsPanel } from "@/components/workbench/PlanStepsPanel";
import { S2WorkbenchSection } from "@/components/workbench/S2WorkbenchSection";
import { VerificationRecipesPanel } from "@/components/workbench/VerificationRecipesPanel";
import { interpretCancelEffectOutcome } from "@/hooks/daemonActions";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";
import { useStreamStore } from "@/stores/useStreamStore";
import { ApprovalCard } from "@/ui/ai/ApprovalCard";
import { SilanLogo, type SilanMotionState } from "@/ui/SilanLogo";
import type { ActionOutcome, BotRecord, ConversationTurn, Persona, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

export type ExecutionSubTab = "overview" | "plans" | "verify" | "browser" | "cleanroom" | "collab";

const SUB_TABS: ReadonlyArray<{ id: ExecutionSubTab; label: string }> = [
  { id: "overview", label: "概览与确认" },
  { id: "plans", label: "计划与假设" },
  { id: "verify", label: "验收清单" },
  { id: "browser", label: "托管浏览器" },
  { id: "cleanroom", label: "洁净室" },
  { id: "collab", label: "协作者" },
];

export function ExecutionSurface({
  inFlight,
  activeTurn,
  effects = [],
  effectsError,
  spaceId = null,
  space = null,
  bots = [],
  initialSubTab = "overview",
  onDecideEffect,
  onOpenSettings,
  onNotify,
}: {
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  activeTurn: Extract<ConversationTurn, { role: "agent" }> | null;
  effects?: DaemonEffectSummary[];
  effectsError?: string;
  spaceId?: string | null;
  space?: SpaceItem | null;
  bots?: BotRecord[];
  initialSubTab?: ExecutionSubTab;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<ExecutionSubTab>(initialSubTab);
  const [effectBusyId, setEffectBusyId] = useState<string | null>(null);
  const [snoozedIds, setSnoozedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => { setSubTab(initialSubTab); }, [initialSubTab]);

  const effectiveSpaceId = spaceId ?? inFlight?.spaceId ?? activeTurn?.turnSpaceId ?? null;
  const activeEffects = useMemo(
    () => effects.filter((e) => (e.state === "Proposed" || e.state === "Prepared" || e.state === "Authorized") && !snoozedIds.has(e.effectId)),
    [effects, snoozedIds],
  );
  const pendingCount = useMemo(() => activeEffects.filter((e) => e.state === "Proposed" || e.state === "Prepared").length, [activeEffects]);
  const recentEffects = useMemo(
    () => effects.filter((e) => e.state !== "Proposed" && e.state !== "Prepared" && e.state !== "Authorized").slice(0, 5),
    [effects],
  );

  const liveBuffer = useStreamStore((s) => {
    if (!inFlight) return undefined;
    const entries = Object.values(s.buffers);
    return entries.find((b) => b.status === "streaming" && b.spaceId === inFlight.spaceId) ?? entries.find((b) => b.status === "streaming");
  });
  const livePhase = inFlight
    ? deriveStreamPhase({ status: liveBuffer?.status ?? "streaming", text: liveBuffer?.text, thinking: liveBuffer?.thinking, toolCalls: liveBuffer?.toolCalls })
    : null;
  const liveLogoState: SilanMotionState =
    !livePhase || livePhase === "streaming" || livePhase === "error" ? "idle" : livePhase === "working" ? "working" : "thinking";
  const livePhaseLabel =
    livePhase === "streaming" ? "正在生成回复" : livePhase === "working" ? "处理工具中" : livePhase === "waiting" ? "等待回应中" : "思考中";

  const executeEffectDecision = async (id: string, action: "authorize" | "cancel") => {
    setEffectBusyId(id);
    try {
      if (onDecideEffect) {
        onNotify((await onDecideEffect(id, action)).message);
      } else if (action === "authorize") {
        const res = await silanClient.authorizeEffect(id);
        onNotify(`已授权执行（当前状态：${describeEffectState(String(res.effect?.state ?? "Authorized")).label}）`);
      } else {
        onNotify(interpretCancelEffectOutcome(await silanClient.cancelEffect(id)).message);
      }
    } catch (err) {
      onNotify(`动作处理失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setEffectBusyId(null);
    }
  };

  const handleSnooze = (id: string) => {
    setSnoozedIds((cur) => new Set(cur).add(id));
    onNotify("已暂缓提醒，动作保持待确认状态");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div role="tablist" aria-label="执行视图分类" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line-soft px-3 py-1.5 [scrollbar-width:none]">
        {SUB_TABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={subTab === tab.id}
            onClick={() => setSubTab(tab.id)}
            className={cn(
              "h-6.5 shrink-0 rounded-control px-2 text-meta transition-colors",
              subTab === tab.id ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
            )}
          >
            {tab.label}{tab.id === "overview" && pendingCount > 0 ? ` ${pendingCount}` : ""}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {subTab === "overview" && (
          <div className="divide-y divide-line-soft">
            <section className="px-4 py-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-meta font-medium text-ink-3">执行状态</span>
                {activeTurn && !inFlight && (
                  <span className="rounded-full bg-inset px-2 py-0.5 font-mono text-micro text-ink-3">
                    {activeTurn.liveMode === "model" ? "模型回复" : "仅本地语境"}
                  </span>
                )}
              </div>

              {inFlight ? (
                <div className="flex items-center gap-3 py-1">
                  <SilanLogo size={34} variant="quarter-glass" state={liveLogoState} className="shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-ui font-medium text-ink">{inFlight.speaker.name} {livePhaseLabel}</div>
                    <p className="mt-0.5 truncate text-meta text-ink-3">{inFlight.prompt}</p>
                  </div>
                </div>
              ) : activeTurn ? (
                <>
                  <div className="text-ui font-medium text-ink">
                    {activeTurn.speaker}
                    {activeTurn.speakerHandle && <span className="ml-1.5 font-mono text-meta font-normal text-ink-3">{activeTurn.speakerHandle}</span>}
                  </div>
                  <div className="mt-3 flex items-center divide-x divide-line-soft border-y border-line-soft py-2.5 text-meta tabular-nums">
                    <div className="flex-1 pr-3">
                      <div className="text-ink-3">本轮引用记忆</div>
                      <div className="mt-0.5 font-mono text-base text-ink">{activeTurn.citations.length} 条</div>
                    </div>
                    <div className="flex-1 px-3">
                      <div className="text-ink-3">可用记忆索引</div>
                      <div className="mt-0.5 font-mono text-base text-ink">{activeTurn.l1Count} 条</div>
                    </div>
                    {activeTurn.cachedRatio !== null && activeTurn.cachedRatio !== undefined && (
                      <div className="flex-1 pl-3">
                        <div className="text-ink-3">提示缓存</div>
                        <div className="mt-0.5 font-mono text-base text-ink">{Math.round(activeTurn.cachedRatio * 100)}%</div>
                      </div>
                    )}
                  </div>
                  {activeTurn.inputTokens !== null && activeTurn.inputTokens !== undefined && (
                    <div className="mt-2 flex items-center justify-between font-mono text-micro text-ink-3 tabular-nums">
                      <span>输入 {activeTurn.inputTokens}t · 输出 {activeTurn.outputTokens ?? 0}t</span>
                      {activeTurn.costUsd !== null && activeTurn.costUsd !== undefined && <span>${activeTurn.costUsd.toFixed(4)}</span>}
                    </div>
                  )}
                  {activeTurn.liveMode === "local_context_only" && (
                    <div className="mt-3 flex items-center justify-between gap-2 text-meta">
                      <span className="text-ink-3">未配置模型 API 密钥或本地网关，仅装配本地语境</span>
                      <button type="button" onClick={onOpenSettings} className="shrink-0 font-medium text-accent-ink hover:underline">配置模型 →</button>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-3 py-1">
                  <SilanLogo size={30} variant="quarter-glass" state="idle" className="shrink-0 opacity-85" />
                  <div className="min-w-0">
                    <div className="text-ui font-medium text-ink">待命</div>
                    <p className="text-meta text-ink-3">发出提问后，这里会实时呈现执行阶段与证据摘要。</p>
                  </div>
                </div>
              )}
            </section>

            <section className="px-4 py-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3">
                  <ShieldWarning size={13.5} className={pendingCount > 0 ? "text-amber" : "text-ink-3"} />
                  <span>外部动作确认</span>
                </span>
                <span className="font-mono text-micro text-ink-4 tabular-nums">
                  {pendingCount > 0 ? `${pendingCount} 项待确认` : `${effects.length} 条记录`}
                </span>
              </div>
              {effectsError && <p className="mb-2 text-meta text-red">外部动作记录读取失败（{effectsError}）。</p>}
              {activeEffects.length > 0 ? (
                <div className="flex flex-col divide-y divide-line-soft">
                  {activeEffects.map((eff) => (
                    <ApprovalCard
                      key={eff.effectId}
                      effect={eff}
                      compact
                      busy={effectBusyId === eff.effectId}
                      onSnooze={handleSnooze}
                      onCancel={(id) => void executeEffectDecision(id, "cancel")}
                      onAuthorize={(id) => void executeEffectDecision(id, "authorize")}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-meta text-ink-3">当前无待确认的外部写入或高风险动作。</p>
              )}
              {snoozedIds.size > 0 && (
                <button type="button" onClick={() => setSnoozedIds(new Set())} className="mt-2 text-micro text-accent-ink hover:underline">
                  恢复已暂缓的 {snoozedIds.size} 项提醒
                </button>
              )}
              {recentEffects.length > 0 && (
                <div className="mt-3 border-t border-line-soft pt-2.5">
                  <div className="mb-1 text-micro text-ink-4">近期已处理动作</div>
                  <div className="flex flex-col gap-1">
                    {recentEffects.map((eff) => {
                      const summary = summarizeEffectAction(eff);
                      return (
                        <div key={eff.effectId} className="flex items-center justify-between gap-2 text-micro">
                          <span className="truncate text-ink-2">{summary.target || summary.title}</span>
                          <span className="shrink-0 text-ink-4">{describeEffectState(eff.state).label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
            <S2WorkbenchSection spaceId={effectiveSpaceId} space={space} onNotify={onNotify} />
          </div>
        )}

        {subTab === "plans" && <PlanStepsPanel spaceId={effectiveSpaceId} onNotify={onNotify} />}
        {subTab === "verify" && <VerificationRecipesPanel spaceId={effectiveSpaceId} space={space} onNotify={onNotify} />}
        {subTab === "browser" && <ManagedBrowserPanel spaceId={effectiveSpaceId} activeTurn={activeTurn} onNotify={onNotify} />}
        {subTab === "cleanroom" && <CleanRoomPanel spaceId={effectiveSpaceId} onNotify={onNotify} />}
        {subTab === "collab" && <CollaborationPanel spaceId={effectiveSpaceId} bots={bots} onNotify={onNotify} />}
      </div>
    </div>
  );
}
