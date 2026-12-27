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
  ContextWindowRing,
  FeedbackBar,
  Markdown,
  Source,
  SourceContent,
  SourceTrigger,
  Steps,
  StepsContent,
  StepsItem,
  StepsTrigger,
  SystemMessage,
  Tool,
} from "../src/ai/index.ts";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Calendar,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  CollectionView,
  ColorPicker,
  ColorPickerSwatch,
  ContentCard,
  DataTable,
  Editable,
  EditableArea,
  EditableInput,
  EditablePreview,
  Editor,
  EditorContent,
  FileUpload,
  FileUploadDropzone,
  FileUploadTrigger,
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Kanban,
  KanbanBoard,
  KanbanColumn,
  KanbanItem,
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  MorphSurface,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Radio,
  RadioGroup,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  RightInspector,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorInsertCard,
  RightInspectorSection,
  RightInspectorTabs,
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  Slider,
  TagsInput,
  TagsInputInput,
  TagsInputItem,
  TagsInputList,
  TextShimmer,
  Timeline,
  TimelineContent,
  TimelineDot,
  TimelineHeader,
  TimelineItem,
  TimelineTitle,
  Tooltip,
  formatCalendarDate,
} from "../src/components/index.ts";
import { SILAN_ACCENT_PRESETS } from "../src/foundation/index.ts";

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
    expect(container.querySelector('[data-slot="tool"] .rounded-full')).toBeNull();
    expect(screen.getByText(/空间：旅行规划/)).toBeTruthy();
    expect(screen.getByText(/行程天数：5/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看原始参数" })).toBeTruthy();
    expect(formatCalendarDate(new Date(2026, 11, 26))).toBe("2026-12-26");
  });

  it("exposes 7 WCAG-verified theme accent presets (led by Route A pearl-cobalt) and renders expanded Sidebar, RightInspector, ContextWindowRing, SystemMessage, and Dice UI atoms", () => {
    expect(SILAN_ACCENT_PRESETS.map((p) => p.id)).toEqual([
      "pearl-cobalt",
      "obsidian-ink",
      "apple-cobalt",
      "linear-indigo",
      "nordic-teal",
      "editorial-amber",
      "silan-cerulean",
    ]);

    const onTabChange = vi.fn();
    render(
      <Tooltip.Provider>
        <SidebarProvider contained defaultOpen>
          <Sidebar collapsible="icon">
            <SidebarContent>
              <SidebarGroup>
                <SidebarGroupLabel>工作区</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton isActive tooltip="今日概览">
                        <span>今日概览</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            <RightInspector>
              <RightInspectorHeader>
                <RightInspectorTabs
                  value="insert"
                  onValueChange={onTabChange}
                  items={[
                    { id: "insert", label: "插入" },
                    { id: "style", label: "样式" },
                  ]}
                />
              </RightInspectorHeader>
              <RightInspectorBody>
                <RightInspectorSection title="区块">
                  <RightInspectorInsertCard label="子页面" />
                </RightInspectorSection>
              </RightInspectorBody>
            </RightInspector>
            <ContextWindowRing percent={30} usageLabel="38k / 128k" />
            <ContextWindowRing percent={82} usageLabel="105k / 128k" />
            <SystemMessage variant="action">模型上下文已自动整理。</SystemMessage>
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink href="#home">空间</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>周报草稿</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <Slider defaultValue={[45]} />
            <Meter value={62}>
              <MeterLabel>本地索引容量</MeterLabel>
              <MeterTrack>
                <MeterIndicator />
              </MeterTrack>
            </Meter>
            <NumberField defaultValue={3}>
              <NumberFieldGroup>
                <NumberFieldDecrement />
                <NumberFieldInput />
                <NumberFieldIncrement />
              </NumberFieldGroup>
            </NumberField>
            <RadioGroup defaultValue="a">
              <Radio value="a" />
            </RadioGroup>
            <InputOTP maxLength={4}>
              <InputOTPGroup>
                <InputOTPSlot index={0} />
                <InputOTPSlot index={1} />
              </InputOTPGroup>
            </InputOTP>
            <Editable defaultValue="年度旅行计划">
              <EditableArea>
                <EditablePreview />
                <EditableInput />
              </EditableArea>
            </Editable>
            <Timeline activeIndex={0}>
              <TimelineItem>
                <TimelineDot />
                <TimelineContent className="flex flex-col gap-1">
                  <TimelineHeader>
                    <TimelineTitle>提交行程草案</TimelineTitle>
                  </TimelineHeader>
                  <span>已确认车次与住宿</span>
                </TimelineContent>
              </TimelineItem>
            </Timeline>
            <ColorPicker defaultValue="#0066D6" inline>
              <ColorPickerSwatch />
            </ColorPicker>
            <Kanban
              value={{ todo: [{ id: "k1", title: "核对清单" }] }}
              getItemValue={(item) => item.id}
            >
              <KanbanBoard>
                <KanbanColumn value="todo">
                  <KanbanItem value="k1">核对清单</KanbanItem>
                </KanbanColumn>
              </KanbanBoard>
            </Kanban>
          </SidebarInset>
        </SidebarProvider>
      </Tooltip.Provider>,
    );

    expect(screen.getByText("今日概览")).toBeTruthy();
    expect(screen.getByText("子页面")).toBeTruthy();
    expect(screen.getByText("模型上下文已自动整理。")).toBeTruthy();
    expect(screen.getByLabelText(/上下文占用 30%/)).toBeTruthy();
    expect(screen.getByText("82%")).toBeTruthy();
    expect(screen.getByText("年度旅行计划")).toBeTruthy();
    expect(screen.getByText("提交行程草案")).toBeTruthy();
    expect(screen.getByText("核对清单")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "样式" }));
    expect(onTabChange).toHaveBeenCalledWith("style");
  });

  it("renders elevated Card variants, tinted CardFooter, and Craft ContentCard", () => {
    const onOpenDoc = vi.fn();
    render(
      <div>
        <Card variant="elevated">
          <CardHeader>
            <CardTitle>空间同步与保护</CardTitle>
            <CardDescription>本地加密存储与增量快照</CardDescription>
          </CardHeader>
          <CardPanel>自动留存可回滚版本点</CardPanel>
          <CardFooter surface="tinted">
            <span>底栏分舱</span>
          </CardFooter>
        </Card>
        <ContentCard
          tone="mist"
          title="京都秋季 5 日慢逛手册"
          meta="京都秋季旅行 · 刚刚更新"
          preview="清晨 07:30 走岚山竹林与渡月桥。"
          footer={<span>6 篇文档</span>}
          onClick={onOpenDoc}
        />
      </div>,
    );

    const card = screen.getByText("空间同步与保护").closest('[data-slot="card"]');
    const footer = screen.getByText("底栏分舱").closest('[data-slot="card-footer"]');
    const contentCard = screen.getByRole("button", { name: /京都秋季 5 日慢逛手册/ });
    expect(card?.getAttribute("data-variant")).toBe("elevated");
    expect(footer?.getAttribute("data-surface")).toBe("tinted");
    expect(contentCard.getAttribute("data-tone")).toBe("mist");
    fireEvent.click(contentCard);
    expect(onOpenDoc).toHaveBeenCalledTimes(1);
  });

  it("supports Craft CollectionView grouped table collapse, inline add, filter tabs, and gallery/kanban layouts", () => {
    const onItemsChange = vi.fn();
    render(
      <CollectionView
        title="个人知识与资料合集"
        groups={[
          { id: "article", label: "文章", tone: "sage" },
          { id: "book", label: "书籍", tone: "amber" },
          { id: "course", label: "课程", tone: "mist" },
        ]}
        items={[
          {
            id: "1",
            title: "慢思考与长期主义写作指南",
            topic: "个人表达",
            groupId: "article",
            creator: "林清玄",
            status: "done",
          },
          {
            id: "2",
            title: "掌控习惯",
            topic: "效率与复盘",
            groupId: "book",
            creator: "James Clear",
            status: "todo",
          },
        ]}
        onItemsChange={onItemsChange}
      />,
    );

    expect(screen.getByText("慢思考与长期主义写作指南")).toBeTruthy();
    expect(screen.getByText("掌控习惯")).toBeTruthy();

    // Filter to "待开始" hides "done" items
    fireEvent.click(screen.getByRole("tab", { name: "待开始" }));
    expect(screen.queryByText("慢思考与长期主义写作指南")).toBeNull();
    expect(screen.getByText("掌控习惯")).toBeTruthy();

    // Switch back to grouped view and inline-add into "文章" group
    fireEvent.click(screen.getByRole("tab", { name: "按类型分组" }));
    const addBtn = document.querySelector('[data-collection-add="article"]') as HTMLButtonElement;
    expect(addBtn).toBeTruthy();
    fireEvent.click(addBtn);
    const input = screen.getByLabelText("新增文章条目名称");
    fireEvent.change(input, { target: { value: "设计秩序备忘录" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(onItemsChange).toHaveBeenCalledTimes(1);
    const added = onItemsChange.mock.calls[0]?.[0] as { title: string; groupId: string }[];
    expect(added.some((r) => r.title === "设计秩序备忘录" && r.groupId === "article")).toBe(true);

    // Switch to Gallery and Kanban layouts
    fireEvent.click(screen.getByRole("radio", { name: "画廊" }));
    expect(document.querySelector('[data-collection-surface="gallery"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "看板" }));
    expect(document.querySelector('[data-collection-surface="kanban"]')).toBeTruthy();
  });
});
