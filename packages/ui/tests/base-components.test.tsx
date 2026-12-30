import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalSlip,
  Badge,
  BotAvatar,
  Button,
  Combobox,
  DiffView,
  EmptyState,
  ErrorBanner,
  Input,
  SilanDock,
  Tabs,
  Textarea,
  Toaster,
  Tooltip,
  TooltipProvider,
  computeSnapAndGuides,
  findContainedNodeIds,
  toast,
  translateContainedNodes,
  useToast,
} from "../src/index.ts";

MotionGlobalConfig.skipAnimations = true;

afterEach(() => {
  toast.dismiss();
  cleanup();
});

describe("@silan/ui Input, Textarea & Combobox", () => {
  it("supports Input label, hint, clearable, and revealable password toggle", () => {
    const onValueChange = vi.fn();
    render(
      <Input
        label="访问密钥"
        hint="仅存本机"
        value="secret-token"
        onValueChange={onValueChange}
        clearable
        revealable
        prefixIcon="key"
      />,
    );

    const input = screen.getByLabelText("访问密钥") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(screen.getByText("仅存本机")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "显示内容" }));
    expect(input.type).toBe("text");

    fireEvent.click(screen.getByRole("button", { name: "隐藏内容" }));
    expect(input.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "清空输入" }));
    expect(onValueChange).toHaveBeenCalledWith("");
  });

  it("supports Input error state with role=alert and aria-invalid", () => {
    render(<Input label="名称" error="名称不能为空" />);
    const input = screen.getByLabelText("名称");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("名称不能为空");
  });

  it("supports Textarea autoGrow and onValueChange", () => {
    const onValueChange = vi.fn();
    render(
      <Textarea
        label="说明"
        placeholder="输入说明"
        autoGrow
        onValueChange={onValueChange}
      />,
    );

    const area = screen.getByLabelText("说明");
    fireEvent.change(area, { target: { value: "第一行\n第二行" } });
    expect(onValueChange).toHaveBeenCalledWith("第一行\n第二行");
  });

  it("supports Combobox free-text typing, filtering, and selecting suggestions", () => {
    const onValueChange = vi.fn();
    render(
      <Combobox
        label="模型标识"
        value=""
        onValueChange={onValueChange}
        options={[
          { value: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: "均衡写作" },
          { value: "gpt-5.4", label: "GPT-5.4", description: "通用模型" },
        ]}
        clearable
      />,
    );

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "my-local-model" } });
    expect(onValueChange).toHaveBeenCalledWith("my-local-model");

    fireEvent.click(screen.getByRole("button", { name: "展开建议列表" }));
    const option = screen.getByText("Claude Sonnet 4.6");
    fireEvent.click(option);
    expect(onValueChange).toHaveBeenCalledWith("claude-sonnet-4-6");
  });
});

describe("@silan/ui Tabs, Tooltip & Toast", () => {
  it("switches active tab and displays count badges in Tabs", () => {
    const onValueChange = vi.fn();
    render(
      <Tabs
        value="chat"
        onValueChange={onValueChange}
        variant="pill"
        ariaLabel="面板切换"
        items={[
          { value: "chat", label: "对话" },
          { value: "queue", label: "工作队列", count: 3 },
          { value: "archive", label: "归档", disabled: true },
        ]}
      />,
    );

    const queueTab = screen.getByRole("tab", { name: /工作队列/ });
    expect(queueTab.textContent).toContain("3");
    fireEvent.click(queueTab);
    expect(onValueChange).toHaveBeenCalledWith("queue");
  });

  it("renders Tooltip trigger and opens tooltip content with shortcut", async () => {
    render(
      <TooltipProvider delay={0}>
        <Tooltip content="唤起助手" shortcut="⌘J" delay={0}>
          <Button variant="secondary">打开</Button>
        </Tooltip>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole("button", { name: "打开" });
    fireEvent.focus(trigger);
    expect(await screen.findByText("唤起助手")).toBeTruthy();
    expect(screen.getByText("⌘J")).toBeTruthy();
  });

  it("dispatches imperative toast shorthand and structured toast with action via Toaster", async () => {
    const onUndo = vi.fn();
    function ToastHookProbe() {
      const api = useToast();
      return (
        <Button
          onClick={() =>
            api.toast({
              title: "已归档条目",
              description: "可在回收站恢复",
              tone: "success",
              action: { label: "撤回", onClick: onUndo },
            })
          }
        >
          触发提示
        </Button>
      );
    }

    render(
      <Toaster position="top-right">
        <ToastHookProbe />
      </Toaster>,
    );

    act(() => {
      toast("保存成功");
    });
    expect(await screen.findByText("保存成功")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "触发提示" }));
    expect(await screen.findByText("已归档条目")).toBeTruthy();
    expect(screen.getByText("可在回收站恢复")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "撤回" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });
});

