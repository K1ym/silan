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
  ToastProvider,
  Tooltip,
} from "@silan/ui/components";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  STUDIO_NAV_GROUPS,
  type AdvancedAtomRouteId,
  type AiAtomRouteId,
  type ComposedDemoRouteId,
  type FoundationRouteId,
  type NavigationAtomRouteId,
  type StudioNavItem,
  type StudioRouteId,
} from "./nav-catalog.ts";
import { AtomsAdvancedView } from "./views/AtomsAdvancedView.tsx";
import { AtomsAiView } from "./views/AtomsAiView.tsx";
import { AtomsGeneralAView, type GeneralAtomARouteId } from "./views/AtomsGeneralAView.tsx";
import { AtomsGeneralBView, type GeneralAtomBRouteId } from "./views/AtomsGeneralBView.tsx";
import { AtomsNavigationView } from "./views/AtomsNavigationView.tsx";
import { ComposedDemosView } from "./views/ComposedDemosView.tsx";
import { FoundationView } from "./views/FoundationView.tsx";
import { OverviewView } from "./views/OverviewView.tsx";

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

export function App() {
  const [route, setRoute] = useState<StudioRouteId>("overview");
  const [theme, setTheme] = useState<StudioTheme>("light");
  const [accent, setAccent] = useState<AccentPresetId>("apple-cobalt");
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
          className="flex h-full flex-col overflow-hidden bg-surface-app text-foreground"
        >
          {/* Minimal Craft + coss Topbar with Live 6-Accent Swatch Bar */}
          <header className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-5">
            {/* Left: Silan Brand */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => navigateTo("overview")}
                className="inline-flex cursor-pointer items-center gap-2.5 rounded-lg py-1 pr-2 text-left transition-opacity hover:opacity-85"
              >
                <SilanLogo variant="cobalt" size={24} decorative />
                <span className="text-sm font-semibold tracking-tight text-foreground">Silan</span>
                <span className="rounded-md bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground shadow-xs/5">
                  Studio
                </span>
              </button>
            </div>

            {/* Center: Craft Quick Open Capsule */}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="打开快捷检索命令面板"
              className="flex h-9 w-56 cursor-pointer items-center justify-between gap-3 rounded-full border border-border bg-background/90 px-3.5 text-xs text-muted-foreground shadow-xs/5 transition-colors hover:bg-background hover:text-foreground sm:w-80"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Icon name="search" size="xs" />
                <span className="truncate">搜索 53 枚原子组件、主题色或 Demo…</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>

            {/* Right: 6-Accent Hot Switcher + Motion + Theme */}
            <div className="flex items-center justify-end gap-2">
              <div
                role="radiogroup"
                aria-label="实时切换主题色"
                className="hidden items-center gap-1.5 rounded-full border border-border/80 bg-background/85 px-2.5 py-1.5 shadow-xs/5 lg:inline-flex"
              >
                {SILAN_ACCENT_PRESETS.map((preset) => {
                  const selected = accent === preset.id;
                  return (
                    <Tooltip
                      key={preset.id}
                      content={`${preset.name} · ${preset.benchmark}`}
                      side="bottom"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={`切换主题色为${preset.name}`}
                        data-accent={preset.id}
                        onClick={() => setAccent(preset.id)}
                        className={`size-4 cursor-pointer rounded-full bg-brand transition-transform hover:scale-110 ${
                          selected
                            ? "ring-2 ring-brand ring-offset-2 ring-offset-background"
                            : "opacity-80 hover:opacity-100"
                        }`}
                      />
                    </Tooltip>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setMotion((m) => (m === "standard" ? "reduced" : "standard"))}
                aria-label="切换动效档位"
                className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground xl:inline-flex"
              >
                <Icon name="sliders" size="xs" />
                <span>{motion === "standard" ? "标准动效" : "减弱动效"}</span>
              </button>

              <IconButton
                size="sm"
                variant="ghost"
                aria-label={theme === "light" ? "切换为暗色主题" : "切换为浅色主题"}
                onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              >
                <Icon name={theme === "light" ? "moon" : "sun"} size="sm" />
              </IconButton>
            </div>
          </header>

          {/* Main Workspace: Filterable Left Tree + Clean Paper Canvas */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <aside
              aria-label="设计系统导航"
              className="hidden w-64 shrink-0 flex-col px-3 pb-3 md:flex"
            >
              {/* Quick left-rail filter */}
              <div className="relative mb-2.5 px-1">
                <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground">
                  <Icon name="filter" size="xs" />
                </span>
                <input
                  type="text"
                  value={railFilter}
                  onChange={(e) => setRailFilter(e.target.value)}
                  placeholder="筛选原子组件或 Demo…"
                  aria-label="筛选左侧导航"
                  className="h-8 w-full rounded-lg border border-border/80 bg-background/85 pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-brand-border focus:bg-background"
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

              <nav className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-1 pb-4">
                {filteredRailGroups.map((group) => (
                  <div key={group.id} className="flex flex-col gap-0.5">
                    <div className="flex items-center justify-between px-2.5 pb-0.5">
                      <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                        {group.label}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground/75">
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
                          className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                            active
                              ? "bg-brand-soft font-medium text-brand-text"
                              : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                          }`}
                        >
                          <Icon
                            name={item.icon}
                            size="xs"
                            className={active ? "shrink-0 text-brand-text" : "shrink-0 text-muted-foreground"}
                          />
                          <span className="truncate">{item.title}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
                {filteredRailGroups.length === 0 ? (
                  <div className="px-2.5 py-4 text-xs text-muted-foreground">
                    未找到匹配的组件，试试输入 Sidebar、Prompt 或 Kanban。
                  </div>
                ) : null}
              </nav>
            </aside>

            <main
              ref={mainRef}
              className="min-w-0 flex-1 overflow-y-auto rounded-tl-2xl border-t border-l border-border/75 bg-background"
            >
              {route === "overview" ? (
                <OverviewView
                  theme={theme}
                  accent={accent}
                  onAccentChange={setAccent}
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

              {NAV_ROUTES.has(route) ? (
                <AtomsNavigationView route={route as NavigationAtomRouteId} theme={theme} />
              ) : null}

              {AI_ROUTES.has(route) ? (
                <AtomsAiView route={route as AiAtomRouteId} theme={theme} />
              ) : null}

              {ADVANCED_ROUTES.has(route) ? (
                <AtomsAdvancedView route={route as AdvancedAtomRouteId} theme={theme} />
              ) : null}

              {route.startsWith("demo-") ? (
                <ComposedDemosView route={route as ComposedDemoRouteId} />
              ) : null}
            </main>
          </div>

          {/* Global coss CommandDialog (⌘K) */}
          <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
            <CommandDialogPopup className="overflow-hidden">
              <Command
                items={commandGroups}
                value={commandQuery}
                onValueChange={setCommandQuery}
              >
                <CommandInput placeholder="输入原子组件、主题色或组合场景直达…" />
                <CommandPanel className="max-h-72 overflow-y-auto">
                  <CommandEmpty>
                    没有找到匹配页面，试试输入「Sidebar」「PromptBar」「主题色」或「检查器」。
                  </CommandEmpty>
                  <CommandList>
                    {(group: CommandGroupBucket) => (
                      <CommandGroup key={group.value} items={group.items}>
                        <CommandGroupLabel>{group.value}</CommandGroupLabel>
                        {group.items.map((item) => (
                          <CommandItem
                            key={item.id}
                            value={`${item.title} ${item.subtitle ?? ""}`}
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
                              <span className="mt-0.5 shrink-0 text-[11px] font-medium text-brand-text">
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
