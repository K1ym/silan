import { useCallback, useEffect, useState } from "react";
import { AlertDialog, Badge, Button, Icon } from "@silan/ui";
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
 * Playbook V2 Version Rollback & S2 Policy Snapshot Rollback Governance Panel.
 * 1:1 wired to:
 * - GET `/api/spaces/:spaceId/playbooks/v2?allVersions=true&includeUpcastV1=true`
 * - GET `/api/spaces/:spaceId/playbooks/v2/:slug/versions`
 * - POST `/api/spaces/:spaceId/playbooks/v2/:slug/rollback`
 * - POST `/api/spaces/:spaceId/playbooks/v2/upcast-v1`
 * - GET `/api/s2/policy/snapshots`
 * - POST `/api/s2/policy/rollback`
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
        const res = await client.rollbackPlaybookVersion(activeSpaceId, action.slug, action.targetVersion);
        setPlaybooks((prev) =>
          prev.map((group) =>
            group.slug === res.slug
              ? { slug: res.slug, activeVersion: res.activeVersion, versions: res.versions }
              : group,
          ),
        );
        onNotify(`已将方法「${res.playbook.name}」从 v${res.previousVersion} 回滚至 v${res.activeVersion}。`);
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
        onNotify(`安全策略已回滚至快照 ${res.rolledBackToSnapshotId ?? action.snapshotId}（当前第 ${res.versionSeq} 版）。`);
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
    <section
      className="wb-section-card"
      aria-label="方法沉淀与安全策略回滚"
      data-rollback-governance-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">方法沉淀与安全策略版本回滚</h2>
          <p className="w3a-card-sub">
            查看「{activeSpaceName}」的方法版本与本机安全策略快照，随时单步回退到任一稳定历史版本。
          </p>
        </div>
        <Button size="sm" variant="ghost" disabled={loading || busy} onClick={() => void loadGovernanceVersions()}>
          刷新历史
        </Button>
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-rollback-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </div>
      ) : null}

      <div className="w3a-grid-2">
        {/* Left: Playbook V2 Versions */}
        <div className="w3a-stack" data-playbook-versions-section="">
          <div className="w3a-row">
            <span className="w3a-field-label">方法沉淀版本（当前空间）</span>
            {isLive && playbooks.length === 0 && activeSpaceId ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleUpcastBuiltin()}>
                导入默认范例
              </Button>
            ) : null}
          </div>

          {loading && playbooks.length === 0 ? (
            <p className="w3a-muted">正在读取方法版本记录…</p>
          ) : playbooks.length === 0 ? (
            <div className="w3a-empty-box">
              <Icon name="book-open" size="sm" />
              <span>当前空间还没有可回滚的方法沉淀版本。</span>
              <span>当你把常用协作流程保存为方法后，每次迭代都会自动保留历史快照。</span>
            </div>
          ) : (
            playbooks.map((group) => (
              <div key={group.slug} className="w3a-stack-sm" data-playbook-group={group.slug}>
                <div className="w3a-row">
                  <span className="w3a-card-title">
                    {group.versions.find((v) => v.isActive)?.name ?? group.versions[0]?.name ?? group.slug}
                  </span>
                  <Badge variant="soft" tone="accent">
                    当前生效 v{group.activeVersion}
                  </Badge>
                </div>
                {group.versions.map((ver) => (
                  <div
                    key={ver.id}
                    className={`w3a-version-row${ver.isActive ? " is-active" : ""}`}
                    data-playbook-version={`${group.slug}@${ver.version}`}
                  >
                    <div className="w3a-stack-sm">
                      <div className="w3a-row-nowrap">
                        <Badge variant={ver.isActive ? "soft" : "outline"} tone={ver.isActive ? "success" : "neutral"}>
                          v{ver.version}
                        </Badge>
                        <span className="w3a-body-text">{ver.name}</span>
                      </div>
                      <span className="w3a-muted">
                        更新于 {formatSnapshotTime(ver.updatedAtMs)} · {ver.playbook.steps.length} 个步骤
                      </span>
                    </div>
                    {ver.isActive ? (
                      <Badge variant="outline">使用中</Badge>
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
                    )}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        {/* Right: S2 Policy Snapshots */}
        <div className="w3a-stack" data-policy-snapshots-section="">
          <div className="w3a-row">
            <span className="w3a-field-label">安全策略历史快照</span>
            {policyData ? (
              <Badge variant="outline" data-active-policy-seq="">
                第 {policyData.versionSeq} 版 · 指纹 {shortFingerprint(policyData.activePolicyHash)}
              </Badge>
            ) : null}
          </div>

          {loading && !policyData ? (
            <p className="w3a-muted">正在读取安全策略快照…</p>
          ) : !policyData || policyData.snapshots.length === 0 ? (
            <div className="w3a-empty-box">
              <Icon name="shield" size="sm" />
              <span>当前使用初始默认安全策略，尚未生成历史回滚快照。</span>
              <span>当安全规则发生调整后，系统会自动留存可一键恢复的历史快照。</span>
            </div>
          ) : (
            policyData.snapshots.map((snap) => {
              const isCurrent = snap.policyHash === policyData.activePolicyHash;
              return (
                <div
                  key={snap.snapshotId}
                  className={`w3a-version-row${isCurrent ? " is-active" : ""}`}
                  data-policy-snapshot={snap.snapshotId}
                >
                  <div className="w3a-stack-sm">
                    <div className="w3a-row-nowrap">
                      <Badge variant={isCurrent ? "soft" : "outline"} tone={isCurrent ? "success" : "neutral"}>
                        {formatPolicySourceLabel(snap.source)}
                      </Badge>
                      <span className="w3a-mono-chip">{shortFingerprint(snap.policyHash)}</span>
                    </div>
                    <span className="w3a-muted">保存于 {formatSnapshotTime(snap.savedAtMs)}</span>
                  </div>
                  {isCurrent ? (
                    <Badge variant="outline">当前生效</Badge>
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
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Single-step safe confirmation dialog (focus defaults to Cancel) */}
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
    </section>
  );
}
