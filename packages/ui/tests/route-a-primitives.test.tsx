import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalCard,
  ArtifactCard,
  DecisionQueue,
  FeedbackBar,
  HumanEditCallout,
  InlineMergeStrip,
  ThinkingLoader,
  ToolGroup,
} from "../src/ai/index.ts";
import {
  ContentCard,
  FloatingFormatToolbar,
  MemoryPlainRow,
  MobileBottomThumbDock,
  MobileCleanHeader,
  ModelKeySetupCard,
  RightInspector,
  RightInspectorBackdropPicker,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorOutline,
  RightInspectorTabs,
  RightInspectorTypographyPicker,
} from "../src/components/index.ts";
import { FourControlsBoundaryBar } from "../src/patterns/index.ts";

afterEach(() => {
  cleanup();
});

describe("Route A · Warm Pearl & Restrained Apple HIG Frosted Primitives", () => {
  it("renders MobileCleanHeader (0 top tabs, frozen SilanLogo) and MobileBottomThumbDock with 4 horizontal thumb tabs + prompt submit", () => {
    const onTabChange = vi.fn();
    const onPromptSubmit = vi.fn();
    const onSettingsClick = vi.fn();

    const { container } = render(
      <div>
        <MobileCleanHeader spaceName="京都秋行" />
        <MobileBottomThumbDock
          defaultActiveTab="chat"
          onTabChange={onTabChange}
          onPromptSubmit={onPromptSubmit}
          onSettingsClick={onSettingsClick}
        />
      </div>,
    );

    expect(container.querySelector('[data-logo-variant="cobalt"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "切换空间：当前为京都秋行" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "文档" }));
    expect(onTabChange).toHaveBeenCalledWith("docs");

    const input = screen.getByPlaceholderText("向 Silan 提问...");
    fireEvent.change(input, { target: { value: "整理岚山茶室营业时间" } });
    fireEvent.submit(input.closest("form")!);
    expect(onPromptSubmit).toHaveBeenCalledWith("整理岚山茶室营业时间");

    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    expect(onSettingsClick).toHaveBeenCalledTimes(1);
  });

  it("renders ContentCard frameless watercolor covers without 3px outer borders, plus FloatingFormatToolbar and C3 RightInspector pickers", () => {
    const onFormat = vi.fn();
    const onAskSilan = vi.fn();
    const onBackdrop = vi.fn();
    const onTypo = vi.fn();

    const { container } = render(
      <div>
        <ContentCard
          cover="sage-wash"
          title="2026 年度意图"
          meta="今日更新 · 3 项"
          preview="保持安静阅读与长期写作节奏"
        />
        <FloatingFormatToolbar
          activeIds={["bold"]}
          onAction={onFormat}
          onAskSilan={onAskSilan}
        />
        <RightInspector variant="floating">
          <RightInspectorHeader>
            <RightInspectorTabs
              variant="segmented"
              value="style"
              onValueChange={() => undefined}
              items={[
                { id: "style", label: "样式" },
                { id: "outline", label: "大纲" },
              ]}
            />
          </RightInspectorHeader>
          <RightInspectorBody>
            <RightInspectorBackdropPicker value="pearl" onValueChange={onBackdrop} />
            <RightInspectorTypographyPicker value="sans" onValueChange={onTypo} />
            <RightInspectorOutline
              activeId="s1"
              items={[
                { id: "s1", label: "岚山竹林晨步", level: 1 },
                { id: "s2", label: "天龙寺庭院", level: 2 },
              ]}
            />
          </RightInspectorBody>
        </RightInspector>
      </div>,
    );

    expect(container.querySelector('[data-slot="content-card-cover"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "斜体" }));
    expect(onFormat).toHaveBeenCalledWith("italic");
    fireEvent.click(screen.getByRole("button", { name: "问 Silan" }));
    expect(onAskSilan).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("radio", { name: "温润宣纸" }));
    expect(onBackdrop).toHaveBeenCalledWith("warm");
    fireEvent.click(screen.getByRole("radio", { name: /书刊衬线/ }));
    expect(onTypo).toHaveBeenCalledWith("serif");
  });

  it("renders ModelKeySetupCard, MemoryPlainRow, ThinkingLoader, ToolGroup, FeedbackBar stepper/chips, ApprovalCard slip, HumanEditCallout, InlineMergeStrip, and DecisionQueue", () => {
    const onDeleteMemory = vi.fn();
    const onApproveSlip = vi.fn();
    const onUndoSlip = vi.fn();
    const onVersion = vi.fn();
    const onFeedback = vi.fn();

    const { rerender } = render(
      <div>
        <ArtifactCard
          title="冬季刊印制计划"
          actionLabel="打开 →"
        />
        <ModelKeySetupCard />
        <MemoryPlainRow
          content="偏好简洁的行程表，预留午后步行时间"
          meta="来自京都秋行 · 12月24日"
          onDelete={onDeleteMemory}
        />
        <ThinkingLoader status="thinking" />
        <ThinkingLoader status="settled" elapsedSeconds={3} />
        <ToolGroup
          totalDurationLabel="0.6s"
          items={[
            { type: "核对天龙寺周一开放时间", state: "output-available", durationLabel: "0.2s" },
            { type: "查询筛月料理午市席位", state: "output-available", durationLabel: "0.4s" },
          ]}
        />
        <FeedbackBar
          version={2}
          totalVersions={3}
          onVersionChange={onVersion}
          onFeedbackSubmit={onFeedback}
        />
        <ApprovalCard
          variant="slip"
          floating
          fiberId="slip-1"
          decisionState="pending"
          horizon={{ kind: "once_this_turn" }}
          question="同步修改至本地目录"
          onApprove={onApproveSlip}
          onReject={() => undefined}
          onUndo={onUndoSlip}
        />
        <HumanEditCallout>11:30 哲学之道 — 红叶水岸慢步</HumanEditCallout>
        <InlineMergeStrip
          variant="inline"
          agentText="Silan 建议补充岚山渡月桥傍晚散步"
        />
        <DecisionQueue
          items={[
            {
              id: "q1",
              question: "午餐席位偏好",
              options: [
                { id: "garden", label: "庭院席", recommended: true },
                { id: "indoor", label: "室内席" },
              ],
            },
          ]}
        />
        <FourControlsBoundaryBar
          actions={[
            {
              kind: "forget",
              label: "彻底遗忘",
              timingBadge: "不可逆",
              effectSummary: "永久移除该条记录",
              boundaryNote: "不可恢复",
              enabled: true,
              onTrigger: () => undefined,
            },
          ]}
        />
      </div>,
    );

    expect(screen.getByText("打开")).toBeTruthy();
    expect(screen.queryByText("打开 →")).toBeNull();
    expect(screen.getByText("尚未保存密钥 · 仅加密存储于本机保险库")).toBeTruthy();
    expect(screen.getByText("安全聚焦取消")).toBeTruthy();
    expect(screen.getByText("已思考 3s")).toBeTruthy();
    expect(screen.getByText("已调用 2 项工具")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "室内席" }));
    expect(screen.getByRole("button", { name: "室内席" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "庭院席" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "删除这条记忆" }));
    expect(onDeleteMemory).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "上一版回复" }));
    expect(onVersion).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole("button", { name: "待改进" }));
    fireEvent.click(screen.getByRole("button", { name: "篇幅偏长" }));
    expect(onFeedback).toHaveBeenCalledWith("篇幅偏长");

    fireEvent.click(screen.getByRole("button", { name: "合并两版" }));
    expect(screen.getByText("已合并两版内容并保留你的手改细节")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "允许本次" }));
    expect(onApproveSlip).toHaveBeenCalledTimes(1);

    rerender(
      <ApprovalCard
        variant="slip"
        fiberId="slip-1"
        decisionState="settled"
        horizon={{ kind: "once_this_turn" }}
        question="同步修改至本地目录"
        settledSummary="已保存 2 处修改至工作室笔记"
        onApprove={onApproveSlip}
        onReject={() => undefined}
        onUndo={onUndoSlip}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "撤回" }));
    expect(onUndoSlip).toHaveBeenCalledTimes(1);
  });
});
