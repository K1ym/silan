import { Suspense, lazy, useMemo, useRef } from "react";
import type { CompartmentShreddedError } from "@silan/contracts";
import { GovernanceView } from "../features/governance/GovernanceView.tsx";
import { SpacesView } from "../features/spaces/SpacesView.tsx";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import { createW3aClient } from "../transport/w3a-client.ts";
import type {
  ConnectionMode,
  ContextGrantItem,
  FeedReceiptItem,
  MemoryInsightItem,
  PrimaryNavTabId,
  TaskCommitmentItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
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
  feedReceipts: readonly FeedReceiptItem[];
  memories: readonly MemoryInsightItem[];
  commitments: readonly TaskCommitmentItem[];
  grants: readonly ContextGrantItem[];
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  liveRunning: boolean;
  onOpenReceipt: (threadId: string, tabId?: string) => void;
  onOpenRightTab: (tabId: string) => void;
  onToggleCommitment: (id: string) => void;
  onSelectSpace: (spaceId: string) => void;
  onSelectSpaceKeepTab?: (spaceId: string) => void;
  onCreatePersonalSpace: (input: { name: string; description?: string }) => Promise<boolean>;
  onRefreshSpaces: () => Promise<void>;
  onRevokeGrant: (grantId: string) => void;
  onStopActiveRun: () => void;
  onRequestUndoDemo: () => void;
  onOpenForgetSpace: (spaceId: string) => void;
  onShredded410: (
    shredded: CompartmentShreddedError,
    hint?: { readonly spaceId?: string; readonly compartmentId?: string },
  ) => void;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

function SecondaryLoadingShell({ tab, title }: { tab: string; title: string }) {
  return (
    <div className="wb-page-scroll" data-secondary-view={tab}>
      <div className="w3a-page-wide">
        <section className="wb-section-card">
          <p className="w3a-muted">正在加载{title}工作面…</p>
        </section>
      </div>
    </div>
  );
}

/**
 * Primary navigation secondary views (100% isomorphic across desktop 48px rail & mobile 5-icon pill bar):
 * - feed: 今日与动态 (Today: calendar strip, conditional attention zone, quick capture, dual-column followups, <=4 pinned widgets)
 * - memory: 灵感与记忆 (Personal Wiki + [[wikilinks]] backlinks + quiet margin notes + Memory 2.0 + Cognitive Growth)
 * - tasks: 待办与治理 (FourControlsBoundaryBar + followups + standing grants + D3③ budget governance + Playbook/Policy rollback)
 * - spaces: 空间与协作者 (Personal private spaces + 3–5 person shared spaces & isolation governance + IrreversibleForgetDialog)
 */
export function SecondaryViews({
  tab,
  connectionMode,
  daemonClient,
  activeSpace,
  spaces,
  feedReceipts,
  commitments,
  grants,
  notes,
  liveRunning,
  onOpenReceipt,
  onOpenRightTab,
  onToggleCommitment,
  onSelectSpace,
  onSelectSpaceKeepTab,
  onCreatePersonalSpace,
  onRefreshSpaces,
  onRevokeGrant,
  onStopActiveRun,
  onRequestUndoDemo,
  onOpenForgetSpace,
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

  if (tab === "feed") {
    return (
      <Suspense fallback={<SecondaryLoadingShell tab="feed" title="今日与动态" />}>
        <TodayView
          connectionMode={connectionMode}
          daemonClient={daemonClient}
          w3aClient={w3aClient}
          onShredded410={onShredded410}
          activeSpace={activeSpace}
          spaces={spaces}
          feedReceipts={feedReceipts}
          commitments={commitments}
          notes={notes}
          onOpenReceipt={onOpenReceipt}
          onToggleDemoCommitment={onToggleCommitment}
          onOpenRightTab={onOpenRightTab}
          onNotify={onNotify}
          onReturnToChat={onReturnToChat}
        />
      </Suspense>
    );
  }

  if (tab === "memory") {
    return (
      <Suspense fallback={<SecondaryLoadingShell tab="memory" title="灵感与记忆" />}>
        <WikiMemoryView
          connectionMode={connectionMode}
          daemonClient={daemonClient}
          w3aClient={w3aClient}
          activeSpace={activeSpace}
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
        daemonClient={daemonClient}
        onShredded410={onShredded410}
        activeSpace={activeSpace}
        commitments={commitments}
        grants={grants}
        liveRunning={liveRunning}
        onToggleCommitment={onToggleCommitment}
        onRevokeGrant={onRevokeGrant}
        onStopActiveRun={onStopActiveRun}
        onRequestUndoDemo={onRequestUndoDemo}
        onOpenForgetSpace={onOpenForgetSpace}
        onReturnToChat={onReturnToChat}
        onNotify={onNotify}
      />
    );
  }

  return (
    <SpacesView
      connectionMode={connectionMode}
      client={w3aClient}
      daemonClient={daemonClient}
      onShredded410={onShredded410}
      activeSpace={activeSpace}
      spaces={spaces}
      notes={notes}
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
