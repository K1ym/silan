import type { ReactNode } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./ListRow.module.css";

export type ListRowDensity = "compact" | "comfortable";
export type ListRowSurface = "plain" | "card";

export interface ListRowProps {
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
  className?: string;
  children?: ReactNode;
}

export interface ListRowSlotProps {
  className?: string;
  children: ReactNode;
}

function ListRowRoot({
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
}: ListRowProps) {
  const isInteractive = interactive || Boolean(onSelect) || Boolean(href);
  const hasSwapTrail = Boolean(meta) && Boolean(actions);
  const isSelected = selected || current;

  return (
    <div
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
    >
      {href ? (
        <a
          href={href}
          aria-current={current ? "page" : undefined}
          aria-label={actionLabel}
          className={styles.hitOverlay}
          onClick={onSelect}
        />
      ) : onSelect ? (
        <button
          type="button"
          aria-current={current ? "page" : undefined}
          aria-pressed={!current ? selected || undefined : undefined}
          aria-label={actionLabel}
          className={styles.hitOverlay}
          onClick={onSelect}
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
  );
}

function ListRowLeading({ className, children }: ListRowSlotProps) {
  return <span className={cx(styles.leading, className)}>{children}</span>;
}

function ListRowThumb({ className, children }: ListRowSlotProps) {
  return <span className={cx(styles.thumb, className)}>{children}</span>;
}

function ListRowContent({ className, children }: ListRowSlotProps) {
  return <div className={cx(styles.content, className)}>{children}</div>;
}

function ListRowTitle({ className, children }: ListRowSlotProps) {
  return <div className={cx(styles.title, className)}>{children}</div>;
}

function ListRowSubtitle({ className, children }: ListRowSlotProps) {
  return <div className={cx(styles.subtitle, className)}>{children}</div>;
}

function ListRowMeta({ className, children }: ListRowSlotProps) {
  return <div className={cx(styles.meta, className)}>{children}</div>;
}

function ListRowActions({ className, children }: ListRowSlotProps) {
  return <div className={cx(styles.actions, className)}>{children}</div>;
}

function ListRowInsetSeparator({ className }: { className?: string }) {
  return <div className={cx(styles.insetSep, className)} role="separator" />;
}

export const ListRow = Object.assign(ListRowRoot, {
  Root: ListRowRoot,
  Leading: ListRowLeading,
  Thumb: ListRowThumb,
  Content: ListRowContent,
  Title: ListRowTitle,
  Subtitle: ListRowSubtitle,
  Meta: ListRowMeta,
  Actions: ListRowActions,
  InsetSeparator: ListRowInsetSeparator,
});
