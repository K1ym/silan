import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApprovalCard,
  Badge,
  Button,
  Icon,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type IconName,
} from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { W3bShredded410Handler } from "../../transport/w3b-client.ts";
import { createW5W6Client, type SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  ConnectionMode,
  ContextGrantItem,
  MemoryInsightItem,
  WorkbenchSpaceItem,
  WorkbenchThreadItem,
} from "../../workbench/types.ts";
import { FederationPanel } from "./FederationPanel.tsx";
import { GeneralAppearanceSection } from "./GeneralAppearanceSection.tsx";
import { ModelVaultSettingsSection } from "./ModelVaultSettingsSection.tsx";
import { ProactiveTriggersPanel } from "./ProactiveTriggersPanel.tsx";
import { SettingsMemorySection } from "./SettingsMemorySection.tsx";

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
const EmailDraftPreviewPanel = lazy(() =>
  import("../connectors-backup/EmailDraftPreviewPanel.tsx").then((m) => ({
    default: m.EmailDraftPreviewPanel,
  })),
);
const PaymentApprovalPanel = lazy(() =>
  import("../connectors-backup/PaymentApprovalPanel.tsx").then((m) => ({
    default: m.PaymentApprovalPanel,
  })),
);
const UpgradeRollbackPanel = lazy(() =>
  import("../connectors-backup/UpgradeRollbackPanel.tsx").then((m) => ({
    default: m.UpgradeRollbackPanel,
  })),
);

export type SettingsCategoryId =
  | "appearance"
  | "memory"
  | "permissions"
  | "connections"
  | "storage-devices"
  | "privacy";

interface SettingsCategoryItem {
  readonly id: SettingsCategoryId;
  readonly label: string;
  readonly icon: IconName;
}

const SETTINGS_CATEGORIES: readonly SettingsCategoryItem[] = [
  { id: "appearance", label: "模型与外观", icon: "sliders" },
  { id: "memory", label: "记忆与习惯", icon: "book-open" },
  { id: "permissions", label: "权限与托付", icon: "shield" },
  { id: "connections", label: "连接与扩展", icon: "link" },
  { id: "storage-devices", label: "存储与设备", icon: "monitor" },
  { id: "privacy", label: "隐私与数据", icon: "lock" },
];

export interface GovernanceViewProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly w5w6Client?: SilanW5W6Client;
  readonly daemonClient?: SilanDaemonClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly threads?: readonly WorkbenchThreadItem[];
  readonly fiberDecisions?: Readonly<Record<string, ApprovalDecisionState>>;
  readonly memories?: readonly MemoryInsightItem[];
  readonly grants: readonly ContextGrantItem[];
  readonly theme?: ThemeMode;
  readonly accent?: AccentPresetId;
  readonly motion?: MotionMode;
  readonly sessionPrincipal?: string | null;
  readonly liveRunning: boolean;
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
    opts?: {
      preset?: ApprovalTermOverridePreset;
      customExpiresAtMs?: number;
      isRevoke?: boolean;
      grantId?: string;
    },
  ) => void;
  readonly onLogoutSession?: () => void;
  readonly onNotify: (message: string) => void;
}

function PanelFallback() {
  return (
    <div className="rounded-2xl border border-border-hairline bg-card px-4 py-6 text-center text-xs text-muted-foreground">
      正在加载…
    </div>
  );
}

/**
 * Tab 5 · 设置（Apple / Claude / Linear 极简 2 栏设置中心）:
 * - [B1] / [M6] Container-query `@container` layout: `@3xl:grid-cols-[216px_minmax(0,1fr)]` on wide desktop,
 *   gracefully switching to horizontal pill strip + 100% full-width content at <= 768px container width (390px / 820px / 3-col).
 * - Opens serenely on `模型与外观` (ZERO giant 4-control warning cards slamming the first screen!).
 * - [B2] Zero hardcoded fake tokens (`sk-silan-vault-*`) or fake handshake signatures in live mode.
 */
