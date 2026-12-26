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
import { useEffect, useMemo, useState } from "react";
import {
  STUDIO_NAV_GROUPS,
  type StudioNavItem,
  type StudioRouteId,
} from "./nav-catalog.ts";
import { AiNativeView } from "./views/AiNativeView.tsx";
import { ComponentStageView } from "./views/ComponentStageView.tsx";
import { CraftPaperView } from "./views/CraftPaperView.tsx";
import { FoundationView } from "./views/FoundationView.tsx";
import { OverviewView } from "./views/OverviewView.tsx";

type StudioTheme = "light" | "dark";
type StudioMotion = "standard" | "reduced";

interface CommandGroupBucket {
  readonly value: string;
  readonly items: readonly StudioNavItem[];
}

export function App() {
  const [route, setRoute] = useState<StudioRouteId>("overview");
  const [theme, setTheme] = useState<StudioTheme>("light");
  const [motion, setMotion] = useState<StudioMotion>("standard");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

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

  const commandGroups = useMemo<readonly CommandGroupBucket[]>(() => {
    const q = commandQuery.trim().toLowerCase();
    return STUDIO_NAV_GROUPS.map((group) => ({
      value: group.label,
      items: group.items.filter((item) => {
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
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
    <Tooltip.Provider>
      <ToastProvider position="bottom-right">
        <div
          data-studio-shell=""
          className="flex h-full flex-col overflow-hidden bg-surface-app text-foreground"
        >
          {/* Minimal Craft + coss Topbar */}
          <header className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 px-5">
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
              className="flex h-9 w-64 cursor-pointer items-center justify-between gap-3 rounded-full border border-border bg-background/90 px-3.5 text-xs text-muted-foreground shadow-xs/5 transition-colors hover:bg-background hover:text-foreground sm:w-80"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Icon name="search" size="xs" />
                <span className="truncate">搜索组件、色彩或文档…</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>

            {/* Right: Motion + Theme Controls */}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setMotion((m) => (m === "standard" ? "reduced" : "standard"))}
                aria-label="切换动效档位"
                className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground sm:inline-flex"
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

          {/* Main Workspace: Borderless Craft Navigation Rail + Clean Paper Canvas */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <aside
              aria-label="设计系统导航"
              className="hidden w-58 shrink-0 overflow-y-auto px-3 py-2 md:block"
            >
              <nav className="flex flex-col gap-2.5">
                {STUDIO_NAV_GROUPS.map((group) => (
                  <div key={group.id} className="flex flex-col gap-0.5">
                    <span className="px-2.5 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground">
                      {group.label}
                    </span>
                    {group.items.map((item) => {
                      const active = item.id === route;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-current={active ? "page" : undefined}
                          onClick={() => navigateTo(item.id)}
                          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1 text-left text-[13px] transition-colors ${
                            active
                              ? "bg-background font-medium text-foreground shadow-xs/5"
                              : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                          }`}
                        >
                          <Icon
                            name={item.icon}
                            size="xs"
                            className={active ? "text-brand-text" : "text-muted-foreground"}
                          />
                          <span className="truncate">{item.title}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </nav>
            </aside>

            <main className="min-w-0 flex-1 overflow-y-auto rounded-tl-2xl border-t border-l border-border/75 bg-background">
              {route === "overview" ? (
                <OverviewView
                  onNavigate={navigateTo}
                  onOpenCommand={() => setCommandOpen(true)}
                />
              ) : null}

              {route === "foundation-colors" ||
              route === "foundation-typography" ||
              route === "foundation-elevation" ||
              route === "foundation-motion" ? (
                <FoundationView route={route} />
              ) : null}

              {route.startsWith("comp-") ? (
                <ComponentStageView
                  route={route as Extract<StudioRouteId, `comp-${string}`>}
                  onOpenCommand={() => setCommandOpen(true)}
                />
              ) : null}

              {route === "ai-stream" || route === "ai-governance" ? (
                <AiNativeView route={route} />
              ) : null}

              {route === "craft-paper" || route === "craft-workspace" ? (
                <CraftPaperView route={route} />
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
                <CommandInput placeholder="输入组件、色彩或页面名称直达…" />
                <CommandPanel className="max-h-72 overflow-y-auto">
                  <CommandEmpty>没有找到匹配页面，试试输入「按钮」「色彩」或「笔记」。</CommandEmpty>
                  <CommandList>
                    {(group: CommandGroupBucket) => (
                      <CommandGroup key={group.value} items={group.items}>
                        <CommandGroupLabel>{group.value}</CommandGroupLabel>
                        {group.items.map((item) => (
                          <CommandItem
                            key={item.id}
                            value={item.title}
                            onClick={() => navigateTo(item.id)}
                            className="items-start gap-3 px-3 py-2"
                          >
                            <Icon name={item.icon} size="xs" className="mt-0.5 shrink-0 text-muted-foreground" />
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {item.title}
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
