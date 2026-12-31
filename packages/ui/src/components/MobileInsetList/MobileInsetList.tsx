import type { ReactNode } from "react";
import { KonstaProvider, List, ListItem } from "konsta/react";
import { cn } from "../../lib/cn.ts";
import { useIsDarkTheme } from "../../lib/useIsDarkTheme.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export interface MobileInsetListItem {
  readonly id: string;
  readonly title: string;
  readonly icon: IconName;
  readonly iconClassName?: string;
  readonly trailingText?: string;
  readonly chevron?: boolean;
  readonly onClick: () => void;
}

export interface MobileInsetListProps {
  readonly items: readonly MobileInsetListItem[];
  readonly sectionTitle?: string;
  readonly sectionChevron?: boolean;
  readonly onSectionClick?: () => void;
  readonly sectionAction?: ReactNode;
  readonly className?: string;
}

/**
 * Craft iOS 26 borderless native iOS list built directly on Konsta UI v5.6 <List> + <ListItem>:
 * Authentic iOS indented hairline dividers, native right-aligned counts, and iOS chevron.
 */
export function MobileInsetList({
  items,
  sectionTitle,
  sectionChevron = false,
  onSectionClick,
  sectionAction,
  className,
}: MobileInsetListProps) {
  const isDark = useIsDarkTheme();

  return (
    <KonstaProvider theme="ios" dark={isDark}>
      <section className={cn("w-full", className)}>
        {sectionTitle ? (
          <div className="px-4 pt-6 pb-1 flex items-center justify-between gap-2">
            {onSectionClick ? (
              <button
                type="button"
                onClick={onSectionClick}
                className="inline-flex items-center gap-1 text-title font-semibold tracking-tight text-ink cursor-pointer"
              >
                <span>{sectionTitle}</span>
                {sectionChevron ? (
                  <Icon name="chevronRight" size="sm" className="text-ink-muted" />
                ) : null}
              </button>
            ) : (
              <h2 className="inline-flex items-center gap-1 text-title font-semibold tracking-tight text-ink">
                <span>{sectionTitle}</span>
                {sectionChevron ? (
                  <Icon name="chevronRight" size="sm" className="text-ink-muted" />
                ) : null}
              </h2>
            )}
            {sectionAction ? <div className="shrink-0">{sectionAction}</div> : null}
          </div>
        ) : null}

        <List strong={false} dividers className="my-0 bg-transparent">
          {items.map((item) => (
            <ListItem
              key={item.id}
              link
              linkComponent="button"
              linkProps={{ type: "button" }}
              contentClassName="w-full text-left"
              chevron={item.chevron ?? true}
              titleFontSizeIos="text-body"
              media={
                <Icon
                  name={item.icon}
                  size="lg"
                  className={cn("text-ink-secondary", item.iconClassName)}
                />
              }
              title={<span className="font-normal text-ink">{item.title}</span>}
              after={
                item.trailingText ? (
                  <span className="text-ui text-ink-muted tabular-nums">{item.trailingText}</span>
                ) : undefined
              }
              onClick={item.onClick}
            />
          ))}
        </List>
      </section>
    </KonstaProvider>
  );
}
