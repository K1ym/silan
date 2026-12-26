import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ArtifactCard,
  DiffPreview,
  ModelSelector,
  VoiceRecorderBar,
} from "../src/ai/index.ts";
import {
  AttachmentGallery,
  CollectionView,
  CopyField,
  DatePicker,
  DateRangePicker,
  DocumentOutline,
  FilterBar,
  FloatingDock,
  PageHeader,
  PropertyList,
  QuotaMeter,
  SecretField,
  SettingsRow,
  Stepper,
  Switch,
  TopBar,
  TreeView,
} from "../src/components/index.ts";

afterEach(cleanup);

describe("v2.6 Form & Settings Atoms", () => {
  it("DatePicker & DateRangePicker open popover and apply quick presets", () => {
    const onDate = vi.fn();
    render(
      <div>
        <DatePicker referenceDate={new Date(2026, 11, 26)} onValueChange={onDate} />
        <DateRangePicker referenceDate={new Date(2026, 11, 26)} />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "选择日期" }));
    fireEvent.click(screen.getByRole("button", { name: "今天" }));
    expect(onDate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "选择日期" }).textContent).toContain("2026-12-26");

    fireEvent.click(screen.getByRole("button", { name: "选择日期区间" }));
    fireEvent.click(screen.getByRole("button", { name: "近 7 天" }));
    expect(screen.getByRole("button", { name: "选择日期区间" }).textContent).toContain("2026-12-20");
  });

  it("Stepper renders horizontal/vertical states and handles step clicks", () => {
    const onChange = vi.fn();
    render(
      <Stepper
        activeIndex={1}
        onStepChange={onChange}
        steps={[
          { id: "s1", title: "选择快照", content: <div>步骤一内容</div> },
          { id: "s2", title: "校验密钥", content: <div>步骤二内容</div> },
          { id: "s3", title: "完成恢复", content: <div>步骤三内容</div> },
        ]}
      />,
    );
    expect(screen.getByText("步骤二内容")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /完成恢复/ }));
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it("SettingsRow & PropertyList render structured key-value settings", () => {
    render(
      <div>
        <SettingsRow
          title="自动本地快照"
          description="每晚自动归档增量文档"
          control={<Switch checked onCheckedChange={() => {}} aria-label="自动本地快照" />}
        />
        <PropertyList
          items={[
            { id: "p1", label: "加密协议", value: "AES-256-GCM", mono: true },
            { id: "p2", label: "空间数量", value: "5 个" },
          ]}
        />
      </div>,
    );
    expect(screen.getByText("自动本地快照")).toBeTruthy();
    expect(screen.getByText("AES-256-GCM")).toBeTruthy();
  });

  it("FilterBar adds, removes and resets filter chips", () => {
    const onChange = vi.fn();
    render(
      <FilterBar
        fields={[
          {
            key: "space",
            label: "空间",
            options: [
              { value: "travel", label: "旅行计划" },
              { value: "reading", label: "阅读摘录" },
            ],
          },
        ]}
        defaultValue={[{ key: "space", value: "travel" }]}
        onValueChange={onChange}
      />,
    );
    expect(screen.getByText("旅行计划")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "阅读摘录" }));
    expect(onChange).toHaveBeenLastCalledWith([
      { key: "space", value: "travel" },
      { key: "space", value: "reading" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("SecretField masks by default, toggles reveal, and CopyField triggers copy callback", () => {
    const onCopy = vi.fn();
    render(
      <div>
        <SecretField defaultValue="sk-silan-9912abcd" readOnly onCopy={onCopy} />
        <CopyField value="PAIR-4829-K2M1" onCopy={onCopy} />
      </div>,
    );
    expect(screen.queryByText("sk-silan-9912abcd")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "显示密钥" }));
    expect(screen.getByText("sk-silan-9912abcd")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    expect(onCopy).toHaveBeenCalledWith("PAIR-4829-K2M1");
  });

  it("QuotaMeter renders progressbar, segments and high-usage warning", () => {
    render(
      <QuotaMeter
        label="自主执行预算"
        usedLabel="82%"
        totalLabel="100%"
        percent={82}
        segments={[
          { id: "a", label: "常规检索", percent: 50, valueLabel: "50%", tone: "primary" },
          { id: "b", label: "长文整理", percent: 32, valueLabel: "32%", tone: "secondary" },
        ]}
      />,
    );
    const bar = screen.getByRole("progressbar", { name: "自主执行预算" });
    expect(bar.getAttribute("aria-valuenow")).toBe("82");
    expect(screen.getByText("用量偏高")).toBeTruthy();
    expect(screen.getByText("常规检索")).toBeTruthy();
  });
});

