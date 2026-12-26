import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
  Composer,
  ComposerActions,
  ComposerInput,
  ComposerSubmit,
  FeedbackBar,
  Markdown,
  Source,
  SourceContent,
  SourceTrigger,
  Steps,
  StepsContent,
  StepsItem,
  StepsTrigger,
  Tool,
} from "../src/ai/index.ts";
import {
  Calendar,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  DataTable,
  Editor,
  EditorContent,
  FileUpload,
  FileUploadDropzone,
  FileUploadTrigger,
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
  MorphSurface,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  TagsInput,
  TagsInputInput,
  TagsInputItem,
  TagsInputList,
  TextShimmer,
  formatCalendarDate,
} from "../src/components/index.ts";

afterEach(cleanup);

describe("Plan A upstream MIT kits (coss ui + Dice UI + prompt-kit + Streamdown + Motion)", () => {
  it("renders coss Card, Frame, Calendar, DataTable, and ResizablePanelGroup", () => {
    render(
      <div>
        <Card>
          <CardHeader>
            <CardTitle>空间摘要</CardTitle>
            <CardDescription>冷润矿物灰纸面卡片</CardDescription>
          </CardHeader>
          <CardPanel>已完成资料归档</CardPanel>
        </Card>
        <Frame>
          <FrameHeader>
            <FrameTitle>集合分组</FrameTitle>
          </FrameHeader>
          <FramePanel>条目内容</FramePanel>
        </Frame>
        <Calendar mode="single" selected={new Date(2026, 11, 26)} />
        <DataTable
          columns={[{ accessorKey: "title", header: "标题" }]}
          data={[{ title: "今日晨间计划" }]}
        />
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel defaultSize={40}>左栏</ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={60}>主栏</ResizablePanel>
        </ResizablePanelGroup>
      </div>,
    );

    expect(screen.getByText("空间摘要")).toBeTruthy();
    expect(screen.getByText("集合分组")).toBeTruthy();
    expect(screen.getByText("今日晨间计划")).toBeTruthy();
    expect(screen.getByText("主栏")).toBeTruthy();
  });

  it("renders Dice UI Base UI Editor (Tiptap v3 Markdown), FileUpload, and TagsInput", () => {
    render(
      <div>
        <Editor format="markdown" defaultValue={"# 今日动态笔记\n\n保持清晰与克制。"}>
          <EditorContent className="silan-editor-prose" />
        </Editor>
        <FileUpload>
          <FileUploadDropzone>
            <FileUploadTrigger>选择附件</FileUploadTrigger>
          </FileUploadDropzone>
        </FileUpload>
        <TagsInput defaultValue={["设计系统", "Craft"]}>
          <TagsInputList>
            <TagsInputItem value="设计系统">设计系统</TagsInputItem>
            <TagsInputItem value="Craft">Craft</TagsInputItem>
            <TagsInputInput placeholder="新增标签" />
          </TagsInputList>
        </TagsInput>
      </div>,
    );

    expect(screen.getByText("今日动态笔记")).toBeTruthy();
    expect(screen.getByText("选择附件")).toBeTruthy();
    expect(screen.getByText("设计系统")).toBeTruthy();
  });

  it("renders prompt-kit ChainOfThought, Steps, Tool, FeedbackBar, Streamdown Markdown, and coss Composer", () => {
    const onHelpful = vi.fn();
    render(
      <div>
        <ChainOfThought>
          <ChainOfThoughtStep defaultOpen>
            <ChainOfThoughtTrigger>分析本地文档索引</ChainOfThoughtTrigger>
            <ChainOfThoughtContent>
              <ChainOfThoughtItem>找到 3 篇关联笔记</ChainOfThoughtItem>
            </ChainOfThoughtContent>
          </ChainOfThoughtStep>
        </ChainOfThought>
        <Steps defaultOpen>
          <StepsTrigger>已完成 2 步检索</StepsTrigger>
          <StepsContent>
            <StepsItem>核对冷链报价单</StepsItem>
          </StepsContent>
        </Steps>
        <Tool
          toolPart={{
            type: "read_notes",
            state: "output-available",
            input: { folder: "春季备货" },
            output: { count: 3 },
          }}
        />
        <Markdown>{"## 整理结论\n\n已合并 **3 份供应商报价**，支持 CJK 流式排版。"}</Markdown>
        <FeedbackBar title="这段总结有帮助吗？" onHelpful={onHelpful} />
        <Composer>
          <ComposerInput placeholder="输入指令…" />
          <ComposerActions>
            <ComposerSubmit />
          </ComposerActions>
        </Composer>
      </div>,
    );

    expect(screen.getByText("分析本地文档索引")).toBeTruthy();
    expect(screen.getByText("核对冷链报价单")).toBeTruthy();
    expect(screen.getByText("整理结论")).toBeTruthy();
    expect(screen.getByText("这段总结有帮助吗？")).toBeTruthy();
  });

  it("renders Motion TextShimmer and interactive SmoothUI MorphSurface", () => {
    const onSubmit = vi.fn();
    render(
      <div>
        <TextShimmer>正在整理资料…</TextShimmer>
        <MorphSurface triggerLabel="快速记录" onSubmit={onSubmit} />
      </div>,
    );

    expect(screen.getByText("正在整理资料…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "快速记录" }));
    const box = screen.getByPlaceholderText(/写下一条想法/);
    fireEvent.change(box, { target: { value: "明早 8 点确认冷链到货" } });
    fireEvent.click(screen.getByRole("button", { name: "记录" }));
    expect(onSubmit).toHaveBeenCalledWith("明早 8 点确认冷链到货");
  });

  it("renders local-first Source with zero external favicon fetches, localized Tool, and timezone-safe formatCalendarDate", () => {
    const { container } = render(
      <div>
        <Source href="#local-note">
          <SourceTrigger label="1 · 京都红叶季行程.md" showFavicon />
          <SourceContent
            sourceLabel="本地文档"
            title="京都红叶季行程.md"
            description="岚山与东山 5 日慢逛路线"
          />
        </Source>
        <Tool
          defaultOpen
          toolPart={{
            type: "检索本地行程文档",
            state: "output-available",
            input: { 空间: "旅行规划" },
            output: { 行程天数: 5 },
          }}
        />
      </div>,
    );

    expect(container.innerHTML).not.toContain("google.com/s2/favicons");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.getByText("输入")).toBeTruthy();
    expect(screen.getByText("输出")).toBeTruthy();
    expect(formatCalendarDate(new Date(2026, 11, 26))).toBe("2026-12-26");
  });
});
