import { TransitionPanel } from "./transition-panel.tsx";
export function DefaultTransitionPanel() {
  return <TransitionPanel activeIndex={0}>{[<div key="0">概览内容</div>, <div key="1">详情内容</div>]}</TransitionPanel>;
}
