import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  Button,
  Checkbox,
  FourControlsBoundaryBar,
  Icon,
  type FourControlActionDescriptor,
} from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW3bClient, W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type { LedgerCommitment } from "../../transport/w3a-types.ts";
import type {
  ConnectionMode,
  ContextGrantItem,
  TaskCommitmentItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import {
  isCommitmentCompleted,
  isCommitmentReleased,
} from "../today/today-helpers.ts";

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

export interface GovernanceViewProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly commitments: readonly TaskCommitmentItem[];
  readonly grants: readonly ContextGrantItem[];
  readonly liveRunning: boolean;
  readonly onToggleCommitment: (id: string) => void;
  readonly onRevokeGrant: (grantId: string) => void;
  readonly onStopActiveRun: () => void;
  readonly onRequestUndoDemo: () => void;
  readonly onOpenForgetSpace: (spaceId: string) => void;
  readonly onReturnToChat: () => void;
  readonly onNotify: (message: string) => void;
}

/**
 * Tab 4 · 待办与治理工作面:
 * - Outer shell renders synchronously so FourControlsBoundaryBar, commitments, and grants mount immediately.
 * - Heavy BE-W2 panels (D3③ Budget Governance + Playbook/Policy Rollback) are code-split via React.lazy.
 */
