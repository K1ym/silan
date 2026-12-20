import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "@/ui/icons";
import type { WorkspaceBootstrapResponse, WorkspaceSpaceCounts } from "@/api/silanClient";
import type { DaemonEffectSummary, DaemonSpaceBot } from "@/api/silanTypes";
import { PromptBar } from "@/components/PromptBar";
import { TuckedTray } from "@/components/TuckedTray";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import { queryKeys } from "@/lib/queryKeys";
import { SilanLogo } from "@/ui/SilanLogo";
import {
  MAIN_BRAIN_PERSONA,
  type ActionOutcome, type AttachedChip, type BotRecord, type Persona,
  type SessionThreadSummary, type SpaceCommitment, type SpaceItem, type SpaceNote,
} from "@/types/domain";
import { cn } from "@/lib/cn";

export type FolderWorkbenchTab = "notes" | "files" | "commitments" | "agents" | "context" | "execution";

function shortFolderPath(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  return parts.length <= 2 ? fullPath : `~/${parts.slice(-2).join("/")}`;
}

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
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenWorkbenchTab: (tab: FolderWorkbenchTab) => void;
  onOpenNoteFullWidth: (noteId: string) => void;
  onOpenNoteInWorkbench: (noteId: string) => void;
  onCreateNote: () => void;
  onSelectThread: (thread: SessionThreadSummary) => void;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
  onNotify: (msg: string) => void;
};

/**
 * Calm Editorial Space Home v3 (`space-home-v4.html`):
 * 680px single focal plane, whisper metadata line, slim TuckedTray, at most 1 hairline hero.
 */
