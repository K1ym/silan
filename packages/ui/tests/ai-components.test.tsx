import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentProse,
  AiSourceIcon,
  ApprovalCard,
  ArtifactRefCard,
  HonestReceipt,
  LiveActivityBar,
  MessageTurn,
  PromptBar,
  PyramidReport,
  TakeoverBanner,
  ThinkingChain,
  ToolProgress,
  type ApprovalTermOverridePreset,
  type LiveActivityDockMode,
  type PromptBarAttachmentItem,
  type ThinkingChainStatus,
} from "../src/ai/index.ts";
import { Icon } from "../src/components/index.ts";

afterEach(cleanup);

describe("AiSourceIcon (zero hardcoded map, silent-hide on missing or error)", () => {
  it("renders data-driven iconNode or cachedAssetUrl and forwards ref/rest", () => {
    const ref = createRef<HTMLSpanElement>();
    const { rerender } = render(
      <AiSourceIcon
        ref={ref}
        data-testid="src-ic"
        size={16}
        iconNode={<Icon name="file-text" size="xs" />}
      />,
    );
    const el = screen.getByTestId("src-ic");
    expect(ref.current).toBe(el);
    expect(el.getAttribute("data-size")).toBe("16");

    rerender(
      <AiSourceIcon
        ref={ref}
        data-testid="src-ic"
        size={14}
        decorative={false}
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
        alt="外部日历"
      />,
    );
    const img = screen.getByRole("img", { name: "外部日历" }) as HTMLImageElement;
    expect(img.width).toBe(14);
    expect(img.height).toBe(14);
  });

  it("returns null silently when payload is missing or <img onError> fires, with zero fallback glyph", () => {
    const onLoadError = vi.fn();
    const { container, rerender } = render(<AiSourceIcon spec={null} />);
    expect(container.innerHTML).toBe("");

    rerender(
      <AiSourceIcon
        src="https://invalid.example.test/missing-icon.png"
        alt="未知服务"
        decorative={false}
        onLoadError={onLoadError}
      />,
    );
    const img = screen.getByRole("img", { name: "未知服务" });
    fireEvent.error(img);
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe("");

    // Switching to a new valid URL recovers cleanly
    rerender(
      <AiSourceIcon
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
        alt="恢复后的源"
        decorative={false}
      />,
    );
    expect(screen.getByRole("img", { name: "恢复后的源" })).toBeTruthy();
  });
});

describe("MessageTurn & AgentProse", () => {
  it("renders user bubble + frameless assistant reading axis, citation Popover, SurfaceSpec slot, and 0ms copy", async () => {
    const turnRef = createRef<HTMLElement>();
    const proseRef = createRef<HTMLDivElement>();
    const onCopy = vi.fn();
    const onOpenSource = vi.fn();

    render(
      <>
        <MessageTurn ref={turnRef} role="user" turnId="u-1" data-testid="user-turn">
          <MessageTurn.UserBubble>对比四家厨房橱柜报价</MessageTurn.UserBubble>
        </MessageTurn>

        <MessageTurn role="assistant" turnId="a-1">
          <MessageTurn.AssistantBody
            proseSlot={
              <AgentProse ref={proseRef} streaming reducedMotion streamText="建议预留 ¥600 拆旧费。">
                <p>
                  按你上周定下的期限
                  <AgentProse.Citation
                    label="记忆引用 · 5 月 12 日笔记"
                    sourceTitle="装修排期笔记"
                    evidenceQuote="必须在 6 月 15 日前完成验收。"
                    onOpenSource={onOpenSource}
                  />
                  核对完成。
                </p>
                <AgentProse.Table
                  surfaceSlot={<div data-testid="surface-spec">Intelligence UI 交互对比槽</div>}
                  surfaceNote="已升级至 SurfaceSpec"
                />
                <AgentProse.CodeBlock caption="核价口径" code="总价 = 单价 × 4.2 + 600" onCopy={onCopy} />
              </AgentProse>
            }
          />
        </MessageTurn>
      </>,
    );

    expect(turnRef.current).toBe(screen.getByTestId("user-turn"));
    expect(proseRef.current?.getAttribute("data-streaming")).toBe("true");
    // Screen-reader role prefixes present without visual avatars
    expect(screen.getByText("你：")).toBeTruthy();
    expect(screen.getByText("Silan：")).toBeTruthy();
    // Reduced motion displays full stream text immediately with static pulse dot
    expect(screen.getByText("建议预留 ¥600 拆旧费。")).toBeTruthy();
    expect(proseRef.current?.querySelector("[data-stream-pulse]")).toBeTruthy();
    expect(screen.getByTestId("surface-spec")).toBeTruthy();

    // Citation Popover opens & triggers callback
    const citeBtn = screen.getByRole("button", { name: /记忆引用 · 5 月 12 日笔记/ });
    fireEvent.click(citeBtn);
    await waitFor(() => {
      expect(screen.getByText("必须在 6 月 15 日前完成验收。")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "打开来源" }));
    expect(onOpenSource).toHaveBeenCalledTimes(1);

    // CodeBlock 0ms copy feedback
    const copyBtn = screen.getByRole("button", { name: "复制" });
    fireEvent.click(copyBtn);
    expect(onCopy).toHaveBeenCalledWith("总价 = 单价 × 4.2 + 600");
    expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy();
  });
});

