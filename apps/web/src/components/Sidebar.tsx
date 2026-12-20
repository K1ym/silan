import { memo, useMemo, type ReactNode } from "react";
import {
  ChatText, Code, GearSix, MagnifyingGlass, Moon, NotePencil, Plus, SidebarSimple, Sun, Trash, X,
} from "@/ui/icons";
import { SilanLogo } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { ActiveAppView, SessionThreadSummary, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

export type SidebarSharedProps = {
  activeView: ActiveAppView;
  settingsOpen?: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  sessionThreads: SessionThreadSummary[];
  activeSessionId: string | null;
  isFreshHome: boolean;
  pendingCount: number;
  dark: boolean;
  onToggleDark: () => void;
  onNewChat: () => void;
  onNavigateView: (view: ActiveAppView) => void;
  onOpenSettings: () => void;
  onSelectSpace: (spaceId: string) => void;
  onPrefetchSpace?: (spaceId: string) => void;
  onOpenAllSpaces: () => void;
  onSelectSessionThread: (thread: SessionThreadSummary) => void;
  onDeleteSessionThread?: (thread: SessionThreadSummary) => void;
  onOpenCommand: () => void;
};

function RailBtn({ icon, label, active = false, dot = false, onClick }: { icon: ReactNode; label: string; active?: boolean; dot?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-colors duration-fast active:scale-[0.94]",
        active ? "bg-hover-2 text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
      )}
    >
      {active && <span aria-hidden className="absolute -left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-accent" />}
      {icon}
      {dot && <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber" />}
    </button>
  );
}

