import { cx } from "../../foundation/index.ts";
import {
  SplitPaneHandle,
  type SplitPaneHandleProps,
  type ThreePaneResult,
  type ThreePaneState,
  reconcileThreePaneWidths,
} from "../../primitives/index.ts";
import styles from "./SplitPane.module.css";

export type { ThreePaneResult, ThreePaneState };

export interface SplitPaneProps extends SplitPaneHandleProps {}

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
