import type { ReactNode } from "react";
import { Code, Plus, UsersThree } from "../icons";
import { GlideMenu } from "../primitives/GlideMenu";
import { cn } from "../lib/cn";

export type SidebarSpaceItem = {
  id: string;
  name: string;
  monogram: string;
  isCode?: boolean;
  spaceKind?: "personal" | "shared";
};

export type SidebarThreadItem = {
  id: string;
  title: string;
  spaceId?: string | null;
};

export function hasSharedSpaces(spaces: readonly Pick<SidebarSpaceItem, "spaceKind">[]): boolean {
  return spaces.some((s) => s.spaceKind === "shared");
}

export type SidebarSpacesListViewProps<TThread extends SidebarThreadItem = SidebarThreadItem> = {
  spaces: readonly SidebarSpaceItem[];
  activeSpaceId: string | null;
  isSpaceView: boolean;
  threadsBySpace: ReadonlyMap<string, readonly TThread[]>;
  isOverlaySheet?: boolean;
  onSelectSpace: (spaceId: string) => void;
  onPrefetchSpace?: (spaceId: string) => void;
  onOpenAllSpaces: () => void;
  renderThreadRow: (thread: TThread, variant: "nested" | "standalone") => ReactNode;
};

/**
 * Pure Props-only sidebar space list preserving the Solo Zero-Noise Invariant:
 * - 0 shared spaces: flat "空间" list with zero shared headers or badges.
 * - >= 1 shared spaces: clean split into "个人空间" and "共享空间".
 */
export function SidebarSpacesListView<TThread extends SidebarThreadItem = SidebarThreadItem>(
  p: SidebarSpacesListViewProps<TThread>,
) {
  const showSharedSplit = hasSharedSpaces(p.spaces);

  const renderSpaceGroup = (list: readonly SidebarSpaceItem[]) => (
    <GlideMenu
      rowSelector="[data-row]"
      highlightClassName="mx-2 rounded-row bg-hover-2"
      className="group/glide flex flex-col gap-0.5"
    >
      {list.map((space) => {
        const selected = p.activeSpaceId === space.id;
        const pageActive = p.isSpaceView && selected;
        const isShared = space.spaceKind === "shared";
        const nestedThreads = selected ? (p.threadsBySpace.get(space.id) ?? []).slice(0, 3) : [];
        return (
          <div key={space.id}>
            <button
              data-row
              data-silan-control={p.isOverlaySheet ? "drawer-nav-item" : undefined}
              type="button"
              aria-current={pageActive ? "page" : undefined}
              aria-pressed={selected}
              onPointerEnter={() => p.onPrefetchSpace?.(space.id)}
              onFocus={() => p.onPrefetchSpace?.(space.id)}
              onClick={() => p.onSelectSpace(space.id)}
              className={cn(
                "relative z-10 mx-2 flex h-9 w-[calc(100%-16px)] items-center gap-2.5 rounded-row px-2.5 text-left transition-colors duration-micro max-sm:min-h-10",
                p.isOverlaySheet && "min-h-10",
                pageActive && "bg-hover-2 group-hover/glide:bg-transparent",
              )}
            >
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-badge text-micro font-medium",
                  isShared
                    ? (selected ? "bg-accent text-surface" : "bg-accent-tint text-accent-ink")
                    : (selected ? "bg-ink text-surface" : "bg-inset text-ink-3"),
                )}
              >
                {isShared ? <UsersThree size={11.5} /> : space.isCode ? <Code size={11.5} /> : space.monogram}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-ui",
                  pageActive ? "font-medium text-ink" : selected ? "text-ink" : "text-ink-2",
                )}
              >
                {space.name}
              </span>
            </button>
            {nestedThreads.length > 0 && (
              <div className="mt-0.5 mb-1 ml-6 mr-2 flex flex-col gap-0.5 border-l border-line pl-2">
                {nestedThreads.map((th) => p.renderThreadRow(th, "nested"))}
              </div>
            )}
          </div>
        );
      })}
    </GlideMenu>
  );

  if (!showSharedSplit) {
    return (
      <>
        <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
          <span>空间</span>
          <button type="button" onClick={p.onOpenAllSpaces} className="transition-colors hover:text-ink">
            全部
          </button>
        </div>
        {p.spaces.length === 0 ? (
          <div className="mat-card-dashed mx-3 rounded-popover px-3 py-2.5">
            <p className="text-meta text-ink-3">当前尚未创建空间</p>
            <button
              type="button"
              onClick={p.onOpenAllSpaces}
              className="mt-1.5 inline-flex items-center gap-1 text-ui font-medium text-accent-ink hover:underline"
            >
              <Plus size={13} />
              <span>新建第一个空间</span>
            </button>
          </div>
        ) : (
          renderSpaceGroup(p.spaces)
        )}
      </>
    );
  }

  const personalSpaces = p.spaces.filter((s) => s.spaceKind !== "shared");
  const sharedSpaces = p.spaces.filter((s) => s.spaceKind === "shared");

  return (
    <div className="flex flex-col gap-3">
      {personalSpaces.length > 0 && (
        <div data-sidebar-section="personal">
          <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
            <span>个人空间</span>
            <button type="button" onClick={p.onOpenAllSpaces} className="transition-colors hover:text-ink">
              全部
            </button>
          </div>
          {renderSpaceGroup(personalSpaces)}
        </div>
      )}
      <div data-sidebar-section="shared">
        <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
          <span>共享空间</span>
          {personalSpaces.length === 0 && (
            <button type="button" onClick={p.onOpenAllSpaces} className="transition-colors hover:text-ink">
              全部
            </button>
          )}
        </div>
        {renderSpaceGroup(sharedSpaces)}
      </div>
    </div>
  );
}