export function GovernanceView({
  connectionMode,
  client,
  daemonClient,
  w3bClient,
  onShredded410,
  activeSpace,
  commitments,
  grants,
  liveRunning,
  onToggleCommitment,
  onRevokeGrant,
  onStopActiveRun,
  onRequestUndoDemo,
  onOpenForgetSpace,
  onReturnToChat,
  onNotify,
}: GovernanceViewProps) {
  const isLive = connectionMode === "live";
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
      setLiveCommitments((prev) => (prev ? prev.map((c) => (c.id === updated.id ? updated : c)) : prev));
      onNotify(isCommitmentCompleted(updated) ? `已完成跟进项「${updated.title}」。` : `已重新打开「${updated.title}」。`);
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

  return (
    <div className="wb-page-scroll" data-secondary-view="tasks">
      <div className="w3a-page-wide">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">待办与治理</h1>
            <p className="wb-page-sub">
              统一管理跟进事项、目录权限托付、后台整理自主预算与策略版本回滚。
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={onReturnToChat}>
            回到对话
          </Button>
        </div>

        {/* 1. Core Four Controls Boundary Bar */}
        <FourControlsBoundaryBar actions={fourControls} />

        {/* 2. Followups + Standing Workspace Grants */}
        <div className="w3a-grid-2">
          <section className="wb-section-card" aria-label="跟进清单">
            {commitmentsError ? (
              <div className="w3a-banner w3a-banner-danger" role="alert" data-commitments-error="">
                <div className="w3a-banner-left">
                  <Icon name="alert-circle" size="xs" />
                  <span>{commitmentsError}</span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void loadLiveCommitments()}>
                  重试
                </Button>
              </div>
            ) : null}

            <div className="wb-ctx-sec-head">
              <span>我来跟进</span>
              <span>{mine.filter((c) => !c.completed).length} 项待办</span>
            </div>
            {commitmentsLoading && mine.length === 0 ? (
              <p className="wb-ctx-note">正在读取当前空间跟进事项…</p>
            ) : mine.length === 0 ? (
              <p className="wb-ctx-note">目前没有待你跟进的事项。</p>
            ) : (
              mine.map((item) => (
                <div key={item.id} className="wb-ctx-row" data-gov-commitment={item.id}>
                  <Checkbox
                    checked={item.completed}
                    disabled={item.released}
                    onCheckedChange={() => void handleToggleItem(item.id)}
                    label={item.title}
                  />
                  <span className="wb-ctx-role">{item.dueLabel}</span>
                </div>
              ))
            )}

            <div className="wb-ctx-sec-head">
              <span>对方跟进</span>
              <span>{theirs.filter((c) => !c.completed).length} 项等待</span>
            </div>
            {commitmentsLoading && theirs.length === 0 ? (
              <p className="wb-ctx-note">正在读取等待对方跟进的事项…</p>
            ) : theirs.length === 0 ? (
              <p className="wb-ctx-note">目前没有等待对方回复的跟进项。</p>
            ) : (
              theirs.map((item) => (
                <div key={item.id} className="wb-ctx-row" data-gov-commitment={item.id}>
                  <Checkbox
                    checked={item.completed}
                    disabled={item.released}
                    onCheckedChange={() => void handleToggleItem(item.id)}
                    label={item.title}
                  />
                  <span className="wb-ctx-role">{item.dueLabel}</span>
                </div>
              ))
            )}
          </section>

          <section className="wb-section-card" aria-label="生效中的权限托付">
            <div className="wb-ctx-sec-head">
              <span>生效中的目录托付</span>
              <span>{activeGrants.length} 项</span>
            </div>
            {activeGrants.length === 0 ? (
              <p className="wb-ctx-note">当前没有生效中的持续目录权限，仅在对话内按次请求。</p>
            ) : (
              activeGrants.map((grant) => (
                <div key={grant.grantId} className="wb-ctx-grant-card">
                  <div className="wb-ctx-grant-top">
                    <span className="wb-ctx-grant-name">
                      <Icon name="folder" size="xs" />
                      <span>{grant.scopeName}</span>
                    </span>
                    <span className="wb-ctx-grant-term">{grant.termLabel}</span>
                  </div>
                  <div className="wb-ctx-grant-foot">
                    <span>{grant.exclusionNote}</span>
                    <button
                      type="button"
                      className="wb-link-amber"
                      onClick={() => onRevokeGrant(grant.grantId)}
                    >
                      收回权限
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
        </div>

        {/* 3. D3③ Background Cognition Budget Governance */}
        <Suspense
          fallback={
            <section className="wb-section-card">
              <p className="w3a-muted">正在加载后台整理预算与执行策略面板…</p>
            </section>
          }
        >
          <BackgroundBudgetPanel
            connectionMode={connectionMode}
            client={client}
            onNotify={onNotify}
          />
        </Suspense>

        {/* 4. Playbook V2 & S2 Policy Snapshot Rollback */}
        <Suspense
          fallback={
            <section className="wb-section-card">
              <p className="w3a-muted">正在加载方法沉淀与安全策略版本历史…</p>
            </section>
          }
        >
          <RollbackGovernancePanel
            connectionMode={connectionMode}
            client={client}
            activeSpaceId={activeSpace?.id ?? ""}
            activeSpaceName={activeSpace?.name ?? "当前空间"}
            onNotify={onNotify}
          />
        </Suspense>

        {/* 5. B3 Cross-Device Standby Relay & Authorized Nodes */}
        {w3bClient || daemonClient ? (
          <Suspense
            fallback={
              <section className="wb-section-card">
                <p className="w3a-muted">正在加载跨设备轻待命与个人电脑节点控制…</p>
              </section>
            }
          >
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

        {/* 6. Payment 2PC Confirmation & Email Draft Pre-Send Verification */}
        {w3bClient || daemonClient ? (
          <div className="w3a-grid-2">
            <Suspense
              fallback={
                <section className="wb-section-card">
                  <p className="w3a-muted">正在加载付款二次确认与限额面板…</p>
                </section>
              }
            >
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

            <Suspense
              fallback={
                <section className="wb-section-card">
                  <p className="w3a-muted">正在加载邮件草稿发前核对…</p>
                </section>
              }
            >
              <EmailDraftPreviewPanel
                connectionMode={connectionMode}
                daemonClient={daemonClient}
                w3bClient={w3bClient}
                onShredded410={onShredded410}
                activeSpaceId={activeSpace?.id ?? ""}
                onNotify={onNotify}
              />
            </Suspense>
          </div>
        ) : null}

        {/* 7. Atomic Pre-Upgrade Snapshots & Safe Rollback */}
        {w3bClient || daemonClient ? (
          <Suspense
            fallback={
              <section className="wb-section-card">
                <p className="w3a-muted">正在加载数据保护与升级版本回退…</p>
              </section>
            }
          >
            <UpgradeRollbackPanel
              connectionMode={connectionMode}
              daemonClient={daemonClient}
              w3bClient={w3bClient}
              onShredded410={onShredded410}
              onNotify={onNotify}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
