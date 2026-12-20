import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowsInSimple, ArrowsOutSimple, ChatText, Code, GearSix, MagnifyingGlass, Moon,
  NotePencil, Plus, SidebarSimple, Sun, Trash, X,
} from "@/ui/icons";
import { GlideMenu } from "@/ui/GlideMenu";
import { SilanLogo } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { ActiveAppView, SessionThreadSummary, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

export type DeleteConfirmAction = "ask" | "cancel" | "confirm";

export function nextDeleteConfirmId(
  _currentId: string | null,
  targetId: string | null,
  action: DeleteConfirmAction,
): string | null {
  return action === "ask" ? targetId : null;
}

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

function RailBtn({
  icon, label, active = false, dot = false, onClick,
}: {
  icon: ReactNode; label: string; active?: boolean; dot?: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast active:scale-[0.94] lg:size-10",
        active ? "bg-hover-2 text-ink shadow-rail-active" : "text-ink-3 hover:bg-hover hover:text-ink",
      )}
    >
      {active && <span aria-hidden className="absolute -left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-accent" />}
      {icon}
      {dot && <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber" />}
    </button>
  );
}

/**
 * 3-Zone Adaptive Floating Liquid Glass Navigation Rail (Single-Source `.mat-glass-rail`):
 * - Zone 1 (Top-Left): Standalone Silan Cobalt Brand Emblem.
 * - Zone 2 (Vertical Center `my-auto`): Floating Liquid Glass Action Capsule.
 * - Zone 3 (Bottom-Left): Detached circular Liquid Glass Settings Orb.
 */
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
      className="flex h-full w-[60px] shrink-0 flex-col items-center justify-between pt-3 pb-[calc(18px+env(safe-area-inset-bottom,0px))] select-none lg:w-[68px] lg:pt-3.5 xl:w-[76px] 2xl:w-[84px]"
    >
      <button
        type="button"
        title="Silan 首页"
        aria-label="回到 Silan 首页"
        onClick={p.onNewChat}
        className="mat-glass-rail flex size-10 shrink-0 items-center justify-center rounded-drawer transition-transform duration-fast hover:scale-[1.04] active:scale-[0.95] lg:size-11"
      >
        <SilanLogo size={26} variant="cobalt" className="lg:hidden" />
        <SilanLogo size={28} variant="cobalt" className="hidden lg:block" />
      </button>

      <div className="mat-glass-rail my-auto flex h-fit w-[46px] flex-col items-center rounded-full py-2 lg:w-[52px] lg:py-2.5 xl:w-[56px] 2xl:w-[60px]">
        <button
          ref={p.expandBtnRef}
          type="button"
          title="展开导航栏"
          aria-label="展开导航栏"
          onClick={p.onExpand}
          className="flex size-9 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink lg:size-10"
        >
          <SidebarSimple size={17} />
        </button>

        <div className="mx-auto my-1 h-px w-5 shrink-0 bg-line lg:w-6" />

        <div className="flex flex-col items-center gap-1 lg:gap-1.5">
          <RailBtn
            icon={<NotePencil size={17} weight={freshActive ? "duotone" : "regular"} className={freshActive ? "text-accent" : undefined} />}
            label="新对话"
            active={freshActive}
            onClick={p.onNewChat}
          />
          <RailBtn icon={<MagnifyingGlass size={17} />} label="全局搜索" onClick={p.onOpenCommand} />
          <RailBtn icon={<SilanUiIcon name="commitment" size={18} active={p.activeView === "now"} />} label="此刻" active={p.activeView === "now"} dot={p.pendingCount > 0} onClick={() => p.onNavigateView("now")} />
          <RailBtn icon={<SilanUiIcon name="memory" size={18} active={p.activeView === "knowledge"} />} label="知识" active={p.activeView === "knowledge"} onClick={() => p.onNavigateView("knowledge")} />
          <RailBtn icon={<SilanUiIcon name="agent" size={18} active={p.activeView === "bots"} />} label="协作者" active={p.activeView === "bots"} onClick={() => p.onNavigateView("bots")} />
          <RailBtn icon={<SilanUiIcon name="playbook" size={18} active={p.activeView === "playbooks"} />} label="流程" active={p.activeView === "playbooks"} onClick={() => p.onNavigateView("playbooks")} />
        </div>

        {currentSpace && (
          <>
            <div className="mx-auto my-1.5 h-px w-5 shrink-0 bg-line lg:w-6" />
            <button
              type="button"
              title={`当前空间：${currentSpace.name}`}
              aria-label={`打开空间 ${currentSpace.name}`}
              aria-current={isSpaceView ? "page" : undefined}
              onPointerEnter={() => p.onPrefetchSpace?.(currentSpace.id)}
              onFocus={() => p.onPrefetchSpace?.(currentSpace.id)}
              onClick={() => p.onSelectSpace(currentSpace.id)}
              className={cn(
                "relative flex size-9 items-center justify-center rounded-full transition-[background-color,transform] duration-fast active:scale-[0.94] lg:size-10",
                isSpaceView ? "bg-hover-2 shadow-rail-active" : "hover:bg-hover",
              )}
            >
              {isSpaceView && <span aria-hidden className="absolute -left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-accent" />}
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
        className={cn(
          "mat-glass-rail flex size-10 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast active:scale-[0.94] lg:size-11",
          p.settingsOpen ? "text-accent ring-1 ring-ring-accent" : "text-ink-3 hover:text-ink",
        )}
      >
        <GearSix size={17} weight={p.settingsOpen ? "duotone" : "regular"} />
      </button>
    </aside>
  );
});

