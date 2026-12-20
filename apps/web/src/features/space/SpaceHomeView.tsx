import { useMemo } from "react";
import type { DaemonEffectSummary, DaemonSpaceBot } from "@/api/silanTypes";
import { PromptBar } from "@/components/PromptBar";
import { TuckedTray } from "@/components/TuckedTray";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import { useStreamStore, type StreamingTurnState } from "@/stores/useStreamStore";
import { SilanLogo } from "@/ui/SilanLogo";
import {
  MAIN_BRAIN_PERSONA,
  type ActionOutcome, type AttachedChip, type BotRecord, type Persona,
  type SessionThreadSummary, type SpaceCommitment, type SpaceItem, type SpaceNote, type VaultKeyRecord,
} from "@/types/domain";
import { cn } from "@/lib/cn";

export type FolderWorkbenchTab = "notes" | "files" | "commitments" | "agents" | "context" | "execution";

export type SpaceHomeViewProps = {
  sessionKey: number;
  space: SpaceItem;
  spaces: SpaceItem[];
  notes: SpaceNote[];
  threads: SessionThreadSummary[];
  commitments: SpaceCommitment[];
  spaceBots: DaemonSpaceBot[];
  bots: BotRecord[];
  pendingEffect: DaemonEffectSummary | null;
  persona: Persona;
  busy: boolean;
  focusTrigger: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  selectionQuote?: string | null;
  onClearSelectionQuote?: () => void;
  vaultKeys?: VaultKeyRecord[];
  onRefreshVault?: () => Promise<boolean>;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenWorkbenchTab: (tab: FolderWorkbenchTab) => void;
  onOpenNoteFullWidth: (noteId: string) => void;
  onOpenNoteInWorkbench: (noteId: string) => void;
  onCreateNote: () => void;
  onSelectThread: (thread: SessionThreadSummary) => void;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onSnoozeEffect?: (effectId: string) => void;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) => Promise<boolean> | boolean | void;
  onNotify: (msg: string) => void;
};

export type RecentSpaceEntry =
  | { kind: "thread"; key: string; id: string; title: string; updatedAtMs: number; timeLabel: string; thread: SessionThreadSummary }
  | { kind: "note"; key: string; id: string; title: string; updatedAtMs: number; timeLabel: string; note: SpaceNote };