export const NavigationRail = memo(function NavigationRail(p: SidebarSharedProps & {
  expandBtnRef?: React.RefObject<HTMLButtonElement | null>;
  onExpand: () => void;
}) {
  const isSpaceView = p.activeView === "space";
  const currentSpace = p.spaces.find((s) => s.id === p.activeSpaceId) ?? null;
  const freshActive = p.activeView === "home" && p.isFreshHome && p.activeSessionId === null;

  return (
    <aside
      aria-label="Silan 窄轨导航"
      className="flex h-full w-[58px] shrink-0 flex-col items-center justify-between border-r border-line-soft bg-canvas pt-3 pb-[calc(16px+env(safe-area-inset-bottom,0px))] select-none"
    >
      <button type="button" title="Silan 首页" aria-label="回到 Silan 首页" onClick={p.onNewChat} className="flex size-9 items-center justify-center rounded-row hover:bg-hover">
        <SilanLogo size={24} variant="cobalt" />
      </button>

      <div className="my-auto flex flex-col items-center gap-1.5">
        <button ref={p.expandBtnRef} type="button" title="展开导航栏" aria-label="展开导航栏" onClick={p.onExpand} className="flex size-9 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink">
          <SidebarSimple size={17} />
        </button>
        <div className="my-1 h-px w-5 bg-line" />
        <RailBtn icon={<NotePencil size={17} weight={freshActive ? "duotone" : "regular"} />} label="新对话" active={freshActive} onClick={p.onNewChat} />
        <RailBtn icon={<MagnifyingGlass size={17} />} label="全局搜索" onClick={p.onOpenCommand} />
        <RailBtn icon={<SilanUiIcon name="commitment" size={17.5} active={p.activeView === "now"} />} label="此刻" active={p.activeView === "now"} dot={p.pendingCount > 0} onClick={() => p.onNavigateView("now")} />
        <RailBtn icon={<SilanUiIcon name="memory" size={17.5} active={p.activeView === "knowledge"} />} label="知识" active={p.activeView === "knowledge"} onClick={() => p.onNavigateView("knowledge")} />
        <RailBtn icon={<SilanUiIcon name="agent" size={17.5} active={p.activeView === "bots"} />} label="协作者" active={p.activeView === "bots"} onClick={() => p.onNavigateView("bots")} />
        {currentSpace && (
          <>
            <div className="my-1 h-px w-5 bg-line" />
            <button
              type="button"
              title={`当前空间：${currentSpace.name}`}
              aria-label={`打开空间 ${currentSpace.name}`}
              aria-current={isSpaceView ? "page" : undefined}
              onPointerEnter={() => p.onPrefetchSpace?.(currentSpace.id)}
              onFocus={() => p.onPrefetchSpace?.(currentSpace.id)}
              onClick={() => p.onSelectSpace(currentSpace.id)}
              className={cn("flex size-9 items-center justify-center rounded-full transition-colors", isSpaceView ? "bg-hover-2" : "hover:bg-hover")}
            >
              <span className="flex size-6 items-center justify-center rounded-control bg-ink text-micro font-medium text-surface">
                {currentSpace.isCode ? <Code size={12} /> : currentSpace.monogram}
              </span>
            </button>
          </>
        )}
      </div>

      <button
        type="button"
        title={`设置 (${IS_MAC ? "⌘," : "Ctrl+,"})`}
        aria-label="设置"
        aria-expanded={p.settingsOpen}
        onClick={p.onOpenSettings}
        className={cn("flex size-9 items-center justify-center rounded-full transition-colors", p.settingsOpen ? "bg-hover-2 text-accent-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
      >
        <GearSix size={17} weight={p.settingsOpen ? "duotone" : "regular"} />
      </button>
    </aside>
  );
});

function NavRow({ icon, label, active = false, dot = false, onClick }: { icon: ReactNode; label: string; active?: boolean; dot?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-row px-2.5 text-left text-ui transition-colors duration-micro",
        active ? "bg-hover-2 font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
      )}
    >
      <span className={cn("flex size-4 shrink-0 items-center justify-center", active ? "text-ink" : "text-ink-3")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {dot && <span aria-label="有待确认项" className="size-1.5 shrink-0 rounded-full bg-amber" />}
    </button>
  );
}

/**
 * Hairline Quiet Navigation Sidebar v3 (`space-home-v4.html`):
 * Hover/focus `prefetchSpaceSnapshot(space.id)` for 0ms Space switch + bottom-left Settings modal trigger.
 */
export const ExpandedNavigation = memo(function ExpandedNavigation(p: SidebarSharedProps & {
  isOverlaySheet?: boolean;
  onCollapse: () => void;
}) {
  const isSpaceView = p.activeView === "space";
  const freshActive = p.activeView === "home" && p.isFreshHome && p.activeSessionId === null;
  const threadsBySpace = useMemo(() => {
    const map = new Map<string, SessionThreadSummary[]>();
    for (const th of p.sessionThreads) {
      if (!th.spaceId) continue;
      const list = map.get(th.spaceId) ?? [];
      list.push(th);
      map.set(th.spaceId, list);
    }
    return map;
  }, [p.sessionThreads]);
  const standaloneThreads = useMemo(() => p.sessionThreads.filter((t) => !t.spaceId).slice(0, 4), [p.sessionThreads]);

  return (
    <aside
      aria-label="Silan 主导航"
      className={cn(
        "flex h-full flex-col bg-canvas select-none",
        p.isOverlaySheet
          ? "mat-sheet w-[248px] max-w-[82vw] overflow-hidden rounded-sheet"
          : "w-[224px] shrink-0 border-r border-line-soft",
      )}
    >
      <div className="flex h-11.5 shrink-0 items-center justify-between px-3">
        <button type="button" onClick={p.onNewChat} className="inline-flex h-8 items-center gap-2 rounded-control px-1 transition-colors hover:bg-hover">
          <SilanLogo size={20} variant="cobalt" />
          <span className="font-display text-subhead font-normal tracking-heading text-ink">Silan</span>
        </button>
        <div className="flex items-center gap-0.5">
          <button type="button" title={`全域瞬切 (${IS_MAC ? "⌘K" : "Ctrl+K"})`} aria-label="搜索" onClick={p.onOpenCommand} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink">
            <MagnifyingGlass size={14.5} />
          </button>
          <button type="button" title={p.isOverlaySheet ? "关闭导航" : "收起侧栏"} aria-label={p.isOverlaySheet ? "关闭导航" : "收起侧栏"} onClick={p.onCollapse} className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink">
            {p.isOverlaySheet ? <X size={14.5} /> : <SidebarSimple size={14.5} />}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2 py-1.5">
        <div className="flex flex-col gap-0.5">
          <NavRow icon={<NotePencil size={15} weight={freshActive ? "duotone" : "regular"} />} label="新对话" active={freshActive} onClick={p.onNewChat} />
          <NavRow icon={<SilanUiIcon name="commitment" size={15.5} active={p.activeView === "now"} />} label="此刻" active={p.activeView === "now"} dot={p.pendingCount > 0} onClick={() => p.onNavigateView("now")} />
          <NavRow icon={<SilanUiIcon name="memory" size={15.5} active={p.activeView === "knowledge"} />} label="知识" active={p.activeView === "knowledge"} onClick={() => p.onNavigateView("knowledge")} />
          <NavRow icon={<SilanUiIcon name="agent" size={15.5} active={p.activeView === "bots"} />} label="协作者" active={p.activeView === "bots"} onClick={() => p.onNavigateView("bots")} />
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="mb-1 flex items-center justify-between px-2.5 text-micro font-medium text-ink-4">
            <span>空间</span>
            <button type="button" onClick={p.onOpenAllSpaces} className="hover:text-ink">全部</button>
          </div>
          {p.spaces.length === 0 ? (
            <button type="button" onClick={p.onOpenAllSpaces} className="mx-1 inline-flex h-8 items-center gap-1.5 rounded-row border border-dashed border-line-strong px-2.5 text-meta text-ink-3 hover:bg-hover hover:text-ink">
              <Plus size={12.5} />
              <span>新建第一个空间</span>
            </button>
          ) : (
            p.spaces.map((space) => {
              const selected = p.activeSpaceId === space.id;
              const pageActive = isSpaceView && selected;
              const nestedThreads = selected ? (threadsBySpace.get(space.id) ?? []).slice(0, 3) : [];
              return (
                <div key={space.id}>
                  <button
                    type="button"
                    aria-current={pageActive ? "page" : undefined}
                    onPointerEnter={() => p.onPrefetchSpace?.(space.id)}
                    onFocus={() => p.onPrefetchSpace?.(space.id)}
                    onClick={() => p.onSelectSpace(space.id)}
                    className={cn(
                      "flex h-8 w-full items-center gap-2 rounded-row px-2.5 text-left text-ui transition-colors duration-micro",
                      pageActive ? "bg-hover-2 font-medium text-ink" : selected ? "text-ink hover:bg-hover" : "text-ink-2 hover:bg-hover hover:text-ink",
                    )}
                  >
                    <span className={cn("flex size-4.5 shrink-0 items-center justify-center rounded-badge text-micro font-medium", selected ? "bg-ink text-surface" : "bg-inset text-ink-3")}>
                      {space.isCode ? <Code size={11} /> : space.monogram}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{space.name}</span>
                  </button>
                  {nestedThreads.length > 0 && (
                    <div className="mt-0.5 mb-1 ml-4 flex flex-col gap-0.5 border-l border-line pl-2">
                      {nestedThreads.map((th) => (
                        <div key={th.id} className={cn("group/conv flex h-6.5 items-center gap-1 rounded-control px-1.5", p.activeSessionId === th.id ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}>
                          <button type="button" onClick={() => p.onSelectSessionThread(th)} className="min-w-0 flex-1 truncate text-left text-meta">{th.title}</button>
                          {p.onDeleteSessionThread && (
                            <button type="button" aria-label={`删除对话 ${th.title}`} onClick={() => p.onDeleteSessionThread!(th)} className="flex size-5 shrink-0 items-center justify-center rounded-badge text-ink-4 opacity-0 hover:text-red group-hover/conv:opacity-100 focus:opacity-100">
                              <Trash size={11} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {standaloneThreads.length > 0 && (
          <div className="flex flex-col gap-0.5">
            <div className="mb-1 px-2.5 text-micro font-medium text-ink-4">独立对话</div>
            {standaloneThreads.map((th) => (
              <div key={th.id} className={cn("group/conv flex h-7.5 items-center gap-1.5 rounded-row px-2.5", p.activeSessionId === th.id ? "bg-hover-2 font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink")}>
                <button type="button" onClick={() => p.onSelectSessionThread(th)} className="flex min-w-0 flex-1 items-center gap-2 text-left text-meta">
                  <ChatText size={12.5} className="shrink-0 text-ink-4" />
                  <span className="min-w-0 flex-1 truncate">{th.title}</span>
                </button>
                {p.onDeleteSessionThread && (
                  <button type="button" aria-label={`删除对话 ${th.title}`} onClick={() => p.onDeleteSessionThread!(th)} className="flex size-5 shrink-0 items-center justify-center rounded-badge text-ink-4 opacity-0 hover:text-red group-hover/conv:opacity-100 focus:opacity-100">
                    <Trash size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-1 border-t border-line-soft p-2">
        <button
          type="button"
          title={`设置 (${IS_MAC ? "⌘," : "Ctrl+,"})`}
          aria-expanded={p.settingsOpen}
          onClick={p.onOpenSettings}
          className={cn("flex h-8 min-w-0 flex-1 items-center gap-2 rounded-row px-2.5 text-ui transition-colors", p.settingsOpen ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
        >
          <GearSix size={15} weight={p.settingsOpen ? "duotone" : "regular"} />
          <span>设置</span>
        </button>
        <button type="button" title={p.dark ? "切换浅色模式" : "切换深色模式"} aria-label={p.dark ? "切换浅色模式" : "切换深色模式"} onClick={p.onToggleDark} className="flex size-8 shrink-0 items-center justify-center rounded-row text-ink-3 hover:bg-hover hover:text-ink">
          {p.dark ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </aside>
  );
});