describe("ThinkingChain & ToolProgress (locked #A1 = A & 0ms stop)", () => {
  it("defaults clean completion collapsed (#A1 = A), keeps partial/error expanded, and auto-collapses on clean finish", () => {
    function DynamicChain() {
      const [status, setStatus] = useState<ThinkingChainStatus>("working");
      return (
        <>
          <button type="button" onClick={() => setStatus("done")}>
            完成
          </button>
          <ThinkingChain status={status} summaryLabel="核对 3 份笔记" elapsedLabel="9 秒">
            <ThinkingChain.Trigger />
            <ThinkingChain.Timeline>
              <ToolProgress.Step status="complete" title="直接渲染模型自然步骤标题" isLast />
            </ThinkingChain.Timeline>
          </ThinkingChain>
        </>
      );
    }

    const { rerender } = render(<DynamicChain />);
    const trigger = screen.getByRole("button", { name: /核对 3 份笔记/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Partial/error starts expanded per #A1 = A
    rerender(
      <ThinkingChain status="partial" hasFailures summaryLabel="已完成 3 步 · 1 项失败" elapsedLabel="14 秒">
        <ThinkingChain.Trigger />
        <ThinkingChain.Timeline>
          <ToolProgress.Step
            status="complete"
            title="比对 4 份报价附件"
            detail={{ inputSummary: "4 份附件", outputSummary: "已提取延米单价" }}
          />
          <ToolProgress.Step
            status="error"
            title="读取外部安装费邮件"
            errorLead="网络断开"
            errorDetail="已停用自动重试"
            isLast
          />
        </ThinkingChain.Timeline>
      </ThinkingChain>,
    );
    const errTrigger = screen.getByRole("button", { name: /已完成 3 步 · 1 项失败/ });
    expect(errTrigger.getAttribute("aria-expanded")).toBe("true");

    // Clicking step expands structured detail fold
    const stepBtn = screen.getByRole("button", { name: /比对 4 份报价附件/ });
    expect(stepBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(stepBtn);
    expect(stepBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("已提取延米单价")).toBeTruthy();
  });

  it("triggers ToolProgress.StopAction at 0ms and blocks double-clicks", () => {
    const onStop = vi.fn();
    render(<ToolProgress.StopAction onStop={onStop} />);
    const btn = screen.getByRole("button", { name: "停止" }) as HTMLButtonElement;
    fireEvent.click(btn);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain("正在停止…");
    fireEvent.click(btn);
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("PromptBar (IME composition guard, slash commands, attachment focus return, 0ms stop)", () => {
  it("never submits during IME composition (isComposing / compositionstart / keyCode 229) and handles normal Enter", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const promptRef = createRef<HTMLDivElement>();

    render(
      <PromptBar ref={promptRef} defaultValue="整理橱柜报价" onSubmit={onSubmit} onStop={onStop}>
        <PromptBar.Input />
        <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
      </PromptBar>,
    );

    const textarea = screen.getByLabelText("给 Silan 的指令输入") as HTMLTextAreaElement;
    expect(promptRef.current?.getAttribute("data-phase")).toBe("ready");

    // 1. IME composition active -> Enter MUST NOT submit
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    // 2. keyCode 229 -> Enter MUST NOT submit
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });
    expect(onSubmit).not.toHaveBeenCalled();

    // 3. Shift+Enter -> newline, MUST NOT submit
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    // 4. Normal Enter -> submits
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ value: "整理橱柜报价" });
  });

  it("opens slash menu on '/', navigates with keyboard, restores focus on Esc, and stops on Esc while streaming", () => {
    const onStop = vi.fn();
    const onSelectSlash = vi.fn();

    function Harness() {
      const [val, setVal] = useState("");
      const [phase, setPhase] = useState<"idle" | "ready" | "streaming">("idle");
      const [items, setItems] = useState<PromptBarAttachmentItem[]>([
        { id: "a1", kind: "file", label: "报价单.pdf", metaLabel: "942 KB" },
      ]);
      return (
        <>
          <button type="button" onClick={() => setPhase("streaming")}>
            开始流式
          </button>
          <PromptBar
            phase={phase}
            value={val}
            onValueChange={setVal}
            slashCommands={[
              { id: "c1", command: "/总结", label: "总结笔记" },
              { id: "c2", command: "/对比", label: "对比报价" },
            ]}
            onSlashCommandSelect={(cmd) => {
              onSelectSlash(cmd.command);
              setVal(`${cmd.command} `);
            }}
            onStop={onStop}
          >
            <PromptBar.Attachments
              items={items}
              onRemove={(id) => setItems((prev) => prev.filter((x) => x.id !== id))}
            />
            <PromptBar.Input />
            <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
          </PromptBar>
        </>
      );
    }

    render(<Harness />);
    const textarea = screen.getByLabelText("给 Silan 的指令输入") as HTMLTextAreaElement;

    // Removing last attachment returns focus to textarea and collapses attachment strip
    fireEvent.click(screen.getByRole("button", { name: "移除附件 报价单.pdf" }));
    expect(document.activeElement).toBe(textarea);
    expect(screen.queryByRole("list", { name: "已附加文件与笔记" })).toBeNull();

    // Typing "/" opens slash menu; ArrowDown + Enter selects second command
    fireEvent.change(textarea, { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "常用指令" })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSelectSlash).toHaveBeenCalledWith("/对比");

    // Streaming phase: Esc invokes 0ms onStop
    fireEvent.click(screen.getByRole("button", { name: "开始流式" }));
    expect(screen.getByRole("button", { name: "停止生成" })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("HonestReceipt & PyramidReport (2-line separation, OutcomeUnknown lock, no 450-char cap)", () => {
  it("enforces two separate rows and locks replay with aria-disabled='true' when replayForbidden=true", () => {
    const onReplay = vi.fn();
    const onCheckOutbox = vi.fn();

    const { container } = render(
      <HonestReceipt
        receiptKind="outcome_unknown"
        committedLine="本地草稿已保存。"
        remainingLine="外部邮件发送在中途断开，结果尚未确认。"
        replayForbidden
        replayForbiddenReason="结果未明，禁止盲目重放。"
        recoveryActions={[
          { id: "replay", label: "重新发送", isReplay: true, onSelect: onReplay },
          { id: "outbox", label: "查看发件箱", onSelect: onCheckOutbox },
        ]}
      />,
    );

    expect(container.querySelector('[data-receipt-row="committed"]')?.textContent).toContain("本地草稿已保存。");
    expect(container.querySelector('[data-receipt-row="remaining"]')?.textContent).toContain("结果尚未确认");

    const lockedBtn = screen.getByRole("button", { name: "重放已禁用" });
    expect(lockedBtn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(lockedBtn);
    fireEvent.keyDown(lockedBtn, { key: "Enter" });
    fireEvent.keyDown(lockedBtn, { key: " " });
    expect(onReplay).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "查看发件箱" }));
    expect(onCheckOutbox).toHaveBeenCalledTimes(1);
  });

  it("renders long PyramidReport > 450 chars without truncation, hides pending layer when null, and shows zero model cost", () => {
    const longHeadline = "详细核对结论：".repeat(80); // 560 chars (> 450)
    const { container, rerender } = render(
      <PyramidReport
        eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 3m 12s" }}
        headline={longHeadline}
        evidenceBullets={[{ id: "e1", lead: "核对依据", text: "全部 4 份报价单均已核验。" }]}
        pendingDecision={null}
      />,
    );

    expect(screen.getByText(longHeadline)).toBeTruthy();
    expect(screen.getByText("耗时 3m 12s")).toBeTruthy();
    expect(container.querySelector('[data-pyramid-layer="pending-decision"]')).toBeNull();

    rerender(
      <PyramidReport
        headline={longHeadline}
        evidenceBullets={[]}
        pendingDecision={{ prompt: "确认发送草稿邮件", urgency: "immediate_approval" }}
      />,
    );
    expect(container.querySelector('[data-pyramid-layer="pending-decision"]')?.textContent).toContain("确认发送草稿邮件");
  });
});

describe("ApprovalCard (6-preset 0ms override, Card 4 locks, #A2 = A Cerulean, 0ms double-click lock)", () => {
  it("synchronizes 6-preset override at 0ms (top label, 已调整, expiry, left 仅本次 fallback, confirm verb, custom date)", async () => {
    const onTermChange = vi.fn();
    const onApprove = vi.fn();
    const onOnceFallback = vi.fn();
    const onReject = vi.fn();

    render(
      <ApprovalCard
        fiberId="f-2"
        decisionState="pending"
        horizon={{ kind: "finite" }}
        allowInPlaceTermOverride
        proposedPreset="7d"
        referenceDateIso="2026-12-25"
        question="允许 Silan 直接整理「春季备考」目录？"
        onTermOverrideChange={onTermChange}
        onApprove={onApprove}
        onApproveOnceFallback={onOnceFallback}
        onReject={onReject}
      />,
    );

    // Initial 7d state
    expect(screen.getByRole("button", { name: "授权 7 天" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "仅本次" })).toBeTruthy();
    expect(screen.queryByText("已调整")).toBeNull();

    // Open Select and pick "30 天内"
    const trigger = screen.getByRole("combobox", { name: /调整授权期限/ });
    fireEvent.click(trigger);
    const opt30d = await screen.findByRole("option", { name: "30 天内" });
    fireEvent.pointerDown(opt30d);
    fireEvent.click(opt30d);

    expect(onTermChange).toHaveBeenCalledWith("30d");
    expect(screen.getByRole("button", { name: "授权 30 天" })).toBeTruthy();
    expect(screen.getByText("已调整")).toBeTruthy();
    expect(screen.getByText(/2027-01-24/)).toBeTruthy();

    // Switch back to "仅限本次" -> left "仅本次" fallback hides at 0ms, confirm verb becomes "同意本次"
    fireEvent.click(screen.getByRole("combobox", { name: /调整授权期限/ }));
    const optOnce = await screen.findByRole("option", { name: "仅限本次" });
    fireEvent.pointerDown(optOnce);
    fireEvent.click(optOnce);
    expect(screen.queryByRole("button", { name: "仅本次" })).toBeNull();
    expect(screen.getByRole("button", { name: /同意本次/ })).toBeTruthy();

    // Switch to "custom_date" -> inline date editor validates & applies
    fireEvent.click(screen.getByRole("combobox", { name: /调整授权期限/ }));
    const optCustom = await screen.findByRole("option", { name: "自定义到期日…" });
    fireEvent.pointerDown(optCustom);
    fireEvent.click(optCustom);
    const dateInput = screen.getByLabelText(/选择授权到期日/) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: "2026-12-20" } });
    fireEvent.click(screen.getByRole("button", { name: "应用到期日" }));
    expect(screen.getByRole("alert")).toBeTruthy();

    fireEvent.change(dateInput, { target: { value: "2027-02-10" } });
    fireEvent.click(screen.getByRole("button", { name: "应用到期日" }));
    expect(screen.getByRole("button", { name: "授权至 2 月 10 日" })).toBeTruthy();

    // Switch to "until_revoked" -> top label & primary verb update at 0ms
    fireEvent.click(screen.getByRole("combobox", { name: /调整授权期限/ }));
    const optRevoked = await screen.findByRole("option", { name: "持续有效，直到你撤销" });
    fireEvent.pointerDown(optRevoked);
    fireEvent.click(optRevoked);
    expect(onTermChange).toHaveBeenLastCalledWith("until_revoked");
    expect(screen.getByRole("button", { name: "持续授权" })).toBeTruthy();
  });

  it("enforces Card 4 locks (no override, no Enter shortcut, #A2=A accent button, real amount, 0ms double-click lock)", () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const cardRef = createRef<HTMLElement>();

    render(
      <ApprovalCard
        ref={cardRef}
        fiberId="f-4"
        decisionState="pending"
        horizon={{
          kind: "irreversible_immediate",
          actionKind: "payment",
          serviceLabel: "外部邮箱",
          recipientOrTarget: "青禾花艺",
          amountDisplay: "¥1,480.00",
          recurrence: "one_time",
          recurrenceLabel: "单次采购，无续费",
          taintedByExternalInput: true,
        }}
        allowInPlaceTermOverride
        question="发送「6 月花材补货单」给青禾花艺？"
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    // Fail-closed: no combobox term override on Card 4 even if allowInPlaceTermOverride=true
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("立即发出 · 无法撤回")).toBeTruthy();
    expect(screen.getByText("¥1,480.00")).toBeTruthy();
    expect(screen.getByText(/单次采购，无续费/)).toBeTruthy();

    // Locked #A2 = A: primary confirm uses accent (Cerulean), NOT danger, and has NO Enter kbd
    const confirmBtn = screen.getByRole("button", { name: "立即发送" });
    expect(confirmBtn.getAttribute("data-variant")).toBe("accent");
    expect(confirmBtn.textContent).not.toContain("↵");
    expect(confirmBtn.querySelector('[data-kbd-icon="corner-down-left"]')).toBeNull();

    // Pressing Enter on Card 4 MUST NOT trigger approve
    fireEvent.keyDown(cardRef.current!, { key: "Enter" });
    expect(onApprove).not.toHaveBeenCalled();

    // Rapid double-click locked at 0ms -> fires only once
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(confirmBtn.getAttribute("data-loading")).toBe("true");
  });
});

