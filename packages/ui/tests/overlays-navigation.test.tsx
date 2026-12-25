import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  Badge,
  Button,
  Dialog,
  Icon,
  IconButton,
  ListRow,
  Menu,
  Popover,
  Select,
  StatusDot,
  Tabs,
} from "../src/components/index.ts";

afterEach(cleanup);

describe("Select & Menu & Popover", () => {
  it("opens Select inline-ghost trigger and updates selection", async () => {
    const onValueChange = vi.fn();
    render(
      <Select.Root defaultValue="once" onValueChange={onValueChange}>
        <Select.Trigger triggerVariant="inline-ghost" tone="accent" aria-label="选择有效期限">
          <Select.Value />
        </Select.Trigger>
        <Select.Portal>
          <Select.Content>
            <Select.Item value="once">仅限本次</Select.Item>
            <Select.Item value="7d">7 天内有效</Select.Item>
          </Select.Content>
        </Select.Portal>
      </Select.Root>,
    );

    const trigger = screen.getByRole("combobox", { name: "选择有效期限" });
    expect(trigger.getAttribute("data-trigger-variant")).toBe("inline-ghost");
    fireEvent.click(trigger);

    const opt = await screen.findByRole("option", { name: "7 天内有效" });
    fireEvent.pointerDown(opt);
    fireEvent.click(opt);
    expect(onValueChange).toHaveBeenCalledWith("7d");
  });

  it("renders Menu with danger isolation and fires onSelect", async () => {
    const onDelete = vi.fn();
    render(
      <Menu.Root>
        <Menu.Trigger render={<Button variant="secondary">打开菜单</Button>} />
        <Menu.Portal>
          <Menu.Content>
            <Menu.Item shortcut="⌘D">创建副本</Menu.Item>
            <Menu.Separator />
            <Menu.Item tone="danger" onSelect={onDelete}>
              彻底遗忘此条目
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开菜单" }));
    const dangerItem = await screen.findByRole("menuitem", { name: "彻底遗忘此条目" });
    expect(dangerItem.getAttribute("data-tone")).toBe("danger");
    fireEvent.click(dangerItem);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("opens and closes solid Popover and renders Craft micro bar", async () => {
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
        <Popover.Bar>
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

    fireEvent.click(screen.getByRole("button", { name: "查看来源" }));
    expect(await screen.findByText("记忆引用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByText("记忆引用")).toBeNull();
    });
  });
});

describe("Dialog & AlertDialog safety invariants", () => {
  it("opens Dialog and closes via Dialog.Close", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "编辑名称" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("places AlertDialog initial focus strictly on safe Cancel button (never red danger button)", async () => {
    const onConfirmDanger = vi.fn();
    render(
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

    fireEvent.click(screen.getByRole("button", { name: "彻底遗忘" }));
    const alertDialog = await screen.findByRole("alertdialog");
    expect(alertDialog).toBeTruthy();
    expect(screen.getByText("立即生效 · 无法撤回")).toBeTruthy();

    const cancelBtn = screen.getByRole("button", { name: "取消" });
    const dangerBtn = screen.getByRole("button", { name: "彻底遗忘此空间" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });
    expect(document.activeElement).not.toBe(dangerBtn);
    expect(onConfirmDanger).not.toHaveBeenCalled();
  });
});

describe("Tabs, Badge, StatusDot & ListRow", () => {
  it("switches Tabs content at 0ms and preserves plain tab data-label anti-jitter reserve", () => {
    render(
      <Tabs.Root variant="plain" defaultValue="doc">
        <Tabs.List aria-label="成果页签">
          <Tabs.Tab value="doc">文档</Tabs.Tab>
          <Tabs.Tab value="info">信息</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="doc">文档内容</Tabs.Content>
        <Tabs.Content value="info">元信息内容</Tabs.Content>
      </Tabs.Root>,
    );

    const docTab = screen.getByRole("tab", { name: "文档" });
    const infoTab = screen.getByRole("tab", { name: "信息" });
    expect(docTab.getAttribute("data-label")).toBe("文档");
    expect(screen.getByText("文档内容")).toBeTruthy();

    fireEvent.click(infoTab);
    expect(infoTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("元信息内容")).toBeTruthy();
  });

  it("renders Badge default plain eyebrow and all 5 canonical StatusDot states", () => {
    render(
      <>
        <Badge tone="accent">7 天内有效</Badge>
        <StatusDot status="thinking" />
        <StatusDot status="working" />
        <StatusDot status="waiting" />
        <StatusDot status="done" />
        <StatusDot status="error" />
        <StatusDot status="working" showLabel={false} />
      </>,
    );

    expect(screen.getByText("7 天内有效").parentElement?.getAttribute("data-variant")).toBe("plain");
    expect(screen.getByText("思考中")).toBeTruthy();
    expect(screen.getByText("处理中")).toBeTruthy();
    expect(screen.getByText("等待确认")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.getByText("未完成")).toBeTruthy();
    expect(screen.getByRole("status", { name: "处理中" })).toBeTruthy();
  });

  it("renders ListRow without nesting interactive <button> inside <button>", () => {
    const onRowSelect = vi.fn();
    const onPin = vi.fn();
    const { container } = render(
      <ListRow
        density="comfortable"
        current
        actionLabel="打开报价表"
        onSelect={onRowSelect}
        meta="5 分钟前"
        actions={
          <IconButton aria-label="置顶此笔记" size="sm" onClick={onPin}>
            <Icon name="pin" size="xs" />
          </IconButton>
        }
      >
        <ListRow.Content>
          <ListRow.Title>厨房报价对比</ListRow.Title>
          <ListRow.Subtitle>总价区间 ¥18,400–¥22,900</ListRow.Subtitle>
        </ListRow.Content>
      </ListRow>,
    );

    // Zero nested buttons inside buttons
    expect(container.querySelector("button button")).toBeNull();
    const rowTrigger = screen.getByRole("button", { name: "打开报价表" });
    expect(rowTrigger.getAttribute("aria-current")).toBe("page");
    fireEvent.click(rowTrigger);
    expect(onRowSelect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "置顶此笔记" }));
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onRowSelect).toHaveBeenCalledTimes(1);
  });
});
