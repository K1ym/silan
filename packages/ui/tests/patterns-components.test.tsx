import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalCard,
  HonestReceipt,
  LiveActivityBar,
  PromptBar,
  type ApprovalDecisionState,
} from "../src/ai/index.ts";
import { Button, Icon, Kbd, ListRow, StatusDot } from "../src/components/index.ts";
import * as RootUi from "../src/index.ts";
import {
  AuthorizedDeviceListPanel,
  AwayReturnPyramidBridge,
  C3RevokeConfirmationCard,
  DelegationControlPattern,
  DockableLiveActivityShell,
  FourControlsBoundaryBar,
  IrreversibleForgetDialog,
  MultiEntryDecisionSyncGroup,
  NoteCoAuthorHeader,
  ObserverDetachedBanner,
  ReceiptToArtifactBridge,
  RelayTakeoverNoticeCard,
  RemoteExecutionAttributionBar,
  StandbyOfflineQueueCard,
  ThreeWayConflictPanel,
  type AuthorizedDeviceItem,
  type DelegationLifecycleStage,
  type DockableLiveActivityMode,
  type NoteCoAuthorTab,
  type ThreeWayConflictBlockItem,
} from "../src/patterns/index.ts";

afterEach(cleanup);

const OPS_JARGON_RX = /\b(?:192\.168\.|8443|wss:\/\/|fencingToken|authorityEpoch|DPoP|CapToken|primary_host|node_worker)\b/i;
const RUNTIME_COST_RX = /(?:本次已产生费用|单次上限|模型运行费用|USD|\$\d+\.\d+)/i;

describe("P2 Craft Polish (Shared Kbd return glyph & LiveActivityBar dot rail)", () => {
  it("renders optical 12px vector return glyph inside Kbd and Button shortcut='↵' without raw glyph text", () => {
    const { container } = render(
      <>
        <Kbd data-testid="standalone-return">↵</Kbd>
        <Button variant="accent" shape="pill" shortcut="↵">
          确认执行
        </Button>
      </>,
    );

    const kbd = screen.getByTestId("standalone-return");
    expect(kbd.textContent).toBe("");
    expect(kbd.getAttribute("aria-label")).toBe("回车");
    expect(kbd.querySelector('[data-kbd-icon="corner-down-left"]')).toBeTruthy();

    const btn = screen.getByRole("button", { name: "确认执行" });
    expect(btn.textContent).not.toContain("↵");
    expect(btn.querySelector("kbd")?.getAttribute("aria-label")).toBeNull();
    expect(btn.querySelector('kbd [data-kbd-icon="corner-down-left"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-kbd-icon="corner-down-left"]').length).toBe(2);
  });

  it("aligns LiveActivityBar dot step nodes with data-node-kind='dot' matching ToolProgress", () => {
    const { container } = render(
      <LiveActivityBar status="working" defaultExpanded stepLabel="整理报价单">
        <LiveActivityBar.Panel
          steps={[
            { id: "s1", state: "done", label: "读取预算表" },
            { id: "s2", state: "active", label: "重算橱柜总价" },
            { id: "s3", state: "queued", label: "生成说明" },
          ]}
        />
      </LiveActivityBar>,
    );

    const nodes = container.querySelectorAll("[data-live-step] [data-node-kind]");
    expect(nodes.length).toBe(3);
    expect(nodes[0]?.getAttribute("data-node-kind")).toBe("icon");
    expect(nodes[1]?.getAttribute("data-node-kind")).toBe("dot");
    expect(nodes[2]?.getAttribute("data-node-kind")).toBe("dot");
  });
});

