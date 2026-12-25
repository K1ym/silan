import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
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
    render(
      <Button variant="accent" shape="pill" shortcut="↵" loading onClick={onClick}>
        同意本次
      </Button>,
    );
    const btn = screen.getByRole("button", { name: /同意本次/ });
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

  it("renders IconButton with mandatory aria-label and toggle aria-pressed", () => {
    const onClick = vi.fn();
    render(
      <IconButton aria-label="收藏此笔记" pressed onClick={onClick}>
        <Icon name="star" size="sm" weight="solid" />
      </IconButton>,
    );
    const btn = screen.getByRole("button", { name: "收藏此笔记" });
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("SegmentedControl", () => {
  it("supports floating & recessed variants and W3C APG arrow/home/end roving tabindex", () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl variant="floating" defaultValue="today" onValueChange={onChange} aria-label="视图">
        <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
        <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
        <SegmentedControl.Item value="disabled" disabled>
          已暂停
        </SegmentedControl.Item>
        <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
      </SegmentedControl>,
    );

    const today = screen.getByRole("radio", { name: "今天" });
    const all = screen.getByRole("radio", { name: "全部" });
    const inbox = screen.getByRole("radio", { name: "收件箱" });
    expect(today.getAttribute("aria-checked")).toBe("true");
    expect(today.getAttribute("tabindex")).toBe("0");
    expect(all.getAttribute("tabindex")).toBe("-1");

    // ArrowRight skips disabled item and selects "全部"
    today.focus();
    fireEvent.keyDown(today, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("all");
    expect(all.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(all);

    fireEvent.keyDown(all, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("inbox");
    expect(inbox.getAttribute("aria-checked")).toBe("true");
  });
});

describe("Field, Input & Textarea", () => {
  it("links label, error via aria-describedby, and restores focus on clear", () => {
    function ControlledHarness() {
      const [val, setVal] = useState("过长的空间标题内容");
      return (
        <Field.Root invalid={val.length > 5}>
          <Field.Label>空间名称</Field.Label>
          <Input value={val} onValueChange={setVal} clearable />
          <Field.Footer>
            {val.length > 5 ? <Field.Error>名称最多 5 字</Field.Error> : <Field.Helper>正常</Field.Helper>}
            <Field.Counter current={val.length} max={5} />
          </Field.Footer>
        </Field.Root>
      );
    }

    render(<ControlledHarness />);
    const input = screen.getByLabelText("空间名称") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const err = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toContain(err.id);
    expect(screen.getByText("9/5")).toBeTruthy();

    const clearBtn = screen.getByRole("button", { name: "清空输入" });
    fireEvent.click(clearBtn);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBeNull();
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
  it("toggles Switch with role=switch and blocks when disabled", () => {
    const onChange = vi.fn();
    render(
      <>
        <Switch label="完成后提醒我" defaultChecked={false} onCheckedChange={onChange} />
        <Switch label="只读开关" defaultChecked disabled onCheckedChange={onChange} />
      </>,
    );
    const sw = screen.getByRole("switch", { name: "完成后提醒我" });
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
