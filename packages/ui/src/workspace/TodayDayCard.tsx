import { useEffect, useState, type ReactNode } from "react";
import { ArrowCounterClockwise, ArrowUpRight, Check } from "../icons";
import { EmptyStateIllustration } from "../brand/EmptyStateIllustration";
import { cn } from "../lib/cn";
import { Button } from "../primitives/Button";

export type TodayDaySpaceOption = {
  id: string;
  name: string;
  monogram?: string;
  reason?: string;
};

export type TodayDayEntry = {
  id: string;
  text: string;
  heading?: string;
  createdAtLabel?: string;
  spaceLabel?: string;
};

export type TodayDayReceipt = {
  text: string;
  onUndo?: () => void;
  undoLabel?: string;
};

export function dailyTagForDateKey(dateKey: string): string {
  return `daily:${dateKey}`;
}

export type TodayDayCardProps = {
  selectedDateKey: string;
  todayKey: string;
  heading?: string;
  targetSpace?: TodayDaySpaceOption | null;
  hasPersonalSpace?: boolean;
  /** Optional rich editor slot (e.g. DynamicNoteEditor mounted by host app). */
  editorSlot?: ReactNode;
  /** Optional existing note title for read/SSR fallback display when `editorSlot` is absent. */
  existingNoteTitle?: string;
  /** Optional list of captured daily entries rendered cleanly without an editor dependency. */
  entries?: readonly TodayDayEntry[];
  /** Controlled or uncontrolled quick-capture draft text. */
  draft?: string;
  onDraftChange?: (next: string) => void;
  placeholder?: string;
  saving?: boolean;
  saveOnBlur?: boolean;
  showComposer?: boolean;
  onSubmitDraft?: (text: string) => Promise<void> | void;
  /** Recommended spaces for 1-click space routing. */
  recommendedSpaces?: readonly TodayDaySpaceOption[];
  selectedSpaceId?: string | null;
  onSelectSpace?: (spaceId: string) => void;
  /** Quiet 1-line Wiki/note receipt with optional 1-click undo. */
  receipt?: TodayDayReceipt | null;
  onOpenSpace?: (spaceId: string) => void;
  onCreateSpace?: () => void;
  className?: string;
};

/**
 * Pure Props-only daily scratchpad & space-routing card ("今日随手记" / "当日随手记").
 * Supports rich editor slot, borderless quick-capture input, captured entries list,
 * space recommendation chips, quiet 1-line receipt with 1-click undo, and brand empty state.
 */
