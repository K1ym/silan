import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApprovalCard,
  Badge,
  Button,
  Checkbox,
  FourControlsBoundaryBar,
  HonestReceipt,
  Icon,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type FourControlActionDescriptor,
  type IconName,
} from "@silan/ui";
import {
  CopyField,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  PropertyList,
  SecretField,
  SettingsRow,
} from "@silan/ui/components";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW3bClient, W3bShredded410Handler } from "../../transport/w3b-client.ts";
import { createW5W6Client, type SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type { LedgerCommitment } from "../../transport/w3a-types.ts";
import type {
  ConnectionMode,
  ContextGrantItem,
  TaskCommitmentItem,
  WorkbenchSpaceItem,
  WorkbenchThreadItem,
} from "../../workbench/types.ts";
import {
  isCommitmentCompleted,
  isCommitmentReleased,
} from "../today/today-helpers.ts";
import { FederationPanel } from "./FederationPanel.tsx";
import { GeneralAppearanceSection } from "./GeneralAppearanceSection.tsx";
import { ProactiveTriggersPanel } from "./ProactiveTriggersPanel.tsx";

const BackgroundBudgetPanel = lazy(() =>
  import("./BackgroundBudgetPanel.tsx").then((m) => ({ default: m.BackgroundBudgetPanel })),
);

const RollbackGovernancePanel = lazy(() =>
  import("./RollbackGovernancePanel.tsx").then((m) => ({ default: m.RollbackGovernancePanel })),
);

const CrossDeviceControlPanel = lazy(() =>
  import("../cross-device/CrossDeviceControlPanel.tsx").then((m) => ({
    default: m.CrossDeviceControlPanel,
  })),
);

const PaymentApprovalPanel = lazy(() =>
  import("../connectors-backup/PaymentApprovalPanel.tsx").then((m) => ({
    default: m.PaymentApprovalPanel,
  })),
);

const EmailDraftPreviewPanel = lazy(() =>
  import("../connectors-backup/EmailDraftPreviewPanel.tsx").then((m) => ({
    default: m.EmailDraftPreviewPanel,
  })),
);

const UpgradeRollbackPanel = lazy(() =>
  import("../connectors-backup/UpgradeRollbackPanel.tsx").then((m) => ({
    default: m.UpgradeRollbackPanel,
  })),
);

export type SettingsCategoryId =
  | "general"
  | "spaces-mandates"
  | "secrets-connectors"
  | "budget-snapshots"
  | "devices-federation"
  | "privacy-forget";

const SETTINGS_CATEGORIES: readonly {
  readonly id: SettingsCategoryId;
  readonly label: string;
  readonly icon: IconName;
}[] = [
  { id: "general", label: "通用与外观", icon: "sliders" },
  { id: "spaces-mandates", label: "空间与持续托付", icon: "folder" },
  { id: "secrets-connectors", label: "密钥与连接器", icon: "lock" },
  { id: "budget-snapshots", label: "预算与本机快照", icon: "shield-check" },
  { id: "devices-federation", label: "跨设备与联邦", icon: "monitor" },
  { id: "privacy-forget", label: "隐私与彻底遗忘", icon: "shield" },
];

export interface GovernanceViewProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly w5w6Client?: SilanW5W6Client;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces?: readonly WorkbenchSpaceItem[];
  readonly threads?: readonly WorkbenchThreadItem[];
  readonly fiberDecisions?: Readonly<Record<string, ApprovalDecisionState>>;
  readonly commitments: readonly TaskCommitmentItem[];
  readonly grants: readonly ContextGrantItem[];
  readonly theme?: ThemeMode;
  readonly accent?: AccentPresetId;
  readonly motion?: MotionMode;
  readonly sessionPrincipal?: string | null;
  readonly liveRunning: boolean;
  readonly onToggleCommitment: (id: string) => void;
  readonly onRevokeGrant: (grantId: string) => void;
  readonly onStopActiveRun: () => void;
  readonly onRequestUndoDemo: () => void;
  readonly onOpenForgetSpace: (spaceId: string) => void;
  readonly onThemeChange?: (theme: ThemeMode) => void;
  readonly onAccentChange?: (accent: AccentPresetId) => void;
  readonly onMotionChange?: (motion: MotionMode) => void;
  readonly onUpdateApprovalPreset?: (
    fiberId: string,
    preset: ApprovalTermOverridePreset,
    customExpiresAtMs?: number,
  ) => void;
  readonly onDecideApproval?: (
    fiberId: string,
    approved: boolean,
    opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
  ) => void;
  readonly onLogoutSession?: () => void;
  readonly onReturnToChat: () => void;
  readonly onNotify: (message: string) => void;
}