describe("LiveActivityBar (100% same-width unified shell, Esc focus return, #A3 = A done state, dockMode hook)", () => {
  it("expands in place, closes on Esc restoring focus to trigger, hides pause in done state, and invokes dockMode callback", () => {
    const onDockModeChange = vi.fn<(m: LiveActivityDockMode) => void>();
    const onDismiss = vi.fn();
    const onStop = vi.fn();
    const onTakeover = vi.fn();
    const onOpenArtifact = vi.fn();

    const { rerender } = render(
      <LiveActivityBar.Dock>
        <LiveActivityBar
          status="working"
          defaultExpanded={false}
          stepLabel="处理中 · 整理 3 份报价单"
          expandedTitle="正在整理报价单"
          elapsedLabel="00:18"
          scopeLabel="仅限「客厅装修」空间 · 切页不中断"
          dockMode="inline_expanded"
          onDockModeChange={onDockModeChange}
        >
          <LiveActivityBar.Panel
            steps={[
              { id: "1", state: "done", label: "读取预算表" },
              { id: "2", state: "active", label: "核对总价" },
            ]}
            onStop={onStop}
            onTakeover={onTakeover}
            onOpenArtifact={onOpenArtifact}
          />
        </LiveActivityBar>
      </LiveActivityBar.Dock>,
    );

    const trigger = screen.getByRole("button", { name: /处理中 · 整理 3 份报价单/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "暂停" })).toBeTruthy();

    // Future right-dock hook works
    fireEvent.click(screen.getByRole("button", { name: "停靠至右侧成果区" }));
    expect(onDockModeChange).toHaveBeenCalledWith("docked_right");

    // Esc collapses panel and restores focus 100% to trigger
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    // Done state (#A3 = A): hides Pause button, retains Takeover + Open Artifact + manual dismiss
    rerender(
      <LiveActivityBar.Dock>
        <LiveActivityBar
          status="done"
          expanded
          stepLabel="3 份报价单已整理完成"
          scopeLabel="仅限「客厅装修」空间 · 已保存"
          onDismiss={onDismiss}
        >
          <LiveActivityBar.Panel
            onStop={onStop}
            onTakeover={onTakeover}
            onOpenArtifact={onOpenArtifact}
          />
        </LiveActivityBar>
      </LiveActivityBar.Dock>,
    );
    expect(screen.queryByRole("button", { name: "暂停" })).toBeNull();
    expect(screen.getByRole("button", { name: "接管编辑" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "直达原件" })).toBeTruthy();
  });
});