export function SpaceHomeView(p: SpaceHomeViewProps) {
  const [preferThreadsHero, setPreferThreadsHero] = useState(false);
  const queryClient = useQueryClient();
  const bootstrap = queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap);
  const spaceCounts: WorkspaceSpaceCounts | undefined =
    (p.space as SpaceItem & { counts?: WorkspaceSpaceCounts }).counts ??
    bootstrap?.spaces.find((s) => s.id === p.space.id)?.counts;

  const loadedOpenCommits = p.commitments.filter((c) => !c.done).length;
  const noteCount = Math.max(p.notes.length, spaceCounts?.notes ?? 0);
  const threadCount = Math.max(p.threads.length, spaceCounts?.conversations ?? 0);
  const botCount = Math.max(p.spaceBots.length, spaceCounts?.bots ?? 0);
  const openCommitCount = Math.max(loadedOpenCommits, spaceCounts?.openCommitments ?? 0);
  const hasFolder = p.space.mountedFolders.length > 0;
  const isMinimal =
    threadCount === 0 && noteCount === 0 && !hasFolder && botCount === 0 && openCommitCount === 0;

  const noteLeadsByDefault = p.notes.length > 0 && (!hasFolder || p.threads.length === 0) && !isMinimal;
  const showNotesHero = noteLeadsByDefault && !(preferThreadsHero && p.threads.length > 0);
  const showThreadsHero = !showNotesHero && p.threads.length > 0;

  const whisperItems = useMemo(() => {
    const out: { id: string; label: string; mono?: boolean; onClick: () => void }[] = [];
    if (hasFolder) out.push({ id: "folder", label: shortFolderPath(p.space.mountedFolders[0]), mono: true, onClick: () => p.onOpenWorkbenchTab("files") });
    if (noteCount > 0) {
      out.push({
        id: "notes",
        label: `${noteCount} 篇动态笔记`,
        onClick: () => (preferThreadsHero ? setPreferThreadsHero(false) : p.onOpenWorkbenchTab("notes")),
      });
    }
    if (showNotesHero && threadCount > 0) {
      out.push({ id: "threads", label: `${threadCount} 条对话`, onClick: () => setPreferThreadsHero(true) });
    }
    if (botCount > 0) out.push({ id: "agents", label: `${botCount} 位协作者`, onClick: () => p.onOpenWorkbenchTab("agents") });
    if (openCommitCount > 0) out.push({ id: "commitments", label: `${openCommitCount} 项承诺`, onClick: () => p.onOpenWorkbenchTab("commitments") });
    return out;
  }, [hasFolder, p.space.mountedFolders, noteCount, showNotesHero, threadCount, botCount, openCommitCount, preferThreadsHero, p.onOpenWorkbenchTab]);

  const leadNote = p.notes[0] ?? null;
  const restNotes = p.notes.slice(1);
  const trayResumeThread = showNotesHero && p.threads.length > 0 ? p.threads[0] : null;

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto bg-page">
      <div
        key={p.space.id}
        className={cn(
          "anim-fade-up relative z-10 mx-auto w-full max-w-[680px] px-5 pb-20 md:px-7",
          isMinimal ? "pt-24 md:pt-28" : "pt-9 md:pt-12",
        )}
      >
        <header className="mb-7">
          <h1 className="truncate font-display text-display font-title tracking-display leading-display text-ink">
            {p.space.name}
          </h1>
          {whisperItems.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center text-ui text-ink-3">
              {whisperItems.map((item, idx) => (
                <span key={item.id} className="inline-flex items-center">
                  {idx > 0 && <span aria-hidden className="mx-1.5 select-none text-ink-4">·</span>}
                  <button
                    type="button"
                    onClick={item.onClick}
                    className={cn(
                      "rounded-badge py-0.5 text-ink-3 transition-colors hover:text-ink hover:underline underline-offset-4",
                      item.mono && "font-mono text-meta",
                    )}
                  >
                    {item.label}
                  </button>
                </span>
              ))}
            </div>
          ) : (
            p.space.description && <p className="mt-2 text-ui text-ink-3">{p.space.description}</p>
          )}
        </header>

        <div className="mb-10" style={{ viewTransitionName: "composer" }}>
          <TuckedTray
            pendingEffect={p.pendingEffect}
            persona={p.persona}
            resumeThread={trayResumeThread}
            onDecideEffect={p.onDecideEffect}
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
            onSelectPersona={p.onSelectPersona}
            onSelectSpace={p.onSelectSpace}
            onOpenDocuments={() => p.onOpenWorkbenchTab("notes")}
            onNotify={p.onNotify}
            onSubmit={p.onSubmitPrompt}
          />
        </div>

        {showThreadsHero && (
          <section aria-label="近期对话">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-meta font-medium text-ink-4">近期对话</h2>
              {p.notes.length > 0 && (
                <button type="button" onClick={() => p.onOpenWorkbenchTab("notes")} className="text-meta text-ink-3 transition-colors hover:text-ink">
                  查看 {p.notes.length} 篇动态笔记
                </button>
              )}
            </div>
            <div className="border-t border-line-soft">
              {p.threads.slice(0, 8).map((th) => (
                <button
                  key={th.id}
                  type="button"
                  onClick={() => p.onSelectThread(th)}
                  className="flex w-full items-center justify-between gap-4 border-b border-line-soft px-1 py-3 text-left transition-colors hover:bg-hover"
                >
                  <span className="min-w-0 flex-1 truncate text-base text-ink">{th.title}</span>
                  <span className="flex shrink-0 items-center gap-2 text-meta text-ink-4 tabular-nums">
                    <span aria-hidden className="size-1.5 rounded-full bg-line-strong" />
                    <span>{formatRelativeTime(th.updatedAtMs)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {showNotesHero && leadNote && (
          <section aria-label="动态笔记">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-meta font-medium text-ink-4">正在生长的动态笔记</h2>
              <button type="button" onClick={p.onCreateNote} className="inline-flex items-center gap-1 text-meta text-ink-3 transition-colors hover:text-ink">
                <Plus size={12.5} />
                <span>新建</span>
              </button>
            </div>
            <div className="border-y border-line-soft px-1 py-4">
              <button
                type="button"
                onClick={() => p.onOpenNoteFullWidth(leadNote.id)}
                className="text-left font-display text-subhead font-heading text-ink transition-colors hover:text-accent-ink"
              >
                {leadNote.title}
              </button>
              <p className="mt-2 line-clamp-3 text-ui leading-prose text-ink-2">
                {leadNote.blocks[0]?.body || leadNote.summary || "点击展开全屏编辑此篇动态笔记。"}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-meta text-ink-4 tabular-nums">
                <span className="font-mono">v{leadNote.revision} · {leadNote.updatedAt}</span>
                <div className="flex items-center gap-3.5">
                  <button type="button" onClick={() => p.onOpenNoteInWorkbench(leadNote.id)} className="text-meta text-ink-3 transition-colors hover:text-ink">
                    右侧对照
                  </button>
                  <button type="button" onClick={() => p.onOpenNoteFullWidth(leadNote.id)} className="text-meta font-medium text-ink transition-colors hover:text-accent-ink">
                    全屏编辑
                  </button>
                </div>
              </div>
            </div>
            {restNotes.length > 0 && (
              <div>
                {restNotes.slice(0, 6).map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => p.onOpenNoteFullWidth(note.id)}
                    className="flex w-full items-center justify-between gap-4 border-b border-line-soft px-1 py-3 text-left transition-colors hover:bg-hover"
                  >
                    <span className="min-w-0 flex-1 truncate text-base text-ink">{note.title}</span>
                    <span className="shrink-0 font-mono text-meta text-ink-4 tabular-nums">
                      v{note.revision} · {note.updatedAt}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute right-5 bottom-4 z-0 transition-opacity duration-base",
          isMinimal ? "opacity-35" : "opacity-10",
        )}
      >
        <SilanLogo size={84} variant="quarter-glass" />
      </div>
    </div>
  );
}