export function resolveNoteUpdatedAtMs(
  note: SpaceNote & { updatedAtMs?: number },
  nowMs = Date.now(),
): number {
  if (typeof note.updatedAtMs === "number" && Number.isFinite(note.updatedAtMs) && note.updatedAtMs > 0) {
    return note.updatedAtMs;
  }
  if (Array.isArray(note.rawBlocks) && note.rawBlocks.length > 0) {
    let maxBlockMs = 0;
    for (const blk of note.rawBlocks) {
      const ts = blk.attribution?.updatedAtMs ?? blk.attribution?.createdAtMs ?? 0;
      if (typeof ts === "number" && Number.isFinite(ts) && ts > maxBlockMs) maxBlockMs = ts;
    }
    if (maxBlockMs > 0) return maxBlockMs;
  }
  const raw = note.updatedAt?.trim() ?? "";
  if (!raw) return 0;
  if (raw === "刚刚") return nowMs;
  const secMatch = /^(\d+)\s*秒前$/.exec(raw);
  if (secMatch) return nowMs - Number(secMatch[1]) * 1_000;
  const minMatch = /^(\d+)\s*分钟前$/.exec(raw);
  if (minMatch) return nowMs - Number(minMatch[1]) * 60_000;
  const hourMatch = /^(\d+)\s*小时前$/.exec(raw);
  if (hourMatch) return nowMs - Number(hourMatch[1]) * 3_600_000;
  const dayMatch = /^(\d+)\s*天前$/.exec(raw);
  if (dayMatch) return nowMs - Number(dayMatch[1]) * 86_400_000;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function mergeRecentSpaceItems(
  threads: readonly SessionThreadSummary[],
  notes: readonly SpaceNote[],
  opts?: { limit?: number; nowMs?: number },
): RecentSpaceEntry[] {
  const limit = opts?.limit ?? 3;
  const nowMs = opts?.nowMs ?? Date.now();
  const merged: RecentSpaceEntry[] = [
    ...threads.map((thread) => ({
      kind: "thread" as const,
      key: `thread:${thread.id}`,
      id: thread.id,
      title: thread.title,
      updatedAtMs: Number.isFinite(thread.updatedAtMs) ? thread.updatedAtMs : 0,
      timeLabel: formatRelativeTime(thread.updatedAtMs),
      thread,
    })),
    ...notes.map((note) => {
      const noteWithMs = note as SpaceNote & { updatedAtMs?: number };
      const updatedAtMs = resolveNoteUpdatedAtMs(noteWithMs, nowMs);
      return {
        kind: "note" as const,
        key: `note:${note.id}`,
        id: note.id,
        title: note.title,
        updatedAtMs,
        timeLabel: note.updatedAt?.trim() ? note.updatedAt : formatRelativeTime(noteWithMs.updatedAtMs ?? updatedAtMs),
        note,
      };
    }),
  ];
  merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return merged.slice(0, limit);
}

export function findRunningSpaceThread(
  threads: readonly SessionThreadSummary[],
  streamBuffers: Readonly<Record<string, StreamingTurnState>>,
): { thread: SessionThreadSummary; status: "working" | "waiting" } | null {
  for (const th of threads) {
    const status = (th as SessionThreadSummary & { status?: string }).status;
    if (status === "working" || status === "waiting") {
      return { thread: th, status };
    }
    const buf =
      streamBuffers[th.id] ??
      (th.conversationId ? streamBuffers[th.conversationId] : undefined);
    if (buf?.status === "streaming") {
      return { thread: th, status: "working" };
    }
  }
  return null;
}

/**
 * Airy Space Home (`max-w-[680px] px-6`, `632px` unified inner measure):
 * Parent-height Flex centered focal plane, quiet Space title + PromptBar,
 * and at most 3 whisper-quiet borderless recent items when active.
 */
export function SpaceHomeView(p: SpaceHomeViewProps) {
  const streamBuffers = useStreamStore((s) => s.buffers);

  const runningThreadState = useMemo(
    () => findRunningSpaceThread(p.threads, streamBuffers),
    [p.threads, streamBuffers],
  );

  const recentItems = useMemo(
    () => mergeRecentSpaceItems(p.threads, p.notes, { limit: 3 }),
    [p.threads, p.notes],
  );

  const expectedRecentCount = useMemo(() => {
    if (recentItems.length > 0) return recentItems.length;
    const counts = (p.space as SpaceItem & { counts?: { notes?: number; conversations?: number } }).counts;
    if (!counts) return 0;
    return Math.min(3, (counts.notes ?? 0) + (counts.conversations ?? 0));
  }, [p.space, recentItems.length]);

  const isEmpty = recentItems.length === 0 && expectedRecentCount === 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto bg-page">
      <div
        key={p.space.id}
        className="anim-fade-up relative z-10 mx-auto flex min-h-full w-full max-w-[680px] flex-1 flex-col justify-center px-6 py-10 pb-16"
      >
        <header className="mb-[22px]">
          <h1 className="truncate font-display text-heading font-medium tracking-heading leading-heading text-ink">
            {p.space.name}
          </h1>
        </header>

        <div style={{ viewTransitionName: "composer" }}>
          <TuckedTray
            pendingEffect={p.pendingEffect}
            persona={p.persona}
            runningThread={runningThreadState?.thread ?? null}
            runningThreadStatus={runningThreadState?.status}
            selectionQuote={p.selectionQuote}
            onClearSelectionQuote={p.onClearSelectionQuote}
            onDecideEffect={p.onDecideEffect}
            onSnoozeEffect={p.onSnoozeEffect}
            onResetPersona={() => p.onSelectPersona(MAIN_BRAIN_PERSONA)}
            onResumeThread={p.onSelectThread}
            onNotify={p.onNotify}
          />
          <PromptBar
            key={p.sessionKey}
            mode="hero"
            persona={p.persona}
            spaces={p.spaces}
            activeSpaceId={p.space.id}
            activeSpaceNotes={p.notes}
            bots={p.bots}
            busy={p.busy}
            focusTrigger={p.focusTrigger}
            dismissOverlaySignal={p.dismissOverlaySignal}
            draftRestore={p.draftRestore}
            onClearDraftRestore={p.onClearDraftRestore}
            thinkingCapability={p.thinkingCapability}
            thinkingEffort={p.thinkingEffort}
            onChangeThinkingEffort={p.onChangeThinkingEffort}
            onStopGeneration={p.onStopGeneration}
            vaultKeys={p.vaultKeys}
            onRefreshVault={p.onRefreshVault}
            onSelectPersona={p.onSelectPersona}
            onSelectSpace={p.onSelectSpace}
            onOpenDocuments={() => p.onOpenWorkbenchTab("notes")}
            onNotify={p.onNotify}
            onSubmit={p.onSubmitPrompt}
          />
        </div>

        {recentItems.length > 0 ? (
          <section aria-label="最近" className="mt-9">
            <h2 className="mb-1.5 px-2 text-meta font-medium text-ink-4">最近</h2>
            <div className="flex flex-col">
              {recentItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() =>
                    item.kind === "thread"
                      ? p.onSelectThread(item.thread)
                      : p.onOpenNoteFullWidth(item.note.id)
                  }
                  className="flex h-11 w-full items-center justify-between gap-4 rounded-row px-2 text-left transition-colors hover:bg-hover"
                >
                  <span className="min-w-0 flex-1 truncate text-base text-ink">{item.title}</span>
                  <span className="shrink-0 text-meta text-ink-4 tabular-nums">{item.timeLabel}</span>
                </button>
              ))}
            </div>
          </section>
        ) : expectedRecentCount > 0 ? (
          <div aria-hidden className="mt-9">
            <div className="mb-1.5 h-5" />
            <div className="flex flex-col">
              {Array.from({ length: expectedRecentCount }, (_, idx) => (
                <div key={idx} className="h-11" />
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute right-5 bottom-4 z-0 transition-opacity",
          isEmpty ? "opacity-35" : "opacity-10",
        )}
      >
        <SilanLogo size={84} variant="quarter-glass" />
      </div>
    </div>
  );
}