function ExpandedRow({
  icon, label, active = false, count, onClick,
}: {
  icon: ReactNode; label: string; active?: boolean; count?: string; onClick: () => void;
}) {
  return (
    <button
      data-row
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "relative z-10 mx-2 flex h-9 items-center gap-2.5 rounded-row px-2.5 text-left transition-colors duration-micro",
        active && "bg-hover-2 group-hover/glide:bg-transparent",
      )}
    >
      <span className={cn("flex size-4.5 shrink-0 items-center justify-center", active ? "text-ink" : "text-ink-3")}>{icon}</span>
      <span className={cn("min-w-0 flex-1 truncate text-ui", active ? "font-medium text-ink" : "text-ink-2")}>{label}</span>
      {count && <span className="shrink-0 font-mono text-meta tabular-nums text-ink-3">{count}</span>}
    </button>
  );
}

function ThreadItemRow({
  thread, active, variant, confirming, confirmRef, onSelect, onAskDelete, onConfirmDelete, onCancelDelete, canDelete,
}: {
  thread: SessionThreadSummary; active: boolean; variant: "nested" | "standalone"; confirming: boolean;
  confirmRef?: React.RefObject<HTMLDivElement | null>; canDelete: boolean;
  onSelect: () => void; onAskDelete: () => void; onConfirmDelete: () => void; onCancelDelete: () => void;
}) {
  if (confirming) {
    return (
      <div
        ref={confirmRef} role="group" aria-label={`确认删除对话 ${thread.title}`}
        className={cn("flex items-center justify-between gap-1.5 bg-inset px-2 text-meta text-ink-2", variant === "nested" ? "h-7 rounded-control" : "h-8 rounded-row")}
      >
        <span className="truncate">删除？</span>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" aria-label={`确认删除对话 ${thread.title}`} onClick={onConfirmDelete} className="inline-flex h-5.5 items-center rounded-badge bg-red-solid px-2 text-micro font-medium text-on-danger transition-opacity hover:opacity-90">确认</button>
          <button type="button" onClick={onCancelDelete} className="inline-flex h-5.5 items-center rounded-badge px-1.5 text-micro text-ink-3 transition-colors hover:bg-hover-2 hover:text-ink">取消</button>
        </div>
      </div>
    );
  }
  return (
    <div className={cn("group/conv flex items-center transition-colors duration-micro", variant === "nested" ? "h-7 gap-1 rounded-control px-2" : "h-8 gap-1.5 rounded-row px-2.5", active ? "bg-hover-2 font-medium text-ink" : variant === "nested" ? "text-ink-3 hover:bg-hover hover:text-ink" : "text-ink-2 hover:bg-hover hover:text-ink")}>
      <button type="button" onClick={onSelect} className={cn("min-w-0 flex-1 text-left", variant === "nested" ? "truncate text-meta" : "flex items-center gap-2 text-ui")}>
        {variant === "standalone" && <ChatText size={13} className="shrink-0 text-ink-3" />}
        <span className={variant === "standalone" ? "min-w-0 flex-1 truncate" : undefined}>{thread.title}</span>
      </button>
      {canDelete && (
        <button
          type="button" aria-label={`删除对话 ${thread.title}`} title="删除历史对话" onClick={onAskDelete}
          className={cn("flex shrink-0 items-center justify-center rounded-badge text-ink-4 opacity-0 transition-opacity hover:bg-hover-2 hover:text-red group-hover/conv:opacity-100 focus:opacity-100 pointer-coarse:opacity-100", variant === "nested" ? "size-5" : "size-5.5")}
        >
          <Trash size={variant === "nested" ? 11 : 11.5} />
        </button>
      )}
    </div>
  );
}

/**
 * Sculpted Floating Expanded Navigation (Single-Source `.mat-sheet` + `.mat-sheet-header` + `GlideMenu`).
 */
