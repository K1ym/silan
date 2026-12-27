import {
  ArrowUp,
  CalendarCheck2,
  ChevronDown,
  FileText,
  FolderOpen,
  MessageCircle,
  Mic,
  MoreHorizontal,
  Settings,
  Square,
} from "lucide-react";
import type { FormEvent, HTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { SilanLogo } from "../../brand/index.ts";
import { cn } from "../../lib/utils.ts";

export interface MobileCleanHeaderProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  spaceName?: string;
  onSpaceClick?: () => void;
  onMoreClick?: () => void;
  moreLabel?: string;
  trailingSlot?: ReactNode;
}

/**
 * Route A C6 Mobile & Foldable Clean Top Header (`<= 767px`).
 * Left: frozen quarter forget-me-not SVG mark (`SilanLogo`) + Space Switcher (`个人空间 ⌄`).
 * Right: circular frosted `•••` button (`44×44px` hit target). Zero top horizontal tabs.
 */
export function MobileCleanHeader({
  ref,
  spaceName = "个人空间",
  onSpaceClick,
  onMoreClick,
  moreLabel = "空间更多操作",
  trailingSlot,
  className,
  ...rest
}: MobileCleanHeaderProps) {
  return (
    <header
      ref={ref}
      data-slot="mobile-clean-header"
      className={cn(
        "flex min-h-13 w-full shrink-0 items-center justify-between gap-2 px-3.5 py-2",
        className,
      )}
      {...rest}
    >
      <button
        type="button"
        onClick={onSpaceClick}
        aria-label={`切换空间：当前为${spaceName}`}
        data-mobile-space-switcher=""
        className="inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-full px-1.5 text-left text-foreground transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SilanLogo variant="cobalt" size={24} decorative />
        <span className="truncate text-[15px] font-semibold tracking-tight text-foreground">
          {spaceName}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        {trailingSlot}
        <button
          type="button"
          aria-label={moreLabel}
          onClick={onMoreClick}
          data-mobile-header-more=""
          className="silan-liquid-glass-pill inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-foreground transition-transform active:scale-96 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="size-5" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

export type MobileThumbTabId = "note" | "chat" | "docs" | "today" | string;

export interface MobileThumbNavItem {
  readonly id: MobileThumbTabId;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly badge?: boolean;
}

export const DEFAULT_MOBILE_THUMB_ITEMS: readonly MobileThumbNavItem[] = [
  { id: "note", label: "文稿" },
  { id: "chat", label: "对话" },
  { id: "docs", label: "文档" },
  { id: "today", label: "今日" },
];

function renderDefaultMobileTabIcon(id: string, customIcon?: ReactNode) {
  if (customIcon) return customIcon;
  if (id === "note") return <FileText className="size-4" aria-hidden="true" />;
  if (id === "chat") return <MessageCircle className="size-4" aria-hidden="true" />;
  if (id === "docs") return <FolderOpen className="size-4" aria-hidden="true" />;
  return <CalendarCheck2 className="size-4" aria-hidden="true" />;
}

export interface MobileBottomThumbDockProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSubmit"> {
  ref?: Ref<HTMLDivElement>;
  items?: readonly MobileThumbNavItem[];
  activeTab?: MobileThumbTabId;
  defaultActiveTab?: MobileThumbTabId;
  onTabChange?: (tabId: MobileThumbTabId) => void;
  showComposer?: boolean;
  promptValue?: string;
  defaultPromptValue?: string;
  promptPlaceholder?: string;
  onPromptChange?: (value: string) => void;
  onPromptSubmit?: (value: string) => void;
  onVoiceClick?: () => void;
  isRunning?: boolean;
  runningLabel?: string;
  onStopClick?: () => void;
  onOpenLiveClick?: () => void;
  showSettingsButton?: boolean;
  settingsLabel?: string;
  onSettingsClick?: () => void;
  trailingAction?: ReactNode;
}

/**
 * Route A C6 Mobile & Foldable Bottom Thumb-Zone Dock (`<= 767px`, `700×1120` & `390×844`).
 * Upper layer: slim floating frosted `向 Silan 提问...` input capsule with voice & matte cobalt send.
 * Lower layer: frosted horizontal icon+label segmented capsule `[ 文稿 | 对话 | 文档 | 今日 ]`
 * (active item as floating highlighted pill) + detached circular frosted settings button (`>= 44px`).
 */
export function MobileBottomThumbDock({
  ref,
  items = DEFAULT_MOBILE_THUMB_ITEMS,
  activeTab: controlledTab,
  defaultActiveTab = "chat",
  onTabChange,
  showComposer = true,
  promptValue: controlledPrompt,
  defaultPromptValue = "",
  promptPlaceholder = "向 Silan 提问...",
  onPromptChange,
  onPromptSubmit,
  onVoiceClick,
  isRunning = false,
  runningLabel = "正在后台整理…",
  onStopClick,
  onOpenLiveClick,
  showSettingsButton = true,
  settingsLabel = "打开设置",
  onSettingsClick,
  trailingAction,
  className,
  ...rest
}: MobileBottomThumbDockProps) {
  const [uncontrolledTab, setUncontrolledTab] = useState<MobileThumbTabId>(defaultActiveTab);
  const [uncontrolledPrompt, setUncontrolledPrompt] = useState<string>(defaultPromptValue);

  const currentTab = controlledTab ?? uncontrolledTab;
  const currentPrompt = controlledPrompt ?? uncontrolledPrompt;

  const handleTabSelect = (id: MobileThumbTabId) => {
    if (controlledTab === undefined) setUncontrolledTab(id);
    onTabChange?.(id);
  };

  const handlePromptInput = (next: string) => {
    if (controlledPrompt === undefined) setUncontrolledPrompt(next);
    onPromptChange?.(next);
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = currentPrompt.trim();
    if (!trimmed) return;
    onPromptSubmit?.(trimmed);
    if (controlledPrompt === undefined) setUncontrolledPrompt("");
  };

  return (
    <div
      ref={ref}
      data-slot="mobile-bottom-thumb-dock"
      className={cn(
        "pointer-events-none flex w-full shrink-0 flex-col gap-2 px-3 pt-2 pb-[max(12px,env(safe-area-inset-bottom))]",
        className,
      )}
      {...rest}
    >
      {isRunning ? (
        <div
          data-mobile-live-pill=""
          className="silan-liquid-glass-pill pointer-events-auto flex min-h-10 w-full items-center justify-between gap-2 rounded-full px-3.5 py-1 text-xs"
        >
          <button
            type="button"
            onClick={onOpenLiveClick}
            className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-foreground"
          >
            <span className="size-2 shrink-0 rounded-full bg-brand animate-pulse" aria-hidden="true" />
            <span className="truncate font-medium">{runningLabel}</span>
          </button>
          {onStopClick ? (
            <button
              type="button"
              data-mobile-live-stop=""
              onClick={onStopClick}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-subtle px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              停止
            </button>
          ) : null}
        </div>
      ) : null}

      {showComposer ? (
        <form
          onSubmit={handleFormSubmit}
          data-mobile-thumb-composer=""
          className="silan-liquid-glass-pill pointer-events-auto flex min-h-12.5 w-full items-center gap-0.5 rounded-full py-0.5 pr-1 pl-4"
        >
          <input
            type="text"
            value={currentPrompt}
            onChange={(e) => handlePromptInput(e.target.value)}
            placeholder={promptPlaceholder}
            aria-label={promptPlaceholder}
            className="min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground placeholder:text-muted-foreground focus:outline-none"
          />

          <button
            type="button"
            aria-label="语音输入"
            onClick={onVoiceClick}
            className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Mic className="size-4" aria-hidden="true" />
          </button>

          {isRunning && !currentPrompt.trim() && onStopClick ? (
            <button
              type="button"
              aria-label="立即停止任务"
              data-mobile-thumb-stop=""
              onClick={onStopClick}
              className="group inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-keycap-primary text-primary-foreground shadow-keycap-primary transition-transform group-active:scale-95">
                <Square className="size-3.5 fill-current" aria-hidden="true" />
              </span>
            </button>
          ) : (
            <button
              type="submit"
              aria-label="发送提问"
              data-mobile-thumb-send=""
              className="group inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-accent-depth text-brand-foreground shadow-accent-button transition-transform group-hover:bg-accent-depth-hover group-active:scale-95">
                <ArrowUp className="size-4 stroke-[2.25]" aria-hidden="true" />
              </span>
            </button>
          )}
        </form>
      ) : null}

      <div className="flex w-full items-center gap-2">
        <nav
          aria-label="主视图切换"
          data-mobile-thumb-segments=""
          className="silan-liquid-glass-pill pointer-events-auto grid min-w-0 flex-1 grid-cols-4 items-center gap-1 rounded-full p-1"
        >
          {items.map((item) => {
            const active = item.id === currentTab;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                data-mobile-tab={item.id}
                data-active={active ? "true" : undefined}
                onClick={() => handleTabSelect(item.id)}
                className={cn(
                  "flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-full px-1.5 py-1 text-center transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "silan-liquid-active-pill font-semibold text-foreground"
                    : "font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                <span className={cn("relative inline-flex shrink-0", active && "text-brand")}>
                  {renderDefaultMobileTabIcon(item.id, item.icon)}
                  {item.badge ? (
                    <span
                      aria-hidden="true"
                      data-mobile-tab-badge={item.id}
                      className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-warning"
                    />
                  ) : null}
                </span>
                <span className="truncate text-[11px] leading-tight">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {trailingAction ? (
          <div className="pointer-events-auto shrink-0">{trailingAction}</div>
        ) : showSettingsButton ? (
          <button
            type="button"
            aria-label={settingsLabel}
            data-mobile-thumb-settings=""
            onClick={onSettingsClick}
            className="silan-liquid-glass-pill pointer-events-auto inline-flex size-12.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-[color,transform] hover:text-foreground active:scale-96 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings className="size-5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