function PanelFallback({ label }: { label: string }) {
  return (
    <div className="rounded-2xl border border-border-hairline bg-card p-5 text-xs text-muted-foreground">
      正在加载{label}…
    </div>
  );
}

/**
 * Tab 5 · 设置与安全（1:1 对齐 Studio v2.6 Demo 06 桌面 2 栏个人设置与安全隐私中心）:
 * - Left 6-category navigation + bottom Local Key Vault status card.
 * - Defaults to `spaces-mandates` so Gate G2 `[data-four-controls-bar]` and live commitments mount immediately.
 * - Right pane renders clean Frame + SettingsRow + QuotaMeter + SecretField + CopyField + Stepper + Demo 04 ApprovalCard/HonestReceipt.
 */
export function GovernanceView({
  connectionMode,
  client,
  w5w6Client: injectedW5W6,
  daemonClient,
  w3bClient,
  onShredded410,
  activeSpace,
  spaces = [],
  threads = [],
  fiberDecisions = {},
  commitments,
  grants,
  theme = "light",
  accent = "obsidian-ink",
  motion = "full",
  sessionPrincipal = null,
  liveRunning,
  onToggleCommitment,
  onRevokeGrant,
  onStopActiveRun,
  onRequestUndoDemo,
  onOpenForgetSpace,
  onThemeChange,
  onAccentChange,
  onMotionChange,
  onUpdateApprovalPreset,
  onDecideApproval,
  onLogoutSession,
  onReturnToChat,
  onNotify,
}: GovernanceViewProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w5w6 = useMemo(
    () =>
      injectedW5W6 ??
      (daemonClient
        ? createW5W6Client(daemonClient, {
            onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
          })
        : null),
    [daemonClient, injectedW5W6],
  );

  // Default to `spaces-mandates` so FourControlsBoundaryBar & live commitments render synchronously on open (Gate G2 + W3a invariants)
  const [activeCat, setActiveCat] = useState<SettingsCategoryId>("spaces-mandates");

  const [liveCommitments, setLiveCommitments] = useState<readonly LedgerCommitment[] | null>(() =>
    isLive ? [] : null,
  );
  const [commitmentsLoading, setCommitmentsLoading] = useState(isLive);
  const [commitmentsError, setCommitmentsError] = useState<string | null>(null);

  const loadLiveCommitments = useCallback(async () => {
    if (!isLive) {
      setLiveCommitments(null);
      setCommitmentsError(null);
      setCommitmentsLoading(false);
      return;
    }
    setLiveCommitments([]);
    setCommitmentsLoading(true);
    setCommitmentsError(null);
    try {
      const res = await client.listCommitments({ spaceId: activeSpace?.id });
      setLiveCommitments(res.commitments);
    } catch (err) {
      setCommitmentsError(describeDaemonError(err, "读取跟进承诺列表失败"));
    } finally {
      setCommitmentsLoading(false);
    }
  }, [activeSpace?.id, client, isLive]);

  useEffect(() => {
    void loadLiveCommitments();
  }, [loadLiveCommitments]);

  const handleToggleItem = async (id: string) => {
    if (!isLive) {
      onToggleCommitment(id);
      return;
    }
    const target = liveCommitments?.find((c) => c.id === id) ?? null;
    if (!target) {
      const msg = "未找到对应跟进承诺，请刷新列表后再试。";
      setCommitmentsError(msg);
      onNotify(msg);
      return;
    }
    if (isCommitmentReleased(target)) {
      onNotify("该跟进项已取消（终态），无需再修改状态。");
      return;
    }
    setCommitmentsError(null);
    try {
      let updated: LedgerCommitment;
      if (isCommitmentCompleted(target)) {
        updated = (await client.patchCommitment(target.id, { status: "accepted" })).commitment;
      } else if (target.status === "proposed" || target.status === "acknowledged") {
        await client.patchCommitment(target.id, { status: "accepted" });
        updated = (await client.patchCommitment(target.id, { status: "fulfilled" })).commitment;
      } else {
        updated = (await client.patchCommitment(target.id, { status: "fulfilled" })).commitment;
      }
      setLiveCommitments((prev) =>
        prev ? prev.map((c) => (c.id === updated.id ? updated : c)) : prev,
      );
      onNotify(
        isCommitmentCompleted(updated)
          ? `已完成跟进项「${updated.title}」。`
          : `已重新打开「${updated.title}」。`,
      );
    } catch (err) {
      const msg = describeDaemonError(err, "更新跟进状态失败");
      setCommitmentsError(msg);
      onNotify(msg);
    }
  };

  interface GovernanceCommitmentRow extends TaskCommitmentItem {
    readonly released?: boolean;
  }

  const displayCommitments: readonly GovernanceCommitmentRow[] = isLive
    ? (liveCommitments ?? []).map((c) => ({
        id: c.id,
        spaceId: c.spaceId,
        title: c.title,
        owner: c.direction === "owed_to_me" ? "theirs" : "mine",
        dueLabel: isCommitmentReleased(c)
          ? "已取消"
          : c.dueAtMs
            ? new Date(c.dueAtMs).toLocaleDateString("zh-CN")
            : c.counterparty ?? "无截止日",
        completed: isCommitmentCompleted(c) || isCommitmentReleased(c),
        released: isCommitmentReleased(c),
      }))
    : commitments;

  const mine = displayCommitments.filter((c) => c.owner === "mine");
  const theirs = displayCommitments.filter((c) => c.owner === "theirs");
  const activeGrants = grants.filter((g) => g.status === "active");
  const firstActiveGrant = activeGrants[0] ?? null;

  const pendingApprovals = useMemo(() => {
    const out: {
      threadTitle: string;
      approval: NonNullable<WorkbenchThreadItem["messages"][number]["approval"]>;
      state: ApprovalDecisionState;
    }[] = [];
    for (const thread of threads) {
      for (const msg of thread.messages) {
        if (msg.approval) {
          out.push({
            threadTitle: thread.title,
            approval: msg.approval,
            state: fiberDecisions[msg.approval.fiberId] ?? "pending",
          });
        }
      }
    }
    return out;
  }, [fiberDecisions, threads]);

  const recentReceipts = useMemo(() => {
    const out: NonNullable<WorkbenchThreadItem["messages"][number]["receipt"]>[] = [];
    for (const thread of threads) {
      for (const msg of thread.messages) {
        if (msg.receipt) out.push(msg.receipt);
      }
    }
    return out.slice(0, 2);
  }, [threads]);

  const fourControls: FourControlActionDescriptor[] = [
    {
      kind: "stop",
      label: "停止当前任务",
      timingBadge: "即时",
      effectSummary: "仅中止 Silan 正在执行的这一轮步骤，已保存笔记与文件完好保留。",
      boundaryNote: "不收回已托付的目录权限。",
      enabled: liveRunning,
      disabledReason: "当前没有进行中的后台任务",
      onTrigger: onStopActiveRun,
    },
    {
      kind: "revoke",
      label: "收回目录权限",
      timingBadge: "即时 · 可再托付",
      effectSummary: "立即终止对已挂载目录的后续写入，原有整理成果留在你的设备里。",
      boundaryNote: "与彻底遗忘独立，不清空既有记录。",
      enabled: firstActiveGrant !== null,
      disabledReason: "当前没有生效中的目录权限",
      onTrigger: () => {
        if (firstActiveGrant) onRevokeGrant(firstActiveGrant.grantId);
      },
    },
    {
      kind: "undo",
      label: "撤回本轮修改",
      timingBadge: "按份核验",
      effectSummary: "逐份比对文件校验后尝试恢复上一版，你手改过的部分不会被覆盖。",
      boundaryNote: "已外发给外部联系人的消息无法自动撤回。",
      enabled: true,
      onTrigger: onRequestUndoDemo,
    },
    {
      kind: "forget",
      label: "彻底遗忘空间",
      timingBadge: "不可逆 · 二次确认",
      effectSummary: "物理清理选定空间内的对话、笔记、记忆与恢复快照，重启亦无法找回。",
      boundaryNote: "先提供可逆「改为归档」，不会影响已导出的外部副本。",
      enabled: activeSpace !== null,
      onTrigger: () => {
        if (activeSpace) onOpenForgetSpace(activeSpace.id);
      },
    },
  ];

  const allSpacesForForget = spaces.length > 0 ? spaces : activeSpace ? [activeSpace] : [];

  return (
    <div
      data-secondary-view="tasks"
      data-settings-security-center=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Desktop 2-Pane Apple / Linear Settings Layout (Responsive stacked on mobile) */}
      <div className="grid min-h-0 flex-1 overflow-hidden md:grid-cols-[232px_minmax(0,1fr)]">
        {/* Left Navigation Column */}
        <aside
          aria-label="设置与安全分类"
          data-settings-nav=""
          className="flex min-h-0 flex-col gap-2 border-b border-border-hairline bg-surface-subtle/65 p-3 md:border-r md:border-b-0 md:p-3.5"
        >
          <div className="flex items-center justify-between gap-2 px-2 pt-0.5 pb-1">
            <div>
              <h1 className="wb-page-title text-[15px] leading-snug">设置与安全</h1>
              <p className="m-0 text-[11px] text-muted-foreground">个人设置与安全隐私中心</p>
            </div>
            <Button size="sm" variant="ghost" onClick={onReturnToChat} className="md:hidden">
              返回
            </Button>
          </div>

          {/* 6 Categories: horizontal scroll pill strip on mobile, vertical list on desktop */}
          <nav className="flex gap-1 overflow-x-auto pb-0.5 md:flex-col md:overflow-visible md:pb-0">
            {SETTINGS_CATEGORIES.map((cat) => {
              const active = activeCat === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-settings-cat={cat.id}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setActiveCat(cat.id)}
                  className={`flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors md:w-full ${
                    active
                      ? "bg-fill-active font-medium text-foreground"
                      : "font-normal text-muted-foreground hover:bg-accent/65 hover:text-foreground"
                  }`}
                >
                  <Icon
                    name={cat.icon}
                    size="xs"
                    className={active ? "shrink-0 text-foreground" : "shrink-0 text-muted-foreground"}
                  />
                  <span className="whitespace-nowrap md:truncate">{cat.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Bottom Compact Local Key Vault Badge Card (Demo 06) */}
          <div className="mt-auto hidden flex-col gap-2 md:flex">
            <div className="rounded-xl border border-border-hairline bg-card p-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-foreground">本机密钥保险库</span>
                <Badge variant="soft" tone={isLive ? "success" : "neutral"}>
                  {isLive ? "在线" : "预览"}
                </Badge>
              </div>
              <p className="mt-1 m-0 text-[11px] leading-relaxed text-muted-foreground">
                离线加密运行中 · 零明文云端同步
              </p>
              {sessionPrincipal ? (
                <p className="mt-1 m-0 truncate font-mono text-[10.5px] text-muted-foreground/80">
                  {sessionPrincipal}
                </p>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="secondary"
              className="w-full"
              onClick={onReturnToChat}
            >
              回到对话
            </Button>
          </div>
        </aside>

        {/* Right Independent Scroll Canvas */}
        <div
          data-settings-content={activeCat}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-card-tray/75 px-4 py-5 sm:px-7 sm:py-6"
        >
          <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5">
            {/* Category 1: 通用与外观 */}
            {activeCat === "general" ? (
              <GeneralAppearanceSection
                theme={theme}
                accent={accent}
                motion={motion}
                onThemeChange={onThemeChange}
                onAccentChange={onAccentChange}
                onMotionChange={onMotionChange}
                onNotify={onNotify}
              />
            ) : null}

            {/* Category 2: 空间与持续托付 (Default active category for Gate G2 & live commitments) */}
            {activeCat === "spaces-mandates" ? (
              <>
                {/* Four Controls Boundary Bar */}
                <FourControlsBoundaryBar actions={fourControls} />

                {/* Active Standing Grants */}
                <Frame aria-label="生效中的权限托付">
                  <FrameHeader className="flex-row items-center justify-between gap-2">
                    <div>
                      <FrameTitle>生效中的持续托付与目录授权</FrameTitle>
                      <FrameDescription>
                        所有限时授权到期自动收回，你可随时单键终止后续写入且不删除既有文件。
                      </FrameDescription>
                    </div>
                    <Badge variant="outline" className="tabular-nums">
                      {activeGrants.length} 项生效
                    </Badge>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    {activeGrants.length === 0 ? (
                      <div className="px-4 py-4 text-xs text-muted-foreground">
                        当前没有生效中的持续目录权限，仅在对话内按次请求确认。
                      </div>
                    ) : (
                      activeGrants.map((grant) => (
                        <div key={grant.grantId} className="px-4">
                          <SettingsRow
                            title={`${grant.scopeName} · ${grant.termLabel}`}
                            description={`${grant.mountRoot} · ${grant.exclusionNote}`}
                            control={
                              <Button
                                size="sm"
                                variant="danger-ghost"
                                onClick={() => onRevokeGrant(grant.grantId)}
                              >
                                收回权限
                              </Button>
                            }
                          />
                        </div>
                      ))
                    )}
                  </FramePanel>
                </Frame>

                {/* Bidirectional Commitments Ledger */}
                <Frame aria-label="跟进清单">
                  <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
                    <div>
                      <FrameTitle>双向承诺账本</FrameTitle>
                      <FrameDescription>
                        实时勾选完成或重开「我来跟进」与「对方跟进」事项，与今日计划双向同步。
                      </FrameDescription>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                      <span>我方待办 {mine.filter((c) => !c.completed).length}</span>
                      <span>·</span>
                      <span>对方待复 {theirs.filter((c) => !c.completed).length}</span>
                    </div>
                  </FrameHeader>

                  {commitmentsError ? (
                    <FramePanel className="bg-danger-bg px-4 py-2.5">
                      <div
                        role="alert"
                        data-commitments-error=""
                        className="flex items-center justify-between gap-2 text-xs text-danger-text"
                      >
                        <div className="flex items-center gap-2">
                          <Icon name="alert-circle" size="xs" />
                          <span>{commitmentsError}</span>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void loadLiveCommitments()}
                        >
                          重试
                        </Button>
                      </div>
                    </FramePanel>
                  ) : null}

                  <FramePanel className="grid gap-4 p-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                      <span className="text-xs font-medium text-muted-foreground">我来跟进</span>
                      {commitmentsLoading && mine.length === 0 ? (
                        <p className="m-0 text-xs text-muted-foreground">正在读取当前空间跟进事项…</p>
                      ) : mine.length === 0 ? (
                        <p className="m-0 text-xs text-muted-foreground">目前没有待你跟进的事项。</p>
                      ) : (
                        mine.map((item) => (
                          <div
                            key={item.id}
                            data-gov-commitment={item.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/55"
                          >
                            <Checkbox
                              checked={item.completed}
                              disabled={item.released}
                              onCheckedChange={() => void handleToggleItem(item.id)}
                              label={item.title}
                            />
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {item.dueLabel}
                            </span>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <span className="text-xs font-medium text-muted-foreground">对方跟进</span>
                      {commitmentsLoading && theirs.length === 0 ? (
                        <p className="m-0 text-xs text-muted-foreground">正在读取等待对方跟进的事项…</p>
                      ) : theirs.length === 0 ? (
                        <p className="m-0 text-xs text-muted-foreground">目前没有等待对方回复的跟进项。</p>
                      ) : (
                        theirs.map((item) => (
                          <div
                            key={item.id}
                            data-gov-commitment={item.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/55"
                          >
                            <Checkbox
                              checked={item.completed}
                              disabled={item.released}
                              onCheckedChange={() => void handleToggleItem(item.id)}
                              label={item.title}
                            />
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {item.dueLabel}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </FramePanel>
                </Frame>

                {/* Demo 04 Compartmented Pending Approval Cards & Honest Receipts */}
                {pendingApprovals.length > 0 || recentReceipts.length > 0 ? (
                  <Frame>
                    <FrameHeader>
                      <FrameTitle>待确认事项与诚实回执</FrameTitle>
                      <FrameDescription>
                        精密分舱确认卡：明确动作范围与边界，不可逆外发绝不静默重放。
                      </FrameDescription>
                    </FrameHeader>
                    <FramePanel className="flex flex-col gap-3 p-4">
                      {pendingApprovals
                        .filter(({ approval }) => approval.kind === "grant_or_action")
                        .map(({ approval, state }) => (
                          <ApprovalCard
                            key={approval.fiberId}
                            fiberId={approval.fiberId}
                            decisionState={state}
                            horizon={approval.horizon}
                            question={approval.question}
                            boundarySummary={approval.boundarySummary}
                            detailsSlot={
                              approval.detailsLines.length > 0 ? (
                                <ul className="m-0 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                                  {approval.detailsLines.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                              ) : undefined
                            }
                            allowInPlaceTermOverride={approval.allowInPlaceTermOverride}
                            proposedPreset={approval.proposedPreset}
                            selectedPreset={approval.selectedPreset}
                            onTermOverrideChange={(preset, customMs) =>
                              onUpdateApprovalPreset?.(approval.fiberId, preset, customMs)
                            }
                            onApprove={() =>
                              onDecideApproval?.(approval.fiberId, true, {
                                preset: approval.selectedPreset,
                                customExpiresAtMs: approval.customExpiresAtMs,
                              })
                            }
                            onApproveOnceFallback={() =>
                              onDecideApproval?.(approval.fiberId, true, { preset: "once_this_turn" })
                            }
                            onReject={() => onDecideApproval?.(approval.fiberId, false)}
                          />
                        ))}
                      {recentReceipts.map((rcpt, idx) => (
                        <HonestReceipt
                          key={idx}
                          receiptKind={rcpt.receiptKind}
                          committedLine={rcpt.committedLine}
                          remainingLine={rcpt.remainingLine}
                          replayForbidden={rcpt.replayForbidden}
                          replayForbiddenReason={rcpt.replayForbiddenReason}
                        />
                      ))}
                    </FramePanel>
                  </Frame>
                ) : null}
              </>
            ) : null}

            {/* Category 3: 密钥与连接器 */}
            {activeCat === "secrets-connectors" ? (
              <>
                <Frame>
                  <FrameHeader>
                    <FrameTitle>本机密钥保险库与连接器凭证</FrameTitle>
                    <FrameDescription>
                      所有外部 API 凭证与本地连接签名均存于本机受控保险库，默认掩码隐藏不暴露明文。
                    </FrameDescription>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    <div className="px-4">
                      <SettingsRow
                        title="本机模型网关访问令牌"
                        description="用于受控执行器与语音转写（ASR）调用，按需临时显现。"
                        control={
                          <div className="w-60">
                            <SecretField
                              defaultValue="sk-silan-vault-9f2a8c4e"
                              readOnly
                              onCopy={() => onNotify("已复制令牌指纹（仅限本机剪贴板）。")}
                            />
                          </div>
                        }
                      />
                    </div>
                    <div className="px-4">
                      <SettingsRow
                        title="本机连接器只读握手签名"
                        description="挂接个人日历与目录监听时用于本机进程互信校验。"
                        control={
                          <div className="w-60">
                            <CopyField
                              value="SILAN-CONN-8834-F19A"
                              onCopy={() => onNotify("已复制本机握手签名。")}
                            />
                          </div>
                        }
                      />
                    </div>
                  </FramePanel>
                </Frame>

                {w5w6 ? (
                  <ProactiveTriggersPanel
                    connectionMode={connectionMode}
                    w5w6Client={w5w6}
                    activeSpace={activeSpace}
                    onNotify={onNotify}
                  />
                ) : null}

                {w3bClient || daemonClient ? (
                  <>
                    <Suspense fallback={<PanelFallback label="邮件草稿发前核对" />}>
                      <EmailDraftPreviewPanel
                        connectionMode={connectionMode}
                        daemonClient={daemonClient}
                        w3bClient={w3bClient}
                        onShredded410={onShredded410}
                        activeSpaceId={activeSpace?.id ?? ""}
                        onNotify={onNotify}
                      />
                    </Suspense>

                    <Suspense fallback={<PanelFallback label="付款二次确认与限额" />}>
                      <PaymentApprovalPanel
                        connectionMode={connectionMode}
                        daemonClient={daemonClient}
                        w3bClient={w3bClient}
                        onShredded410={onShredded410}
                        activeSpaceId={activeSpace?.id ?? ""}
                        activeSpaceName={activeSpace?.name ?? "当前空间"}
                        onNotify={onNotify}
                      />
                    </Suspense>
                  </>
                ) : null}
              </>
            ) : null}

            {/* Category 4: 预算与本机快照 */}
            {activeCat === "budget-snapshots" ? (
              <>
                <Suspense fallback={<PanelFallback label="自主认知预算与策略" />}>
                  <BackgroundBudgetPanel
                    connectionMode={connectionMode}
                    client={client}
                    onNotify={onNotify}
                  />
                </Suspense>

                {w3bClient || daemonClient ? (
                  <Suspense fallback={<PanelFallback label="升级前原子快照与安全回滚向导" />}>
                    <UpgradeRollbackPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      w3bClient={w3bClient}
                      onShredded410={onShredded410}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}

                <Suspense fallback={<PanelFallback label="方法沉淀与安全策略历史" />}>
                  <RollbackGovernancePanel
                    connectionMode={connectionMode}
                    client={client}
                    activeSpaceId={activeSpace?.id ?? ""}
                    activeSpaceName={activeSpace?.name ?? "当前空间"}
                    onNotify={onNotify}
                  />
                </Suspense>
              </>
            ) : null}

            {/* Category 5: 跨设备与联邦 */}
            {activeCat === "devices-federation" ? (
              <>
                {w3bClient || daemonClient ? (
                  <Suspense fallback={<PanelFallback label="跨设备轻待命与个人电脑节点" />}>
                    <CrossDeviceControlPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      w3bClient={w3bClient}
                      onShredded410={onShredded410}
                      activeSpaceId={activeSpace?.id}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}

                {w5w6 ? (
                  <FederationPanel
                    connectionMode={connectionMode}
                    w5w6Client={w5w6}
                    activeSpaceId={activeSpace?.id ?? null}
                    onLocked={onLogoutSession}
                    onNotify={onNotify}
                  />
                ) : null}
              </>
            ) : null}

            {/* Category 6: 隐私与彻底遗忘 */}
            {activeCat === "privacy-forget" ? (
              <>
                <Frame>
                  <FrameHeader>
                    <FrameTitle>本机加密与隐私保护状态</FrameTitle>
                    <FrameDescription>
                      所有个人记忆、笔记与空间数据均按隔离舱独立加密存储于本机设备，零明文云端留存。
                    </FrameDescription>
                  </FrameHeader>
                  <FramePanel className="p-4">
                    <PropertyList
                      items={[
                        { id: "p1", label: "加密模式", value: "SQLite 本机分舱加密（AES-256-GCM）", mono: true },
                        { id: "p2", label: "连接状态", value: isLive ? "已连接本机 Daemon" : "离线预览模式" },
                        { id: "p3", label: "跨空间隐私边界", value: "默认严格隔离 · 外部只读脱敏" },
                        { id: "p4", label: "当前登录主体", value: sessionPrincipal || "我（本机）" },
                      ]}
                    />
                  </FramePanel>
                </Frame>

                <Frame>
                  <FrameHeader>
                    <FrameTitle>空间彻底遗忘（物理清除 · 不可逆）</FrameTitle>
                    <FrameDescription>
                      彻底遗忘前会先提供可逆的「改为归档」方案；确认彻底遗忘后将物理销毁该空间的全部记录与分舱密钥。
                    </FrameDescription>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    {allSpacesForForget.length === 0 ? (
                      <div className="px-4 py-4 text-xs text-muted-foreground">暂无可管理的空间。</div>
                    ) : (
                      allSpacesForForget.map((sp) => (
                        <div key={sp.id} className="px-4">
                          <SettingsRow
                            title={sp.name}
                            description={
                              sp.kind === "shared"
                                ? `共享空间（${sp.members.length} 人）· 仅清理本机副本与密钥`
                                : "个人私人空间 · 物理销毁本地对话、笔记、记忆与快照"
                            }
                            control={
                              <Button
                                size="sm"
                                variant="danger-ghost"
                                data-privacy-forget-space={sp.id}
                                onClick={() => onOpenForgetSpace(sp.id)}
                              >
                                彻底遗忘…
                              </Button>
                            }
                          />
                        </div>
                      ))
                    )}
                  </FramePanel>
                </Frame>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
