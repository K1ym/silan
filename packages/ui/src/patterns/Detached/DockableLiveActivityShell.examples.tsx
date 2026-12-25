import { useState } from "react";
import { LiveActivityBar, PromptBar, type LiveActivityStepItem } from "../../ai/index.ts";
import { Button, Icon } from "../../components/index.ts";
import {
  DockableLiveActivityShell,
  type DockableLiveActivityMode,
} from "./DockableLiveActivityShell.tsx";

const LIVE_STEPS: readonly LiveActivityStepItem[] = [
  {
    id: "st-1",
    state: "done",
    label: "读取「客厅预算表」当前版本并核对工期约定",
    sourceIcon: { kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> },
  },
  {
    id: "st-2",
    state: "active",
    label: "按你刚改的 28 ㎡ 重算地板与橱柜总价",
  },
  {
    id: "st-3",
    state: "queued",
    label: "补充拆旧费用预留说明并回写动态笔记",
  },
];

export function DockableSameWidthActivityShell() {
  const [dockMode, setDockMode] = useState<DockableLiveActivityMode>("inline_expanded");
  const [paused, setPaused] = useState(false);
  const [promptValue, setPromptValue] = useState("");

  const isInlineExpanded = dockMode === "inline_expanded";
  const canDockRight = true; // Upper layout shells pass false below 1024px

  return (
    <DockableLiveActivityShell
      dockMode={dockMode}
      canDockRight={canDockRight}
      onDockModeChange={setDockMode}
      liveBarSlot={
        <LiveActivityBar
          status="working"
          docked
          paused={paused}
          expanded={isInlineExpanded}
          onExpandedChange={(open) =>
            // Clicking the collapsed bar while docked_right restores inline_expanded gracefully
            setDockMode(open ? "inline_expanded" : "collapsed")
          }
          stepLabel={
            canDockRight && dockMode === "docked_right"
              ? "已在右侧槽位持续展示「客厅装修」进展"
              : "正在整理「客厅装修」3 份报价单"
          }
          expandedTitle="正在整理「客厅装修」3 份报价单"
          elapsedLabel="02:14"
          scopeLabel="仅限「客厅装修」空间 · 切页不中断"
        >
          <LiveActivityBar.Panel
            steps={LIVE_STEPS}
            onStop={() => setPaused((prev) => !prev)}
            onTakeover={() => setPaused(true)}
            onOpenArtifact={() => {}}
          />
        </LiveActivityBar>
      }
      promptBarSlot={
        <PromptBar
          dockedTop
          value={promptValue}
          onValueChange={setPromptValue}
          onSubmit={() => setPromptValue("")}
        >
          <PromptBar.Input placeholder="继续告诉 Silan 下一步安排……" />
          <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
        </PromptBar>
      }
      dockedSlot={
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, lineHeight: "18px", color: "var(--color-text-secondary)" }}>
            厨房报价对比 · 松木工坊 ¥18,400（已核对 2 / 3 步）
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 11.5, color: "var(--color-text-tertiary)" }}>用时 02:14</span>
            <Button size="sm" variant="primary" onClick={() => {}}>
              直达原件
            </Button>
          </div>
        </div>
      }
    />
  );
}
