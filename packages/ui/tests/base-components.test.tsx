import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalSlip,
  ArtifactCard,
  Badge,
  BotAvatar,
  Button,
  Combobox,
  Dialog,
  DiffView,
  EmptyState,
  ErrorBanner,
  Input,
  MobileGlassDock,
  PaperBlockEditor,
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
  document.documentElement.removeAttribute("data-theme");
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
  it("collapses unifiedDiffs by default and renders a 324px-safe single primary CTA in ApprovalSlip", () => {
    const onApprove = vi.fn();
    const onApproveAndContinue = vi.fn();
    const onReject = vi.fn();

    const { rerender } = render(
      <div style={{ width: 324 }}>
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
        />
      </div>,
    );

    // Diffs stay collapsed by default so primary actions sit above the fold
    expect(screen.queryByText("周一打样")).toBeNull();
    const diffTrigger = screen.getByRole("button", { name: /查看变更预览（1 个文件）/ });
    fireEvent.click(diffTrigger);
    expect(screen.getByText("notes/proofing.md")).toBeTruthy();
    expect(screen.getByText("周一打样")).toBeTruthy();

    // Only one primary Velvet Cobalt button (rounded-control, w-full), zero legacy 4-button row
    expect(screen.queryByRole("button", { name: "允许本次操作" })).toBeNull();
    const primaryBtn = screen.getByRole("button", { name: "允许并继续" });
    expect(primaryBtn.className).toContain("bg-accent");
    expect(primaryBtn.className).toContain("rounded-control");
    expect(primaryBtn.className).not.toContain("rounded-pill");
    expect(primaryBtn.className).toContain("w-full");

    const rejectBtn = screen.getByRole("button", { name: "暂不执行" });
    const noteToggleBtn = screen.getByRole("button", { name: "添加附言" });
    expect(rejectBtn.className).toContain("whitespace-nowrap");
    expect(noteToggleBtn.className).toContain("whitespace-nowrap");

    fireEvent.click(primaryBtn);
    expect(onApproveAndContinue).toHaveBeenCalledWith(undefined);
    expect(onApprove).not.toHaveBeenCalled();

    // Without onApproveAndContinue or grantProposal, label becomes "允许执行" and invokes onApprove
    rerender(
      <ApprovalSlip
        id="app_2"
        title="写入文档修改"
        summary="将更新打样排期段落"
        scopeText="仅修改当前空间笔记"
        status="pending"
        onApprove={onApprove}
        onReject={onReject}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "允许执行" }));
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

  it("renders grantProposal choices in ApprovalSlip and invokes onApproveWithGrant", () => {
    const onApprove = vi.fn();
    const onApproveWithGrant = vi.fn();
    const onReject = vi.fn();

    render(
      <ApprovalSlip
        id="app_grant_1"
        title="整理本周采购台账"
        summary="将更新当前空间内采购记录笔记并归档报价单。"
        scopeText="仅限当前空间动态笔记写入"
        status="pending"
        grantProposal={{
          scopeLabel: "当前空间动态笔记写入",
          description: "允许 Silan 在此空间持续更新文档草稿",
          defaultHorizon: "once",
          allowedPresets: ["once", "until_revoked", "24h", "7d"],
        }}
        onApprove={onApprove}
        onApproveWithGrant={onApproveWithGrant}
        onReject={onReject}
      />,
    );

    expect(screen.getByText("托付范围：当前空间动态笔记写入")).toBeTruthy();
    const standingRadio = screen.getByRole("radio", { name: /持续托付此范围/ });
    fireEvent.click(standingRadio);

    expect(screen.getByRole("button", { name: "持续有效直到撤销" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "限时 24 小时" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "限时 7 天" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "允许并继续" }));
    expect(onApproveWithGrant).toHaveBeenCalledWith(undefined, {
      mode: "standing",
      horizon: "until_revoked",
    });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("renders pageHeaderSpaceLabel and pageHeaderExtra inside SilanDock page header", () => {
    render(
      <SilanDock
        mode="page"
        onModeChange={() => {}}
        status="idle"
        contextAttached={false}
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[]}
        tasks={[]}
        pageHeaderSpaceLabel="冬季刊打样"
        pageHeaderExtra={<Button variant="ghost" size="xs">对话历史</Button>}
        onSubmit={() => {}}
      />,
    );

    expect(screen.getByText(/冬季刊打样/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "对话历史" })).toBeTruthy();
  });
});

