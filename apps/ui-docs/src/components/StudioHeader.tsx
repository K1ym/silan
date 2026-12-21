import { Badge, Hotkey, IconButton, SegmentedControl, Tooltip, cn } from "@silan/ui/core";
import { SilanLogo } from "@silan/ui/brand";
import {
  Desktop,
  DeviceMobile,
  MagnifyingGlass,
  Moon,
  SlidersHorizontal,
  Sun,
} from "@silan/ui/icons";
import type { StudioTab, StudioViewport } from "../lib/studioTypes";

const STUDIO_TABS: readonly StudioTab[] = ["craft", "flows", "lab"];

const STUDIO_TAB_LABELS: Record<StudioTab, string> = {
  craft: "零件质感台",
  flows: "UX 体验台",
  lab: "开源试验槽",
};

export interface StudioHeaderProps {
  activeTab: StudioTab;
  onTabChange: (tab: StudioTab) => void;
  dark: boolean;
  onToggleDark: () => void;
  viewport: StudioViewport;
  onViewportChange: (v: StudioViewport) => void;
  tunerOpen: boolean;
  tunerDirty: boolean;
  onToggleTuner: () => void;
  onOpenSearch: () => void;
}

export function StudioHeader({
  activeTab,
  onTabChange,
  dark,
  onToggleDark,
  viewport,
  onViewportChange,
  tunerOpen,
  tunerDirty,
  onToggleTuner,
  onOpenSearch,
}: StudioHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-line-soft bg-page">
      <div className="mx-auto flex h-14 w-full max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-4 md:px-6">
        <div className="flex min-w-0 shrink-0 items-center gap-2.5">
          <SilanLogo variant="cobalt" size={24} className="shrink-0" />
          <span className="whitespace-nowrap font-display text-base font-medium tracking-heading text-ink">
            Silan UI
          </span>
          <Badge tone="accent" pill className="hidden sm:inline-flex">
            Design &amp; UX Studio
          </Badge>
        </div>

        <nav aria-label="工作台分区" className="hidden items-center lg:flex">
          <SegmentedControl
            options={STUDIO_TABS}
            value={activeTab}
            onChange={onTabChange}
            labels={STUDIO_TAB_LABELS}
          />
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label="全局命令检索 (⌘K)"
            className="hidden h-8 items-center gap-2 rounded-full border border-line bg-canvas px-3 text-ui text-ink-3 shadow-pill transition-colors duration-fast hover:border-line-strong hover:text-ink sm:inline-flex"
          >
            <MagnifyingGlass size={14} className="shrink-0 text-ink-3" />
            <span className="hidden md:inline">搜索组件与体验…</span>
            <span className="md:hidden">检索</span>
            <Hotkey keys={["⌘", "K"]} size="xs" />
          </button>

          <Tooltip content="全局检索 (⌘K)">
            <IconButton
              size="sm"
              shape="round"
              aria-label="全局命令检索"
              onClick={onOpenSearch}
              className="border border-line bg-surface shadow-pill sm:hidden"
            >
              <MagnifyingGlass size={15.5} />
            </IconButton>
          </Tooltip>

          <div
            role="group"
            aria-label="预览视口宽度"
            className="mat-segmented inline-flex h-8 items-center rounded-full p-0.5"
          >
            <Tooltip content="桌面视口 · 1280px">
              <button
                type="button"
                aria-pressed={viewport === "desktop"}
                aria-label="桌面视口 1280px"
                onClick={() => onViewportChange("desktop")}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2 text-meta transition-colors duration-fast",
                  viewport === "desktop"
                    ? "bg-surface text-ink shadow-hairline"
                    : "text-ink-3 hover:text-ink",
                )}
              >
                <Desktop
                  size={14}
                  weight={viewport === "desktop" ? "duotone" : "regular"}
                  className={viewport === "desktop" ? "text-accent-ink" : undefined}
                />
                <span className="hidden font-mono text-micro xl:inline">1280px</span>
              </button>
            </Tooltip>
            <Tooltip content="移动视口 · 390px">
              <button
                type="button"
                aria-pressed={viewport === "mobile"}
                aria-label="移动视口 390px"
                onClick={() => onViewportChange("mobile")}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2 text-meta transition-colors duration-fast",
                  viewport === "mobile"
                    ? "bg-surface text-ink shadow-hairline"
                    : "text-ink-3 hover:text-ink",
                )}
              >
                <DeviceMobile
                  size={14}
                  weight={viewport === "mobile" ? "duotone" : "regular"}
                  className={viewport === "mobile" ? "text-accent-ink" : undefined}
                />
                <span className="hidden font-mono text-micro xl:inline">390px</span>
              </button>
            </Tooltip>
          </div>

          <Tooltip content={dark ? "切换到瓷白浅色模式" : "切换到曜石深色模式"}>
            <IconButton
              size="sm"
              shape="round"
              aria-label={dark ? "切换到瓷白浅色模式" : "切换到曜石深色模式"}
              aria-pressed={dark}
              onClick={onToggleDark}
              className="border border-line bg-surface shadow-pill"
            >
              {dark ? <Sun size={15.5} /> : <Moon size={15.5} />}
            </IconButton>
          </Tooltip>

          <Tooltip content={tunerDirty ? "打开 Token 调音台（当前已有微调偏移）" : "打开 7 旋钮 Token 调音台"}>
            <button
              type="button"
              aria-pressed={tunerOpen}
              aria-expanded={tunerOpen}
              aria-label={tunerDirty ? "调音台（已微调）" : "调音台"}
              onClick={onToggleTuner}
              className={cn(
                "relative inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-ui font-medium transition-colors duration-fast max-sm:min-h-10 max-sm:min-w-10 max-sm:justify-center max-sm:px-2",
                tunerOpen
                  ? "border-line-accent bg-accent-tint text-accent-ink"
                  : "border-line bg-surface text-ink-2 shadow-pill hover:border-line-strong hover:text-ink",
              )}
            >
              <SlidersHorizontal
                size={15}
                weight={tunerOpen ? "duotone" : "regular"}
                className="shrink-0"
              />
              <span className="hidden sm:inline">调音台</span>
              {tunerDirty && (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-accent max-sm:absolute max-sm:top-2 max-sm:right-2"
                />
              )}
            </button>
          </Tooltip>
        </div>
      </div>

      <nav
        aria-label="移动端工作台分区"
        className="border-t border-line-soft bg-canvas px-3 py-1.5 sm:px-4 lg:hidden"
      >
        <SegmentedControl
          options={STUDIO_TABS}
          value={activeTab}
          onChange={onTabChange}
          labels={STUDIO_TAB_LABELS}
          className="w-full"
        />
      </nav>
    </header>
  );
}