describe("Pattern 1 · Co-Author Handover & 409 Three-Way Conflict (#P1 = A)", () => {
  it("ReceiptToArtifactBridge forwards ref/rest, opens live artifact, and silently hides missing or broken sourceIcon", () => {
    const bridgeRef = createRef<HTMLElement>();
    const onOpenTarget = vi.fn();
    const { container, rerender } = render(
      <ReceiptToArtifactBridge
        ref={bridgeRef}
        data-testid="bridge"
        receiptSlot={
          <HonestReceipt
            receiptKind="rejected"
            committedLine="已更新「花材进货核价单」。"
            remainingLine="确认邮件留在草稿箱。"
            replayForbidden={false}
          />
        }
        targetArtifact={{
          kind: "note",
          id: "note-1",
          title: "花材进货核价单",
          revision: 5,
          sourceIcon: null,
        }}
        onOpenTarget={onOpenTarget}
      />,
    );

    const el = screen.getByTestId("bridge");
    expect(bridgeRef.current).toBe(el);
    expect(el.getAttribute("data-target-open")).toBe("false");
    expect(container.querySelector("[data-artifact-thumb]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /花材进货核价单/ }));
    expect(onOpenTarget).toHaveBeenCalledWith("note-1");

    // Broken cached URL silently vanishes with zero placeholder thumb
    rerender(
      <ReceiptToArtifactBridge
        ref={bridgeRef}
        data-testid="bridge"
        isTargetCurrentlyOpen
        receiptSlot={
          <HonestReceipt
            receiptKind="rejected"
            committedLine="已更新「花材进货核价单」。"
            remainingLine="确认邮件留在草稿箱。"
            replayForbidden={false}
          />
        }
        targetArtifact={{
          kind: "note",
          id: "note-1",
          title: "花材进货核价单",
          revision: 5,
          sourceIcon: { kind: "file_type", label: "缺失图标", cachedAssetUrl: "https://broken.invalid/icon.png" },
        }}
        onOpenTarget={onOpenTarget}
      />,
    );

    expect(screen.getByTestId("bridge").getAttribute("data-target-open")).toBe("true");
    const img = container.querySelector("img");
    expect(img).toBeTruthy();
    fireEvent.error(img!);
    expect(container.querySelector("[data-artifact-thumb]")).toBeNull();
  });

  it("NoteCoAuthorHeader switches plain tabs at 0ms, hides banner when synced, and links manual_edit_unread / conflict_pending", () => {
    const headerRef = createRef<HTMLElement>();
    const onTabChange = vi.fn();
    const onContinue = vi.fn();
    const onKeepWriting = vi.fn();
    const onJump = vi.fn();

    function Harness() {
      const [tab, setTab] = useState<NoteCoAuthorTab>("body");
      return (
        <NoteCoAuthorHeader
          ref={headerRef}
          data-testid="note-header"
          title="花材进货核价单"
          revision={5}
          sourceIcon={null}
          activeTab={tab}
          onTabChange={(next) => {
            setTab(next);
            onTabChange(next);
          }}
          syncState={{ kind: "manual_edit_unread", savedRevision: 5, savedAtLabel: "14:21" }}
          onContinueWithLatest={onContinue}
          onKeepWritingAlone={onKeepWriting}
          onJumpToConflict={onJump}
        >
          <p>纯净纸面正文</p>
        </NoteCoAuthorHeader>
      );
    }

    const { container, rerender } = render(<Harness />);
    expect(headerRef.current).toBe(screen.getByTestId("note-header"));
    expect(container.querySelector("[data-ai-source-icon]")).toBeNull();
    expect(screen.getByText("第 5 版")).toBeTruthy();
    expect(screen.getByText(/你刚手动保存了第 5 版/)).toBeTruthy();
    expect(screen.getByText(/14:21 保存/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "先自己写" }));
    fireEvent.click(screen.getByRole("button", { name: "按最新版让 Silan 继续" }));
    expect(onKeepWriting).toHaveBeenCalledTimes(1);
    expect(onContinue).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "历史" }));
    expect(onTabChange).toHaveBeenCalledWith("history");

    rerender(
      <NoteCoAuthorHeader
        title="花材进货核价单"
        revision={6}
        activeTab="body"
        onTabChange={onTabChange}
        syncState={{ kind: "synced", updatedLabel: "刚刚同步" }}
      />,
    );
    expect(container.querySelector("[data-takeover-banner]")).toBeNull();

    rerender(
      <NoteCoAuthorHeader
        title="花材进货核价单"
        revision={6}
        activeTab="body"
        onTabChange={onTabChange}
        syncState={{ kind: "conflict_pending", conflictCount: 2 }}
        onJumpToConflict={onJump}
      />,
    );
    expect(screen.getByText(/有 2 处段落同时改动/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往逐段对照" }));
    expect(onJump).toHaveBeenCalledTimes(1);

    // Omitted callbacks disable primary buttons to prevent silent no-op clicks
    rerender(
      <NoteCoAuthorHeader
        title="花材进货核价单"
        revision={6}
        activeTab="body"
        onTabChange={onTabChange}
        syncState={{ kind: "manual_edit_unread", savedRevision: 6, savedAtLabel: "14:25" }}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "按最新版让 Silan 继续" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("ThreeWayConflictPanel enforces locked #P1 = A inline two-column diff, adjacent surface intact badge, and 3 resolution actions", () => {
    const panelRef = createRef<HTMLElement>();
    const onKeepHuman = vi.fn();
    const onAcceptAgent = vi.fn();
    const onOpenManualMerge = vi.fn();

    const conflict: ThreeWayConflictBlockItem = {
      blockId: "blk-1",
      conflictKind: "human_protected",
      humanVersion: {
        text: "本周玫瑰改为周一早间送达。",
        savedAtLabel: "14:21 保存",
        highlightRange: [4, 12],
      },
      agentProposal: {
        text: "本周玫瑰改为周五午后送达。",
        baseRevision: 4,
        highlightRange: [4, 12],
      },
      resolutionState: "unresolved",
    };

    const { container, rerender } = render(
      <ThreeWayConflictPanel
        ref={panelRef}
        data-testid="conflict-panel"
        baseRevision={4}
        currentRevision={5}
        preservedCleanBlockCount={3}
        adjacentSurfaceIntact
        adjacentSurfaceLabel="相邻核价计算器模块"
        conflicts={[conflict]}
        onKeepHuman={onKeepHuman}
        onAcceptAgent={onAcceptAgent}
        onOpenManualMerge={onOpenManualMerge}
      />,
    );

    const el = screen.getByTestId("conflict-panel");
    expect(panelRef.current).toBe(el);
    expect(el.getAttribute("data-presentation")).toBe("inline");
    expect(el.textContent).toContain("相邻核价计算器模块零降级");
    expect(el.textContent).toContain("绝不自动覆盖人工手改");
    expect(el.textContent).not.toContain("刷新页面重试");
    expect(container.querySelectorAll("mark").length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "保留我的版本" }));
    fireEvent.click(screen.getByRole("button", { name: "采纳此版本" }));
    fireEvent.click(screen.getByRole("button", { name: "手动合并两版文字" }));
    expect(onKeepHuman).toHaveBeenCalledWith("blk-1");
    expect(onAcceptAgent).toHaveBeenCalledWith("blk-1");
    expect(onOpenManualMerge).toHaveBeenCalledWith("blk-1");

    rerender(
      <ThreeWayConflictPanel
        baseRevision={4}
        currentRevision={6}
        preservedCleanBlockCount={3}
        adjacentSurfaceIntact
        conflicts={[{ ...conflict, resolutionState: "kept_human" }]}
        onKeepHuman={onKeepHuman}
        onAcceptAgent={onAcceptAgent}
        onOpenManualMerge={onOpenManualMerge}
      />,
    );
    expect(screen.getByText(/已保留你的版本，另一版保留在历史快照中/)).toBeTruthy();
    expect(screen.getByText(/全部并发冲突已处理完成/)).toBeTruthy();
    // [Major-3] Single resolved block receives focus on .resolvedRow and announces exact verdict
    const resolvedRow = container.querySelector('[data-conflict-block="blk-1"]');
    expect(resolvedRow?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(resolvedRow);
    expect(container.querySelector("[data-conflict-live-region]")?.textContent).toBe(
      "已保留你的版本。已解决 1 处冲突，剩余 0 处。",
    );
  });

  it("ThreeWayConflictPanel transfers keyboard focus to next unresolved block then final resolvedRow with exact semantic live announcements", () => {
    const conflictA: ThreeWayConflictBlockItem = {
      blockId: "blk-a",
      conflictKind: "human_protected",
      humanVersion: { text: "段落 A 人工手改版", savedAtLabel: "14:21 保存" },
      agentProposal: { text: "段落 A 提议版", baseRevision: 4 },
      resolutionState: "unresolved",
    };
    const conflictB: ThreeWayConflictBlockItem = {
      blockId: "blk-b",
      conflictKind: "modified",
      humanVersion: { text: "段落 B 人工手改版", savedAtLabel: "14:22 保存" },
      agentProposal: { text: "段落 B 提议版", baseRevision: 4 },
      resolutionState: "unresolved",
    };

    const { container, rerender } = render(
      <ThreeWayConflictPanel
        baseRevision={4}
        currentRevision={5}
        preservedCleanBlockCount={4}
        adjacentSurfaceIntact
        conflicts={[conflictA, conflictB]}
        onKeepHuman={() => {}}
        onAcceptAgent={() => {}}
        onOpenManualMerge={() => {}}
      />,
    );

    // Resolving blk-a via accepted_agent moves focus to blk-b's first action button
    rerender(
      <ThreeWayConflictPanel
        baseRevision={4}
        currentRevision={6}
        preservedCleanBlockCount={4}
        adjacentSurfaceIntact
        conflicts={[{ ...conflictA, resolutionState: "accepted_agent" }, conflictB]}
        onKeepHuman={() => {}}
        onAcceptAgent={() => {}}
        onOpenManualMerge={() => {}}
      />,
    );
    const nextActionBtn = container.querySelector(
      '[data-conflict-block="blk-b"] [data-conflict-action="keep-human"]',
    );
    expect(document.activeElement).toBe(nextActionBtn);
    expect(container.querySelector("[data-conflict-live-region]")?.textContent).toBe(
      "已采纳 Silan 提议版本。已解决 1 处冲突，剩余 1 处。",
    );

    // Resolving final blk-b via merged_manually moves focus to blk-b's resolvedRow
    rerender(
      <ThreeWayConflictPanel
        baseRevision={4}
        currentRevision={7}
        preservedCleanBlockCount={4}
        adjacentSurfaceIntact
        conflicts={[
          { ...conflictA, resolutionState: "accepted_agent" },
          { ...conflictB, resolutionState: "merged_manually" },
        ]}
        onKeepHuman={() => {}}
        onAcceptAgent={() => {}}
        onOpenManualMerge={() => {}}
      />,
    );
    const finalResolvedRow = container.querySelector('[data-conflict-block="blk-b"]');
    expect(document.activeElement).toBe(finalResolvedRow);
    expect(container.querySelector("[data-conflict-live-region]")?.textContent).toBe(
      "已手动合并两版文字。已解决 2 处冲突，剩余 0 处。",
    );
  });
});

describe("Pattern 2 · Delegation Lifecycle, C3 Revoke (#P2 = A) & Four Controls", () => {
  it("DelegationControlPattern renders natural Chinese stage labels, single Cerulean ApprovalCard, and zero runtime cost", () => {
    const ref = createRef<HTMLElement>();
    const onStageChange = vi.fn();

    function Harness() {
      const [stage, setStage] = useState<DelegationLifecycleStage>("finite");
      return (
        <DelegationControlPattern
          ref={ref}
          data-testid="delegation-pattern"
          activeStage={stage}
          onStageChange={(next) => {
            setStage(next);
            onStageChange(next);
          }}
          approvalCardSlot={
            <ApprovalCard
              fiberId={`f-${stage}`}
              decisionState="pending"
              horizon={
                stage === "once_this_turn"
                  ? { kind: "once_this_turn" }
                  : stage === "finite"
                    ? { kind: "finite" }
                    : { kind: "until_revoked" }
              }
              question="允许 Silan 整理「花店进货单」目录？"
              onApprove={() => {}}
              onReject={() => {}}
            />
          }
        />
      );
    }

    render(<Harness />);
    const root = screen.getByTestId("delegation-pattern");
    expect(ref.current).toBe(root);
    expect(root.textContent).not.toMatch(/\b(?:finite|until_revoked|once_this_turn)\b/);
    expect(root.textContent).not.toMatch(RUNTIME_COST_RX);

    // Single active confirm button uses Cerulean accent
    const approveBtn = root.querySelector('[data-approval-action="approve"]');
    expect(approveBtn?.getAttribute("data-variant")).toBe("accent");

    fireEvent.click(screen.getByRole("radio", { name: "持续直到撤销" }));
    expect(onStageChange).toHaveBeenCalledWith("until_revoked");
    expect(root.getAttribute("data-active-stage")).toBe("until_revoked");
  });

  it("C3RevokeConfirmationCard locks #P2 = A neutral primary confirm button, blocks double-clicks at 0ms, and supports Esc", () => {
    const ref = createRef<HTMLElement>();
    const onConfirmRevoke = vi.fn();
    const onKeepCurrent = vi.fn();

    const { rerender } = render(
      <C3RevokeConfirmationCard
        ref={ref}
        data-testid="c3-revoke"
        fiberId="fiber-c3-1"
        decisionState="pending"
        folderDisplayName="花店进货单"
        currentTermSummary="原持续至 1 月 1 日"
        activeRunCount={1}
        savedFilesPreservedHint="此前已保存的 4 份报价单会原样保留。"
        scopeDetailsSlot="本地目录「花店进货单」"
        onConfirmRevoke={onConfirmRevoke}
        onKeepCurrent={onKeepCurrent}
      />,
    );

    const card = screen.getByTestId("c3-revoke");
    expect(ref.current).toBe(card);
    expect(card.getAttribute("data-confirm-tone")).toBe("primary");
    expect(card.textContent).not.toMatch(RUNTIME_COST_RX);

    // Locked #P2 = A: neutral primary confirm button, NOT danger red
    const confirmBtn = screen.getByRole("button", { name: "立即收回权限" });
    expect(confirmBtn.getAttribute("data-variant")).toBe("primary");

    // Toggle details fold
    fireEvent.click(screen.getByRole("button", { name: "查看目录范围" }));
    expect(screen.getByText("本地目录「花店进货单」")).toBeTruthy();

    // 0ms anti-double-click guard
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(onConfirmRevoke).toHaveBeenCalledTimes(1);
    expect(card.getAttribute("data-decision-state")).toBe("in_flight");

    // Switching fiberId resets pending guard and allows Escape -> onKeepCurrent
    rerender(
      <C3RevokeConfirmationCard
        ref={ref}
        data-testid="c3-revoke"
        fiberId="fiber-c3-2"
        decisionState="pending"
        folderDisplayName="花店进货单"
        currentTermSummary="原持续至 1 月 1 日"
        activeRunCount={0}
        savedFilesPreservedHint="此前已保存的 4 份报价单会原样保留。"
        onConfirmRevoke={onConfirmRevoke}
        onKeepCurrent={onKeepCurrent}
      />,
    );

    fireEvent.keyDown(screen.getByTestId("c3-revoke"), { key: "Escape" });
    expect(onKeepCurrent).toHaveBeenCalledTimes(1);
  });

  it("FourControlsBoundaryBar renders 4 distinct semantic control cards with zero runtime cost", () => {
    const ref = createRef<HTMLElement>();
    const stopSpy = vi.fn();
    const disabledSpy = vi.fn();

    render(
      <FourControlsBoundaryBar
        ref={ref}
        data-testid="four-controls"
        actions={[
          {
            kind: "stop",
            label: "停止任务",
            timingBadge: "即时生效",
            effectSummary: "中止后续步骤。",
            boundaryNote: "切页不停止。",
            enabled: true,
            onTrigger: stopSpy,
          },
          {
            kind: "revoke",
            label: "收回权限",
            timingBadge: "撤权即停",
            effectSummary: "阻断未来写入。",
            boundaryNote: "不删已存文件。",
            enabled: true,
            onTrigger: () => {},
          },
          {
            kind: "undo",
            label: "撤回修改",
            timingBadge: "保护手改",
            effectSummary: "保留人工手改。",
            boundaryNote: "不假装撤回外发。",
            enabled: false,
            disabledReason: "当前无可撤回批次",
            onTrigger: disabledSpy,
          },
          {
            kind: "forget",
            label: "彻底遗忘",
            timingBadge: "不可逆",
            effectSummary: "物理清理受控范围。",
            boundaryNote: "区分归档，不含已外发副本。",
            enabled: true,
            onTrigger: () => {},
          },
        ]}
      />,
    );

    const root = screen.getByTestId("four-controls");
    expect(ref.current).toBe(root);
    expect(root.textContent).not.toMatch(RUNTIME_COST_RX);
    expect(root.querySelector('[data-control-trigger="forget"]')?.getAttribute("data-variant")).toBe(
      "danger-ghost",
    );

    fireEvent.click(root.querySelector('[data-control-trigger="stop"]')!);
    fireEvent.click(root.querySelector('[data-control-trigger="undo"]')!);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(disabledSpy).not.toHaveBeenCalled();
  });

  it("IrreversibleForgetDialog locks initial focus on Cancel, blocks Enter destruction, offers Archive, and restores focus on close", async () => {
    const onArchive = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    function ForgetHarness() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <>
          <Button ref={triggerRef} onClick={() => setOpen(true)}>
            打开遗忘框
          </Button>
          <IrreversibleForgetDialog
            data-testid="forget-dialog"
            open={open}
            targetName="个人体检记录"
            externalCopyBoundaryNote="此前已发送给他人或导出的副本不受影响。"
            returnFocusRef={triggerRef}
            onArchiveInstead={() => {
              onArchive();
              setOpen(false);
            }}
            onCancel={() => {
              onCancel();
              setOpen(false);
            }}
            onConfirmForget={() => {
              onConfirm();
              setOpen(false);
            }}
          />
        </>
      );
    }

    render(<ForgetHarness />);
    const trigger = screen.getByRole("button", { name: "打开遗忘框" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("此前已发送给他人或导出的副本不受影响");

    const cancelBtn = screen.getByRole("button", { name: "取消" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });

    // Pressing Enter on popup does NOT trigger destructive confirm
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();

    // Archive alternative works cleanly without calling confirm
    fireEvent.click(screen.getByRole("button", { name: "改为归档" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    // Re-open, press Escape -> onCancel + focus returns to trigger
    fireEvent.click(trigger);
    await screen.findByRole("alertdialog");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
    });

    // Re-open and explicitly click confirm
    fireEvent.click(trigger);
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "彻底遗忘此空间" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe("Pattern 3 · Detached Continuation, Multi-Entry Sync & Right-Dock Hook (#P3 = A)", () => {
  it("ObserverDetachedBanner never misreports stopped, exposes zero stop button, and calls onRetryConnect", () => {
    const ref = createRef<HTMLElement>();
    const onRetry = vi.fn();

    const { rerender } = render(
      <ObserverDetachedBanner
        ref={ref}
        data-testid="detach-banner"
        connectionState="reconnecting"
        backgroundStillRunning
        onRetryConnect={onRetry}
      />,
    );

    const banner = screen.getByTestId("detach-banner");
    expect(ref.current).toBe(banner);
    expect(banner.getAttribute("data-background-running")).toBe("true");
    expect(banner.textContent).toContain("后台整理仍在继续");
    expect(banner.textContent).not.toContain("已停止");
    expect(screen.queryByRole("button", { name: /停止/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "立即重连" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <ObserverDetachedBanner
        ref={ref}
        data-testid="detach-banner"
        connectionState="restored"
        backgroundStillRunning
        onRetryConnect={onRetry}
      />,
    );
    expect(banner.textContent).toContain("已恢复连接");
    expect(screen.queryByRole("button", { name: "立即重连" })).toBeNull();
  });

  it("MultiEntryDecisionSyncGroup synchronizes chat/sidebar entries and calmly converges 409 already_settled & stale", () => {
    const ref = createRef<HTMLElement>();
    const onViewProgress = vi.fn();

    function SyncHarness() {
      const [state, setState] = useState<ApprovalDecisionState>("pending");
      const [other, setOther] = useState(false);

      return (
        <>
          <Button
            size="sm"
            onClick={() => {
              setState("settled");
              setOther(true);
            }}
          >
            模拟并发已决
          </Button>
          <Button size="sm" onClick={() => setState("stale")}>
            模拟已失效
          </Button>
          <MultiEntryDecisionSyncGroup
            ref={ref}
            data-testid="sync-group"
            decision={{
              suspendedFiberId: "fiber-sync-9",
              decisionState: state,
              settledByOtherEntry: other,
            }}
            onViewLatestProgress={onViewProgress}
            chatCardSlot={
              <ApprovalCard
                fiberId="fiber-sync-9"
                decisionState={state}
                horizon={{ kind: "once_this_turn" }}
                question="更新客厅预算表？"
                onApprove={() => setState("in_flight")}
                onReject={() => setState("rejected")}
              />
            }
            sidebarRowSlot={
              <ListRow
                density="compact"
                interactive={false}
                leading={<StatusDot status={state === "pending" ? "waiting" : "working"} showLabel={false} />}
              >
                <ListRow.Content>
                  <ListRow.Title>客厅装修报价核对</ListRow.Title>
                </ListRow.Content>
              </ListRow>
            }
          />
        </>
      );
    }

    render(<SyncHarness />);
    const group = screen.getByTestId("sync-group");
    expect(ref.current).toBe(group);

    // Clicking approve locks both entries at 0ms
    fireEvent.click(screen.getByRole("button", { name: "同意本次" }));
    expect(group.getAttribute("data-decision-state")).toBe("in_flight");
    expect(group.querySelector('[data-sync-convergence="in_flight"]')).toBeTruthy();

    // Concurrent 409 already_settled calmly converges with "查看进展"
    fireEvent.click(screen.getByRole("button", { name: "模拟并发已决" }));
    expect(group.textContent).toContain("这项确认已在刚才完成，无需重复操作");
    fireEvent.click(screen.getByRole("button", { name: /查看进展/ }));
    expect(onViewProgress).toHaveBeenCalledTimes(1);

    // Stale 409 wake_rejected
    fireEvent.click(screen.getByRole("button", { name: "模拟已失效" }));
    expect(group.querySelector('[data-sync-convergence="stale"]')).toBeTruthy();
  });

  it("DockableLiveActivityShell enforces locked #P3 = A manual right-dock toggle, mounts dockedSlot, and restores focus on undock", () => {
    const ref = createRef<HTMLElement>();
    const onModeChange = vi.fn();

    function DockHarness() {
      const [mode, setMode] = useState<DockableLiveActivityMode>("inline_expanded");
      return (
        <DockableLiveActivityShell
          ref={ref}
          data-testid="dock-shell"
          dockMode={mode}
          canDockRight
          onDockModeChange={(next) => {
            setMode(next);
            onModeChange(next);
          }}
          liveBarSlot={
            <LiveActivityBar status="working" docked expanded={mode === "inline_expanded"} stepLabel="整理报价单">
              <LiveActivityBar.Panel />
            </LiveActivityBar>
          }
          promptBarSlot={
            <PromptBar dockedTop>
              <PromptBar.Input />
              <PromptBar.Toolbar trailingSlot={<PromptBar.SubmitOrStopButton />} />
            </PromptBar>
          }
          dockedSlot={<div data-testid="stage5-slot">阶段 5 右侧槽位内容</div>}
        />
      );
    }

    render(<DockHarness />);
    const shell = screen.getByTestId("dock-shell");
    expect(ref.current).toBe(shell);
    expect(shell.getAttribute("data-dock-policy")).toBe("manual_only");
    expect(shell.getAttribute("data-dock-mode")).toBe("inline_expanded");
    expect(screen.queryByTestId("stage5-slot")).toBeNull();

    // Explicit click on "停靠右侧" switches to docked_right and mounts dockedSlot
    const dockToggle = shell.querySelector("[data-dock-toggle]") as HTMLButtonElement;
    fireEvent.click(dockToggle);
    expect(onModeChange).toHaveBeenCalledWith("docked_right");
    expect(screen.getByTestId("stage5-slot")).toBeTruthy();

    // Clicking "放回底栏" in the right pane returns to inline_expanded and restores focus
    const undockBtn = shell.querySelector("[data-undock-button]") as HTMLButtonElement;
    fireEvent.click(undockBtn);
    expect(onModeChange).toHaveBeenCalledWith("inline_expanded");
    expect(screen.queryByTestId("stage5-slot")).toBeNull();
    expect(document.activeElement).toBe(dockToggle);
  });

  it("AwayReturnPyramidBridge preserves >500-char headline without truncation, hides runtime cost, omits missing sourceIcon, and supports immediate approval bypass", () => {
    const ref = createRef<HTMLElement>();
    const onOpenArtifact = vi.fn();
    const onJump = vi.fn();
    const longHeadline = "详细离页汇报结论：".repeat(60);
    expect(longHeadline.length).toBeGreaterThan(500);

    const { container } = render(
      <AwayReturnPyramidBridge
        ref={ref}
        data-testid="away-bridge"
        eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 2 分 14 秒" }}
        headline={longHeadline}
        immediateApprovalBypass
        immediateApprovalPrompt="补充询问邮件等待你确认后才会发出。"
        onJumpImmediateApproval={onJump}
        artifacts={[
          {
            kind: "note",
            id: "art-1",
            title: "厨房报价对比",
            metaLabel: "动态笔记 · 第 4 版",
            sourceIcon: null,
          },
        ]}
        onOpenArtifact={onOpenArtifact}
        evidenceBullets={[{ id: "e1", lead: "板材", text: "松木工坊默认含防潮层。" }]}
      />,
    );

    const root = screen.getByTestId("away-bridge");
    expect(ref.current).toBe(root);
    expect(root.textContent).toContain(longHeadline);
    expect(root.textContent).not.toMatch(RUNTIME_COST_RX);
    expect(container.querySelector("[data-artifact-thumb]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /厨房报价对比/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("art-1");

    fireEvent.click(screen.getByRole("button", { name: "去确认" }));
    expect(onJump).toHaveBeenCalledTimes(1);
  });
});

describe("Pattern 4 · Cross-Device Handoff, Standby Queue, Replaced Notice & Single-Device Revoke (#P4 = A)", () => {
  it("RemoteExecutionAttributionBar uses plain personal-device copy with zero ops jargon or runtime cost", () => {
    const ref = createRef<HTMLElement>();
    const onStop = vi.fn();
    const onInspect = vi.fn();

    render(
      <RemoteExecutionAttributionBar
        ref={ref}
        data-testid="remote-bar"
        executorDeviceName="家用电脑"
        executorDeviceKind="desktop"
        runStatus="working"
        elapsedLabel="01:08"
        taskSummary="正在整理「2026 家庭相册」中的 48 张原图。"
        dataLocalityNote="仅你的设备可解密 · 原图保留在家用电脑本地"
        onStopRemote={onStop}
        onInspectProgress={onInspect}
      />,
    );

    const bar = screen.getByTestId("remote-bar");
    expect(ref.current).toBe(bar);
    expect(bar.textContent).toContain("正在「家用电脑」上处理");
    expect(bar.textContent).not.toMatch(OPS_JARGON_RX);
    expect(bar.textContent).not.toMatch(RUNTIME_COST_RX);

    fireEvent.click(screen.getByRole("button", { name: "停止任务" }));
    fireEvent.click(screen.getByRole("button", { name: "查看进展" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onInspect).toHaveBeenCalledTimes(1);
  });

  it("StandbyOfflineQueueCard honestly states 尚未开始执行 and supports cancelling queued items", () => {
    const ref = createRef<HTMLElement>();
    const onCancel = vi.fn();

    const { rerender } = render(
      <StandbyOfflineQueueCard
        ref={ref}
        data-testid="standby-card"
        targetDeviceName="家用电脑"
        queuedItems={[
          { id: "q-1", summary: "整理家庭相册", queuedAtLabel: "14:22 暂存", canCancel: true },
        ]}
        onCancelQueuedItem={onCancel}
      />,
    );

    const card = screen.getByTestId("standby-card");
    expect(ref.current).toBe(card);
    expect(card.textContent).toContain("尚未开始执行");
    expect(card.textContent).not.toMatch(OPS_JARGON_RX);

    fireEvent.click(screen.getByRole("button", { name: "取消暂存" }));
    expect(onCancel).toHaveBeenCalledWith("q-1");

    rerender(
      <StandbyOfflineQueueCard
        ref={ref}
        data-testid="standby-card"
        targetDeviceName="家用电脑"
        queuedItems={[]}
        onCancelQueuedItem={onCancel}
      />,
    );
    expect(card.textContent).toContain("当前没有离线暂存的请求");
  });

  it("RelayTakeoverNoticeCard locks #P4 = A non-blocking banner allowing offline reading and device reclaim", () => {
    const ref = createRef<HTMLElement>();
    const onReadOnly = vi.fn();
    const onReclaim = vi.fn();

    const { rerender } = render(
      <RelayTakeoverNoticeCard
        ref={ref}
        data-testid="takeover-card"
        replacedByDeviceName="书房台式机"
        replacedAtLabel="14:28"
        autoReconnectStopped
        onKeepReadOnly={onReadOnly}
        onReclaimThisDevice={onReclaim}
      />,
    );

    const card = screen.getByTestId("takeover-card");
    expect(ref.current).toBe(card);
    expect(card.getAttribute("data-presentation")).toBe("banner");
    expect(card.getAttribute("data-auto-reconnect-stopped")).toBe("true");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(card.textContent).toContain("本机已停止自动重连");
    expect(card.textContent).toContain("仍可阅读本地笔记");
    expect(card.textContent).not.toMatch(OPS_JARGON_RX);

    fireEvent.click(screen.getByRole("button", { name: "保持只读查看" }));
    fireEvent.click(screen.getByRole("button", { name: "切换回本机接管" }));
    expect(onReadOnly).toHaveBeenCalledTimes(1);
    expect(onReclaim).toHaveBeenCalledTimes(1);

    rerender(
      <RelayTakeoverNoticeCard
        ref={ref}
        data-testid="takeover-card"
        replacedByDeviceName="书房台式机"
        replacedAtLabel="14:28"
        autoReconnectStopped
        readOnlyActive
        onKeepReadOnly={onReadOnly}
        onReclaimThisDevice={onReclaim}
      />,
    );
    expect(card.getAttribute("data-read-only-active")).toBe("true");
    expect(card.textContent).toContain("已保持本地只读查看");
  });

  it("AuthorizedDeviceListPanel locks #P4 = A light confirm dialog with initial focus on Cancel and local-copy disclaimer", async () => {
    const ref = createRef<HTMLElement>();
    const onRevoke = vi.fn();

    const devices: readonly AuthorizedDeviceItem[] = [
      {
        deviceId: "d-self",
        name: "MacBook Air",
        kind: "laptop",
        isCurrentDevice: true,
        presence: "online",
        statusDetail: "在线 · 当前主工作设备",
      },
      {
        deviceId: "d-home",
        name: "家用电脑",
        kind: "desktop",
        isCurrentDevice: false,
        presence: "busy",
        statusDetail: "在线 · 正在处理相册整理",
      },
    ];

    render(
      <AuthorizedDeviceListPanel
        ref={ref}
        data-testid="device-panel"
        devices={devices}
        recentlyRevokedReceipt={{
          deviceName: "旧工作电脑",
          stoppedRunningWork: true,
          localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
        }}
        onRequestRevokeDevice={onRevoke}
      />,
    );

    const panel = screen.getByTestId("device-panel");
    expect(ref.current).toBe(panel);
    expect(panel.getAttribute("data-revoke-mode")).toBe("light_confirm");
    expect(panel.textContent).not.toMatch(OPS_JARGON_RX);

    // Current device has no revoke button
    const selfRow = panel.querySelector('[data-device-row="d-self"]');
    expect(selfRow?.querySelector("[data-revoke-device]")).toBeNull();

    // Clicking "移除授权" opens light AlertDialog instead of revoking immediately
    const revokeTrigger = panel.querySelector('[data-revoke-device="d-home"]') as HTMLButtonElement;
    fireEvent.click(revokeTrigger);
    expect(onRevoke).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("本地副本需在原机清理");

    const cancelBtn = screen.getByRole("button", { name: "取消" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });

    // Cancelling closes without revoking and restores focus to trigger
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(revokeTrigger);
    });
    expect(onRevoke).not.toHaveBeenCalled();

    // Re-open and confirm removal
    fireEvent.click(revokeTrigger);
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "立即移除授权" }));
    expect(onRevoke).toHaveBeenCalledWith("d-home");
  });

  it("re-exports all 15 pattern components from root @silan/ui barrel", () => {
    const expected = [
      "ReceiptToArtifactBridge",
      "NoteCoAuthorHeader",
      "ThreeWayConflictPanel",
      "DelegationControlPattern",
      "C3RevokeConfirmationCard",
      "FourControlsBoundaryBar",
      "IrreversibleForgetDialog",
      "ObserverDetachedBanner",
      "MultiEntryDecisionSyncGroup",
      "DockableLiveActivityShell",
      "AwayReturnPyramidBridge",
      "RemoteExecutionAttributionBar",
      "StandbyOfflineQueueCard",
      "RelayTakeoverNoticeCard",
      "AuthorizedDeviceListPanel",
    ] as const;

    for (const name of expected) {
      expect(typeof (RootUi as Record<string, unknown>)[name]).toBe("function");
    }
  });
});
