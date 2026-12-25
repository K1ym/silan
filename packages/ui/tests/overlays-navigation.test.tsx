import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  Badge,
  Button,
  ContextMenu,
  Dialog,
  Field,
  Icon,
  IconButton,
  ListRow,
  Menu,
  Popover,
  Select,
  StatusDot,
  Tabs,
  Tooltip,
} from "../src/components/index.ts";

afterEach(cleanup);

describe("Select, Menu, ContextMenu, Popover & Tooltip", () => {
  it("integrates Select.Trigger with FieldContext, updates selection, and closes on Esc with focus restore", async () => {
    const onValueChange = vi.fn();
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <Field.Root invalid>
        <Field.Label>有效期限</Field.Label>
        <Select.Root defaultValue="once" onValueChange={onValueChange}>
          <Select.Trigger ref={triggerRef} triggerVariant="inline-ghost" tone="accent" data-testid="sel-trig">
            <Select.Value />
          </Select.Trigger>
          <Select.Portal>
            <Select.Content>
              <Select.Item value="once">仅限本次</Select.Item>
              <Select.Item value="7d">7 天内有效</Select.Item>
            </Select.Content>
          </Select.Portal>
        </Select.Root>
        <Field.Error>请选择长期或单次期限</Field.Error>
      </Field.Root>,
    );

    const trigger = screen.getByRole("combobox", { name: "有效期限" });
    expect(triggerRef.current).toBe(trigger);
    expect(trigger.getAttribute("data-trigger-variant")).toBe("inline-ghost");
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    const err = screen.getByRole("alert");
    expect(trigger.getAttribute("aria-describedby")).toBe(err.id);

    // Open and close via Esc -> focus returns to trigger
    fireEvent.click(trigger);
    await screen.findByRole("option", { name: "7 天内有效" });
    fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("option", { name: "7 天内有效" })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    // Re-open and select an option
    fireEvent.click(trigger);
    const opt = await screen.findByRole("option", { name: "7 天内有效" });
    fireEvent.pointerDown(opt);
    fireEvent.click(opt);
    expect(onValueChange).toHaveBeenCalledWith("7d");
  });

  it("renders Menu CheckboxItem, RadioGroup, Submenu, danger isolation, and Esc focus restore", async () => {
    const onDelete = vi.fn();
    const onPinnedChange = vi.fn();
    const onSortChange = vi.fn();
    const onExportPdf = vi.fn();
    render(
      <Menu.Root>
        <Menu.Trigger render={<Button variant="secondary">打开菜单</Button>} />
        <Menu.Portal>
          <Menu.Content>
            <Menu.CheckboxItem defaultChecked={false} onCheckedChange={onPinnedChange}>
              置顶此笔记
            </Menu.CheckboxItem>
            <Menu.RadioGroup defaultValue="recent" onValueChange={onSortChange}>
              <Menu.RadioItem value="recent">按最近更新</Menu.RadioItem>
              <Menu.RadioItem value="name">按名称排序</Menu.RadioItem>
            </Menu.RadioGroup>
            <Menu.Sub>
              <Menu.SubTrigger>导出格式</Menu.SubTrigger>
              <Menu.SubContent>
                <Menu.Item onSelect={onExportPdf}>导出为 PDF</Menu.Item>
              </Menu.SubContent>
            </Menu.Sub>
            <Menu.Separator />
            <Menu.Item tone="danger" onSelect={onDelete}>
              彻底遗忘此条目
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>,
    );

    const trigger = screen.getByRole("button", { name: "打开菜单" });
    fireEvent.click(trigger);
    const checkbox = await screen.findByRole("menuitemcheckbox", { name: "置顶此笔记" });
    fireEvent.click(checkbox);
    expect(onPinnedChange).toHaveBeenCalledWith(true);

    // MenuCheckboxItem keeps menu open by default; select RadioItem directly
    const radioName = await screen.findByRole("menuitemradio", { name: "按名称排序" });
    fireEvent.click(radioName);
    expect(onSortChange).toHaveBeenCalledWith("name");

    // Check SubTrigger & Esc focus restore (re-open if closed)
    if (!screen.queryByRole("menuitem", { name: "导出格式" })) {
      fireEvent.click(trigger);
    }
    const subTrigger = await screen.findByRole("menuitem", { name: "导出格式" });
    expect(subTrigger.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.keyDown(subTrigger, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "导出格式" })).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });

    // Re-open and test danger item
    fireEvent.click(trigger);
    const dangerItem = await screen.findByRole("menuitem", { name: "彻底遗忘此条目" });
    expect(dangerItem.getAttribute("data-tone")).toBe("danger");
    fireEvent.click(dangerItem);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("renders ContextMenu on right-click with danger item isolation and fires onSelect", async () => {
    const onDelete = vi.fn();
    render(
      <ContextMenu.Root>
        <ContextMenu.Trigger data-testid="ctx-area">右键目标区域</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content>
            <ContextMenu.Item>在侧栏打开</ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item tone="danger" onSelect={onDelete}>
              移除此笔记
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>,
    );

    fireEvent.contextMenu(screen.getByTestId("ctx-area"));
    const danger = await screen.findByRole("menuitem", { name: "移除此笔记" });
    expect(danger.getAttribute("data-tone")).toBe("danger");
    fireEvent.click(danger);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("opens/closes solid Popover via Esc restoring focus and exposes Popover.Bar role=toolbar + aria-label", async () => {
    const barRef = createRef<HTMLDivElement>();
    render(
      <>
        <Popover.Root>
          <Popover.Trigger render={<Button variant="secondary">查看来源</Button>} />
          <Popover.Portal>
            <Popover.Content>
              <Popover.Title>记忆引用</Popover.Title>
              <Popover.Description>来自 5 月 12 日笔记</Popover.Description>
              <Popover.Close render={<Button size="sm">关闭</Button>} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Popover.Bar ref={barRef} aria-label="选中文本微操作栏">
          <IconButton aria-label="加粗" size="sm">
            <Icon name="bold" size="xs" />
          </IconButton>
          <Popover.BarSeparator />
          <IconButton aria-label="斜体" size="sm">
            <Icon name="italic" size="xs" />
          </IconButton>
        </Popover.Bar>
      </>,
    );

    const toolbar = screen.getByRole("toolbar", { name: "选中文本微操作栏" });
    expect(barRef.current).toBe(toolbar);

    const trigger = screen.getByRole("button", { name: "查看来源" });
    fireEvent.click(trigger);
    expect(await screen.findByText("记忆引用")).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByText("记忆引用")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("renders Tooltip inheriting Tooltip.Provider delay, works on aria-disabled IconButton, and dismisses on Esc", async () => {
    render(
      <Tooltip.Provider delay={0} timeout={300}>
        <IconButton aria-label="导出文档" aria-disabled="true" tooltip="请先保存修改后再导出" shortcut="⌘E">
          <Icon name="download" size="sm" />
        </IconButton>
      </Tooltip.Provider>,
    );

    const btn = screen.getByRole("button", { name: "导出文档" });
    fireEvent.focus(btn);
    expect(await screen.findByText("请先保存修改后再导出")).toBeTruthy();
    expect(screen.getByText("⌘E")).toBeTruthy();

    fireEvent.keyDown(btn, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByText("请先保存修改后再导出")).toBeNull();
    });
  });
});