describe("v2.6 Navigation & Advanced Atoms", () => {
  it("TopBar & PageHeader fire breadcrumb and search actions", () => {
    const onSearch = vi.fn();
    const onRoot = vi.fn();
    render(
      <div>
        <TopBar
          breadcrumbs={[
            { id: "root", label: "全部文档", onClick: onRoot },
            { id: "leaf", label: "京都行程" },
          ]}
          onSearchClick={onSearch}
        />
        <PageHeader title="个人空间" description="所有资料默认离线保存" />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "全部文档" }));
    expect(onRoot).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /快速打开/ }));
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("DocumentOutline marks active item and handles jump selection", () => {
    const onSelect = vi.fn();
    render(
      <DocumentOutline
        activeId="h1"
        onSelect={onSelect}
        items={[
          { id: "h1", label: "一、本周复盘", level: 1 },
          { id: "h2", label: "咖啡馆子页", level: 2, kind: "subpage" },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "一、本周复盘" }).getAttribute("aria-current")).toBe("location");
    fireEvent.click(screen.getByRole("button", { name: "咖啡馆子页" }));
    expect(onSelect).toHaveBeenCalledWith("h2");
  });

  it("FloatingDock hides when count=0 and triggers batch actions when count>0", () => {
    const onArchive = vi.fn();
    const onClear = vi.fn();
    const { rerender } = render(
      <FloatingDock count={0} actions={[{ id: "a", label: "归档", onClick: onArchive }]} />,
    );
    expect(screen.queryByRole("toolbar", { name: "批量操作栏" })).toBeNull();

    rerender(
      <FloatingDock
        count={2}
        actions={[{ id: "a", label: "归档", onClick: onArchive }]}
        onClear={onClear}
      />,
    );
    expect(screen.getByText("已选 2 项")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("TreeView expands/collapses folders and selects leaf nodes", () => {
    const onSelect = vi.fn();
    render(
      <TreeView
        nodes={[
          {
            id: "f1",
            label: "旅行空间",
            children: [{ id: "d1", label: "岚山步行计划" }],
          },
        ]}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByText("岚山步行计划")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开 旅行空间" }));
    fireEvent.click(screen.getByText("岚山步行计划"));
    expect(onSelect).toHaveBeenCalledWith("d1");
  });

  it("AttachmentGallery opens lightbox preview and cycles items", () => {
    render(
      <AttachmentGallery
        items={[
          { id: "1", name: "路线图.png", kind: "image", sizeLabel: "1.2 MB" },
          { id: "2", name: "预算表.xlsx", kind: "sheet", sizeLabel: "64 KB" },
        ]}
      />,
    );
    fireEvent.click(screen.getByText("路线图.png"));
    expect(screen.getByRole("button", { name: "下一个附件" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一个附件" }));
    expect(screen.getByText("2 / 2 · 方向键切换 · Esc 关闭")).toBeTruthy();
  });
});

describe("v2.6 AI Native Atoms & CollectionView Upgrades", () => {
  it("DiffPreview toggles inline/split view and records hunk decisions", () => {
    const onDecision = vi.fn();
    render(
      <DiffPreview
        hunks={[
          {
            id: "h1",
            heading: "路线时间调整",
            beforeLines: ["09:30 出发"],
            afterLines: ["07:15 错峰出发"],
          },
        ]}
        onDecision={onDecision}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "双栏" }));
    expect(screen.getByText("建议修订")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "采纳修改" }));
    expect(onDecision).toHaveBeenCalledWith("h1", "accepted");
    expect(screen.getByText("已采纳修改")).toBeTruthy();
  });

  it("VoiceRecorderBar toggles recording, paused and completed states", () => {
    const onFinish = vi.fn();
    render(
      <VoiceRecorderBar
        defaultStatus="recording"
        durationSeconds={65}
        transcript="整理周五家庭采买清单"
        onFinish={onFinish}
      />,
    );
    expect(screen.getByText("01:05")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "暂停录音" }));
    expect(screen.getByText("已暂停录音")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "完成并生成纪要" }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(screen.getByText("已完成语音纪要")).toBeTruthy();
  });

  it("ArtifactCard & ModelSelector fire open and executor selection callbacks", () => {
    const onOpen = vi.fn();
    const onModel = vi.fn();
    render(
      <div>
        <ArtifactCard title="京都 5 日行程草案" kind="plan" onOpen={onOpen} />
        <ModelSelector defaultValue="s2-local" onValueChange={onModel} />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: /京都 5 日行程草案/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "选择执行器" }));
    fireEvent.click(screen.getByText("Claude Code"));
    expect(onModel).toHaveBeenCalledWith("claude-code");
  });

  it("CollectionView supports column sorting, inline tag group cycling, and custom + view tab", () => {
    const onItemsChange = vi.fn();
    render(
      <CollectionView
        title="阅读清单"
        groups={[
          { id: "article", label: "文章", tone: "sage" },
          { id: "book", label: "书籍", tone: "amber" },
        ]}
        items={[
          { id: "i1", title: "乙篇笔记", topic: "设计", groupId: "article", creator: "A", status: "done" },
          { id: "i2", title: "甲篇笔记", topic: "产品", groupId: "article", creator: "B", status: "todo" },
        ]}
        onItemsChange={onItemsChange}
      />,
    );

    // Sort by title
    fireEvent.click(screen.getByRole("button", { name: /标题/ }));
    // Cycle inline tag from article -> book
    const tagButtons = screen.getAllByTitle("点击原地切换类型分组");
    fireEvent.click(tagButtons[0]!);
    expect(onItemsChange).toHaveBeenCalledTimes(1);
    const updated = onItemsChange.mock.calls[0]?.[0] as Array<{ id: string; groupId: string }>;
    expect(updated.some((item) => item.groupId === "book")).toBe(true);
    // Add custom '+' view tabs ("已整理" then "进行中")
    fireEvent.click(screen.getByRole("button", { name: "新建已整理筛选视图" }));
    expect(screen.getByText("已整理")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建进行中筛选视图" }));
    expect(screen.getByText("进行中")).toBeTruthy();
    // Switch back to grouped tab and verify Gallery renders grouped sections
    fireEvent.click(screen.getByRole("tab", { name: "按类型分组" }));
    fireEvent.click(screen.getByRole("radio", { name: "画廊" }));
    expect(document.querySelectorAll("[data-collection-gallery-group]").length).toBeGreaterThan(0);
  });
});
