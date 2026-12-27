import { SilanLogo } from "@silan/ui/brand";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  Icon,
  IconButton,
  Kbd,
  MobileBottomThumbDock,
  MobileCleanHeader,
  ToastProvider,
  Tooltip,
  toastManager,
} from "@silan/ui/components";
import { type AccentPresetId } from "@silan/ui/foundation";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  STUDIO_NAV_GROUPS,
  type AdvancedAtomRouteId,
  type AiAtomRouteId,
  type ComposedDemoRouteId,
  type FormSettingsAtomRouteId,
  type FoundationRouteId,
  type NavigationAtomRouteId,
  type StudioNavItem,
  type StudioRouteId,
} from "./nav-catalog.ts";
import type { GeneralAtomARouteId } from "./views/AtomsGeneralAView.tsx";
import type { GeneralAtomBRouteId } from "./views/AtomsGeneralBView.tsx";
import type { V26ExtendedAtomRouteId } from "./views/AtomsV26ExtendedView.tsx";
import { OverviewView } from "./views/OverviewView.tsx";

const FoundationView = lazy(() =>
  import("./views/FoundationView.tsx").then((m) => ({ default: m.FoundationView })),
);
const AtomsGeneralAView = lazy(() =>
  import("./views/AtomsGeneralAView.tsx").then((m) => ({ default: m.AtomsGeneralAView })),
);
const AtomsGeneralBView = lazy(() =>
  import("./views/AtomsGeneralBView.tsx").then((m) => ({ default: m.AtomsGeneralBView })),
);
const AtomsFormSettingsView = lazy(() =>
  import("./views/AtomsFormSettingsView.tsx").then((m) => ({ default: m.AtomsFormSettingsView })),
);
const AtomsNavigationView = lazy(() =>
  import("./views/AtomsNavigationView.tsx").then((m) => ({ default: m.AtomsNavigationView })),
);
const AtomsAiView = lazy(() =>
  import("./views/AtomsAiView.tsx").then((m) => ({ default: m.AtomsAiView })),
);
const AtomsAdvancedView = lazy(() =>
  import("./views/AtomsAdvancedView.tsx").then((m) => ({ default: m.AtomsAdvancedView })),
);
const AtomsV26ExtendedView = lazy(() =>
  import("./views/AtomsV26ExtendedView.tsx").then((m) => ({ default: m.AtomsV26ExtendedView })),
);
const ComposedDemosView = lazy(() =>
  import("./views/ComposedDemosView.tsx").then((m) => ({ default: m.ComposedDemosView })),
);

type StudioTheme = "light" | "dark";
type StudioMotion = "standard" | "reduced";

interface CommandGroupBucket {
  readonly value: string;
  readonly items: readonly StudioNavItem[];
}

const GENERAL_A_ROUTES = new Set<string>([
  "atom-button",
  "atom-input",
  "atom-textarea",
  "atom-select",
  "atom-switch",
  "atom-checkbox-radio",
  "atom-slider-progress",
  "atom-number-otp",
  "atom-dialog",
  "atom-sheet-drawer",
  "atom-popover-hover",
]);

const GENERAL_B_ROUTES = new Set<string>([
  "atom-menu",
  "atom-tooltip",
  "atom-tabs",
  "atom-card-frame",
  "atom-badge-avatar",
  "atom-alert-toast",
  "atom-accordion",
  "atom-table-pagination",
  "atom-breadcrumb-empty",
  "atom-calendar",
  "atom-command-toolbar",
]);

const FORM_SETTINGS_ROUTES = new Set<string>([
  "atom-datepicker",
  "atom-stepper",
  "atom-settings-row",
  "atom-filter-bar",
  "atom-secret-field",
  "atom-quota-meter",
]);

const V26_EXTENDED_ROUTES = new Set<string>([
  "atom-topbar",
  "atom-document-outline",
  "atom-floating-dock",
  "atom-diff-preview",
  "atom-voice-recorder",
  "atom-artifact-card",
  "atom-model-selector",
  "atom-tree-view",
  "atom-attachment-gallery",
]);

const NAV_ROUTES = new Set<string>(["atom-sidebar", "atom-right-inspector", "atom-resizable"]);

