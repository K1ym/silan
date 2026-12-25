import { useState } from "react";
import { Button, Icon, SegmentedControl } from "../../components/index.ts";
import { PromptBar } from "../PromptBar/PromptBar.tsx";
import {
  LiveActivityBar,
  type LiveActivityDockMode,
  type LiveActivityStatus,
  type LiveActivityStepItem,
} from "./LiveActivityBar.tsx";

const STEPS_BY_STATUS: Readonly<Record<LiveActivityStatus, readonly LiveActivityStepItem[]>> = {
  thinking: [
    {
      id: "s1",
      state: "done",
      label: "读取「客厅预算表」当前版本",
      sourceIcon: { kind: "file_type", label: "笔记", iconNode: <Icon name="file-text" size="xs" /> },
    },
    { id: "s2", state: "active", label: "核对 5 月 12 日笔记中的 6 月 15 日完工期限" },
    { id: "s3", state: "queued", label: "比对 4 份橱柜报价单板材与排期" },
  ],
  working: [
    {
      id: "s1",
      state: "done",
      label: "读取「客厅预算表」当前版本",
      sourceIcon: { kind: "file_type", label: "笔记", iconNode: <Icon name="file-text" size="xs" /> },
    },
    { id: "s2", state: "active", label: "按你刚改的 28 ㎡ 重算地板与橱柜总价" },
    { id: "s3", state: "queued", label: "补充水电增项与拆旧费用提醒" },
  ],
  waiting: [
    { id: "s1", state: "done", label: "扫描「春季备考」中 4 篇读书笔记" },
    { id: "s2", state: "active", label: "等待确认目录整理授权（卡 2）" },
    { id: "s3", state: "queued", label: "按确认范围整理摘要与目录索引" },
  ],
  done: [
    {
      id: "s1",
      state: "done",
      label: "读取「客厅预算表」当前版本",
      sourceIcon: { kind: "file_type", label: "笔记", iconNode: <Icon name="file-text" size="xs" /> },
    },
    { id: "s2", state: "done", label: "核对 4 份报价附件并按 28 ㎡ 重算总价" },
    { id: "s3", state: "done", label: "写入「厨房报价对比」第 4 版" },
  ],
  error: [
    { id: "s1", state: "done", label: "已更新「客厅预算表」与「橱柜对比」" },
    { id: "s2", state: "error", label: "安装费往来邮件查验因网络断开中断" },
    { id: "s3", state: "queued", label: "等待联网后由你决定是否继续" },
  ],
};

const COPY_BY_STATUS: Readonly<Record<LiveActivityStatus, { lip: string; title: string; scope: string }>> = {
  thinking: {
    lip: "思考中 · 梳理「客厅装修」笔记与工期约束",
    title: "正在梳理「客厅装修」约束条件",
    scope: "仅限「客厅装修」空间 · 切页不中断",
  },
  working: {
    lip: "处理中 · 整理「客厅装修」3 份报价单",
    title: "正在整理「客厅装修」报价单",
    scope: "仅限「客厅装修」空间 · 切页不中断",
  },
  waiting: {
    lip: "等待确认 · 修改「春季备考」目录范围",
    title: "等待你确认目录权限范围",
    scope: "仅限「春季备考」空间 · 等待你的决定",
  },
  done: {
    lip: "3 份报价单已整理完成",
    title: "「客厅装修」报价单已整理完成",
    scope: "仅限「客厅装修」空间 · 已保存至原笔记",
  },
  error: {
    lip: "未完成 · 2 份已保存，1 项查验中断",
    title: "整理未全部完成（已保留前 2 项）",
    scope: "仅限「客厅装修」空间 · 未自动重跑",
  },
};

export function UnifiedSameWidthDockedBar() {
  const [status, setStatus] = useState<LiveActivityStatus>("working");
  const [expanded, setExpanded] = useState(true);
  const [paused, setPaused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [dockMode, setDockMode] = useState<LiveActivityDockMode>("inline_expanded");
  const [promptValue, setPromptValue] = useState("");

  const copy = COPY_BY_STATUS[status];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", maxWidth: "100%" }}>
        <div style={{ maxWidth: "100%", overflowX: "auto" }}>
          <SegmentedControl
            size="sm"
            variant="recessed"
            aria-label="切换实时五态"
            value={status}
            onValueChange={(next) => {
              setStatus(next as LiveActivityStatus);
              setPaused(false);
              setDismissed(false);
            }}
          >
            <SegmentedControl.Item value="thinking">思考中</SegmentedControl.Item>
            <SegmentedControl.Item value="working">处理中</SegmentedControl.Item>
            <SegmentedControl.Item value="waiting">等待确认</SegmentedControl.Item>
            <SegmentedControl.Item value="done">已完成</SegmentedControl.Item>
            <SegmentedControl.Item value="error">未完成</SegmentedControl.Item>
          </SegmentedControl>
        </div>

        <Button size="sm" variant="secondary" onClick={() => setExpanded((prev) => !prev)}>
          {expanded ? "收起为 40px 唇条" : "原地展开等宽面板"}
        </Button>

        {dismissed ? (
          <Button size="sm" variant="ghost" onClick={() => setDismissed(false)}>
            恢复已完成条
          </Button>
        ) : null}
      </div>

      <LiveActivityBar.Dock>
        {!dismissed ? (
          <LiveActivityBar
            status={status}
            expanded={expanded}
            onExpandedChange={setExpanded}
            paused={paused}
            stepLabel={copy.lip}
            expandedTitle={copy.title}
            elapsedLabel="00:18"
            scopeLabel={copy.scope}
            dockMode={dockMode}
            onDockModeChange={setDockMode}
            quickAction={
              status === "done"
                ? { label: "打开原件", onClick: () => {} }
                : status === "waiting"
                  ? { label: "去确认", onClick: () => {} }
                  : status === "error"
                    ? { label: "查看回执", onClick: () => {} }
                    : undefined
            }
            onDismiss={status === "done" ? () => setDismissed(true) : undefined}
          >
            <LiveActivityBar.Panel
              steps={STEPS_BY_STATUS[status]}
              onStop={() => setPaused((prev) => !prev)}
              onTakeover={() => setPaused(true)}
              onOpenArtifact={() => {}}
              onJumpApproval={() => {}}
              onViewReceipt={() => {}}
            />
          </LiveActivityBar>
        ) : null}

        <PromptBar
          dockedTop={!dismissed}
          value={promptValue}
          onValueChange={setPromptValue}
          onSubmit={() => {
            setPromptValue("");
            if (status === "done") setDismissed(true);
          }}
        >
          <PromptBar.Input placeholder="继续告诉 Silan 下一步安排……" />
          <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
        </PromptBar>
      </LiveActivityBar.Dock>
    </div>
  );
}
