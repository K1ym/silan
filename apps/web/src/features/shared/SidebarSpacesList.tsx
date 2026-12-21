import type { ReactNode } from "react";
import { hasSharedSpaces, SidebarSpacesListView } from "@silan/ui/workspace";
import type { SessionThreadSummary, SpaceItem } from "@/types/domain";

export { hasSharedSpaces };

export type SidebarSpacesListProps = {
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  isSpaceView: boolean;
  threadsBySpace: Map<string, SessionThreadSummary[]>;
  onSelectSpace: (spaceId: string) => void;
  onPrefetchSpace?: (spaceId: string) => void;
  onOpenAllSpaces: () => void;
  renderThreadRow: (th: SessionThreadSummary, variant: "nested" | "standalone") => ReactNode;
};

/**
 * Thin domain wrapper over `@silan/ui/workspace` `SidebarSpacesListView`,
 * preserving the Solo Zero-Noise Invariant and `SessionThreadSummary` typing.
 */
export function SidebarSpacesList(p: SidebarSpacesListProps) {
  return (
    <SidebarSpacesListView<SessionThreadSummary>
      spaces={p.spaces}
      activeSpaceId={p.activeSpaceId}
      isSpaceView={p.isSpaceView}
      threadsBySpace={p.threadsBySpace}
      onSelectSpace={p.onSelectSpace}
      onPrefetchSpace={p.onPrefetchSpace}
      onOpenAllSpaces={p.onOpenAllSpaces}
      renderThreadRow={p.renderThreadRow}
    />
  );
}
