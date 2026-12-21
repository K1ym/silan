import { format, isSameDay } from "date-fns";
import { Check, CheckCircle } from "@/ui/icons";
import type { ActionOutcome, SpaceCommitment } from "@/types/domain";
import { cn } from "@/lib/cn";

function formatDueLabel(dueAtMs: number | undefined, todayDate: Date): { text: string; isToday: boolean } | null {
  if (!dueAtMs || !Number.isFinite(dueAtMs)) return null;
  const due = new Date(dueAtMs);
  if (isSameDay(due, todayDate)) {
    const hasTime = due.getHours() !== 0 || due.getMinutes() !== 0;
    return { text: hasTime ? `今天 ${format(due, "HH:mm")}` : "今天", isToday: true };
  }
  return { text: format(due, "M月d日"), isToday: false };
}

export interface TodayFollowupsSectionProps {
  commitments: readonly SpaceCommitment[];
  spaceNames: Record<string, string>;
  todayDate: Date;
  showCompleted: boolean;
  highlightedId?: string | null;
  onToggleShowCompleted: () => void;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}

/** Things-3 Unboxed Bidirectional Follow-Ups: strictly `null` when empty and not showing completed. */
export function TodayFollowupsSection({
  commitments,
  spaceNames,
  todayDate,
  showCompleted,
  highlightedId = null,
  onToggleShowCompleted,
  onToggleCommitment,
  onOpenSpace,
  onNotify,
}: TodayFollowupsSectionProps) {
  const openCommits = commitments.filter((c) => !c.done);
  const doneCommits = commitments.filter((c) => c.done);
  const visibleCommits = showCompleted ? commitments : openCommits;

  if (visibleCommits.length === 0 && !showCompleted) return null;

  const mineCommits = visibleCommits.filter((c) => c.direction === "owed_by_me");
  const theirsCommits = visibleCommits.filter((c) => c.direction === "owed_to_me");

  return (
    <section aria-label="跟进事项" data-module="followups" className="min-w-0">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-10">
        <FollowupColumn
          title="我来跟进"
          items={mineCommits}
          spaceNames={spaceNames}
          todayDate={todayDate}
          highlightedId={highlightedId}
          onToggleCommitment={onToggleCommitment}
          onOpenSpace={onOpenSpace}
          onNotify={onNotify}
        />
        <FollowupColumn
          title="对方跟进"
          items={theirsCommits}
          spaceNames={spaceNames}
          todayDate={todayDate}
          highlightedId={highlightedId}
          onToggleCommitment={onToggleCommitment}
          onOpenSpace={onOpenSpace}
          onNotify={onNotify}
        />
      </div>

      {doneCommits.length > 0 && (
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={onToggleShowCompleted} className="text-micro text-ink-3 transition-colors hover:text-ink">
            {showCompleted ? "隐藏已完成" : `查看已完成 (${doneCommits.length})`}
          </button>
        </div>
      )}
    </section>
  );
}

function FollowupColumn({
  title,
  items,
  spaceNames,
  todayDate,
  highlightedId,
  onToggleCommitment,
  onOpenSpace,
  onNotify,
}: {
  title: string;
  items: readonly SpaceCommitment[];
  spaceNames: Record<string, string>;
  todayDate: Date;
  highlightedId: string | null;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onOpenSpace: (spaceId: string) => void;
  onNotify: (msg: string) => void;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center gap-1.5">
        <h2 className="text-meta font-heading tracking-caps text-ink-3">{title}</h2>
        <span className="font-mono text-micro text-ink-4 tabular-nums">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <p className="py-2 text-meta text-ink-4">暂无跟进项</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {items.map((item) => {
            const isTerminal = item.status === "released" || item.status === "cancelled";
            const spaceName = spaceNames[item.spaceId] ?? item.spaceId;
            const due = formatDueLabel(item.dueAtMs, todayDate);
            return (
              <div
                key={item.id}
                className={cn(
                  "-mx-2 flex items-start gap-2.5 rounded-row px-2 py-2 transition-colors hover:bg-hover",
                  highlightedId === item.id && "bg-accent-tint",
                )}
              >
                <button
                  type="button"
                  disabled={isTerminal}
                  aria-label={item.done ? `重新打开 ${item.title}` : `完成 ${item.title}`}
                  onClick={() => void onToggleCommitment(item.id).then((r) => { if (!r.ok) onNotify(r.message); })}
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors disabled:opacity-40",
                    item.done ? "border-accent bg-accent text-page" : "border-line-strong hover:border-accent",
                  )}
                >
                  {item.done && <Check size={10} weight="bold" />}
                </button>

                <div className="min-w-0 flex-1">
                  <div className={cn("text-base leading-ui", item.done ? "text-ink-4 line-through" : "text-ink")}>
                    {item.title}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-micro text-ink-4">
                    <button
                      type="button"
                      onClick={() => onOpenSpace(item.spaceId)}
                      className="inline-flex items-center gap-1.5 transition-colors hover:text-ink"
                    >
                      <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                      <span>{spaceName}</span>
                    </button>
                    {item.counterparty && <span>· {item.counterparty}</span>}
                    {item.done && (
                      <span className="inline-flex items-center gap-0.5 text-green">
                        <CheckCircle size={11} weight="duotone" />
                        <span>{item.status === "fulfilled" ? "已完成" : item.status === "released" ? "已免除" : "已取消"}</span>
                      </span>
                    )}
                  </div>
                </div>

                {due && (
                  <span className={cn("shrink-0 pt-0.5 text-micro tabular-nums", due.isToday ? "font-medium text-accent-ink" : "text-ink-4")}>
                    {due.text}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
