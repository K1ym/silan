import { lazy, memo, Suspense, useCallback, useMemo } from "react";
import { ArrowLeft, ArrowsInSimple, ArrowsOutSimple, Check, Compass, GitBranch, Plus, X } from "@/ui/icons";

const LazyCodeDiffSurface = lazy(() => import("./LazyCodeDiffSurface"));
import type {
  DaemonEffectSummary, DaemonSpaceBot, DaemonWorkstream, ProviderProbeOverview, SpendSummaryResponse,
} from "@/api/silanTypes";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import { ContextSurface } from "@/components/workbench/ContextSurface";
import { DocumentSurface } from "@/components/workbench/DocumentSurface";
import { ExecutionSurface, type ExecutionSubTab } from "@/components/workbench/ExecutionSurface";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { EmptyStateIllustration } from "@/ui/EmptyStateIllustration";
import { IconButton } from "@/ui/IconButton";
import { Tooltip } from "@/ui/Tooltip";
import type {
  ActionOutcome, BotRecord, ConversationTurn, NoteBlock, Persona,
  SpaceCommitment, SpaceDeliberation, SpaceItem, SpaceNote, WhiteBoxMemory, WorkbenchTarget,
} from "@/types/domain";
import { cn } from "@/lib/cn";

export type FolderWorkbenchProps = {
  open: boolean;
  activeTab: FolderWorkbenchTab;
  target: WorkbenchTarget;
  documentSpace: SpaceItem | null;
  contextSpace: SpaceItem | null;
  notes: SpaceNote[];
  commitments: SpaceCommitment[];
  deliberations: SpaceDeliberation[];
  spaceBots: DaemonSpaceBot[];
  workstreams: DaemonWorkstream[];
  persona: Persona;
  bots: BotRecord[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  turns: ConversationTurn[];
  memories: WhiteBoxMemory[];
  effects?: DaemonEffectSummary[];
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  sectionErrors: DaemonSectionErrors;
  highlightedRulingId?: string | null;
  initialExecutionSubTab?: ExecutionSubTab;
  onSelectTab: (tab: FolderWorkbenchTab) => void;
  onSelectTarget: (target: WorkbenchTarget) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (spaceId: string, noteId: string, blocks: NoteBlock[], expectedBaseRevision?: number) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onUpdateMountedFolders: (spaceId: string, folders: string[]) => Promise<ActionOutcome>;
  onToggleCommitment?: (id: string) => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSettings: () => void;
  isWide?: boolean;
  onToggleWide?: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
};

/** Early-return wrapper: zero panel/JSX allocation while closed (NB-1). */
export const FolderWorkbench = memo(function FolderWorkbench(props: FolderWorkbenchProps) {
  if (!props.open) return null;
  return <FolderWorkbenchInner {...props} />;
});

function FolderWorkbenchInner(p: FolderWorkbenchProps) {
  const effects = p.effects ?? [];
  const target = p.target;
  const isNoteStage = target.kind === "note";
  const isFileStage = target.kind === "file" && Boolean(target.path);
  const isArtifactStage = (p.activeTab === "notes" && isNoteStage) || (p.activeTab === "files" && isFileStage);
  const activeNote = target.kind === "note" ? p.notes.find((n) => n.id === target.noteId) ?? null : null;
  const stageTitle = target.kind === "note"
    ? (activeNote?.title ?? "动态笔记")
    : (target.kind === "file" && target.path ? (target.path.split("/").pop() ?? target.path) : "");

  const activeAgentTurn = useMemo(() => {
    const reqId = target.kind === "context" || target.kind === "execution" ? target.turnId : undefined;
    if (reqId) {
      const exact = p.turns.find((t): t is Extract<ConversationTurn, { role: "agent" }> => t.role === "agent" && t.id === reqId);
      if (exact) return exact;
    }
    for (let i = p.turns.length - 1; i >= 0; i -= 1) if (p.turns[i].role === "agent") return p.turns[i] as Extract<ConversationTurn, { role: "agent" }>;
    return null;
  }, [target, p.turns]);

  const pendingEffectsCount = effects.filter((e) => e.state === "Proposed" || e.state === "Prepared").length;
  const visibleTabs = useMemo<{ id: FolderWorkbenchTab; label: string }[]>(() => {
    const all: { id: FolderWorkbenchTab; label: string; show: boolean }[] = [
      { id: "notes", label: p.notes.length > 0 ? `动态笔记 ${p.notes.length}` : "动态笔记", show: p.notes.length > 0 || p.activeTab === "notes" },
      { id: "files", label: "目录文件", show: (p.documentSpace?.mountedFolders.length ?? 0) > 0 || p.activeTab === "files" },
      { id: "commitments", label: "承诺", show: p.commitments.length > 0 || p.deliberations.length > 0 || p.activeTab === "commitments" },
      { id: "agents", label: "协作者", show: p.spaceBots.length > 0 || p.workstreams.length > 0 || p.activeTab === "agents" },
      { id: "context", label: "记忆引用", show: (activeAgentTurn?.citations.length ?? 0) > 0 || p.memories.length > 0 || p.activeTab === "context" },
      { id: "execution", label: pendingEffectsCount > 0 ? `执行 ${pendingEffectsCount}` : "执行", show: true },
    ];
    const filtered = all.filter((t) => t.show);
    return filtered.length > 0 ? filtered : [{ id: "notes", label: "动态笔记" }, { id: "files", label: "目录文件" }];
  }, [p.notes.length, p.documentSpace?.mountedFolders.length, p.commitments.length, p.deliberations.length, p.spaceBots.length, p.workstreams.length, activeAgentTurn?.citations.length, p.memories.length, pendingEffectsCount, p.inFlight, p.activeTab]);

  const exitArtifactStage = () => {
    const spId = p.target.kind === "note" || p.target.kind === "file" ? p.target.spaceId : p.documentSpace?.id;
    p.onSelectTarget({ kind: "document-index", spaceId: spId, subMode: isFileStage ? "files" : "notes" });
  };

  const docTarget: WorkbenchTarget =
    p.activeTab === "files" && p.target.kind !== "file"
      ? { kind: "document-index", spaceId: p.documentSpace?.id, subMode: "files" }
      : p.activeTab === "notes" && p.target.kind !== "note"
        ? { kind: "document-index", spaceId: p.documentSpace?.id, subMode: "notes" }
        : p.target;

  const activeWorkstreams = p.workstreams.filter((w) => w.lifecycleState !== "archived");
  const workbenchSpaceId = p.documentSpace?.id ?? p.contextSpace?.id ?? null;

  const renderLazyCodeFile = useCallback(
    (file: { content: string; fileName: string }) => (
      <Suspense fallback={<div className="px-6 py-12 text-center text-ui text-ink-3">正在按需加载文件视图…</div>}>
        <LazyCodeDiffSurface content={file.content} fileName={file.fileName} onNotify={p.onNotify} />
      </Suspense>
    ),
    [p.onNotify],
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Unified Single-Tier Workbench Header (h-[52px]): Breadcrumb on artifact stage, compact scrollable tablist otherwise */}
      <div className="mat-sheet-header flex h-[52px] shrink-0 items-center justify-between gap-2 px-3">
        {isArtifactStage ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button type="button" onClick={exitArtifactStage} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-1.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink">
              <ArrowLeft size={13} />
              <span>{isFileStage ? "目录" : "笔记"}</span>
            </button>
            <span className="text-line-strong">/</span>
            <span className={cn("min-w-0 truncate text-ui font-medium text-ink", isFileStage && "font-mono text-meta")}>{stageTitle}</span>
          </div>
        ) : (
          <div
            role="tablist"
            aria-label="右侧工作面视图"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
          >
            {visibleTabs.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={p.activeTab === tab.id}
                onClick={() => p.onSelectTab(tab.id)}
                className={cn(
                  "h-7 shrink-0 rounded-control px-2 text-meta transition-colors",
                  p.activeTab === tab.id ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          {p.onToggleWide && (
            <Tooltip content={p.isWide ? "恢复标准宽度" : "加宽工作面"}>
              <IconButton size="xs" aria-label={p.isWide ? "恢复标准工作面宽度" : "加宽右侧工作面"} onClick={p.onToggleWide}>
                {p.isWide ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
              </IconButton>
            </Tooltip>
          )}
          <Tooltip content="关闭 (Esc)">
            <IconButton size="xs" aria-label="关闭右侧工作面" onClick={p.onClose}><X size={14.5} /></IconButton>
          </Tooltip>
        </div>
      </div>

      {(p.activeTab === "notes" || p.activeTab === "files") && (
        <DocumentSurface
          space={p.documentSpace}
          notes={p.notes}
          target={docTarget}
          onSelectTarget={p.onSelectTarget}
          onCreateNote={p.onCreateNote}
          onUpdateNoteBlocks={p.onUpdateNoteBlocks}
          onDeleteNote={p.onDeleteNote}
          onUpdateMountedFolders={p.onUpdateMountedFolders}
          renderCodeFile={renderLazyCodeFile}
          onNotify={p.onNotify}
        />
      )}

      {p.activeTab === "commitments" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
          {p.commitments.length === 0 && p.deliberations.length === 0 ? (
            <div className="flex flex-col items-center py-8 text-center text-meta text-ink-3">
              <EmptyStateIllustration kind="no-results" compact label="当前空间暂无跟进事项或裁决记录" />
              <span className="mt-1">当前空间暂无跟进事项或裁决记录</span>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {p.commitments.length > 0 && (
                <div>
                  <div className="mb-1.5 text-micro font-medium tracking-caps text-ink-4">空间承诺</div>
                  <div className="divide-y divide-line-soft border-t border-line-soft">
                    {p.commitments.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => p.onToggleCommitment && void p.onToggleCommitment(c.id).then((r) => { if (!r.ok) p.onNotify(r.message); })}
                        className="flex w-full items-start gap-2.5 py-2.5 text-left transition-colors hover:bg-hover"
                      >
                        <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-badge", c.done ? "bg-green text-on-danger" : "border border-line-strong")}>
                          {c.done && <Check size={10.5} weight="bold" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className={cn("text-ui", c.done ? "text-ink-4 line-through" : "text-ink")}>{c.title}</div>
                          <div className="text-micro text-ink-3">
                            {c.direction === "owed_by_me" ? "我来跟进" : "对方跟进"}{c.counterparty ? ` · ${c.counterparty}` : ""}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {p.deliberations.length > 0 && (
                <div>
                  <div className="mb-1.5 text-micro font-medium tracking-caps text-ink-4">生效裁决</div>
                  <div className="divide-y divide-line-soft border-t border-line-soft">
                    {p.deliberations.map((d) => {
                      const highlighted = Boolean(p.highlightedRulingId && d.id === p.highlightedRulingId);
                      return (
                        <div
                          key={d.id}
                          data-highlighted={highlighted || undefined}
                          className={cn("py-2.5 transition-colors", highlighted && "-mx-2 rounded-row bg-accent-tint px-2")}
                        >
                          <div className="text-ui font-medium text-ink">{d.chosen}</div>
                          <div className="mt-1 border-l-2 border-line-strong pl-2 text-meta text-ink-3">翻案前提：{d.flipCondition}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {p.activeTab === "agents" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-micro font-medium tracking-caps text-ink-4">
            <Compass size={12.5} />
            <span>已挂载协作者 ({p.spaceBots.length})</span>
          </div>
          {p.spaceBots.length === 0 ? (
            <div className="py-4 text-meta text-ink-3">在对话中输入 @ 即可将协作者挂载到当前空间。</div>
          ) : (
            <div className="divide-y divide-line-soft border-t border-line-soft">
              {p.spaceBots.map((sb) => (
                <div key={sb.botId} className="flex items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-ui font-medium text-ink">{sb.bot?.name ?? sb.botId}</div>
                    {sb.bot?.handle && (
                      <div className="font-mono text-micro text-ink-3">
                        {sb.bot.handle.startsWith("@") ? sb.bot.handle : `@${sb.bot.handle}`}
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 text-micro text-ink-4">{sb.autoAttached ? "自动挂载" : "已挂载"}</span>
                </div>
              ))}
            </div>
          )}
          {activeWorkstreams.length > 0 && (
            <div className="mt-5">
              <div className="mb-1.5 flex items-center gap-1.5 text-micro font-medium tracking-caps text-ink-4">
                <GitBranch size={12.5} />
                <span>关联目录</span>
              </div>
              <div className="divide-y divide-line-soft border-t border-line-soft">
                {activeWorkstreams.map((ws) => (
                  <div key={ws.id} className="flex items-center justify-between py-2 text-meta">
                    <span className="truncate text-ink">{ws.label}</span>
                    <span className="font-mono text-micro text-ink-4">gen {ws.generation}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {p.documentSpace && (
            <button type="button" onClick={() => p.onSelectTab("files")} className="mt-4 inline-flex items-center gap-1 text-meta text-ink-3 transition-colors hover:text-ink">
              <Plus size={12} />
              <span>管理本地挂载目录</span>
            </button>
          )}
        </div>
      )}

      {p.activeTab === "context" && (
        <ContextSurface
          space={p.contextSpace}
          persona={p.persona}
          bots={p.bots}
          activeTurn={activeAgentTurn}
          memories={p.memories}
          workstreams={p.workstreams}
          spendSummary={p.spendSummary}
          providerOverview={p.providerOverview}
          sectionErrors={p.sectionErrors}
          onOpenSettings={p.onOpenSettings}
        />
      )}

      {p.activeTab === "execution" && (
        <ExecutionSurface
          inFlight={p.inFlight}
          activeTurn={activeAgentTurn}
          effects={effects}
          effectsError={p.sectionErrors.effects}
          spaceId={workbenchSpaceId}
          space={p.documentSpace ?? p.contextSpace ?? null}
          bots={p.bots}
          initialSubTab={p.initialExecutionSubTab}
          onDecideEffect={p.onDecideEffect}
          onOpenSettings={p.onOpenSettings}
          onNotify={p.onNotify}
        />
      )}
    </div>
  );
}