describe("@silan/ui P0 Craft & StrictMode regressions", () => {
  it("handles PaperBlockEditor React 19 StrictMode unmount/remount and updates without throwing, keeping author badge visible", () => {
    const { rerender, unmount } = render(
      <StrictMode>
        <PaperBlockEditor
          title="冬季刊排期"
          onTitleChange={() => {}}
          blocks={[
            {
              id: "b_silan",
              kind: "paragraph",
              headingLevel: null,
              content: "已同步印厂最新打样时间。",
              author: "silan",
            },
            {
              id: "b_persona",
              kind: "paragraph",
              headingLevel: null,
              content: "请确认 250g 哑粉纸库存。",
              author: "persona",
            },
          ]}
          onChangeBlock={() => {}}
          onAddBlock={() => {}}
          onDeleteBlock={() => {}}
        />
      </StrictMode>,
    );

    const silanBadge = screen.getByText("Silan");
    const personaBadge = screen.getByText("协作者");
    expect(silanBadge.closest(".hidden")).toBeNull();
    expect(personaBadge.closest(".hidden")).toBeNull();
    expect(silanBadge.className).toContain("opacity-0");
    expect(silanBadge.className).toContain("group-hover/block:opacity-100");
    expect(personaBadge.className).toContain("opacity-0");
    expect(personaBadge.className).toContain("group-hover/block:opacity-100");

    expect(() => {
      rerender(
        <StrictMode>
          <PaperBlockEditor
            title="冬季刊排期"
            onTitleChange={() => {}}
            readOnly
            blocks={[
              {
                id: "b_silan",
                kind: "paragraph",
                headingLevel: null,
                content: "已同步印厂最新打样时间（更新）。",
                author: "silan",
              },
            ]}
            onChangeBlock={() => {}}
            onAddBlock={() => {}}
            onDeleteBlock={() => {}}
          />
        </StrictMode>,
      );
      unmount();
    }).not.toThrow();
  });

  it("reacts to document.documentElement.dataset.theme = 'dark' in MobileGlassDock and shows 12px tab labels", async () => {
    render(
      <MobileGlassDock
        tabs={[
          { id: "space", label: "首页", icon: "home" },
          { id: "today", label: "今天", icon: "calendar" },
          { id: "knowledge", label: "知识", icon: "bookMarked" },
          { id: "bots", label: "协作者", icon: "bot" },
        ]}
        activeTabId="space"
        onSelectTab={() => {}}
        actionAriaLabel="Silan 对话"
        actionContent={<span>S</span>}
        onActionClick={() => {}}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "移动端底部切换栏" });
    expect(nav.getAttribute("data-theme-mode")).toBe("light");
    expect(screen.getByText("首页").className).toContain("text-micro");
    expect(screen.getByText("协作者")).toBeTruthy();

    act(() => {
      document.documentElement.dataset.theme = "dark";
    });

    await waitFor(() => {
      expect(nav.getAttribute("data-theme-mode")).toBe("dark");
      expect(nav.innerHTML).toContain("dark:bg-ios-dark-glass");
    });
  });

  it("supports width='xl' and unwrapped subtitle copy in Dialog", () => {
    render(
      <Dialog
        open
        onOpenChange={() => {}}
        title="隐私与安全边界"
        subtitle="所有敏感凭据仅保存在本机钥匙串中，未经明确确认绝不上传远端。"
        width="xl"
      >
        <div className="p-4">内容</div>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "隐私与安全边界" });
    expect(dialog.className).toContain("sm:w-[min(880px,calc(100%-32px))]");
    const visibleSubtitle = screen
      .getAllByText("所有敏感凭据仅保存在本机钥匙串中，未经明确确认绝不上传远端。")
      .find((el) => !el.className.includes("sr-only"));
    expect(visibleSubtitle).toBeTruthy();
    expect(visibleSubtitle?.className).not.toContain("truncate");
  });

  it("uses clean neutral disabled styling on primary Button and real multi-line prose on coverless ArtifactCard without fake 108px skeleton", () => {
    const { container } = render(
      <>
        <Button variant="primary" disabled>
          保存设置
        </Button>
        <ArtifactCard
          title="印厂打样核对清单"
          snippet="250g 哑粉纸将于周一上午十点到厂上机打样，请提前确认专色油墨批次与装订折页余量。"
          kindLabel="动态笔记"
          paperTone="warm"
          updatedLabel="刚刚"
          onClick={() => {}}
        />
        <ArtifactCard
          title="未填写草稿"
          kindLabel="动态笔记"
          onClick={() => {}}
        />
      </>,
    );

    const btn = screen.getByRole("button", { name: "保存设置" });
    expect(btn.className).toContain("disabled:bg-recessed");
    expect(btn.className).toContain("disabled:text-ink-muted");
    expect(btn.className).not.toContain("disabled:opacity-45");

    // Zero fake 108px skeleton thumbnail on Note cards; real multi-line prose + paperTone surface
    expect(container.querySelector(".h-\\[108px\\]")).toBeNull();
    const noteCard = screen.getByText("印厂打样核对清单").closest("[data-paper-tone]");
    expect(noteCard?.getAttribute("data-paper-tone")).toBe("warm");
    expect(noteCard?.className).toContain("silan-paper-sheet");

    const snippet = screen.getByText(
      "250g 哑粉纸将于周一上午十点到厂上机打样，请提前确认专色油墨批次与装订折页余量。",
    );
    expect(snippet.className).toContain("line-clamp-4");
    expect(snippet.className).not.toContain("hidden");
    expect(screen.getByText("空白笔记")).toBeTruthy();
  });

  it("renders ArtifactCard headerAction and onSpaceClick in-flow without nested buttons", () => {
    const onOpenCard = vi.fn();
    const onOpenSpace = vi.fn();
    const onPin = vi.fn();

    const { container } = render(
      <ArtifactCard
        title="春季市集筹备清单"
        snippet="摊位布局与电源接驳确认表。"
        kindLabel="动态笔记"
        spaceName="春季市集"
        onSpaceClick={onOpenSpace}
        updatedLabel="刚刚"
        headerAction={
          <button type="button" aria-label="置顶 春季市集筹备清单" onClick={onPin}>
            置顶
          </button>
        }
        onClick={onOpenCard}
      />,
    );

    expect(container.querySelector("button button")).toBeNull();
    fireEvent.click(screen.getByLabelText("置顶 春季市集筹备清单"));
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onOpenCard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("进入空间 春季市集"));
    expect(onOpenSpace).toHaveBeenCalledTimes(1);
    expect(onOpenCard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("春季市集筹备清单"));
    expect(onOpenCard).toHaveBeenCalledTimes(1);
  });
});