const AI_ROUTES = new Set<string>([
  "atom-promptbar",
  "atom-prompt-suggestion",
  "atom-chat-container",
  "atom-message",
  "atom-markdown",
  "atom-codeblock",
  "atom-cot",
  "atom-reasoning",
  "atom-steps",
  "atom-tool",
  "atom-source",
  "atom-feedback-bar",
  "atom-loader",
  "atom-system-message",
  "atom-context-ring",
  "atom-approval-card",
  "atom-honest-receipt",
  "atom-live-activity",
]);

const ADVANCED_ROUTES = new Set<string>([
  "atom-editor",
  "atom-collection-view",
  "atom-datatable",
  "atom-kanban",
  "atom-fileupload",
  "atom-tags-input",
  "atom-mention",
  "atom-sortable",
  "atom-timeline",
  "atom-color-picker",
  "atom-virtual-list",
]);

const STUDIO_MOBILE_THUMB_ITEMS = [
  { id: "overview", label: "总览" },
  { id: "demo-g1-chat", label: "对话" },
  { id: "demo-g2-living-doc", label: "文稿" },
  { id: "demo-g3-docs-today", label: "文档" },
] as const;

export function App() {
  const [route, setRoute] = useState<StudioRouteId>("overview");
  const [theme, setTheme] = useState<StudioTheme>("light");
  const [accent, setAccent] = useState<AccentPresetId>("pearl-cobalt");
  const [motion, setMotion] = useState<StudioMotion>("standard");
  const [railFilter, setRailFilter] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [route]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
  }, [accent]);

  useEffect(() => {
    document.documentElement.dataset.motion = motion;
  }, [motion]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const filteredRailGroups = useMemo(() => {
    const q = railFilter.trim().toLowerCase();
    if (!q) return STUDIO_NAV_GROUPS;
    return STUDIO_NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          (item.subtitle?.toLowerCase().includes(q) ?? false) ||
          item.summary.toLowerCase().includes(q) ||
          item.keywords.some((kw) => kw.toLowerCase().includes(q)),
      ),
    })).filter((g) => g.items.length > 0);
  }, [railFilter]);

  const commandGroups = useMemo<readonly CommandGroupBucket[]>(() => {
    const q = commandQuery.trim().toLowerCase();
    return STUDIO_NAV_GROUPS.map((group) => ({
      value: group.label,
      items: group.items.filter((item) => {
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
          (item.subtitle?.toLowerCase().includes(q) ?? false) ||
          item.summary.toLowerCase().includes(q) ||
          item.groupLabel.toLowerCase().includes(q) ||
          item.keywords.some((kw) => kw.toLowerCase().includes(q))
        );
      }),
    })).filter((g) => g.items.length > 0);
  }, [commandQuery]);

  const navigateTo = (next: StudioRouteId) => {
    setRoute(next);
    setCommandOpen(false);
    setCommandQuery("");
  };

  return (
    <Tooltip.Provider delay={150}>
      <ToastProvider position="bottom-right">
        <div
          data-studio-shell=""
          className="relative flex h-full flex-col overflow-hidden bg-background text-foreground"
        >
          {/* Mobile & Foldable (<= 767px) Clean Header — Zero Top Horizontal Tabs (G5 renders its own full-bleed header) */}
          {route !== "demo-g5-mobile-thumb" ? (
            <div className="md:hidden">
              <MobileCleanHeader
                spaceName="Silan Studio"
                onSpaceClick={() => navigateTo("overview")}
                onMoreClick={() => setCommandOpen(true)}
                moreLabel="打开检索与命令面板"
                trailingSlot={
                  <button
                    type="button"
                    aria-label={theme === "light" ? "切换为暗色主题" : "切换为浅色主题"}
                    onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
                    className="silan-liquid-glass-pill inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-foreground transition-transform active:scale-96 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon name={theme === "light" ? "moon" : "sun"} size="sm" />
                  </button>
                }
              />
            </div>
          ) : null}

          {/* Desktop 48px Calm Warm-Pearl / Volcanic-Obsidian Topbar */}
          <header className="hidden h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 md:grid">
            {/* Left: Frozen Quarter Forget-Me-Not SVG Logo + Silan Studio */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => navigateTo("overview")}
                className="inline-flex cursor-pointer items-center gap-2.5 py-1 pr-2 text-left transition-opacity hover:opacity-85"
              >
                <SilanLogo variant="cobalt" size={22} decorative />
                <span className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
                  Silan
                </span>
                <span className="text-xs text-muted-foreground">/</span>
                <span className="text-[13.5px] font-medium text-muted-foreground">
                  Studio · 路线 A
                </span>
              </button>
            </div>

            {/* Center: Frosted Quick Command Search Trigger (⌘K) */}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="打开快捷检索命令面板"
              className="silan-liquid-glass-pill flex h-8.5 w-64 cursor-pointer items-center justify-between gap-3 rounded-full px-3.5 text-xs text-muted-foreground transition-colors hover:text-foreground sm:w-80"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Icon name="search" size="xs" />
                <span className="truncate">检索组件、G1–G5 样板间或命令…</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>

            {/* Right: Calm Motion + Light/Dark Theme Switch (Zero 6-Dot Debug Swatches in Chrome) */}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setMotion((m) => (m === "standard" ? "reduced" : "standard"))}
                aria-label="切换动效档位"
                className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground xl:inline-flex"
              >
                <Icon name="sliders" size="xs" />
                <span>{motion === "standard" ? "标准动效" : "减弱动效"}</span>
              </button>

              <button
                type="button"
                aria-label={theme === "light" ? "切换为暗色主题" : "切换为浅色主题"}
                onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
                className="silan-liquid-glass-pill inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium text-foreground transition-colors"
              >
                <Icon name={theme === "light" ? "moon" : "sun"} size="xs" />
                <span>{theme === "light" ? "珠光浅色" : "火山黑曜"}</span>
              </button>
            </div>
          </header>

          {/* Main Workspace: Floating Frosted Left Island + Warm Pearl / Volcanic Obsidian Canvas */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <aside
              aria-label="设计系统导航"
              className="hidden w-[252px] shrink-0 flex-col py-2.5 pl-3 pr-1 md:flex"
            >
              <div className="silan-liquid-glass flex min-h-0 flex-1 flex-col rounded-2xl px-2.5 pt-3 pb-3">
                {/* Compact Left-Rail Filter */}
                <div className="relative mb-3 px-0.5">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground">
                    <Icon name="filter" size="xs" />
                  </span>
                  <input
                    type="text"
                    value={railFilter}
                    onChange={(e) => setRailFilter(e.target.value)}
                    placeholder="筛选组件或样板…"
                    aria-label="筛选左侧导航"
                    className="h-8.5 w-full rounded-xl border border-border/80 bg-background/80 pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-ring"
                  />
                  {railFilter ? (
                    <button
                      type="button"
                      aria-label="清空筛选"
                      onClick={() => setRailFilter("")}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  ) : null}
                </div>

                <nav className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-0.5 pb-3">
                  {filteredRailGroups.map((group) => (
                    <div key={group.id} className="flex flex-col gap-0.5">
                      <div className="flex items-center justify-between px-2.5 pb-1">
                        <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                          {group.label}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {group.items.length}
                        </span>
                      </div>
                      {group.items.map((item) => {
                        const active = item.id === route;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-current={active ? "page" : undefined}
                            onClick={() => navigateTo(item.id)}
                            className={`flex h-8.5 w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 text-left text-[13px] transition-all ${
                              active
                                ? "silan-liquid-active-pill font-semibold text-foreground"
                                : "font-normal text-muted-foreground hover:bg-accent hover:text-foreground"
                            }`}
                          >
                            <Icon
                              name={item.icon}
                              size="xs"
                              className={
                                active ? "shrink-0 text-brand" : "shrink-0 text-muted-foreground"
                              }
                            />
                            <span className="truncate">{item.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  {filteredRailGroups.length === 0 ? (
                    <div className="px-2.5 py-4 text-xs text-muted-foreground">
                      未找到匹配的组件，试试输入 G1、Sidebar 或 PromptBar。
                    </div>
                  ) : null}
                </nav>
              </div>
            </aside>

            <main
              ref={mainRef}
              className={`min-w-0 flex-1 overflow-y-auto bg-background ${
                route !== "demo-g5-mobile-thumb" ? "pb-38 md:pb-0" : ""
              }`}
            >
              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
                    正在加载视图…
                  </div>
                }
              >
                {route === "overview" ? (
                  <OverviewView
                    theme={theme}
                    accent={accent}
                    onAccentChange={setAccent}
                    onThemeToggle={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
                    onNavigate={navigateTo}
                    onOpenCommand={() => setCommandOpen(true)}
                  />
                ) : null}

                {route.startsWith("foundation-") ? (
                  <FoundationView
                    route={route as FoundationRouteId}
                    accent={accent}
                    onAccentChange={setAccent}
                  />
                ) : null}

                {GENERAL_A_ROUTES.has(route) ? (
                  <AtomsGeneralAView route={route as GeneralAtomARouteId} theme={theme} />
                ) : null}

                {GENERAL_B_ROUTES.has(route) ? (
                  <AtomsGeneralBView
                    route={route as GeneralAtomBRouteId}
                    theme={theme}
                    onOpenCommand={() => setCommandOpen(true)}
                  />
                ) : null}

                {FORM_SETTINGS_ROUTES.has(route) ? (
                  <AtomsFormSettingsView route={route as FormSettingsAtomRouteId} theme={theme} />
                ) : null}

                {NAV_ROUTES.has(route) ? (
                  <AtomsNavigationView route={route as NavigationAtomRouteId} theme={theme} />
                ) : null}

                {AI_ROUTES.has(route) ? (
                  <AtomsAiView route={route as AiAtomRouteId} theme={theme} />
                ) : null}

                {ADVANCED_ROUTES.has(route) ? (
                  <AtomsAdvancedView route={route as AdvancedAtomRouteId} theme={theme} />
                ) : null}

                {V26_EXTENDED_ROUTES.has(route) ? (
                  <AtomsV26ExtendedView route={route as V26ExtendedAtomRouteId} theme={theme} />
                ) : null}

                {route.startsWith("demo-") ? (
                  <ComposedDemosView
                    route={route as ComposedDemoRouteId}
                    onOpenCommand={() => setCommandOpen(true)}
                    onThemeToggle={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
                  />
                ) : null}
              </Suspense>
            </main>
          </div>

          {/* Mobile & Foldable (<= 767px) Floating Bottom Thumb-Zone Dock (scroll content glides behind Liquid Glass) */}
          {route !== "demo-g5-mobile-thumb" ? (
            <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 md:hidden">
              <MobileBottomThumbDock
                items={STUDIO_MOBILE_THUMB_ITEMS}
                activeTab={route}
                onTabChange={(tabId) => navigateTo(tabId as StudioRouteId)}
                onPromptSubmit={(val) => {
                  toastManager.add({ title: "已打开主对话样板间", description: val, type: "info" });
                  navigateTo("demo-g1-chat");
                }}
                onSettingsClick={() => navigateTo("demo-g4-canvas-settings")}
              />
            </div>
          ) : null}

          {/* Global Frosted Liquid Glass CommandDialog (⌘K) */}
          <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
            <CommandDialogPopup className="overflow-hidden">
              <Command
                items={commandGroups}
                filter={null}
                value={commandQuery}
                onValueChange={setCommandQuery}
              >
                <CommandInput placeholder="输入原子组件、主题色或产品样板间直达…" />
                <CommandPanel className="flex max-h-76 min-h-0 flex-col overflow-hidden">
                  <CommandEmpty>
                    没有找到匹配页面，试试输入「主对话」「活文档」「主题色」或「检查器」。
                  </CommandEmpty>
                  <CommandList className="pb-2">
                    {(group: CommandGroupBucket) => (
                      <CommandGroup key={group.value} items={group.items}>
                        <CommandGroupLabel>{group.value}</CommandGroupLabel>
                        {group.items.map((item) => (
                          <CommandItem
                            key={item.id}
                            value={item}
                            onClick={() => navigateTo(item.id)}
                            className="items-start gap-3 px-3 py-2"
                          >
                            <Icon
                              name={item.icon}
                              size="xs"
                              className="mt-0.5 shrink-0 text-muted-foreground"
                            />
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {item.title}
                                {item.subtitle ? (
                                  <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                                    {item.subtitle}
                                  </span>
                                ) : null}
                              </span>
                              <span className="truncate text-xs text-muted-foreground">
                                {item.summary}
                              </span>
                            </div>
                            {item.id === route ? (
                              <span className="mt-0.5 shrink-0 text-[11px] font-medium text-muted-foreground">
                                当前
                              </span>
                            ) : null}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    )}
                  </CommandList>
                </CommandPanel>
                <CommandFooter>
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-flex items-center gap-1">
                      <Kbd>↑</Kbd>
                      <Kbd>↓</Kbd>
                      <span>选择</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Kbd>↵</Kbd>
                      <span>跳转</span>
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Kbd>Esc</Kbd>
                    <span>关闭</span>
                  </span>
                </CommandFooter>
              </Command>
            </CommandDialogPopup>
          </CommandDialog>
        </div>
      </ToastProvider>
    </Tooltip.Provider>
  );
}
