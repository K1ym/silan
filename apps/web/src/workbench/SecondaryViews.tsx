import { Suspense, lazy, useMemo, useRef } from "react";
import type { CompartmentShreddedError } from "@silan/contracts";
import type { ApprovalDecisionState, ApprovalTermOverridePreset } from "@silan/ui";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";
import { GovernanceView } from "../features/governance/GovernanceView.tsx";
import { SpacesView } from "../features/spaces/SpacesView.tsx";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { NoteEditOperationInput } from "../transport/types.ts";
import { createW3aClient } from "../transport/w3a-client.ts";
import { createW5W6Client } from "../transport/w5w6-client.ts";
import type {
  ConnectionMode,
  ContextGrantItem,
  FeedReceiptItem,
  MemoryInsightItem,
  PrimaryNavTabId,
  TaskCommitmentItem,
  WorkbenchFileItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
  WorkbenchThreadItem,
} from "./types.ts";

const TodayView = lazy(() =>
  import("../features/today/TodayView.tsx").then((m) => ({ default: m.TodayView })),
);

const WikiMemoryView = lazy(() =>
  import("../features/wiki-memory/WikiMemoryView.tsx").then((m) => ({ default: m.WikiMemoryView })),
);

export interface SecondaryViewsProps {
  tab: Exclude<PrimaryNavTabId, "chat">;
  connectionMode: ConnectionMode;
  daemonClient: SilanDaemonClient;
  activeSpace: WorkbenchSpaceItem | null;
  spaces: readonly WorkbenchSpaceItem[];
  threads?: readonly WorkbenchThreadItem[];
  fiberDecisions?: Readonly<Record<string, ApprovalDecisionState>>;
  feedReceipts: readonly FeedReceiptItem[];
  memories: readonly MemoryInsightItem[];
  commitments: readonly TaskCommitmentItem[];
  grants: readonly ContextGrantItem[];
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  files?: readonly WorkbenchFileItem[];
  theme?: ThemeMode;
  accent?: AccentPresetId;
  motion?: MotionMode;
  sessionPrincipal?: string | null;
  liveRunning: boolean;
  onOpenReceipt: (threadId: string, tabId?: string) => void;
  onOpenRightTab: (tabId: string) => void;
  onOpenNoteById?: (noteId: string) => void;
  onSaveNoteOperations?: (
    noteId: string,
    ops: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onCreateQuickNote?: (title: string, spaceId?: string) => Promise<string | null>;
  onToggleCommitment: (id: string) => void;
  onSelectSpace: (spaceId: string) => void;
  onSelectSpaceKeepTab?: (spaceId: string) => void;
  onCreatePersonalSpace: (input: { name: string; description?: string }) => Promise<boolean>;
  onRefreshSpaces: () => Promise<void>;
  onRevokeGrant: (grantId: string) => void;
  onStopActiveRun: () => void;
  onRequestUndoDemo: () => void;
  onOpenForgetSpace: (spaceId: string) => void;
  onThemeChange?: (theme: ThemeMode) => void;
  onAccentChange?: (accent: AccentPresetId) => void;
  onMotionChange?: (motion: MotionMode) => void;
  onUpdateApprovalPreset?: (
    fiberId: string,
    preset: ApprovalTermOverridePreset,
    customExpiresAtMs?: number,
  ) => void;
  onDecideApproval?: (
    fiberId: string,
    approved: boolean,
    opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
  ) => void;
  onLogoutSession?: () => void;
  onShredded410: (
    shredded: CompartmentShreddedError,
    hint?: { readonly spaceId?: string; readonly compartmentId?: string },
  ) => void;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

function SecondaryLoadingShell({ tab, title }: { tab: string; title: string }) {
  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray p-6"
      data-secondary-view={tab}
    >
      <div className="mx-auto w-full max-w-5xl rounded-2xl border border-border-hairline bg-card p-6 shadow-xs">
        <p className="text-sm text-muted-foreground">正在加载{title}工作面…</p>
      </div>
    </div>
  );
}

/**
 * Primary navigation secondary views (100% isomorphic across desktop sidebar & mobile pill bar):
 * - feed: 今日计划 (Demo 03: Craft Today paper + Calendar + pinned widgets + BE-W6 review/icebreaker + CollectionView)
 * - memory: 文档与知识 (Demo 05: All Docs 3-col gallery + FloatingDock + Tiptap paper editor + Wiki/Analogies + Memory 2.0/Calibration)
 * - spaces: 空间与画布 (Craft space gallery + SharedSpacePanel + BE-W5 Space Recipes + Voice/Attachments + 100% Fullscreen Canvas)
 * - tasks: 设置与安全 (Demo 06: 2-Pane Settings & Security Center + Demo 04 Approval/Receipt + Budgets + Stepper Snapshots + BE-W6 Federation)
 */
export function SecondaryViews({
  tab,
  connectionMode,
  daemonClient,
  activeSpace,
  spaces,
  threads = [],
  fiberDecisions = {},
  feedReceipts,
  memories,
  commitments,
  grants,
  notes,
  files = [],
  theme = "light",
  accent = "obsidian-ink",
  motion = "full",
  sessionPrincipal = null,
  liveRunning,
  onOpenReceipt,
  onOpenRightTab,
  onOpenNoteById,
  onSaveNoteOperations,
  onCreateQuickNote,
  onToggleCommitment,
  onSelectSpace,
  onSelectSpaceKeepTab,
  onCreatePersonalSpace,
  onRefreshSpaces,
  onRevokeGrant,
  onStopActiveRun,
  onRequestUndoDemo,
  onOpenForgetSpace,
  onThemeChange,
  onAccentChange,
  onMotionChange,
  onUpdateApprovalPreset,
  onDecideApproval,
  onLogoutSession,
  onShredded410,
  onNotify,
  onReturnToChat,
}: SecondaryViewsProps) {
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w3aClient = useMemo(
    () =>
      createW3aClient(daemonClient, {
        onShredded410: (shredded, hint) => onShredded410Ref.current(shredded, hint),
      }),
    [daemonClient],
  );

  const w5w6Client = useMemo(
    () =>
      createW5W6Client(daemonClient, {
        onShredded410: (shredded, hint) => onShredded410Ref.current(shredded, hint),
      }),
    [daemonClient],
  );

  if (tab === "feed") {
    return (
      <Suspense fallback={<SecondaryLoadingShell tab="feed" title="今日计划" />}>
        <TodayView
          connectionMode={connectionMode}
          daemonClient={daemonClient}
          w3aClient={w3aClient}
          w5w6Client={w5w6Client}
          onShredded410={onShredded410}
          activeSpace={activeSpace}
          spaces={spaces}
          feedReceipts={feedReceipts}
          commitments={commitments}
          notes={notes}
          onOpenReceipt={onOpenReceipt}
          onToggleDemoCommitment={onToggleCommitment}
          onOpenRightTab={onOpenRightTab}
          onOpenNoteById={onOpenNoteById}
          onNotify={onNotify}
          onReturnToChat={onReturnToChat}
        />
      </Suspense>
    );
  }

  if (tab === "memory") {
    return (
      <Suspense fallback={<SecondaryLoadingShell tab="memory" title="文档与知识" />}>
        <WikiMemoryView
          connectionMode={connectionMode}
          daemonClient={daemonClient}
          w3aClient={w3aClient}
          w5w6Client={w5w6Client}
          activeSpace={activeSpace}
          spaces={spaces}
          notes={notes}
          memories={memories}
          onOpenNoteById={onOpenNoteById}
          onSaveNoteOperations={onSaveNoteOperations}
          onCreateQuickNote={onCreateQuickNote}
          onNotify={onNotify}
          onReturnToChat={onReturnToChat}
        />
      </Suspense>
    );
  }

  if (tab === "tasks") {
    return (
      <GovernanceView
        connectionMode={connectionMode}
        client={w3aClient}
        w5w6Client={w5w6Client}
        daemonClient={daemonClient}
        onShredded410={onShredded410}
        activeSpace={activeSpace}
        spaces={spaces}
        threads={threads}
        fiberDecisions={fiberDecisions}
        commitments={commitments}
        grants={grants}
        theme={theme}
        accent={accent}
        motion={motion}
        sessionPrincipal={sessionPrincipal}
        liveRunning={liveRunning}
        onToggleCommitment={onToggleCommitment}
        onRevokeGrant={onRevokeGrant}
        onStopActiveRun={onStopActiveRun}
        onRequestUndoDemo={onRequestUndoDemo}
        onOpenForgetSpace={onOpenForgetSpace}
        onThemeChange={onThemeChange}
        onAccentChange={onAccentChange}
        onMotionChange={onMotionChange}
        onUpdateApprovalPreset={onUpdateApprovalPreset}
        onDecideApproval={onDecideApproval}
        onLogoutSession={onLogoutSession}
        onReturnToChat={onReturnToChat}
        onNotify={onNotify}
      />
    );
  }

  return (
    <SpacesView
      connectionMode={connectionMode}
      client={w3aClient}
      w5w6Client={w5w6Client}
      daemonClient={daemonClient}
      onShredded410={onShredded410}
      activeSpace={activeSpace}
      spaces={spaces}
      notes={notes}
      files={files}
      onSelectSpace={onSelectSpace}
      onSelectSpaceKeepTab={onSelectSpaceKeepTab}
      onOpenRightTab={onOpenRightTab}
      onOpenForgetSpace={onOpenForgetSpace}
      onCreatePersonalSpace={onCreatePersonalSpace}
      onRefreshSpaces={onRefreshSpaces}
      onReturnToChat={onReturnToChat}
      onNotify={onNotify}
    />
  );
}
