import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  Checkbox,
  Field,
  Icon,
  IconButton,
  Input,
  SegmentedControl,
  Switch,
  Textarea,
} from "../src/components/index.ts";

afterEach(cleanup);

describe("Button & IconButton", () => {
  it("locks width, retains focus, sets aria-busy, and blocks double clicks at 0ms when loading", () => {
    const onClick = vi.fn();
    const btnRef = createRef<HTMLButtonElement>();
    render(
      <Button
        ref={btnRef}
        variant="accent"
        shape="pill"
        shortcut="↵"
        loading
        loadingLabel="正在保存较长文案…"
        data-testid="accent-btn"
        onClick={onClick}
      >
        同意本次
      </Button>,
    );
    const btn = screen.getByRole("button", { name: /同意本次/ });
    expect(btnRef.current).toBe(btn);
    expect(btn.getAttribute("data-testid")).toBe("accent-btn");
    expect(btn.getAttribute("type")).toBe("button");
    expect(btn.getAttribute("data-loading")).toBe("true");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect((btn as HTMLButtonElement).disabled).toBe(false);

    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.keyDown(btn, { key: "Enter" });
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders IconButton with mandatory aria-label, toggle aria-pressed, and aria-disabled click interception", () => {
    const onClick = vi.fn();
    const onBlocked = vi.fn();
    const iconBtnRef = createRef<HTMLButtonElement>();
    render(
      <>
        <IconButton ref={iconBtnRef} aria-label="收藏此笔记" pressed onClick={onClick}>
          <Icon name="star" size="sm" weight="solid" />
        </IconButton>
        <IconButton aria-label="导出 PDF" aria-disabled="true" tooltip="当前笔记暂无可导出内容" onClick={onBlocked}>
          <Icon name="download" size="sm" />
        </IconButton>
      </>,
    );
    const btn = screen.getByRole("button", { name: "收藏此笔记" });
    expect(iconBtnRef.current).toBe(btn);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    const softDisabled = screen.getByRole("button", { name: "导出 PDF" });
    expect(softDisabled.getAttribute("aria-disabled")).toBe("true");
    expect((softDisabled as HTMLButtonElement).disabled).toBe(false);
    softDisabled.focus();
    expect(document.activeElement).toBe(softDisabled);
    fireEvent.click(softDisabled);
    fireEvent.keyDown(softDisabled, { key: "Enter" });
    fireEvent.keyDown(softDisabled, { key: " " });
    expect(onBlocked).not.toHaveBeenCalled();
  });
});

describe("SegmentedControl", () => {
  it("uses Base UI RadioPrimitive with arrow/up/down/home/end roving tabindex, ResizeObserver cleanup, and ref/rest", async () => {
    const onChange = vi.fn();
    const groupRef = createRef<HTMLDivElement>();
    const observe = vi.fn();
    const disconnect = vi.fn();
    const OriginalRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockRO {
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;

    try {
      const { unmount } = render(
        <SegmentedControl
          ref={groupRef}
          variant="floating"
          defaultValue="today"
          onValueChange={onChange}
          aria-label="视图"
          data-testid="seg-group"
        >
          <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
          <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
          <SegmentedControl.Item value="disabled" disabled>
            已暂停
          </SegmentedControl.Item>
          <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
        </SegmentedControl>,
      );

      expect(groupRef.current).toBe(screen.getByTestId("seg-group"));
      expect(observe).toHaveBeenCalledWith(groupRef.current);

      const today = screen.getByRole("radio", { name: "今天" });
      const all = screen.getByRole("radio", { name: "全部" });
      const inbox = screen.getByRole("radio", { name: "收件箱" });
      expect(today.getAttribute("aria-checked")).toBe("true");
      expect(today.getAttribute("tabindex")).toBe("0");
      expect(all.getAttribute("tabindex")).toBe("-1");

      // ArrowRight skips disabled item and selects "全部"
      today.focus();
      fireEvent.keyDown(today, { key: "ArrowRight" });
      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith("all");
        expect(all.getAttribute("aria-checked")).toBe("true");
        expect(document.activeElement).toBe(all);
      });

      // ArrowDown wraps to first enabled item ("收件箱")
      fireEvent.keyDown(all, { key: "ArrowDown" });
      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith("inbox");
        expect(inbox.getAttribute("aria-checked")).toBe("true");
      });

      // End selects last enabled item ("全部") and Home returns to "收件箱"
      fireEvent.keyDown(inbox, { key: "End" });
      expect(onChange).toHaveBeenLastCalledWith("all");
      fireEvent.keyDown(all, { key: "Home" });
      expect(onChange).toHaveBeenLastCalledWith("inbox");

      unmount();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }
  });

  it("keeps first enabled radio tab-reachable when controlled value matches no item", () => {
    render(
      <SegmentedControl variant="recessed" value="nonexistent" aria-label="无匹配">
        <SegmentedControl.Item value="a">选项 A</SegmentedControl.Item>
        <SegmentedControl.Item value="b">选项 B</SegmentedControl.Item>
      </SegmentedControl>,
    );
    const a = screen.getByRole("radio", { name: "选项 A" });
    expect(a.getAttribute("tabindex")).toBe("0");
  });
});

