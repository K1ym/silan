import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { pullSharedSpaceSync } from "@/api/sharedSpacesApi";
import { useSharedSpaceDetailQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import { SharedSpaceCreateJoinModal, type SharedSpaceModalTab } from "@/features/shared/SharedSpaceCreateJoinModal";
import { SharedSpaceForgetModal, type SharedSpaceForgetReceiptPayload } from "@/features/shared/SharedSpaceForgetModal";
import { SharedSpaceHeaderChrome } from "@/features/shared/SharedSpaceHeaderChrome";
import { SharedSpaceMembersDrawer } from "@/features/shared/SharedSpaceMembersDrawer";
import { SharedSpaceModeBModal } from "@/features/shared/SharedSpaceModeBModal";
import type { SharedSpacePrivateDraft } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";

export type SharedSpaceWorkspaceChromeProps = {
  space: SpaceItem;
  spaces: SpaceItem[];
  onSelectSpace: (spaceId: string | null) => void;
  onForgetReceipt?: (payload: SharedSpaceForgetReceiptPayload) => void;
  onNotify: (msg: string) => void;
};

/** Byte-based Mode B disclosure quota matching `apps/daemon/src/shared-space-mode-b.ts:321`. */
export function computeUsedDisclosureUnits(
  drafts: readonly Pick<SharedSpacePrivateDraft, "status" | "excerptText">[],
): number {
  const enc = new TextEncoder();
  return drafts
    .filter((d) => d.status === "published" || d.status === "staged")
    .reduce((sum, d) => sum + Math.max(1, Math.ceil(enc.encode(d.excerptText ?? "").length / 1024)), 0);
}

/**
 * Solo Zero-Noise Guard:
 * Returns `null` immediately for personal spaces so ZERO shared UI mounts and
 * ZERO `/api/shared-spaces` network requests ever fire on cold boot or personal spaces.
 */
export function SharedSpaceWorkspaceChrome(props: SharedSpaceWorkspaceChromeProps) {
  if (props.space.spaceKind !== "shared") return null;
  return <SharedSpaceWorkspaceChromeActive {...props} />;
}

function SharedSpaceWorkspaceChromeActive({
  space,
  spaces,
  onSelectSpace,
  onForgetReceipt,
  onNotify,
}: SharedSpaceWorkspaceChromeProps) {
  const queryClient = useQueryClient();
  const detailQuery = useSharedSpaceDetailQuery(space.id, { enabled: true });
  const [membersOpen, setMembersOpen] = useState(false);
  const [spaceModalTab, setSpaceModalTab] = useState<SharedSpaceModalTab | null>(null);
  const [modeBOpen, setModeBOpen] = useState(false);
  const [forgetOpen, setForgetOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const personalSpaces = useMemo(
    () => spaces.filter((s) => s.spaceKind !== "shared" && s.lifecycleState !== "archived"),
    [spaces],
  );
  const sharedSpace = detailQuery.data?.sharedSpace ?? null;
  const selfPubId = detailQuery.data?.selfIdentity.pubId ?? null;
  const usedDisclosureUnits = useMemo(
    () => computeUsedDisclosureUnits(detailQuery.data?.drafts ?? []),
    [detailQuery.data?.drafts],
  );

  const handleSyncPull = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await pullSharedSpaceSync(space.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sharedSpaceDetail(space.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(space.id) }),
      ]);
      onNotify(`已完成同步拉取：新增 ${res.ingested} 条增量（本地共 ${res.localRecordCount} 条）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "同步共享空间增量失败");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      <SharedSpaceHeaderChrome
        space={space}
        sharedSpace={sharedSpace}
        membersOpen={membersOpen}
        syncing={syncing}
        onToggleMembers={() => setMembersOpen((v) => !v)}
        onOpenModeB={() => setModeBOpen(true)}
        onOpenInvite={() => setSpaceModalTab("invite")}
        onSyncPull={() => void handleSyncPull()}
      />

      <SharedSpaceMembersDrawer
        open={membersOpen}
        spaceId={space.id}
        spaceName={space.name}
        onOpenInvite={() => setSpaceModalTab("invite")}
        onOpenForget={() => setForgetOpen(true)}
        onNotify={onNotify}
        onClose={() => setMembersOpen(false)}
      />

      <SharedSpaceCreateJoinModal
        open={spaceModalTab !== null}
        initialTab={spaceModalTab ?? "invite"}
        initialSpaceId={space.id}
        spaces={spaces}
        onSelectSpace={(id) => onSelectSpace(id)}
        onNotify={onNotify}
        onClose={() => setSpaceModalTab(null)}
      />

      <SharedSpaceModeBModal
        open={modeBOpen}
        sharedSpaceId={space.id}
        sharedSpaceName={space.name}
        sharedSpace={sharedSpace}
        usedDisclosureUnits={usedDisclosureUnits}
        personalSpaces={personalSpaces}
        onNotify={onNotify}
        onClose={() => setModeBOpen(false)}
      />

      <SharedSpaceForgetModal
        open={forgetOpen}
        spaceId={space.id}
        spaceName={space.name}
        sharedSpace={sharedSpace}
        selfPubId={selfPubId}
        onReceiptReady={onForgetReceipt}
        onForgotten={() => onSelectSpace(personalSpaces[0]?.id ?? null)}
        onNotify={onNotify}
        onClose={() => setForgetOpen(false)}
      />
    </>
  );
}