export const ExpandedNavigation = memo(function ExpandedNavigation(p: SidebarSharedProps & {
  isOverlaySheet?: boolean;
  onCollapse: () => void;
}) {
  const [expandedWide, setExpandedWide] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmRowRef = useRef<HTMLDivElement>(null);
  const isSpaceView = p.activeView === "space";
  const freshActive = p.activeView === "home" && p.isFreshHome && p.activeSessionId === null;

  useEffect(() => {
    if (!confirmDeleteId) return;
    const onPointerDown = (e: PointerEvent) => {
      if (confirmRowRef.current && !confirmRowRef.current.contains(e.target as Node)) setConfirmDeleteId((cur) => nextDeleteConfirmId(cur, null, "cancel"));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setConfirmDeleteId((cur) => nextDeleteConfirmId(cur, null, "cancel")); }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKeyDown); };
  }, [confirmDeleteId]);

  const renderThreadRow = (th: SessionThreadSummary, variant: "nested" | "standalone") => (
    <ThreadItemRow
      key={th.id} thread={th} active={p.activeSessionId === th.id} variant={variant}
      confirming={confirmDeleteId === th.id} confirmRef={confirmDeleteId === th.id ? confirmRowRef : undefined}
      canDelete={Boolean(p.onDeleteSessionThread)}
      onSelect={() => { setConfirmDeleteId(null); p.onSelectSessionThread(th); }}
      onAskDelete={() => setConfirmDeleteId((cur) => nextDeleteConfirmId(cur, th.id, "ask"))}
      onCancelDelete={() => setConfirmDeleteId((cur) => nextDeleteConfirmId(cur, th.id, "cancel"))}
      onConfirmDelete={() => { setConfirmDeleteId((cur) => nextDeleteConfirmId(cur, th.id, "confirm")); p.onDeleteSessionThread?.(th); }}
    />
  );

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

  const widthClass = p.isOverlaySheet
    ? (expandedWide ? "w-[308px] max-w-[86vw]" : "w-[228px] max-w-[78vw]")
    : (expandedWide ? "w-[292px]" : "w-[236px]");

  const panelInner = (
    <div className={cn("mat-sheet flex h-full flex-col overflow-hidden rounded-sheet select-none", widthClass)}>
      <div className="mat-sheet-header flex h-[52px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={p.onNewChat}
          className="flex h-8 min-w-0 items-center gap-2 rounded-full px-1.5 transition-colors duration-fast hover:bg-hover"
        >
          <SilanLogo size={22} variant="cobalt" />
          <span className="truncate font-display text-subhead font-normal tracking-normal text-ink">Silan</span>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={expandedWide ? "恢复紧凑侧栏宽度" : "加宽侧边栏"}
            title={expandedWide ? "恢复紧凑宽度" : "加宽侧边栏"}
            onClick={() => setExpandedWide((v) => !v)}
            className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink"
          >
            {expandedWide ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
          </button>
          <button
            type="button"
            aria-label={p.isOverlaySheet ? "关闭导航" : "收起侧栏为窄轨"}
            title={p.isOverlaySheet ? "关闭导航" : "收起侧栏为窄轨"}
            onClick={p.onCollapse}
            className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink"
          >
            {p.isOverlaySheet ? <X size={15} /> : <SidebarSimple size={15} />}
          </button>
        </div>
      </div>

      <div className="px-2.5 pt-2.5 pb-2">
        <button
          type="button"
          onClick={p.onOpenCommand}
          className="flex h-8.5 w-full items-center gap-2 rounded-full bg-surface px-3 text-ui text-ink-3 shadow-pill transition-[box-shadow,color] duration-fast hover:text-ink-2 hover:shadow-pill-hover"
        >
          <MagnifyingGlass size={13.5} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{expandedWide ? "搜索空间、文档与记忆" : "搜索…"}</span>
          <kbd className="shrink-0 rounded-full bg-page px-1.5 py-0.5 font-mono text-micro leading-none text-ink-3 shadow-keycap">
            {IS_MAC ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
      </div>

      <GlideMenu rowSelector="[data-row]" highlightClassName="mx-2 rounded-row bg-hover-2" className="group/glide flex flex-col gap-0.5">
        <ExpandedRow
          icon={<NotePencil size={16} weight={freshActive ? "duotone" : "regular"} className={freshActive ? "text-accent" : undefined} />}
          label="新对话"
          active={freshActive}
          onClick={p.onNewChat}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="commitment" size={16.5} active={p.activeView === "now"} />}
          label="此刻"
          active={p.activeView === "now"}
          count={p.pendingCount > 0 ? String(p.pendingCount) : undefined}
          onClick={() => p.onNavigateView("now")}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="memory" size={16.5} active={p.activeView === "knowledge"} />}
          label="知识"
          active={p.activeView === "knowledge"}
          onClick={() => p.onNavigateView("knowledge")}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="agent" size={16.5} active={p.activeView === "bots"} />}
          label="协作者"
          active={p.activeView === "bots"}
          onClick={() => p.onNavigateView("bots")}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="playbook" size={16.5} active={p.activeView === "playbooks"} />}
          label="流程"
          active={p.activeView === "playbooks"}
          onClick={() => p.onNavigateView("playbooks")}
        />
      </GlideMenu>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
          <span>空间</span>
          <button type="button" onClick={p.onOpenAllSpaces} className="transition-colors hover:text-ink">全部</button>
        </div>

        {p.spaces.length === 0 ? (
          <div className="mat-card-dashed mx-3 rounded-popover px-3 py-2.5">
            <p className="text-meta text-ink-3">当前尚未创建空间</p>
            <button type="button" onClick={p.onOpenAllSpaces} className="mt-1.5 inline-flex items-center gap-1 text-ui font-medium text-accent-ink hover:underline">
              <Plus size={13} />
              <span>新建第一个空间</span>
            </button>
          </div>
        ) : (
          <GlideMenu rowSelector="[data-row]" highlightClassName="mx-2 rounded-row bg-hover-2" className="group/glide flex flex-col gap-0.5">
            {p.spaces.map((space) => {
              const selected = p.activeSpaceId === space.id;
              const pageActive = isSpaceView && selected;
              const nestedThreads = selected ? (threadsBySpace.get(space.id) ?? []).slice(0, 3) : [];
              return (
                <div key={space.id}>
                  <button
                    data-row
                    type="button"
                    aria-current={pageActive ? "page" : undefined}
                    aria-pressed={selected}
                    onPointerEnter={() => p.onPrefetchSpace?.(space.id)}
                    onFocus={() => p.onPrefetchSpace?.(space.id)}
                    onClick={() => p.onSelectSpace(space.id)}
                    className={cn(
                      "relative z-10 mx-2 flex h-9 w-[calc(100%-16px)] items-center gap-2.5 rounded-row px-2.5 text-left transition-colors duration-micro",
                      pageActive && "bg-hover-2 group-hover/glide:bg-transparent",
                    )}
                  >
                    <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-badge text-micro font-medium", selected ? "bg-ink text-surface" : "bg-inset text-ink-3")}>
                      {space.isCode ? <Code size={11.5} /> : space.monogram}
                    </span>
                    <span className={cn("min-w-0 flex-1 truncate text-ui", pageActive ? "font-medium text-ink" : selected ? "text-ink" : "text-ink-2")}>
                      {space.name}
                    </span>
                  </button>
                  {nestedThreads.length > 0 && (
                    <div className="mt-0.5 mb-1 ml-6 mr-2 flex flex-col gap-0.5 border-l border-line pl-2">
                      {nestedThreads.map((th) => renderThreadRow(th, "nested"))}
                    </div>
                  )}
                </div>
              );
            })}
          </GlideMenu>
        )}

        {standaloneThreads.length > 0 && (
          <div className="mt-4">
            <div className="mx-4 mb-1 text-meta font-medium tracking-caps text-ink-3">独立对话</div>
            <div className="flex flex-col gap-0.5 px-2">
              {standaloneThreads.map((th) => renderThreadRow(th, "standalone"))}
            </div>
          </div>
        )}
      </div>

      <div className="mx-2 mt-2 flex shrink-0 items-center justify-between border-t border-line-soft py-2">
        <button
          type="button"
          title={`设置 (${IS_MAC ? "⌘," : "Ctrl+,"})`}
          aria-expanded={p.settingsOpen}
          onClick={p.onOpenSettings}
          className={cn(
            "flex h-8.5 min-w-0 flex-1 items-center gap-2.5 rounded-full px-2.5 text-ui transition-colors duration-fast",
            p.settingsOpen ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
          )}
        >
          <GearSix size={15.5} weight={p.settingsOpen ? "duotone" : "regular"} className={p.settingsOpen ? "text-accent" : undefined} />
          <span>设置</span>
        </button>
        <button
          type="button"
          title={p.dark ? "切换浅色模式" : "切换深色模式"}
          aria-label={p.dark ? "切换浅色模式" : "切换深色模式"}
          onClick={p.onToggleDark}
          className="flex size-8.5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink"
        >
          {p.dark ? <Sun size={15.5} /> : <Moon size={15.5} />}
        </button>
      </div>
    </div>
  );

  if (p.isOverlaySheet) {
    return (
      <aside aria-label="Silan 主导航" className="h-full">
        {panelInner}
      </aside>
    );
  }

  return (
    <aside aria-label="Silan 主导航" className="h-full shrink-0 py-2.5 pr-1.5 pl-2.5">
      {panelInner}
    </aside>
  );
});