export function TodayDayCard({
  selectedDateKey,
  todayKey,
  heading: headingProp,
  targetSpace = null,
  hasPersonalSpace = true,
  editorSlot,
  existingNoteTitle,
  entries = [],
  draft: controlledDraft,
  onDraftChange,
  placeholder = "今日日程清净，想到什么，随手写在这里就好…",
  saving = false,
  saveOnBlur = true,
  showComposer,
  onSubmitDraft,
  recommendedSpaces = [],
  selectedSpaceId = null,
  onSelectSpace,
  receipt = null,
  onOpenSpace,
  onCreateSpace,
  className,
}: TodayDayCardProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const draft = controlledDraft ?? internalDraft;

  useEffect(() => {
    if (controlledDraft === undefined) {
      setInternalDraft("");
    }
  }, [controlledDraft, selectedDateKey]);

  const setDraftValue = (next: string) => {
    if (controlledDraft === undefined) {
      setInternalDraft(next);
    }
    onDraftChange?.(next);
  };

  const submitCurrentDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || saving || !onSubmitDraft) return;
    void Promise.resolve(onSubmitDraft(trimmed)).then(() => {
      if (controlledDraft === undefined) {
        setInternalDraft("");
      }
    });
  };

  const isToday = selectedDateKey === todayKey;
  const heading = headingProp ?? (isToday ? "今日随手记" : "当日随手记");
  const tagLabel = dailyTagForDateKey(selectedDateKey);
  const canShowComposer = showComposer ?? (!editorSlot && !existingNoteTitle && hasPersonalSpace);

  return (
    <section aria-label={heading} data-module="daily_note" className={cn("min-w-0", className)}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-meta font-heading tracking-caps text-ink-3">{heading}</h2>
          <span className="font-mono text-micro text-ink-4">{tagLabel}</span>
        </div>

        {targetSpace && onOpenSpace && (
          <button
            type="button"
            onClick={() => onOpenSpace(targetSpace.id)}
            className="inline-flex items-center gap-1 rounded-full bg-inset px-2.5 py-0.5 text-micro text-ink-2 transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <span className="max-w-36 truncate">{targetSpace.name}</span>
            <ArrowUpRight size={11} />
          </button>
        )}
      </div>

      {editorSlot ? (
        <div className="overflow-hidden rounded-drawer border border-line-soft bg-page">
          {editorSlot}
        </div>
      ) : existingNoteTitle ? (
        <div
          data-daily-note-ssr="true"
          className="rounded-drawer border border-line-soft bg-page px-5 py-4"
        >
          <div className="font-display text-subhead font-heading text-ink">{existingNoteTitle}</div>
          {entries.length > 0 && (
            <div className="mt-2 space-y-1.5 text-read leading-prose text-ink-2">
              {entries.map((entry) => (
                <p key={entry.id}>{entry.text || entry.heading || ""}</p>
              ))}
            </div>
          )}
        </div>
      ) : hasPersonalSpace ? (
        <div className="flex flex-col">
          {canShowComposer && (
            <>
              <textarea
                rows={5}
                value={draft}
                aria-label={heading}
                placeholder={placeholder}
                onChange={(e) => setDraftValue(e.target.value)}
                onBlur={() => {
                  if (saveOnBlur && draft.trim()) submitCurrentDraft();
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    submitCurrentDraft();
                  }
                }}
                className="today-note-textarea min-h-36 w-full resize-none bg-transparent text-read leading-prose text-ink outline-none placeholder:text-ink-4"
              />
              <div className="mt-2 flex items-center justify-between gap-2 border-b border-line-soft pb-3">
                <span className="text-micro text-ink-4">
                  {saving ? "正在保存随手记…" : "输入后失去焦点或按 ⌘S 自动写入动态笔记"}
                </span>
                {draft.trim().length > 0 && (
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={saving || !onSubmitDraft}
                    onClick={submitCurrentDraft}
                  >
                    <Check size={12} />
                    <span>保存随手记</span>
                  </Button>
                )}
              </div>
            </>
          )}

          {recommendedSpaces.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5" aria-label="推荐归入空间">
              <span className="text-micro text-ink-4">归入空间</span>
              {recommendedSpaces.map((sp) => {
                const selected = selectedSpaceId === sp.id;
                return (
                  <button
                    key={sp.id}
                    type="button"
                    aria-pressed={selected}
                    title={sp.reason}
                    onClick={() => onSelectSpace?.(sp.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-micro transition-colors",
                      selected
                        ? "border-line-accent bg-accent-tint font-medium text-accent-ink"
                        : "border-line-soft bg-inset text-ink-2 hover:bg-hover-2 hover:text-ink",
                    )}
                  >
                    {sp.monogram && (
                      <span className="font-display text-micro text-ink-3">{sp.monogram}</span>
                    )}
                    <span className="max-w-32 truncate">{sp.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {entries.length > 0 && (
            <ul className="mt-3 divide-y divide-line-soft" aria-label="已记录条目">
              {entries.map((entry) => (
                <li key={entry.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    {entry.heading && (
                      <div className="text-ui font-medium text-ink">{entry.heading}</div>
                    )}
                    <p className="whitespace-pre-wrap text-ui leading-prose text-ink-2">
                      {entry.text}
                    </p>
                  </div>
                  {(entry.spaceLabel || entry.createdAtLabel) && (
                    <div className="flex shrink-0 items-center gap-1.5 text-micro text-ink-4">
                      {entry.spaceLabel && (
                        <span className="rounded-badge bg-inset px-1.5 py-0.5 text-ink-3">
                          {entry.spaceLabel}
                        </span>
                      )}
                      {entry.createdAtLabel && (
                        <span className="font-mono tabular-nums">{entry.createdAtLabel}</span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center rounded-drawer border border-line-soft bg-canvas px-6 py-8 text-center">
          <EmptyStateIllustration kind="welcome" compact label="创建个人空间以启用随手记" />
          <p className="mt-3 text-ui font-medium text-ink">先创建一个个人空间</p>
          <p className="mt-1 max-w-80 text-meta text-ink-3">
            每日随手记仅保存在你的个人空间内（不会写入共享空间）。请在左侧空间栏新建一个个人空间后即可开始记录。
          </p>
          {onCreateSpace && (
            <Button variant="secondary" size="sm" className="mt-4" onClick={onCreateSpace}>
              创建个人空间
            </Button>
          )}
        </div>
      )}

      {receipt && (
        <div
          data-today-receipt="true"
          className="mt-3 flex items-center justify-between gap-2 rounded-row border border-line-soft bg-canvas px-3 py-1.5 text-micro text-ink-3"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-green" />
            <span className="truncate">{receipt.text}</span>
          </span>
          {receipt.onUndo && (
            <button
              type="button"
              onClick={receipt.onUndo}
              className="inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-0.5 text-micro font-medium text-accent-ink transition-colors hover:bg-accent-tint"
            >
              <ArrowCounterClockwise size={11} />
              <span>{receipt.undoLabel ?? "撤回"}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
