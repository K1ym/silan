import type { ReactNode } from "react";
import { Glass, KonstaProvider, Tabbar, TabbarLink, ToolbarPane } from "konsta/react";
import { cn } from "../../lib/cn.ts";
import { useIsDarkTheme } from "../../lib/useIsDarkTheme.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export interface MobileGlassDockTab {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly badgeDot?: boolean;
}

export interface MobileGlassDockProps {
  readonly tabs: readonly MobileGlassDockTab[];
  readonly activeTabId: string;
  readonly onSelectTab: (id: string) => void;
  readonly actionAriaLabel: string;
  readonly actionContent: ReactNode;
  readonly actionStatus?: "idle" | "running" | "waiting";
  readonly onActionClick: () => void;
  readonly className?: string;
}

/**
 * Genuine Konsta UI v5.6 iOS 26 Liquid Glass split bottom dock:
 * Left floating optical glass <Tabbar icons labels> + <ToolbarPane> with sliding glass thumb,
 * paired with a detached circular <Glass> primary orb on the right.
 */
export function MobileGlassDock({
  tabs,
  activeTabId,
  onSelectTab,
  actionAriaLabel,
  actionContent,
  actionStatus = "idle",
  onActionClick,
  className,
}: MobileGlassDockProps) {
  const isDark = useIsDarkTheme();

  return (
    <KonstaProvider theme="ios" dark={isDark}>
      <nav
        aria-label="移动端底部切换栏"
        data-theme-mode={isDark ? "dark" : "light"}
        className={cn("md:hidden pointer-events-none absolute inset-x-0 bottom-0 z-30", className)}
      >
        <Tabbar
          icons
          labels
          className="pointer-events-none bg-transparent"
          bgClassName="hidden"
          innerClassName="pointer-events-auto gap-3 h-[56px] w-full max-w-[440px] mx-auto items-center"
        >
          <ToolbarPane className="flex-1 h-full px-1">
            {tabs.map((tab) => {
              const active = tab.id === activeTabId;
              return (
                <TabbarLink
                  key={tab.id}
                  component="button"
                  active={active}
                  aria-label={tab.label}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelectTab(tab.id)}
                  className={cn(
                    "cursor-pointer h-full rounded-pill transition-colors",
                    active && "bg-accent-soft text-accent-text",
                  )}
                  icon={
                    <span className="relative inline-flex items-center justify-center">
                      <Icon
                        name={tab.icon}
                        size="lg"
                        strokeWidth={active ? 2 : 1.75}
                        className={active ? "text-accent-text" : "text-ink"}
                      />
                      {tab.badgeDot ? (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1 -right-1 h-2 w-2 rounded-pill bg-accent"
                        />
                      ) : null}
                    </span>
                  }
                  label={
                    <span
                      className={cn(
                        "text-micro font-medium leading-none whitespace-nowrap",
                        active ? "text-accent-text font-semibold" : "text-ink-secondary",
                      )}
                    >
                      {tab.label}
                    </span>
                  }
                />
              );
            })}
          </ToolbarPane>

          <Glass className="size-[56px] rounded-pill shrink-0 inline-flex items-center justify-center relative transition-transform">
            <button
              type="button"
              aria-label={actionAriaLabel}
              onClick={onActionClick}
              className="h-full w-full rounded-pill inline-flex items-center justify-center relative cursor-pointer"
            >
              {actionContent}
              {actionStatus === "waiting" ? (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 h-2 w-2 rounded-pill bg-confirm-dot"
                />
              ) : actionStatus === "running" ? (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 h-2 w-2 rounded-pill bg-accent"
                />
              ) : null}
            </button>
          </Glass>
        </Tabbar>
      </nav>
    </KonstaProvider>
  );
}