describe("@silan/ui Badge, EmptyState & ErrorBanner", () => {
  it("renders Badge semantic tones and dot/icon affordances", () => {
    render(
      <div>
        <Badge tone="accent" icon="sparkles">协同</Badge>
        <Badge tone="success" dot size="xs">已同步</Badge>
      </div>,
    );

    const accentBadge = screen.getByText("协同").closest("span");
    expect(accentBadge?.className).toContain("bg-accent-soft");
    expect(accentBadge?.className).toContain("text-accent-text");

    const successBadge = screen.getByText("已同步").closest("span");
    expect(successBadge?.className).toContain("bg-success-surface");
    expect(successBadge?.className).toContain("text-success");
  });

  it("renders EmptyState with BotAvatar visual and primary/secondary actions", () => {
    render(
      <EmptyState
        visual={<BotAvatar role="core" size={40} decorative />}
        title="这里还是空的"
        description="开始写第一条笔记"
        action={<Button variant="primary">新建笔记</Button>}
        secondaryAction={<Button variant="ghost">导入</Button>}
        compact
      />,
    );

    expect(screen.getByText("这里还是空的")).toBeTruthy();
    expect(screen.getByText("开始写第一条笔记")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建笔记" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "导入" })).toBeTruthy();
  });

  it("renders ErrorBanner with alert role, retry, and dismiss callbacks", () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();

    render(
      <ErrorBanner
        tone="danger"
        title="同步失败"
        message="本地守护进程未响应"
        onRetry={onRetry}
        retryLabel="重新连接"
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("本地守护进程未响应");
    fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("@silan/ui DiffView", () => {
  it("renders unified line diff, split diff, and word diff from before/after texts", () => {
    const { rerender } = render(
      <DiffView
        before={"第一行\n旧纸张：200g\n第三行"}
        after={"第一行\n新纸张：250g\n第三行\n新增备注"}
        beforeLabel="原稿"
        afterLabel="修改后"
      />,
    );

    expect(screen.getByText("原稿 → 修改后")).toBeTruthy();
    expect(screen.getByText("+2")).toBeTruthy();
    expect(screen.getByText("-1")).toBeTruthy();
    expect(screen.getByText("新纸张：250g")).toBeTruthy();

    rerender(
      <DiffView
        before={"旧纸张：200g"}
        after={"新纸张：250g"}
        mode="split"
      />,
    );
    expect(screen.getByText("旧纸张：200g")).toBeTruthy();
    expect(screen.getByText("新纸张：250g")).toBeTruthy();

    rerender(
      <DiffView
        before="打样日期周五 draft"
        after="打样日期周一 final"
        granularity="word"
      />,
    );
    const insTexts = [...document.querySelectorAll("ins")].map((el) => el.textContent).join("");
    const delTexts = [...document.querySelectorAll("del")].map((el) => el.textContent).join("");
    expect(insTexts).toContain("一");
    expect(insTexts).toContain("final");
    expect(delTexts).toContain("五");
    expect(delTexts).toContain("draft");
  });

  it("parses and renders raw unifiedDiff patches cleanly", () => {
    render(
      <DiffView
        title="notes/plan.md"
        unifiedDiff={"--- a/notes/plan.md\n+++ b/notes/plan.md\n@@ -1,2 +1,2 @@\n 标题\n-旧截止日\n+新截止日"}
      />,
    );

    expect(screen.getByText("notes/plan.md")).toBeTruthy();
    expect(screen.getByText("@@ -1,2 +1,2 @@")).toBeTruthy();
    expect(screen.getByText("旧截止日")).toBeTruthy();
    expect(screen.getByText("新截止日")).toBeTruthy();
  });
});

describe("@silan/ui InfiniteCanvas geometry helpers", () => {
  it("computes magnetic snap positions and guide coordinates within threshold", () => {
    const moving = { id: "a", x: 103, y: 204, width: 200, height: 100 };
    const candidates = [
      moving,
      { id: "b", x: 100, y: 50, width: 200, height: 100 },
      { id: "c", x: 400, y: 200, width: 180, height: 100 },
    ];

    const snapped = computeSnapAndGuides(moving, candidates, 6);
    expect(snapped.x).toBe(100);
    expect(snapped.verticalGuide).toBe(100);
    expect(snapped.y).toBe(200);
    expect(snapped.horizontalGuide).toBe(200);

    const far = computeSnapAndGuides(
      { id: "a", x: 120, y: 230, width: 200, height: 100 },
      candidates,
      6,
    );
    expect(far.x).toBe(120);
    expect(far.y).toBe(230);
    expect(far.verticalGuide).toBeUndefined();
    expect(far.horizontalGuide).toBeUndefined();
  });

  it("detects JSON Canvas 1.0 group containment and translates carried children", () => {
    const group = { id: "g1", x: 0, y: 0, width: 500, height: 300 };
    const nodes = [
      group,
      { id: "inside_1", x: 40, y: 50, width: 160, height: 100 },
      { id: "inside_edge_center", x: 420, y: 220, width: 120, height: 100 }, // center (480, 270) inside
      { id: "outside_1", x: 460, y: 50, width: 160, height: 100 }, // center (540, 100) outside
    ];

    const contained = findContainedNodeIds(group, nodes);
    expect(contained).toEqual(["inside_1", "inside_edge_center"]);

    const moved = translateContainedNodes(
      [
        { id: "inside_1", x: 40, y: 50 },
        { id: "inside_edge_center", x: 420, y: 220 },
      ],
      30,
      -20,
    );
    expect(moved).toEqual([
      { id: "inside_1", x: 70, y: 30 },
      { id: "inside_edge_center", x: 450, y: 200 },
    ]);
  });
});

describe("@silan/ui ApprovalSlip diffs & SilanDock steer", () => {
  it("renders collapsible unifiedDiffs and supports onApproveAndContinue in ApprovalSlip", () => {
    const onApprove = vi.fn();
    const onApproveAndContinue = vi.fn();
    const onReject = vi.fn();

    render(
      <ApprovalSlip
        id="app_1"
        title="写入文档修改"
        summary="将更新打样排期段落"
        scopeText="仅修改当前空间笔记"
        status="pending"
        unifiedDiffs={[
          {
            path: "notes/proofing.md",
            diff: "@@ -1,1 +1,1 @@\n-周五打样\n+周一打样",
          },
        ]}
        onApprove={onApprove}
        onApproveAndContinue={onApproveAndContinue}
        onReject={onReject}
      />,
    );

    expect(screen.getByText("notes/proofing.md")).toBeTruthy();
    expect(screen.getByText("周一打样")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "允许并继续" }));
    expect(onApproveAndContinue).toHaveBeenCalledWith(undefined);
    expect(onApprove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "允许本次操作" }));
    expect(onApprove).toHaveBeenCalledWith(undefined);
  });

  it("invokes onSteer instead of onSubmit when SilanDock is running", () => {
    const onSubmit = vi.fn();
    const onSteer = vi.fn();

    render(
      <SilanDock
        mode="page"
        onModeChange={() => {}}
        status="running"
        contextAttached={false}
        onToggleContext={() => {}}
        draft="先不要发邮件，只整理草稿"
        onDraftChange={() => {}}
        turns={[{ id: "u1", role: "user", content: "准备印厂沟通" }]}
        tasks={[]}
        onSubmit={onSubmit}
        onSteer={onSteer}
      />,
    );

    const textarea = screen.getByPlaceholderText("运行中可随时插话更正…");
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSteer).toHaveBeenCalledWith("先不要发邮件，只整理草稿");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
