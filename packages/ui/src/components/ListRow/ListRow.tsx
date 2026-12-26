import type { HTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from "react";
import { cn } from "../../lib/utils.ts";

export type ListRowDensity = "compact" | "comfortable";
export type ListRowSurface = "plain" | "card";

interface ListRowCtx {
  defaultTitleId: string;
  hasSwapTrail: boolean;
  registerTitle: (id: string) => () => void;
  registerMeta: () => () => void;
  registerActions: () => () => void;
}

const ListRowContext = createContext<ListRowCtx | null>(null);
const TrailContext = createContext(false);

export interface ListRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> {
  ref?: Ref<HTMLDivElement>;
  density?: ListRowDensity;
  surface?: ListRowSurface;
  selected?: boolean;
  current?: boolean;
  interactive?: boolean;
  menuOpen?: boolean;
  href?: string;
  actionLabel?: string;
  onSelect?: () => void;
  leading?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}

export interface ListRowSlotProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface ListRowSpanSlotProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}

function ListRowRoot({
  ref,
  density = "compact",
  surface = "plain",
  selected = false,
  current = false,
  interactive = true,
  menuOpen = false,
  href,
  actionLabel,
  onSelect,
  leading,
  meta,
  actions,
  className,
  children,
  ...rest
}: ListRowProps) {
  const autoId = useId();
  const defaultTitleId = `silan-row-title-${autoId}`;
  const [mountedTitleId, setMountedTitleId] = useState<string | undefined>(undefined);
  const [metaCount, setMetaCount] = useState(0);
  const [actionsCount, setActionsCount] = useState(0);

  const registerTitle = useCallback((id: string) => {
    setMountedTitleId(id);
    return () => setMountedTitleId((prev) => (prev === id ? undefined : prev));
  }, []);

  const registerMeta = useCallback(() => {
    setMetaCount((c) => c + 1);
    return () => setMetaCount((c) => Math.max(0, c - 1));
  }, []);

  const registerActions = useCallback(() => {
    setActionsCount((c) => c + 1);
    return () => setActionsCount((c) => Math.max(0, c - 1));
  }, []);

  const isInteractive = interactive || Boolean(onSelect) || Boolean(href);
  const hasSwapTrail = (Boolean(meta) || metaCount > 0) && (Boolean(actions) || actionsCount > 0);
  const isSelected = selected || current;

  const ctxValue = useMemo<ListRowCtx>(
    () => ({
      defaultTitleId,
      hasSwapTrail,
      registerTitle,
      registerMeta,
      registerActions,
    }),
    [defaultTitleId, hasSwapTrail, registerTitle, registerMeta, registerActions],
  );

  const overlayLabelProps = actionLabel
    ? { "aria-label": actionLabel }
    : mountedTitleId
      ? { "aria-labelledby": mountedTitleId }
      : {};

  return (
    <ListRowContext.Provider value={ctxValue}>
      <div
        ref={ref}
        data-density={density}
        data-surface={surface}
        data-selected={isSelected ? "true" : undefined}
        data-menu-open={menuOpen ? "true" : undefined}
        className={cn(
          "group relative flex items-center gap-2.5 rounded-lg transition-colors",
          surface === "card"
            ? "min-h-14 border border-border bg-card px-3.5 py-2.5 shadow-xs/5"
            : density === "comfortable"
              ? "min-h-13 px-2.5 py-2"
              : "min-h-8 px-2.5 py-1",
          isInteractive && "hover:bg-accent/70",
          isSelected && "bg-accent text-foreground",
          className,
        )}
        {...rest}
      >
        {href ? (
          <a
            href={href}
            aria-current={current ? "page" : undefined}
            className="absolute inset-0 z-0 rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onSelect}
            {...overlayLabelProps}
          />
        ) : onSelect ? (
          <button
            type="button"
            aria-current={current ? "page" : undefined}
            aria-pressed={!current ? selected || undefined : undefined}
            className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onSelect}
            {...overlayLabelProps}
          />
        ) : null}

        {leading ? <span className="pointer-events-none relative z-1 inline-flex shrink-0 text-muted-foreground">{leading}</span> : null}
        {children}

        {meta || actions ? (
          <div className="relative z-1 ml-auto flex shrink-0 items-center gap-1.5">
            {meta ? (
              <div className={cn("text-xs text-muted-foreground tabular-nums", hasSwapTrail && "group-hover:opacity-0")}>
                {meta}
              </div>
            ) : null}
            {actions ? (
              <div className={cn("flex items-center gap-1", hasSwapTrail && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100")}>
                {actions}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ListRowContext.Provider>
  );
}

function ListRowLeading({ ref, className, children, ...rest }: ListRowSpanSlotProps) {
  return (
    <span ref={ref} className={cn("pointer-events-none relative z-1 inline-flex shrink-0 text-muted-foreground", className)} {...rest}>
      {children}
    </span>
  );
}

function ListRowThumb({ ref, className, children, ...rest }: ListRowSpanSlotProps) {
  return (
    <span ref={ref} className={cn("pointer-events-none relative z-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground", className)} {...rest}>
      {children}
    </span>
  );
}

function ListRowContent({ ref, className, children, ...rest }: ListRowSlotProps) {
  return (
    <div ref={ref} className={cn("pointer-events-none relative z-1 flex min-w-0 flex-1 flex-col gap-0.5", className)} {...rest}>
      {children}
    </div>
  );
}

function ListRowTitle({ ref, id, className, children, ...rest }: ListRowSlotProps) {
  const ctx = useContext(ListRowContext);
  const resolvedId = id ?? ctx?.defaultTitleId;
  useLayoutEffect(() => {
    if (!ctx || !resolvedId) return;
    return ctx.registerTitle(resolvedId);
  }, [ctx?.registerTitle, resolvedId]);

  return (
    <div ref={ref} id={resolvedId} className={cn("truncate text-sm font-medium text-foreground", className)} {...rest}>
      {children}
    </div>
  );
}

function ListRowSubtitle({ ref, className, children, ...rest }: ListRowSlotProps) {
  return (
    <div ref={ref} className={cn("truncate text-xs text-muted-foreground", className)} {...rest}>
      {children}
    </div>
  );
}

function ListRowTrail({ ref, className, children, ...rest }: ListRowSlotProps) {
  return (
    <TrailContext.Provider value={true}>
      <div ref={ref} className={cn("relative z-1 ml-auto flex shrink-0 items-center gap-1.5", className)} {...rest}>
        {children}
      </div>
    </TrailContext.Provider>
  );
}

function ListRowMeta({ ref, className, children, ...rest }: ListRowSlotProps) {
  const ctx = useContext(ListRowContext);
  useLayoutEffect(() => ctx?.registerMeta(), [ctx?.registerMeta]);
  return (
    <div
      ref={ref}
      className={cn(
        "text-xs text-muted-foreground tabular-nums transition-opacity",
        ctx?.hasSwapTrail && "group-hover:opacity-0 group-focus-within:opacity-0",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function ListRowActions({ ref, className, children, ...rest }: ListRowSlotProps) {
  const ctx = useContext(ListRowContext);
  const inTrail = useContext(TrailContext);
  useLayoutEffect(() => ctx?.registerActions(), [ctx?.registerActions]);
  return (
    <div
      ref={ref}
      className={cn(
        "relative z-2 flex items-center gap-1 transition-opacity",
        ctx?.hasSwapTrail && (inTrail ? "absolute right-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"),
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function ListRowInsetSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cn("mx-2.5 my-1 h-px bg-border", className)} role="separator" {...rest} />;
}

export const ListRow = Object.assign(ListRowRoot, {
  Root: ListRowRoot,
  Leading: ListRowLeading,
  Thumb: ListRowThumb,
  Content: ListRowContent,
  Title: ListRowTitle,
  Subtitle: ListRowSubtitle,
  Trail: ListRowTrail,
  Meta: ListRowMeta,
  Actions: ListRowActions,
  InsetSeparator: ListRowInsetSeparator,
});
