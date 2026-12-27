import { useCallback, useEffect, useState } from "react";
import { AlertDialog, Badge, Button, Icon } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
} from "@silan/ui/components";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type {
  PlaybookVersionsResponseView,
  S2PolicySnapshotsResponseView,
} from "../../transport/w3a-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  createDemoGovernanceBundle,
  formatPolicySourceLabel,
  formatSnapshotTime,
  shortFingerprint,
} from "./governance-helpers.ts";

export interface RollbackGovernancePanelProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly activeSpaceId: string;
  readonly activeSpaceName: string;
  readonly onNotify: (message: string) => void;
}

type PendingRollbackAction =
  | { readonly kind: "playbook"; readonly slug: string; readonly name: string; readonly targetVersion: number }
  | { readonly kind: "policy"; readonly snapshotId: string; readonly policyHash: string; readonly savedAtMs: number }
  | null;

/**
 * Playbook V2 Version Rollback & S2 Policy Snapshot Rollback Governance Panel (Demo 06 Frame + SettingsRow).
 */
export function RollbackGovernancePanel({
  connectionMode,
  client,
  activeSpaceId,
  activeSpaceName,
  onNotify,
}: RollbackGovernancePanelProps) {
  const isLive = connectionMode === "live";
  const [loading, setLoading] = useState(isLive);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [playbooks, setPlaybooks] = useState<readonly PlaybookVersionsResponseView[]>(() =>
    isLive ? [] : createDemoGovernanceBundle().playbooks,
  );
  const [policyData, setPolicyData] = useState<S2PolicySnapshotsResponseView | null>(() =>
    isLive ? null : createDemoGovernanceBundle().policySnapshots,
  );
  const [pendingRollback, setPendingRollback] = useState<PendingRollbackAction>(null);

  const loadGovernanceVersions = useCallback(async () => {
    if (!isLive) {
      const demo = createDemoGovernanceBundle();
      setPlaybooks(demo.playbooks);
      setPolicyData(demo.policySnapshots);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const [policyRes, pbListRes] = await Promise.all([
        client.listS2PolicySnapshots(),
        activeSpaceId
          ? client.listPlaybooksV2(activeSpaceId, { allVersions: true, includeUpcastV1: true })
          : Promise.resolve({ playbooks: [] }),
      ]);
      setPolicyData(policyRes);

      const slugs = Array.from(new Set(pbListRes.playbooks.map((p) => p.slug)));
      if (activeSpaceId && slugs.length > 0) {
        const versionGroups = await Promise.all(
          slugs.map((slug) => client.listPlaybookVersions(activeSpaceId, slug)),
        );
        setPlaybooks(versionGroups);
      } else {
        setPlaybooks([]);
      }
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取方法沉淀与安全策略历史快照失败"));
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, client, isLive]);

  useEffect(() => {
    void loadGovernanceVersions();
  }, [loadGovernanceVersions]);

  const handleUpcastBuiltin = async () => {
    if (!isLive || !activeSpaceId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await client.upcastBuiltinPlaybookV1(activeSpaceId);
      onNotify(
        res.alreadyUpcasted
          ? `「${res.playbook.name}」已存在于当前空间方法沉淀中。`
          : `已将内置方法「${res.playbook.name}」导入当前空间。`,
      );
      await loadGovernanceVersions();
    } catch (err) {
      const msg = describeDaemonError(err, "导入内置方法失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!pendingRollback) return;
    const action = pendingRollback;
    setPendingRollback(null);
    setBusy(true);
    setErrorMsg(null);

    try {
      if (action.kind === "playbook") {
        if (!isLive) {
          setPlaybooks((prev) =>
            prev.map((group) =>
              group.slug === action.slug
                ? {
                    ...group,
                    activeVersion: action.targetVersion,
                    versions: group.versions.map((v) => ({
                      ...v,
                      isActive: v.version === action.targetVersion,
                      status: v.version === action.targetVersion ? "active" : "archived",
                    })),
                  }
                : group,
            ),
          );
          onNotify(`已将方法「${action.name}」回滚至 v${action.targetVersion}。`);
          return;
        }
        const res = await client.rollbackPlaybookVersion(
          activeSpaceId,
          action.slug,
          action.targetVersion,
        );
        setPlaybooks((prev) =>
          prev.map((group) =>
            group.slug === res.slug
              ? { slug: res.slug, activeVersion: res.activeVersion, versions: res.versions }
              : group,
          ),
        );
        onNotify(
          `已将方法「${res.playbook.name}」从 v${res.previousVersion} 回滚至 v${res.activeVersion}。`,
        );
      } else {
        if (!isLive) {
          setPolicyData((prev) =>
            prev
              ? {
                  ...prev,
                  activePolicyHash: action.policyHash,
                  versionSeq: prev.versionSeq + 1,
                }
              : prev,
          );
          onNotify(`已将安全策略回滚至快照 ${action.snapshotId}。`);
          return;
        }
        const res = await client.rollbackS2Policy(action.snapshotId);
        if (!res.ok) {
          const msg = res.error ?? "安全策略回滚未生效，请稍后重试。";
          setErrorMsg(msg);
          onNotify(msg);
          return;
        }
        await loadGovernanceVersions();
        onNotify(
          `安全策略已回滚至快照 ${res.rolledBackToSnapshotId ?? action.snapshotId}（当前第 ${res.versionSeq} 版）。`,
        );
      }
    } catch (err) {
      const msg = describeDaemonError(err, "执行版本回滚失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame aria-label="方法沉淀与安全策略回滚" data-rollback-governance-panel="">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <FrameTitle>方法沉淀与安全策略版本回滚</FrameTitle>
          <FrameDescription>
            查看「{activeSpaceName}」的方法历史与安全策略快照，随时单步回退到任一稳定版本。
          </FrameDescription>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={loading || busy}
          onClick={() => void loadGovernanceVersions()}
        >
          刷新历史
        </Button>
      </FrameHeader>

      {errorMsg ? (
        <FramePanel className="bg-danger-bg px-4 py-2.5">
          <div role="alert" data-rollback-error="" className="flex items-center gap-2 text-xs text-danger-text">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </FramePanel>
      ) : null}

      {/* Playbook V2 Versions */}
      <FramePanel className="divide-y divide-border-hairline p-0" data-playbook-versions-section="">
        <div className="flex items-center justify-between bg-muted/25 px-4 py-2 text-[11px] font-medium text-muted-foreground">
          <span>方法沉淀版本（当前空间）</span>
          {isLive && playbooks.length === 0 && activeSpaceId ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleUpcastBuiltin()}>
              导入默认范例
            </Button>
          ) : null}
        </div>
        {loading && playbooks.length === 0 ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">正在读取方法版本记录…</div>
        ) : playbooks.length === 0 ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">
            当前空间还没有可回滚的方法沉淀版本；保存常用协作流程后每次迭代都会保留历史快照。
          </div>
        ) : (
          playbooks.map((group) => (
            <div key={group.slug} data-playbook-group={group.slug} className="divide-y divide-border-hairline">
              {group.versions.map((ver) => (
                <div
                  key={ver.id}
                  data-playbook-version={`${group.slug}@${ver.version}`}
                  className="px-4"
                >
                  <SettingsRow
                    title={`${ver.name} · v${ver.version}`}
                    description={`更新于 ${formatSnapshotTime(ver.updatedAtMs)} · ${ver.playbook.steps.length} 个步骤`}
                    control={
                      ver.isActive ? (
                        <Badge variant="soft" tone="success">
                          当前生效 v{ver.version}
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          data-playbook-rollback-btn={`${group.slug}@${ver.version}`}
                          onClick={() =>
                            setPendingRollback({
                              kind: "playbook",
                              slug: group.slug,
                              name: ver.name,
                              targetVersion: ver.version,
                            })
                          }
                        >
                          回滚至此版
                        </Button>
                      )
                    }
                  />
                </div>
              ))}
            </div>
          ))
        )}
      </FramePanel>

      {/* S2 Policy Snapshots */}
      <FramePanel className="divide-y divide-border-hairline p-0" data-policy-snapshots-section="">
        <div className="flex items-center justify-between bg-muted/25 px-4 py-2 text-[11px] font-medium text-muted-foreground">
          <span>安全策略历史快照</span>
          {policyData ? (
            <Badge variant="outline" data-active-policy-seq="">
              第 {policyData.versionSeq} 版 · 指纹 {shortFingerprint(policyData.activePolicyHash)}
            </Badge>
          ) : null}
        </div>
        {loading && !policyData ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">正在读取安全策略快照…</div>
        ) : !policyData || policyData.snapshots.length === 0 ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">
            当前使用初始默认安全策略，尚未生成历史回滚快照。
          </div>
        ) : (
          policyData.snapshots.map((snap) => {
            const isCurrent = snap.policyHash === policyData.activePolicyHash;
            return (
              <div key={snap.snapshotId} data-policy-snapshot={snap.snapshotId} className="px-4">
                <SettingsRow
                  title={`${formatPolicySourceLabel(snap.source)} · ${shortFingerprint(snap.policyHash)}`}
                  description={`保存于 ${formatSnapshotTime(snap.savedAtMs)}`}
                  control={
                    isCurrent ? (
                      <Badge variant="soft" tone="success">
                        当前生效
                      </Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        data-policy-rollback-btn={snap.snapshotId}
                        onClick={() =>
                          setPendingRollback({
                            kind: "policy",
                            snapshotId: snap.snapshotId,
                            policyHash: snap.policyHash,
                            savedAtMs: snap.savedAtMs,
                          })
                        }
                      >
                        回滚此快照
                      </Button>
                    )
                  }
                />
              </div>
            );
          })
        )}
      </FramePanel>

      <AlertDialog.Root
        open={pendingRollback !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRollback(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content data-rollback-confirm-dialog="">
            <AlertDialog.Eyebrow tone="warning">安全版本回滚确认</AlertDialog.Eyebrow>
            <AlertDialog.Title>
              {pendingRollback?.kind === "playbook"
                ? `确认回滚「${pendingRollback.name}」至 v${pendingRollback.targetVersion}？`
                : "确认回滚安全策略到选定的历史快照？"}
            </AlertDialog.Title>
            <AlertDialog.Description>
              {pendingRollback?.kind === "playbook"
                ? "回滚后会立即恢复该版本的执行步骤与触发规则，当前版本仍会保留在历史记录中，可随时再次切换。"
                : `回滚后会立即恢复保存于 ${pendingRollback ? formatSnapshotTime(pendingRollback.savedAtMs) : ""} 的安全规则，并生成新的生效版本号，便于后续核查。`}
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel render={<Button variant="secondary" data-rollback-cancel="" />}>
                先不回滚
              </AlertDialog.Cancel>
              <AlertDialog.Action
                render={
                  <Button
                    variant="primary"
                    data-rollback-confirm=""
                    onClick={() => void handleConfirmRollback()}
                  />
                }
              >
                确认回滚
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </Frame>
  );
}
