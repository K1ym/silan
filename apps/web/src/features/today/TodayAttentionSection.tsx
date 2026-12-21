import { useState } from "react";
import { CaretDown, CaretUp, Scales, ShieldWarning, Warning } from "@/ui/icons";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { ApprovalCard } from "@/ui/ai/ApprovalCard";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import type { ActionOutcome, MemoryConflict, SpaceDeliberation } from "@/types/domain";

type AttentionEntry =
  | { kind: "effect"; key: string; effect: DaemonEffectSummary }
  | { kind: "deliberation"; key: string; delib: SpaceDeliberation }
  | { kind: "conflict"; key: string; conflict: MemoryConflict };

export interface TodayAttentionSectionProps {
  activeEffects: readonly DaemonEffectSummary[];
  flippedDelibs: readonly SpaceDeliberation[];
  conflicts: readonly MemoryConflict[];
  snoozedCount: number;
  spaceNames: Record<string, string>;
  busyEffectId: string | null;
  onRestoreSnoozed: () => void;
  onSnoozeEffect: (effectId: string) => void;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onResolveConflict: (cf: MemoryConflict, action: "adopt" | "ignore") => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}

/** Conditional Attention Strip: strictly `null` (0px) when zero items and zero snoozed alerts exist. */
export function TodayAttentionSection({
  activeEffects,
  flippedDelibs,
  conflicts,
  snoozedCount,
  spaceNames,
  busyEffectId,
  onRestoreSnoozed,
  onSnoozeEffect,
  onDecideEffect,
  onResolveConflict,
  onOpenSpace,
  onNotify,
}: TodayAttentionSectionProps) {
  const [expanded, setExpanded] = useState(false);

  const items: AttentionEntry[] = [
    ...activeEffects.map((effect): AttentionEntry => ({ kind: "effect", key: `eff-${effect.effectId}`, effect })),
    ...flippedDelibs.map((delib): AttentionEntry => ({ kind: "deliberation", key: `delib-${delib.id}`, delib })),
    ...conflicts.map((conflict): AttentionEntry => ({ kind: "conflict", key: `cf-${conflict.id}`, conflict })),
  ];

  if (items.length === 0 && snoozedCount === 0) return null;

  const hiddenCount = Math.max(0, items.length - 2);
  const visibleItems = expanded ? items : items.slice(0, 2);

  return (
    <section
      aria-label="需要你关注"
      data-attention-section="true"
      className="rounded-drawer border border-line-soft bg-canvas px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-meta font-heading tracking-caps text-ink-3">需要你关注</h2>
          {items.length > 0 && (
            <span className="font-mono text-micro text-ink-4 tabular-nums">{items.length}</span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          {snoozedCount > 0 && (
            <button type="button" onClick={onRestoreSnoozed} className="text-micro text-accent-ink hover:underline">
              恢复已暂缓项 ({snoozedCount})
            </button>
          )}
          {hiddenCount > 0 && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <span>{expanded ? "收起" : `展开其余 ${hiddenCount} 项`}</span>
              {expanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
            </button>
          )}
        </div>
      </div>

      {visibleItems.length > 0 && (
        <div className="mt-2.5 flex flex-col divide-y divide-line-soft">
          {visibleItems.map((entry) => {
            if (entry.kind === "effect") {
              const eff = entry.effect;
              const isActionable = eff.state === "Proposed" || eff.state === "Prepared";
              return (
                <div key={entry.key} className="py-2.5 first:pt-1 last:pb-0.5">
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <Badge tone={isActionable ? "amber" : "accent"} pill>
                      <ShieldWarning size={11} />
                      <span>{isActionable ? "等待确认" : "处理中"}</span>
                    </Badge>
                  </div>
                  <ApprovalCard
                    effect={eff}
                    spaceName={eff.spaceId ? (spaceNames[eff.spaceId] ?? eff.spaceId) : null}
                    busy={busyEffectId === eff.effectId}
                    compact
                    onSnooze={onSnoozeEffect}
                    onCancel={onDecideEffect ? (id) => void onDecideEffect(id, "cancel").then((r) => onNotify(r.message)) : undefined}
                    onAuthorize={onDecideEffect ? (id) => void onDecideEffect(id, "authorize").then((r) => onNotify(r.message)) : undefined}
                  />
                </div>
              );
            }

            if (entry.kind === "deliberation") {
              const d = entry.delib;
              const spName = spaceNames[d.spaceId] ?? d.spaceId;
              return (
                <div key={entry.key} className="py-3 first:pt-1 last:pb-0.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="accent" pill>
                          <Scales size={11} />
                          <span>前提变更</span>
                        </Badge>
                        <span className="text-ui font-medium text-ink">{d.chosen}</span>
                      </div>
                      <p className="mt-1.5 text-meta text-ink-2">触发条件：{d.flipCondition}</p>
                    </div>
                    <Button variant="quiet" size="xs" onClick={() => onOpenSpace(d.spaceId)}>
                      进入空间 · {spName}
                    </Button>
                  </div>
                </div>
              );
            }

            const cf = entry.conflict;
            return (
              <div key={entry.key} className="py-3 first:pt-1 last:pb-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="red" pill>
                      <Warning size={11} />
                      <span>记忆冲突</span>
                    </Badge>
                    <span className="text-ui font-medium text-ink">{cf.topic}</span>
                  </div>
                  {cf.reason && <span className="text-micro text-ink-3">{cf.reason}</span>}
                </div>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="rounded-row border border-line-soft bg-page p-2.5 text-meta">
                    <div className="text-micro text-ink-4">原有记录 · {cf.existing.space}</div>
                    <p className="mt-1 text-ink-2">{cf.existing.text}</p>
                  </div>
                  <div className="rounded-row border border-line-accent bg-accent-tint p-2.5 text-meta">
                    <div className="text-micro text-accent-ink">新进记录 · {cf.incoming.space}</div>
                    <p className="mt-1 text-ink">{cf.incoming.text}</p>
                  </div>
                </div>
                <div className="mt-2.5 flex justify-end gap-2">
                  <Button variant="quiet" size="xs" onClick={() => void onResolveConflict(cf, "ignore").then((r) => onNotify(r.message))}>
                    忽略
                  </Button>
                  <Button variant="primary" size="xs" onClick={() => void onResolveConflict(cf, "adopt").then((r) => onNotify(r.message))}>
                    标记已裁决
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