export function GovernanceView({
  connectionMode,
  client,
  w5w6Client: injectedW5W6,
  daemonClient,
  onShredded410,
  activeSpace,
  spaces,
  threads = [],
  fiberDecisions = {},
  memories = [],
  grants,
  theme = "light",
  accent = "pearl-cobalt",
  motion = "full",
  sessionPrincipal = null,
  liveRunning,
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
  onNotify,
}: GovernanceViewProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w5w6Client = useMemo(
    () =>
      injectedW5W6 ??
      (daemonClient
        ? createW5W6Client(daemonClient, {
            onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
          })
        : null),
    [daemonClient, injectedW5W6],
  );

  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>("appearance");
  const [expandedExt, setExpandedExt] = useState<"proactive" | "email" | "payment" | null>(null);
  const [liveGrantsError, setLiveGrantsError] = useState<string | null>(null);
  const [refreshingGrants, setRefreshingGrants] = useState(false);

  const activeGrants = useMemo(() => grants.filter((g) => g.status === "active"), [grants]);

  const pendingApprovals = useMemo(() => {
    const out: NonNullable<WorkbenchThreadItem["messages"][number]["approval"]>[] = [];
    for (const thread of threads) {
      for (const msg of thread.messages) {
        if (msg.approval && (fiberDecisions[msg.approval.fiberId] ?? "pending") === "pending") {
          out.push(msg.approval);
        }
      }
    }
    return out;
  }, [fiberDecisions, threads]);

  const verifyLiveGrants = useCallback(async () => {
    if (!isLive || !daemonClient || !activeSpace) {
      setLiveGrantsError(null);
      return;
    }
    setRefreshingGrants(true);
    setLiveGrantsError(null);
    try {
      await daemonClient.listGrants(activeSpace.id);
    } catch (err) {
      setLiveGrantsError(describeDaemonError(err, "同步生效权限列表失败"));
    } finally {
      setRefreshingGrants(false);
    }
  }, [activeSpace, daemonClient, isLive]);

  useEffect(() => {
    if (activeCategory === "permissions") {
      void verifyLiveGrants();
    }
  }, [activeCategory, verifyLiveGrants]);

  const activeSpaceId = activeSpace?.id ?? spaces[0]?.id ?? "";

  return (
    <div
      data-secondary-view="tasks"
      data-settings-security-center=""
      className="@container flex flex-1 min-h-0 flex-col overflow-hidden bg-card-tray"
    >
      <div className="grid h-full min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] @3xl:grid-cols-[216px_minmax(0,1fr)] @3xl:grid-rows-[minmax(0,1fr)]">
        {/* Left Navigation (Wide container) / Horizontal Scrollable Pill Strip (Narrow / Tablet / Mobile) */}
        <aside
          aria-label="设置分类"
          className="flex min-w-0 flex-col border-b border-border-hairline bg-card @3xl:justify-between @3xl:border-r @3xl:border-b-0"
        >
          <div className="flex flex-col gap-2 px-4 pt-4 pb-2.5 @3xl:gap-4 @3xl:p-4">
            <h1 className="wb-page-title text-[17px] @3xl:px-2 @3xl:text-[15px]">设置</h1>

            <nav
              aria-label="设置分区导航"
              className="flex flex-nowrap gap-1 overflow-x-auto pb-0.5 @3xl:flex-col @3xl:overflow-visible @3xl:pb-0"
            >
              {SETTINGS_CATEGORIES.map((cat) => {
                const active = activeCategory === cat.id;
                const badgeCount =
                  cat.id === "permissions"
                    ? activeGrants.length + pendingApprovals.length
                    : 0;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    data-settings-cat={cat.id}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setActiveCategory(cat.id)}
                    className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] whitespace-nowrap transition-colors @3xl:w-full ${
                      active
                        ? "bg-fill-active font-medium text-foreground"
                        : "text-muted-foreground hover:bg-fill-hover hover:text-foreground"
                    }`}
                  >
                    <Icon name={cat.icon} size="xs" />
                    <span className="truncate">{cat.label}</span>
                    {badgeCount > 0 ? (
                      <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                        {badgeCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="hidden flex-col gap-2 border-t border-border-hairline p-4 @3xl:flex">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">本机加密</span>
              <Badge variant="soft" tone={isLive ? "success" : "neutral"}>
                {isLive ? "已连接" : "预览"}
              </Badge>
            </div>
            <p className="m-0 truncate text-[11px] text-muted-foreground">
              {sessionPrincipal || "本地会话 · 数据仅存本机"}
            </p>
          </div>
        </aside>

        {/* Right Content Pane — Independent Scroll, 100% min-w-0 Safe */}
        <main className="min-h-0 min-w-0 w-full flex-1 overflow-y-auto px-4 py-5 @3xl:px-8 @3xl:py-7">
          <div className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-5 pb-10">
            {/* 1. 模型与外观 (First-Screen Default: Real Vault Model Key Setup + Theme/Accent) */}
            {activeCategory === "appearance" ? (
              <>
                <ModelVaultSettingsSection
                  connectionMode={connectionMode}
                  daemonClient={daemonClient}
                  onNotify={onNotify}
                />
                <GeneralAppearanceSection
                  theme={theme}
                  accent={accent}
                  motion={motion}
                  onThemeChange={onThemeChange}
                  onAccentChange={onAccentChange}
                  onMotionChange={onMotionChange}
                  onNotify={onNotify}
                />
              </>
            ) : null}

            {/* 2. 记忆与习惯 (1:1 ChatGPT / Claude Settings → Memory) */}
            {activeCategory === "memory" ? (
              <SettingsMemorySection
                connectionMode={connectionMode}
                client={client}
                activeSpaceId={activeSpace?.id}
                demoFallbackMemories={memories}
                onNotify={onNotify}
              />
            ) : null}

            {/* 3. 权限与托付 */}
            {activeCategory === "permissions" ? (
              <>
                <Frame>
                  <FrameHeader className="flex flex-row items-center justify-between gap-2">
                    <div className="min-w-0">
                      <FrameTitle>生效中的目录托付</FrameTitle>
                      <FrameDescription>
                        你可以随时一键收回权限，已保存的文件保持完好。
                      </FrameDescription>
                    </div>
                    <Badge variant="outline" className="shrink-0 tabular-nums">
                      {activeGrants.length} 项
                    </Badge>
                  </FrameHeader>

                  {liveGrantsError ? (
                    <FramePanel className="bg-danger-bg px-4 py-2.5">
                      <div
                        role="alert"
                        data-grants-error=""
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-danger-text"
                      >
                        <span>{liveGrantsError}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={refreshingGrants}
                          onClick={() => void verifyLiveGrants()}
                        >
                          重试
                        </Button>
                      </div>
                    </FramePanel>
                  ) : null}

                  <FramePanel className="divide-y divide-border-hairline p-0">
                    {activeGrants.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                        当前没有生效中的持续目录权限，所有写入均需按次确认。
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

                {pendingApprovals.filter((a) => a.kind === "grant_or_action").length > 0 ? (
                  <Frame>
                    <FrameHeader>
                      <FrameTitle>待你确认</FrameTitle>
                      <FrameDescription>确认范围与期限后才会执行。</FrameDescription>
                    </FrameHeader>
                    <FramePanel className="flex flex-col gap-3 p-4">
                      {pendingApprovals
                        .filter((approval) => approval.kind === "grant_or_action")
                        .map((approval) => (
                          <ApprovalCard
                            key={approval.fiberId}
                            fiberId={approval.fiberId}
                            decisionState={fiberDecisions[approval.fiberId] ?? "pending"}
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
                    </FramePanel>
                  </Frame>
                ) : null}

                {/* Quiet 2-row utility actions — preserves Gate G2 A3 real S2 batch undo */}
                <Frame data-four-controls-bar="">
                  <FrameHeader>
                    <FrameTitle>运行与撤回</FrameTitle>
                    <FrameDescription>随时中止当前步骤或按份核验撤回上一批修改。</FrameDescription>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    <div className="px-4">
                      <SettingsRow
                        title="停止当前任务"
                        description="仅中止 Silan 正在执行的步骤，已保存内容不受影响。"
                        control={
                          <Button
                            size="sm"
                            variant="secondary"
                            data-control-trigger="stop"
                            onClick={onStopActiveRun}
                          >
                            {liveRunning ? "立即停止" : "停止任务"}
                          </Button>
                        }
                      />
                    </div>
                    <div className="px-4">
                      <SettingsRow
                        title="撤回上一批修改"
                        description="逐份核验后再恢复上一版，你手改过的部分不会被覆盖。"
                        control={
                          <Button
                            size="sm"
                            variant="secondary"
                            data-control-trigger="undo"
                            onClick={onRequestUndoDemo}
                          >
                            撤回修改
                          </Button>
                        }
                      />
                    </div>
                  </FramePanel>
                </Frame>
              </>
            ) : null}

            {/* 4. 连接与扩展 (1:1 Craft Connections calm honesty — [B2] ZERO fake tokens!) */}
            {activeCategory === "connections" ? (
              <>
                <Frame>
                  <FrameHeader>
                    <FrameTitle>本机连接</FrameTitle>
                    <FrameDescription>
                      所有数据与凭据仅保存在本机加密库，不会向浏览器暴露明文密钥。
                    </FrameDescription>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    <div className="px-4">
                      <SettingsRow
                        title="本机守护服务"
                        description={
                          isLive
                            ? `已通过加密会话连接${sessionPrincipal ? `（${sessionPrincipal}）` : ""}。`
                            : "当前处于离线预览模式，未连接本机服务。"
                        }
                        control={
                          <div className="flex items-center gap-2">
                            <Badge variant="soft" tone={isLive ? "success" : "neutral"}>
                              {isLive ? "运行中" : "未连接"}
                            </Badge>
                            {isLive && onLogoutSession ? (
                              <Button size="sm" variant="ghost" onClick={onLogoutSession}>
                                退出会话
                              </Button>
                            ) : null}
                          </div>
                        }
                      />
                    </div>
                    <div className="px-4">
                      <SettingsRow
                        title="本地密钥库状态"
                        description={
                          isLive
                            ? "凭据由本机密钥环托管，浏览器侧仅持有临时会话凭据，不展示明文令牌。"
                            : "离线预览下不保存真实密钥；连接本机服务后自动启用系统密钥库。"
                        }
                        control={
                          <Badge variant="outline">
                            {isLive ? "系统托管" : "预览隔离"}
                          </Badge>
                        }
                      />
                    </div>
                  </FramePanel>
                </Frame>

                <Frame>
                  <FrameHeader>
                    <FrameTitle>扩展与外发确认</FrameTitle>
                    <FrameDescription>默认关闭主动动作，按需展开配置或确认。</FrameDescription>
                  </FrameHeader>
                  <FramePanel className="divide-y divide-border-hairline p-0">
                    {w5w6Client ? (
                      <div className="px-4">
                        <SettingsRow
                          title="主动触发规则"
                          description="默认全部关闭，仅在你显式开启后按规则运行。"
                          control={
                            <Button
                              size="sm"
                              variant="ghost"
                              data-expand-proactive-btn=""
                              onClick={() =>
                                setExpandedExt((p) => (p === "proactive" ? null : "proactive"))
                              }
                            >
                              {expandedExt === "proactive" ? "收起" : "配置"}
                            </Button>
                          }
                        />
                      </div>
                    ) : null}
                    {daemonClient ? (
                      <div className="px-4">
                        <SettingsRow
                          title="邮件发前预览"
                          description="对外发送前逐封预览收件人、脱敏摘要与附件。"
                          control={
                            <Button
                              size="sm"
                              variant="ghost"
                              data-expand-email-btn=""
                              onClick={() =>
                                setExpandedExt((p) => (p === "email" ? null : "email"))
                              }
                            >
                              {expandedExt === "email" ? "收起" : "查看"}
                            </Button>
                          }
                        />
                      </div>
                    ) : null}
                    {daemonClient ? (
                      <div className="px-4">
                        <SettingsRow
                          title="付款本人确认"
                          description="所有支出均需你亲自核对收款方、金额与上限。"
                          control={
                            <Button
                              size="sm"
                              variant="ghost"
                              data-expand-payment-btn=""
                              onClick={() =>
                                setExpandedExt((p) => (p === "payment" ? null : "payment"))
                              }
                            >
                              {expandedExt === "payment" ? "收起" : "查看"}
                            </Button>
                          }
                        />
                      </div>
                    ) : null}
                  </FramePanel>
                </Frame>

                {expandedExt === "proactive" && w5w6Client ? (
                  <ProactiveTriggersPanel
                    connectionMode={connectionMode}
                    w5w6Client={w5w6Client}
                    activeSpace={activeSpace}
                    onNotify={onNotify}
                  />
                ) : null}
                {expandedExt === "email" && daemonClient ? (
                  <Suspense fallback={<PanelFallback />}>
                    <EmailDraftPreviewPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      activeSpaceId={activeSpaceId}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}
                {expandedExt === "payment" && daemonClient ? (
                  <Suspense fallback={<PanelFallback />}>
                    <PaymentApprovalPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      activeSpaceId={activeSpaceId}
                      activeSpaceName={activeSpace?.name ?? "当前空间"}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}
              </>
            ) : null}

            {/* 5. 存储与设备 */}
            {activeCategory === "storage-devices" ? (
              <>
                <Suspense fallback={<PanelFallback />}>
                  <BackgroundBudgetPanel
                    connectionMode={connectionMode}
                    client={client}
                    onNotify={onNotify}
                  />
                </Suspense>

                {daemonClient ? (
                  <Suspense fallback={<PanelFallback />}>
                    <UpgradeRollbackPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}

                <Suspense fallback={<PanelFallback />}>
                  <RollbackGovernancePanel
                    connectionMode={connectionMode}
                    client={client}
                    activeSpaceId={activeSpaceId}
                    activeSpaceName={activeSpace?.name ?? "当前空间"}
                    onNotify={onNotify}
                  />
                </Suspense>

                {daemonClient ? (
                  <Suspense fallback={<PanelFallback />}>
                    <CrossDeviceControlPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      onNotify={onNotify}
                    />
                  </Suspense>
                ) : null}

                {w5w6Client ? (
                  <FederationPanel
                    connectionMode={connectionMode}
                    w5w6Client={w5w6Client}
                    activeSpaceId={activeSpaceId}
                    onNotify={onNotify}
                  />
                ) : null}
              </>
            ) : null}

            {/* 6. 隐私与数据 */}
            {activeCategory === "privacy" ? (
              <Frame>
                <FrameHeader>
                  <FrameTitle>隐私与空间清理</FrameTitle>
                  <FrameDescription>
                    所有空间均按独立密钥隔离存储。彻底遗忘不可逆，操作前提供归档选项。
                  </FrameDescription>
                </FrameHeader>
                <FramePanel className="divide-y divide-border-hairline p-0">
                  {spaces.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                      暂无可管理的空间。
                    </div>
                  ) : (
                    spaces.map((sp) => (
                      <div key={sp.id} className="px-4">
                        <SettingsRow
                          title={sp.name}
                          description={sp.kind === "shared" ? "共享空间" : "个人空间 · 仅存本机"}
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
            ) : null}
          </div>
        </main>
      </div>
    </div>
  );
}
