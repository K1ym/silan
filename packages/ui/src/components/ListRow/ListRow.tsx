import type { HTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./ListRow.module.css";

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
  /** compact (32px nav/list) or comfortable (52px two-line item). */
  density?: ListRowDensity;
  /** plain (default) or Craft 3.7.4 embedded light doc row card. */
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
        className={cx(
          styles.row,
          surface === "card"
            ? styles.card
            : density === "comfortable"
              ? styles.comfortable
              : styles.compact,
          isInteractive && styles.interactive,
          isSelected && styles.selected,
          className,
        )}
        {...rest}
      >
        {href ? (
          <a
            href={href}
            aria-current={current ? "page" : undefined}
            className={styles.hitOverlay}
            onClick={onSelect}
            {...overlayLabelProps}
          />
        ) : onSelect ? (
          <button
            type="button"
            aria-current={current ? "page" : undefined}
            aria-pressed={!current ? selected || undefined : undefined}
            className={styles.hitOverlay}
            onClick={onSelect}
            {...overlayLabelProps}
          />
        ) : null}

        {leading ? <span className={styles.leading}>{leading}</span> : null}
        {children}

        {meta || actions ? (
          <div className={cx(styles.trail, hasSwapTrail && styles.trailSwap)}>
            {meta ? (
              <div className={cx(styles.meta, hasSwapTrail && styles.metaSwappable)}>{meta}</div>
            ) : null}
            {actions ? (
              <div className={cx(styles.actions, hasSwapTrail && styles.actionsOverlay)}>{actions}</div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ListRowContext.Provider>
  );
}

function ListRowLeading({ ref, className, children, ...rest }: ListRowSpanSlotProps) {
  return (
    <span ref={ref} className={cx(styles.leading, className)} {...rest}>
      {children}
    </span>
  );
}

function ListRowThumb({ ref, className, children, ...rest }: ListRowSpanSlotProps) {
  return (
    <span ref={ref} className={cx(styles.thumb, className)} {...rest}>
      {children}
    </span>
  );
}

function ListRowContent({ ref, className, children, ...rest }: ListRowSlotProps) {
  return (
    <div ref={ref} className={cx(styles.content, className)} {...rest}>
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
    <div ref={ref} id={resolvedId} className={cx(styles.title, className)} {...rest}>
      {children}
    </div>
  );
}

function ListRowSubtitle({ ref, className, children, ...rest }: ListRowSlotProps) {
  return (
    <div ref={ref} className={cx(styles.subtitle, className)} {...rest}>
      {children}
    </div>
  );
}

function ListRowTrail({ ref, className, children, ...rest }: ListRowSlotProps) {
  const ctx = useContext(ListRowContext);
  return (
    <TrailContext.Provider value={true}>
      <div ref={ref} className={cx(styles.trail, ctx?.hasSwapTrail && styles.trailSwap, className)} {...rest}>
        {children}
      </div>
    </TrailContext.Provider>
  );
}

function ListRowMeta({ ref, className, children, ...rest }: ListRowSlotProps) {
  const ctx = useContext(ListRowContext);
  useLayoutEffect(() => ctx?.registerMeta(), [ctx?.registerMeta]);
  return (
    <div ref={ref} className={cx(styles.meta, ctx?.hasSwapTrail && styles.metaSwappable, className)} {...rest}>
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
      className={cx(
        styles.actions,
        ctx?.hasSwapTrail && (inTrail ? styles.actionsOverlay : styles.actionsRowOverlay),
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function ListRowInsetSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cx(styles.insetSep, className)} role="separator" {...rest} />;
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