describe("Dialog & AlertDialog safety invariants", () => {
  it("opens Dialog and closes via Esc restoring focus to trigger", async () => {
    render(
      <Dialog.Root>
        <Dialog.Trigger render={<Button>编辑名称</Button>} />
        <Dialog.Portal>
          <Dialog.Content>
            <Dialog.Title>重命名空间</Dialog.Title>
            <Dialog.Description>仅修改显示名称</Dialog.Description>
            <Dialog.Footer>
              <Dialog.Close render={<Button>取消</Button>} />
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>,
    );

    const trigger = screen.getByRole("button", { name: "编辑名称" });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeTruthy();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("enforces all AlertDialog safety invariants: safe Cancel focus, non-dismissible backdrop, safe Enter, and Esc focus restore", async () => {
    const onConfirmDanger = vi.fn();
    const { baseElement } = render(
      <AlertDialog.Root>
        <AlertDialog.Trigger render={<Button variant="danger-ghost">彻底遗忘</Button>} />
        <AlertDialog.Portal>
          <AlertDialog.Content>
            <AlertDialog.Eyebrow tone="danger">立即生效 · 无法撤回</AlertDialog.Eyebrow>
            <AlertDialog.Title>彻底遗忘「体检记录」？</AlertDialog.Title>
            <AlertDialog.Description>清理后无法找回。</AlertDialog.Description>
            <AlertDialog.Footer>
              <AlertDialog.Cancel render={<Button variant="secondary">取消</Button>} />
              <AlertDialog.Action
                render={
                  <Button variant="danger" onClick={onConfirmDanger}>
                    彻底遗忘此空间
                  </Button>
                }
              />
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>,
    );

    const trigger = screen.getByRole("button", { name: "彻底遗忘" });
    fireEvent.click(trigger);
    const alertDialog = await screen.findByRole("alertdialog");
    expect(screen.getByText("立即生效 · 无法撤回")).toBeTruthy();

    const cancelBtn = screen.getByRole("button", { name: "取消" });
    const dangerBtn = screen.getByRole("button", { name: "彻底遗忘此空间" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });
    expect(document.activeElement).not.toBe(dangerBtn);

    // 1. Clicking backdrop must NOT close AlertDialog
    const backdrop = baseElement.querySelector("[role='presentation']") as HTMLElement | null;
    if (backdrop) {
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
    }
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    // 2. Pressing Enter on dialog root must NOT fire destructive red button
    fireEvent.keyDown(alertDialog, { key: "Enter" });
    expect(onConfirmDanger).not.toHaveBeenCalled();

    // 3. Pressing Esc closes AlertDialog and restores focus to trigger
    fireEvent.keyDown(cancelBtn, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
    expect(onConfirmDanger).not.toHaveBeenCalled();
  });
});

describe("Tabs, Badge, StatusDot & ListRow", () => {
  it("switches Tabs content at 0ms, uses GPU transform indicator on underline, and forwards ref/rest", () => {
    const tabsRef = createRef<HTMLDivElement>();
    const { rerender } = render(
      <Tabs.Root ref={tabsRef} variant="plain" defaultValue="doc" data-testid="tabs-root">
        <Tabs.List aria-label="成果页签">
          <Tabs.Tab value="doc">文档</Tabs.Tab>
          <Tabs.Tab value="info">信息</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="doc">文档内容</Tabs.Content>
        <Tabs.Content value="info">元信息内容</Tabs.Content>
      </Tabs.Root>,
    );

    expect(tabsRef.current).toBe(screen.getByTestId("tabs-root"));
    const docTab = screen.getByRole("tab", { name: "文档" });
    const infoTab = screen.getByRole("tab", { name: "信息" });
    expect(docTab.getAttribute("data-label")).toBe("文档");
    expect(screen.getByText("文档内容")).toBeTruthy();

    fireEvent.click(infoTab);
    expect(infoTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("元信息内容")).toBeTruthy();

    rerender(
      <Tabs.Root variant="underline" defaultValue="doc">
        <Tabs.List aria-label="下划线页签">
          <Tabs.Tab value="doc">文档</Tabs.Tab>
          <Tabs.Tab value="info">信息</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="doc">文档内容</Tabs.Content>
      </Tabs.Root>,
    );
    const indicator = screen.getByRole("tablist", { name: "下划线页签" }).querySelector("span[role='presentation']");
    expect(indicator?.getAttribute("style")).toContain("scaleX(");
  });

  it("renders Badge default plain eyebrow, all 5 canonical StatusDot states, and forwards ref/rest", () => {
    const badgeRef = createRef<HTMLSpanElement>();
    const dotRef = createRef<HTMLSpanElement>();
    render(
      <>
        <Badge ref={badgeRef} tone="accent" data-testid="b1">
          7 天内有效
        </Badge>
        <StatusDot ref={dotRef} status="thinking" data-testid="sd1" />
        <StatusDot status="working" />
        <StatusDot status="waiting" />
        <StatusDot status="done" />
        <StatusDot status="error" />
        <StatusDot status="working" showLabel={false} />
      </>,
    );

    expect(badgeRef.current).toBe(screen.getByTestId("b1"));
    expect(dotRef.current).toBe(screen.getByTestId("sd1"));
    expect(screen.getByText("7 天内有效").parentElement?.getAttribute("data-variant")).toBe("plain");
    expect(screen.getByText("思考中")).toBeTruthy();
    expect(screen.getByText("处理中")).toBeTruthy();
    expect(screen.getByText("等待确认")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.getByText("未完成")).toBeTruthy();
    expect(screen.getByRole("status", { name: "处理中" })).toBeTruthy();
  });

  it("binds ListRow.Title via aria-labelledby when actionLabel is omitted, supports compound swap-in-place, and avoids nested buttons", () => {
    const onRowSelect = vi.fn();
    const onPin = vi.fn();
    const rowRef = createRef<HTMLDivElement>();
    const { container } = render(
      <ListRow ref={rowRef} density="comfortable" current onSelect={onRowSelect} data-testid="compound-row">
        <ListRow.Content>
          <ListRow.Title>厨房报价对比</ListRow.Title>
          <ListRow.Subtitle>总价区间 ¥18,400–¥22,900</ListRow.Subtitle>
        </ListRow.Content>
        <ListRow.Trail>
          <ListRow.Meta>5 分钟前</ListRow.Meta>
          <ListRow.Actions>
            <IconButton aria-label="置顶此笔记" size="sm" onClick={onPin}>
              <Icon name="pin" size="xs" />
            </IconButton>
          </ListRow.Actions>
        </ListRow.Trail>
      </ListRow>,
    );

    expect(rowRef.current).toBe(screen.getByTestId("compound-row"));
    // Zero nested buttons inside buttons
    expect(container.querySelector("button button")).toBeNull();

    // Accessible name comes automatically from ListRow.Title via aria-labelledby!
    const rowTrigger = screen.getByRole("button", { name: "厨房报价对比" });
    expect(rowTrigger.getAttribute("aria-labelledby")).toBeTruthy();
    expect(rowTrigger.getAttribute("aria-current")).toBe("page");
    fireEvent.click(rowTrigger);
    expect(onRowSelect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "置顶此笔记" }));
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onRowSelect).toHaveBeenCalledTimes(1);
  });
});
