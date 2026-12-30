import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, PaperBlockEditor, SilanDock, type PaperBlockItem } from "../src/index.ts";

MotionGlobalConfig.skipAnimations = true;

afterEach(() => {
  cleanup();
});

describe("@silan/ui SilanDock", () => {
  it("renders bottom pill and expands into upward sheet with context and approval actions", () => {
    const onModeChange = vi.fn();
    const onDecideApproval = vi.fn();

    const { rerender } = render(
      <SilanDock
        mode="pill"
        onModeChange={onModeChange}
        status="waiting"
        statusSummary="有操作待确认"
        contextLabel="当前笔记 · 冬季刊打样"
        contextAttached
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[]}
        tasks={[]}
        onSubmit={() => {}}
      />,
    );

    expect(screen.getByText("有操作待确认")).toBeTruthy();

    rerender(
      <SilanDock
        mode="sheet"
        onModeChange={onModeChange}
        status="waiting"
        statusSummary="有操作待确认"
        contextLabel="当前笔记 · 冬季刊打样"
        contextAttached
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[]}
        tasks={[]}
        activeApproval={{
          id: "fib_1",
          title: "准备写入文档改动",
          summary: "将新增一段给印厂的邮件草稿，原手改段落保持不变。",
          scopeText: "仅限当前空间本篇笔记，不外发邮件。",
          status: "pending",
        }}
        onSubmit={() => {}}
        onDecideApproval={onDecideApproval}
      />,
    );

    expect(screen.getByText("准备写入文档改动")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "允许本次操作" }));
    expect(onDecideApproval).toHaveBeenCalledWith("fib_1", true, undefined);
  });

  it("switches to work queue tab in docked mode and shows device, honest cost, and stale warning", () => {
    render(
      <SilanDock
        mode="docked"
        onModeChange={() => {}}
        status="running"
        contextAttached={false}
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[]}
        tasks={[
          {
            id: "t_1",
            title: "整理报价核对",
            status: "running",
            deviceLabel: "本机",
            costLabel: "费用未知",
            staleSourceNotice: "原稿已更新至第 4 版，此子任务基于旧版本。",
          },
        ]}
        onSubmit={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /工作队列/ }));
    expect(screen.getByText("执行位置：本机")).toBeTruthy();
    expect(screen.getByText("费用：费用未知")).toBeTruthy();
    expect(screen.getByText(/基于旧版本/)).toBeTruthy();
  });

  it("renders prompt-kit ReasoningTrace, ToolTrace, and SourceCitations inside SilanDock page stream", () => {
    render(
      <SilanDock
        mode="page"
        onModeChange={() => {}}
        status="done"
        contextAttached
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[
          { id: "u1", role: "user", content: "核对周一打样安排" },
          {
            id: "a1",
            role: "assistant",
            content: "已核对完毕，建议按周一上午 10:00 排期推进。",
            thinking: "比对当前笔记第 4 版与历史纸张档案中的克重要求。",
            thinkingDurationMs: 2400,
            toolCalls: [
              {
                callId: "tc_1",
                toolName: "read_note",
                status: "ok",
                durationMs: 120,
                effectClass: "pure_read",
                arguments: { noteId: "note_proofing" },
                outputPreview: "已读取 5 个内容块",
              },
            ],
            citations: [
              {
                id: "cit_1",
                title: "冬季刊打样与印厂核对",
                scope: "当前空间",
                evidenceQuote: "打样时间顺延至下周一上午 10:00",
              },
            ],
          },
        ]}
        tasks={[]}
        onSubmit={() => {}}
      />,
    );

    expect(screen.getByText("已思考 2.4 秒")).toBeTruthy();
    expect(screen.getByText("读取动态笔记")).toBeTruthy();
    expect(screen.getByText("120ms")).toBeTruthy();
    expect(screen.getByText("冬季刊打样与印厂核对")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /已思考 2\.4 秒/ }));
    expect(screen.getByText(/比对当前笔记第 4 版/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /读取动态笔记/ }));
    expect(screen.getByText("已读取 5 个内容块")).toBeTruthy();
  });
});

describe("@silan/ui PaperBlockEditor", () => {
  it("renders table and interactive surface blocks intact alongside human paragraphs", () => {
    const blocks: PaperBlockItem[] = [
      { id: "b1", kind: "paragraph", headingLevel: null, content: "周一打样日期已改为 11 月 16 日。", author: "user" },
      { id: "b2", kind: "table", headingLevel: null, content: "| 项目 | 金额 |\n| --- | --- |\n| 纸张 | 3200 |", author: "user" },
      {
        id: "b3",
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({
          schemaVersion: 1,
          title: "印厂报价计算器",
          summary: "按印数实时测算单本成本",
          fields: [{ id: "qty", label: "印数", type: "number", value: 500 }],
        }),
        author: "silan",
      },
    ];

    render(
      <PaperBlockEditor
        title="冬季刊打样"
        onTitleChange={() => {}}
        blocks={blocks}
        onChangeBlock={() => {}}
        onAddBlock={() => {}}
        onDeleteBlock={() => {}}
      />,
    );

    expect(screen.getByText("周一打样日期已改为 11 月 16 日。")).toBeTruthy();
    expect(screen.getByText("3200")).toBeTruthy();
    expect(screen.getByText("印厂报价计算器")).toBeTruthy();
  });
});

describe("@silan/ui Button semantic token merge", () => {
  it("preserves foreground color classes alongside custom font-size scale tokens", () => {
    render(
      <>
        <Button variant="solid" size="sm">新建笔记</Button>
        <Button variant="primary" size="xs">允许本次操作</Button>
      </>,
    );

    const solidBtn = screen.getByRole("button", { name: "新建笔记" });
    expect(solidBtn.className).toContain("text-solid-fg");
    expect(solidBtn.className).toContain("text-caption");

    const primaryBtn = screen.getByRole("button", { name: "允许本次操作" });
    expect(primaryBtn.className).toContain("text-accent-fg");
    expect(primaryBtn.className).toContain("text-micro");
  });
});
