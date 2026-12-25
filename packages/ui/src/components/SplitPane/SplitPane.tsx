import type { HTMLAttributes, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import {
  SplitPaneHandle,
  type ThreePaneResult,
  type ThreePaneState,
  reconcileThreePaneWidths,
} from "../../primitives/index.ts";
import styles from "./SplitPane.module.css";

export type { ThreePaneResult, ThreePaneState };

export interface SplitPaneProps extends Omit<HTMLAttributes<HTMLDivElement>, "onResize"> {
  ref?: Ref<HTMLDivElement>;
  /** Accessible name for the WAI-ARIA vertical separator handle. */
  label: string;
  /** Current controlled pane width in px. */
  value: number;
  /** Minimum allowed pane width in px. */
  min: number;
  /** Maximum allowed pane width in px. */
  max: number;
  /** Drag growth axis: "start" for left sidebar, "end" for right artifact pane. */
  direction?: "start" | "end";
  /** Fired on pointer drag (rAF-coalesced) and keyboard Arrow/Home/End resizing. */
  onResize: (nextValue: number) => void;
}

export function computeSplitPaneLayout(
  state: ThreePaneState,
  target: "sidebar" | "artifact",
  desiredWidth: number,
): ThreePaneResult {
  return reconcileThreePaneWidths(state, target, desiredWidth);
}

export function SplitPane({ className, ...props }: SplitPaneProps) {
  return <SplitPaneHandle {...props} className={cx(styles.handle, className)} />;
}