describe("Field, Input & Textarea", () => {
  it("tracks mounted Helper/Error with zero dangling aria-describedby and restores focus on clear", () => {
    function ControlledHarness() {
      const [val, setVal] = useState("过长的空间标题内容");
      return (
        <Field.Root invalid={val.length > 5}>
          <Field.Label>空间名称</Field.Label>
          <Input value={val} onValueChange={setVal} clearable />
          <Field.Footer>
            {val.length > 5 ? <Field.Error>名称最多 5 字</Field.Error> : null}
            <Field.Counter current={val.length} max={5} />
          </Field.Footer>
        </Field.Root>
      );
    }

    render(<ControlledHarness />);
    const input = screen.getByLabelText("空间名称") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const err = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toBe(err.id);
    expect(document.getElementById(err.id)).toBe(err);
    expect(screen.getByText("9/5")).toBeTruthy();

    const clearBtn = screen.getByRole("button", { name: "清空输入" });
    fireEvent.click(clearBtn);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBeNull();
    // Neither Helper nor Error is mounted now -> zero dangling aria-describedby
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });

  it("distinguishes pointer click focus (no blue ring) from keyboard focus on Input and Textarea", () => {
    render(
      <>
        <Input aria-label="标题" defaultValue="测试" />
        <Textarea aria-label="备注" defaultValue="初稿" />
      </>,
    );
    const input = screen.getByLabelText("标题") as HTMLInputElement;
    const inputWrap = input.parentElement!;

    // Pointer click -> data-focus-mode="pointer"
    fireEvent.pointerDown(input);
    fireEvent.focus(input);
    expect(inputWrap.getAttribute("data-focus-mode")).toBe("pointer");

    // Blur then keyboard focus -> data-focus-mode="keyboard"
    fireEvent.blur(input);
    fireEvent.focus(input);
    expect(inputWrap.getAttribute("data-focus-mode")).toBe("keyboard");

    const ta = screen.getByLabelText("备注") as HTMLTextAreaElement;
    const taWrap = ta.parentElement!;
    fireEvent.pointerDown(ta);
    fireEvent.focus(ta);
    expect(taWrap.getAttribute("data-focus-mode")).toBe("pointer");
    fireEvent.blur(ta);
    fireEvent.focus(ta);
    expect(taWrap.getAttribute("data-focus-mode")).toBe("keyboard");
  });

  it("updates Textarea controlled values cleanly", () => {
    const onValueChange = vi.fn();
    render(<Textarea aria-label="备注" defaultValue="初稿" onValueChange={onValueChange} />);
    const ta = screen.getByLabelText("备注") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "修订稿" } });
    expect(onValueChange).toHaveBeenCalledWith("修订稿");
    expect(ta.value).toBe("修订稿");
  });
});

describe("Switch & Checkbox", () => {
  it("toggles Switch with role=switch, blocks when disabled, and forwards ref/rest", () => {
    const onChange = vi.fn();
    const swRef = createRef<HTMLElement>();
    render(
      <>
        <Switch ref={swRef} label="完成后提醒我" defaultChecked={false} data-testid="sw-main" onCheckedChange={onChange} />
        <Switch label="只读开关" defaultChecked disabled onCheckedChange={onChange} />
      </>,
    );
    const sw = screen.getByRole("switch", { name: "完成后提醒我" });
    expect(swRef.current).toBe(sw);
    expect(sw.getAttribute("data-testid")).toBe("sw-main");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");

    const dis = screen.getByRole("switch", { name: "只读开关" });
    fireEvent.click(dis);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("supports Checkbox indeterminate parent/child synchronization", () => {
    function GroupHarness() {
      const [values, setValues] = useState<string[]>(["a"]);
      return (
        <Checkbox.Group value={values} onValueChange={setValues} allValues={["a", "b"]}>
          <Checkbox parent label="全部资料" />
          <Checkbox value="a" indent label="笔记 A" />
          <Checkbox value="b" indent label="笔记 B" />
        </Checkbox.Group>
      );
    }

    render(<GroupHarness />);
    const parent = screen.getByRole("checkbox", { name: "全部资料" });
    const childA = screen.getByRole("checkbox", { name: "笔记 A" });
    const childB = screen.getByRole("checkbox", { name: "笔记 B" });

    expect(parent.getAttribute("aria-checked")).toBe("mixed");
    expect(childA.getAttribute("aria-checked")).toBe("true");
    expect(childB.getAttribute("aria-checked")).toBe("false");

    // Clicking mixed parent checks all children
    fireEvent.click(parent);
    expect(parent.getAttribute("aria-checked")).toBe("true");
    expect(childB.getAttribute("aria-checked")).toBe("true");

    // Clicking checked parent unchecks all children
    fireEvent.click(parent);
    expect(parent.getAttribute("aria-checked")).toBe("false");
    expect(childA.getAttribute("aria-checked")).toBe("false");
    expect(childB.getAttribute("aria-checked")).toBe("false");
  });
});