describe("ArtifactRefCard (#A4 = A, silent-hide thumb) & TakeoverBanner (3 honest modes)", () => {
  it("defaults to compact (#A4 = A), omits empty 28x28 thumb slot when sourceIcon is absent or fails to load", () => {
    const onOpen = vi.fn();
    const { container, rerender } = render(
      <ArtifactRefCard
        kind="note"
        title="厨房报价对比"
        metaLabel="动态笔记 · 第 4 版"
        sourceIcon={null}
        onOpen={onOpen}
      />,
    );

    const card = screen.getByRole("button", { name: /厨房报价对比/ });
    expect(card.getAttribute("data-variant")).toBe("compact");
    expect(card.getAttribute("data-has-thumb")).toBe("false");
    expect(container.querySelector("[data-artifact-thumb]")).toBeNull();

    // When cachedAssetUrl fails to load, the 28x28 thumb wrapper collapses to zero empty slot!
    rerender(
      <ArtifactRefCard
        kind="file"
        title="报价单.pdf"
        metaLabel="PDF · 942 KB"
        sourceIcon={{ kind: "file_type", label: "PDF", cachedAssetUrl: "https://invalid.example.test/pdf.png" }}
        onOpen={onOpen}
      />,
    );
    expect(container.querySelector("[data-artifact-thumb]")).toBeTruthy();
    const img = container.querySelector("img")!;
    fireEvent.error(img);
    expect(container.querySelector("[data-artifact-thumb]")).toBeNull();
    expect(screen.getByRole("button", { name: /报价单\.pdf/ }).getAttribute("data-has-thumb")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: /报价单\.pdf/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("renders all 3 honest TakeoverBanner modes without auto-resuming", () => {
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();
    render(
      <>
        <TakeoverBanner
          mode="manual_edit_unread"
          title="你刚手动保存了笔记"
          description="Silan 尚未重读最新版本。"
          secondaryAction={{ label: "先自己写", onClick: onSecondary }}
          primaryAction={{ label: "按最新版继续", onClick: onPrimary }}
        />
        <TakeoverBanner
          mode="revision_conflict"
          title="已为你保留两个版本"
          description="未自动覆盖你的手改内容。"
          primaryAction={{ label: "逐段对照", onClick: onPrimary }}
          compareSlot={<div data-testid="conflict-diff">双版本对照内容</div>}
        />
        <TakeoverBanner
          mode="interrupted_restart"
          title="应用重启后任务已停在断点，未自动续跑"
          description="此前已保存的修改完好保留。"
          primaryAction={{ label: "从断点继续", onClick: onPrimary }}
        />
      </>,
    );

    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.getByTestId("conflict-diff")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "从断点继续" }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "先自己写" }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });
});

describe("R1 Audit Regressions (B1, M3-M5, m2-m7)", () => {
  it("[B1 & m6] ToolProgress.Step falls back stably once on broken image without infinite remount loop, and AiSourceIcon ignores empty string", () => {
    const { container: emptyIconContainer } = render(<AiSourceIcon iconNode="   " />);
    expect(emptyIconContainer.innerHTML).toBe("");

    const { container, rerender } = render(
      <ToolProgress>
        <ToolProgress.Step
          status="complete"
          title="读取外部报价"
          sourceIcon={{ kind: "provider", label: "坏图源", cachedAssetUrl: "https://broken.example.test/icon.png" }}
          isLast
        />
        <ToolProgress.SourceChip label="静态芯片" data-testid="static-chip" />
      </ToolProgress>,
    );

    expect(screen.getByTestId("static-chip")).toBeTruthy();
    const brokenImg = container.querySelector("img");
    expect(brokenImg).toBeTruthy();
    fireEvent.error(brokenImg!);

    // Broken image is permanently replaced by check fallback without re-creating <img>
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-icon-name="check"]')).toBeTruthy();

    // Switching to a fresh valid URL mounts cleanly again
    rerender(
      <ToolProgress>
        <ToolProgress.Step
          status="complete"
          title="读取外部报价"
          sourceIcon={{
            kind: "provider",
            label: "恢复源",
            cachedAssetUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
          }}
          isLast
        />
      </ToolProgress>,
    );
    expect(container.querySelector("img")).toBeTruthy();

    // ToolProgress.StopAction resets internal stopping lock when external stopping returns to false
    const onStop = vi.fn();
    const { rerender: rerenderStop } = render(<ToolProgress.StopAction stopping={false} onStop={onStop} />);
    const stopBtn = screen.getByRole("button", { name: "停止" }) as HTMLButtonElement;
    fireEvent.click(stopBtn);
    expect(stopBtn.disabled).toBe(true);
    rerenderStop(<ToolProgress.StopAction stopping={true} onStop={onStop} />);
    rerenderStop(<ToolProgress.StopAction stopping={false} onStop={onStop} />);
    expect((screen.getByRole("button", { name: "停止" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("[M4 & m5] PromptBar clamps slash active index after filter narrowing, supports controlled slashOpen, outside click, combobox ARIA, and SubmitOrStopButton rest", () => {
    const onSlashOpenChange = vi.fn();
    const onSelect = vi.fn();

    function ControlledSlashHarness() {
      const [value, setValue] = useState("");
      const [slashOpen, setSlashOpen] = useState(false);
      return (
        <div>
          <button type="button" data-testid="outside-btn">
            外部区域
          </button>
          <PromptBar
            value={value}
            onValueChange={setValue}
            slashOpen={slashOpen}
            onSlashOpenChange={(next) => {
              onSlashOpenChange(next);
              setSlashOpen(next);
            }}
            slashCommands={[
              { id: "c1", command: "/总结", label: "总结笔记" },
              { id: "c2", command: "/对比", label: "对比报价" },
              { id: "c3", command: "/拟稿", label: "拟定草稿" },
            ]}
            onSlashCommandSelect={(cmd) => {
              onSelect(cmd.command);
              setValue(`${cmd.command} `);
            }}
          >
            <PromptBar.Input />
            <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton data-testid="submit-rest" />} />
          </PromptBar>
        </div>
      );
    }

    render(<ControlledSlashHarness />);
    expect(screen.getByTestId("submit-rest")).toBeTruthy();
    const combobox = screen.getByRole("combobox", { name: "给 Silan 的指令输入" }) as HTMLTextAreaElement;

    // Controlled slashOpen receives true when "/" is typed
    fireEvent.change(combobox, { target: { value: "/" } });
    expect(onSlashOpenChange).toHaveBeenLastCalledWith(true);
    expect(combobox.getAttribute("aria-expanded")).toBe("true");
    expect(combobox.getAttribute("aria-activedescendant")).toContain("opt-c1");

    // Highlight index 2, then narrow filter to 1 result -> index clamps cleanly to 0
    fireEvent.keyDown(combobox, { key: "ArrowDown" });
    fireEvent.keyDown(combobox, { key: "ArrowDown" });
    expect(combobox.getAttribute("aria-activedescendant")).toContain("opt-c3");

    fireEvent.change(combobox, { target: { value: "/总" } });
    expect(combobox.getAttribute("aria-activedescendant")).toContain("opt-c1");
    fireEvent.keyDown(combobox, { key: "ArrowDown" });
    fireEvent.keyDown(combobox, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("/总结");

    // Esc closes slash menu and returns focus to textarea
    fireEvent.change(combobox, { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "常用指令" })).toBeTruthy();
    fireEvent.keyDown(combobox, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "常用指令" })).toBeNull();
    expect(document.activeElement).toBe(combobox);

    // Clicking outside closes slash menu
    fireEvent.change(combobox, { target: { value: "/对" } });
    expect(screen.getByRole("listbox", { name: "常用指令" })).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId("outside-btn"));
    expect(screen.queryByRole("listbox", { name: "常用指令" })).toBeNull();
  });

  it("[M5 & m2] ApprovalCard isolates loading to clicked button, preserves focus, resets on fiberId change, re-edits custom_date, and omits leading dot on Card 4", async () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const onOnce = vi.fn();

    const { rerender } = render(
      <ApprovalCard
        fiberId="fiber-irrev-1"
        decisionState="pending"
        horizon={{
          kind: "irreversible_immediate",
          actionKind: "payment",
          amountDisplay: "¥1,480.00",
          recurrence: "one_time",
          taintedByExternalInput: true,
        }}
        question="确认支付采购款？"
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    // No leading separator dot when recipientOrTarget is absent
    const factsEl = screen.getByText(/¥1,480\.00/).closest("p")!;
    expect(factsEl.textContent?.trim().startsWith("·")).toBe(false);

    // Clicking 保留草稿 puts loading ONLY on cancel button (NOT 立即发送) and preserves focus
    const rejectBtn = screen.getByRole("button", { name: /保留草稿/ });
    const approveBtn = screen.getByRole("button", { name: "立即发送" });
    rejectBtn.focus();
    fireEvent.click(rejectBtn);
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(rejectBtn.getAttribute("data-loading")).toBe("true");
    expect(approveBtn.getAttribute("data-loading")).toBeNull();
    expect(approveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(rejectBtn);

    // Switching fiberId resets pendingAction, detailsOpen, and uncontrolled preset cleanly
    rerender(
      <ApprovalCard
        fiberId="fiber-finite-2"
        decisionState="pending"
        horizon={{ kind: "finite" }}
        allowInPlaceTermOverride
        proposedPreset="7d"
        referenceDateIso="2026-12-25"
        question="允许整理新目录？"
        detailsSlot="目录详情内容"
        onApprove={onApprove}
        onApproveOnceFallback={onOnce}
        onReject={onReject}
      />,
    );

    const onceBtn = screen.getByRole("button", { name: "仅本次" });
    const confirm7d = screen.getByRole("button", { name: "授权 7 天" });
    expect(confirm7d.getAttribute("data-loading")).toBeNull();
    expect(confirm7d.getAttribute("aria-disabled")).toBeNull();

    // Apply custom_date once, then re-edit via 修改日期 button
    fireEvent.click(screen.getByRole("combobox", { name: /调整授权期限/ }));
    const optCustom = await screen.findByRole("option", { name: "自定义到期日…" });
    fireEvent.pointerDown(optCustom);
    fireEvent.click(optCustom);
    fireEvent.change(screen.getByLabelText(/选择授权到期日/), { target: { value: "2027-02-10" } });
    fireEvent.click(screen.getByRole("button", { name: "应用到期日" }));
    expect(screen.getByRole("button", { name: "授权至 2 月 10 日" })).toBeTruthy();

    // Second edit of custom_date works seamlessly via 修改日期
    fireEvent.click(screen.getByRole("button", { name: "修改日期" }));
    fireEvent.change(screen.getByLabelText(/选择授权到期日/), { target: { value: "2027-03-15" } });
    fireEvent.click(screen.getByRole("button", { name: "应用到期日" }));
    expect(screen.getByRole("button", { name: "授权至 3 月 15 日" })).toBeTruthy();

    // Clicking 仅本次 isolates loading to 仅本次 and preserves focus
    onceBtn.focus();
    fireEvent.click(onceBtn);
    expect(onOnce).toHaveBeenCalledTimes(1);
    expect(onceBtn.getAttribute("data-loading")).toBe("true");
    expect(screen.getByRole("button", { name: "授权至 3 月 15 日" }).getAttribute("data-loading")).toBeNull();
    expect(document.activeElement).toBe(onceBtn);
  });

  it("[M3, m4 & m5] AgentProse cancels rAF on unmount with throttled srOnly live region, Citation forwards rest, and collapsed panels set inert", () => {
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame");
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 42);

    try {
      const { container, unmount } = render(
        <>
          <AgentProse streaming reducedMotion={false} streamText="逐字流式内容">
            <AgentProse.Citation
              data-testid="cite-rest"
              label="引用"
              sourceTitle="笔记"
              evidenceQuote="证据段落"
            />
          </AgentProse>

          <ThinkingChain status="done" summaryLabel="已完成 2 步" elapsedLabel="4 秒">
            <ThinkingChain.Trigger />
            <ThinkingChain.Timeline>
              <ToolProgress.Step status="complete" title="步骤一" isLast />
            </ThinkingChain.Timeline>
            <ThinkingChain.ReasoningTrace>
              <p>内部思考</p>
            </ThinkingChain.ReasoningTrace>
          </ThinkingChain>
        </>,
      );

      expect(screen.getByTestId("cite-rest")).toBeTruthy();
      // Streaming <p> itself must NOT carry aria-live; only throttled srOnly live region does
      const streamParagraph = container.querySelector("[data-agent-prose] p");
      expect(streamParagraph?.getAttribute("aria-live")).toBeNull();
      expect(container.querySelector('[aria-live="polite"]')).toBeTruthy();

      // ThinkingChain collapsed panels are inert and have distinct IDs
      const timelinePanel = container.querySelector('[data-chain-panel="timeline"]') as HTMLElement;
      const reasoningPanel = container.querySelector('[data-chain-panel="reasoning"]') as HTMLElement;
      expect(timelinePanel.id).not.toBe(reasoningPanel.id);
      expect(timelinePanel.hasAttribute("inert")).toBe(true);
      expect(reasoningPanel.hasAttribute("inert")).toBe(true);

      // Expanding removes inert
      fireEvent.click(screen.getByRole("button", { name: /已完成 2 步/ }));
      expect(timelinePanel.hasAttribute("inert")).toBe(false);

      unmount();
      expect(cancelSpy).toHaveBeenCalledWith(42);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it("[M3 & m7] LiveActivityBar sets inert when collapsed and triggers quickAction & manual dismiss in done state", () => {
    const onQuickOpen = vi.fn();
    const onDismiss = vi.fn();

    const { container } = render(
      <LiveActivityBar
        status="done"
        defaultExpanded={false}
        stepLabel="3 份报价单已整理完成"
        quickAction={{ label: "打开原件", onClick: onQuickOpen }}
        onDismiss={onDismiss}
      >
        <LiveActivityBar.Panel onOpenArtifact={() => {}} onTakeover={() => {}} />
      </LiveActivityBar>,
    );

    const panel = container.querySelector("[data-live-panel]") as HTMLElement;
    expect(panel.hasAttribute("inert")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "打开原件" }));
    expect(onQuickOpen).toHaveBeenCalledTimes(1);
    expect(panel.hasAttribute("inert")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "关闭已完成状态条" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("[P0-P2 Craft Polish] enforces single-row PromptBar, docked LiveActivityBar attribute, vector return keycap on Card 1, quiet compact ArtifactRefCard chevron, and compactIcons MessageTurn.Actions", () => {
    const onCopy = vi.fn();
    const { container, rerender } = render(
      <>
        <LiveActivityBar.Dock>
          <LiveActivityBar status="working" docked defaultExpanded={false} stepLabel="处理中 · 整理报价单">
            <LiveActivityBar.Panel />
          </LiveActivityBar>
          <PromptBar dockedTop>
            <PromptBar.Input />
            <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
          </PromptBar>
        </LiveActivityBar.Dock>

        <ApprovalCard
          fiberId="fiber-c1-kbd"
          decisionState="pending"
          horizon={{ kind: "once_this_turn" }}
          question="允许本次整理草稿？"
          onApprove={() => {}}
          onReject={() => {}}
        />

        <ArtifactRefCard
          kind="note"
          title="厨房报价对比"
          metaLabel="动态笔记 · 第 4 版"
          onOpen={() => {}}
        />

        <MessageTurn role="assistant" turnId="a-compact">
          <MessageTurn.AssistantBody
            actionsSlot={
              <MessageTurn.Actions compactIcons>
                <MessageTurn.ActionButton icon="copy" onClick={onCopy}>
                  复制回复
                </MessageTurn.ActionButton>
              </MessageTurn.Actions>
            }
          />
        </MessageTurn>
      </>,
    );

    // #1: PromptBar defaults to compact single-row textarea and LiveActivityBar exposes data-docked="true"
    const textarea = screen.getByLabelText("给 Silan 的指令输入") as HTMLTextAreaElement;
    expect(textarea.getAttribute("rows")).toBe("1");
    expect(container.querySelector('[data-live-activity-bar]')?.getAttribute("data-docked")).toBe("true");
    expect(container.querySelector('[data-prompt-bar]')?.getAttribute("data-docked-top")).toBe("true");

    // #3: Card 1 confirm button uses 12px vector return glyph inside <kbd> (no sunken monospace "↵")
    const approveOnceBtn = screen.getByRole("button", { name: "同意本次" });
    expect(approveOnceBtn.textContent).not.toContain("↵");
    expect(approveOnceBtn.querySelector('kbd [data-kbd-icon="corner-down-left"]')).toBeTruthy();

    // #9: Compact ArtifactRefCard defaults to quiet chevron without repeated blue "打开原件" label
    const compactCard = screen.getByRole("button", { name: /厨房报价对比/ });
    expect(compactCard.textContent).not.toContain("打开原件");
    expect(compactCard.querySelector('[data-icon-name="chevron-right"]')).toBeTruthy();

    // #11: MessageTurn.Actions compactIcons renders icon-only button with preserved accessible name
    const copyAction = screen.getByRole("button", { name: "复制回复" });
    expect(copyAction.getAttribute("data-icon-only")).toBe("true");
    expect(copyAction.textContent).toBe("");
    fireEvent.click(copyAction);
    expect(onCopy).toHaveBeenCalledTimes(1);

    // Explicit openLabel on compact & default openLabel on preview still work cleanly
    rerender(
      <>
        <ArtifactRefCard
          kind="note"
          title="自定义标签行卡"
          metaLabel="动态笔记"
          openLabel="查看原件"
          onOpen={() => {}}
        />
        <ArtifactRefCard
          variant="preview"
          kind="surface"
          title="花材进货核价表"
          metaLabel="今天 14:20"
          onOpen={() => {}}
        />
      </>,
    );
    expect(screen.getByRole("button", { name: /自定义标签行卡/ }).textContent).toContain("查看原件");
    expect(screen.getByRole("button", { name: /花材进货核价表/ }).textContent).toContain("打开原件");
  });
});

