import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertDialog, Badge, Button, Icon, Input } from "@silan/ui";
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  SettingsRow,
  Stepper,
} from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import {
  createW3bClient,
  type SilanW3bClient,
  type W3bShredded410Handler,
} from "../../transport/w3b-client.ts";
import type { UpgradeSnapshotSummaryView } from "../../transport/w3b-types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";
import {
  createDemoUpgradeSnapshots,
  formatBytesCompact,
  formatTimestampShort,
} from "./connectors-backup-helpers.ts";

export interface UpgradeRollbackPanelProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly onNotify: (message: string) => void;
}

/**
 * Stepper-Driven Atomic Pre-Upgrade Snapshot & Safe Offline Rollback Wizard:
 * 1:1 wired to GET/POST `/api/system/upgrade-snapshots` & `POST /:snapshotId/rollback`.
 */
export function UpgradeRollbackPanel({
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  onNotify,
}: UpgradeRollbackPanelProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const [snapshots, setSnapshots] = useState<readonly UpgradeSnapshotSummaryView[]>(() =>
    isLive ? [] : createDemoUpgradeSnapshots(),
  );
  const [loading, setLoading] = useState(isLive);
  const [creating, setCreating] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [targetVersionDraft, setTargetVersionDraft] = useState("0.5.7");
  const [pendingRollback, setPendingRollback] = useState<UpgradeSnapshotSummaryView | null>(null);
  const [restartNotice, setRestartNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wizardStep, setWizardStep] = useState(0);

  const loadSnapshots = useCallback(async () => {
    if (!isLive) {
      setSnapshots(createDemoUpgradeSnapshots());
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3bClient.listUpgradeSnapshots();
      setSnapshots(res.snapshots);
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取升级前快照列表失败"));
    } finally {
      setLoading(false);
    }
  }, [isLive, w3bClient]);

  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots]);

  const handleCreateSnapshot = async () => {
    const toVersion = targetVersionDraft.trim() || "next";
    if (creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        const created: UpgradeSnapshotSummaryView = {
          snapshotId: `pre-upgrade-${now.toString(36)}`,
          fromVersion: "0.5.6",
          toVersion,
          createdAtMs: now,
          entriesCount: 7,
          summary: { sqliteCount: 4, secretCount: 3, totalBytes: 3_560_000 },
        };
        setSnapshots((prev) => [created, ...prev]);
        setWizardStep(1);
        onNotify(`已创建升级前加密快照（${created.snapshotId}）。`);
        return;
      }

      const res = await w3bClient.createUpgradeSnapshot({
        fromVersion: "current",
        toVersion,
      });
      setSnapshots((prev) => [
        res.snapshot,
        ...prev.filter((s) => s.snapshotId !== res.snapshot.snapshotId),
      ]);
      setWizardStep(1);
      onNotify(`已创建升级前原子快照（校验文件 ${res.snapshot.entriesCount} 份）。`);
    } catch (err) {
      const msg = describeDaemonError(err, "创建升级前快照失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!pendingRollback || rollingBack) return;
    const target = pendingRollback;
    setPendingRollback(null);
    setRollingBack(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        setRestartNotice(
          `已按快照「${target.snapshotId}」完成本地数据与加密凭据恢复（校验 ${target.entriesCount} 份文件通过）。请重启本机 Silan 服务以重新加载恢复后的数据。`,
        );
        setWizardStep(2);
        onNotify("快照回退完成，请重启本机服务以加载恢复状态。");
        return;
      }

      const res = await w3bClient.rollbackUpgradeSnapshot(target.snapshotId);
      setRestartNotice(
        `已恢复快照「${res.rollback.snapshotId}」（还原 ${res.rollback.restoredEntries} 份文件，完整性核验 ${res.rollback.verifiedChecksums} 项全部通过）。需要立即重启本机 Silan 服务以重新加载恢复后的数据。`,
      );
      setWizardStep(2);
      onNotify("本地数据已安全回退，请重启本机 Silan 服务。");
    } catch (err) {
      const msg = describeDaemonError(err, "执行升级快照回退失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setRollingBack(false);
    }
  };

  const latestSnap = snapshots[0] ?? null;

  return (
    <Frame aria-label="数据保护与版本回退" data-upgrade-rollback-panel="">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <FrameTitle>升级前原子快照与安全离线回滚</FrameTitle>
          <FrameDescription>
            升级前一键留存本地数据库与加密凭据原子快照，经 SHA-256 逐份核验后可单步回退。
          </FrameDescription>
        </div>
        {isLive ? (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadSnapshots()}>
            刷新快照
          </Button>
        ) : null}
      </FrameHeader>

      {errorMsg ? (
        <FramePanel className="bg-danger-bg px-4 py-2.5">
          <div
            role="alert"
            data-upgrade-rollback-error=""
            className="flex items-center gap-2 text-xs text-danger-text"
          >
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </FramePanel>
      ) : null}

      {restartNotice ? (
        <FramePanel className="bg-warning-bg px-4 py-2.5">
          <div
            role="status"
            data-upgrade-restart-required="true"
            className="flex items-center gap-2 text-xs text-warning-text"
          >
            <Icon name="alert-triangle" size="xs" />
            <span>{restartNotice}</span>
          </div>
        </FramePanel>
      ) : null}

      {/* Stepper Recovery Wizard */}
      <FramePanel className="p-4">
        <Stepper
          activeIndex={wizardStep}
          onStepChange={setWizardStep}
          steps={[
            {
              id: "capture",
              title: "留存原子快照",
              description: `当前共 ${snapshots.length} 份`,
              content: (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <label
                      className="shrink-0 text-xs text-muted-foreground"
                      htmlFor="w3b-upgrade-target-version"
                    >
                      目标版本
                    </label>
                    <div className="w-36">
                      <Input
                        id="w3b-upgrade-target-version"
                        size="sm"
                        value={targetVersionDraft}
                        onValueChange={setTargetVersionDraft}
                        placeholder="例如 0.5.7"
                        aria-label="拟升级目标版本号"
                        data-upgrade-target-version-input=""
                      />
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={creating}
                    data-create-upgrade-snapshot-btn=""
                    onClick={() => void handleCreateSnapshot()}
                  >
                    创建升级前快照
                  </Button>
                </div>
              ),
            },
            {
              id: "verify",
              title: "校验与选定回退",
              description: latestSnap
                ? latestSnap.snapshotId.length > 20
                  ? `${latestSnap.snapshotId.slice(0, 18)}…`
                  : latestSnap.snapshotId
                : "等待快照",
              content: (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {latestSnap
                      ? `已核验 ${latestSnap.entriesCount} 份受保护文件（${formatBytesCompact(latestSnap.summary.totalBytes)}），可在下方列表中任选一份快照安全回退。`
                      : "请先在第 1 步创建一份加密原子快照。"}
                  </span>
                  {latestSnap ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setPendingRollback(latestSnap)}
                    >
                      回退最新快照…
                    </Button>
                  ) : null}
                </div>
              ),
            },
            {
              id: "restart",
              title: "重启服务生效",
              description: restartNotice ? "等待重启" : "待回退",
              content: (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {restartNotice
                      ? "已完成原子回退并逐份核验通过；请重启本机 Silan 服务以加载恢复后的数据库。"
                      : "回退完成后将在此显示逐份哈希核验回执与重启指引。"}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setWizardStep(0)}>
                    返回第 1 步
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </FramePanel>

      {/* Persisted Snapshot History Rows */}
      <FramePanel className="divide-y divide-border-hairline p-0">
        {loading && snapshots.length === 0 ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">正在读取升级前安全快照…</div>
        ) : snapshots.length === 0 ? (
          <div
            data-upgrade-snapshots-empty=""
            className="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground"
          >
            <Icon name="shield" size="xs" />
            <span>尚未留存升级前加密快照；使用上方第 1 步即可创建一份可校验恢复点。</span>
          </div>
        ) : (
          snapshots.map((snap) => (
            <div key={snap.snapshotId} data-upgrade-snapshot={snap.snapshotId} className="px-4">
              <SettingsRow
                title={snap.snapshotId}
                description={`${snap.fromVersion} → ${snap.toVersion} · 保存于 ${formatTimestampShort(snap.createdAtMs)} · ${snap.entriesCount} 份文件 · ${formatBytesCompact(snap.summary.totalBytes)}`}
                control={
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {snap.fromVersion} → {snap.toVersion}
                    </Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={rollingBack}
                      data-upgrade-rollback-btn={snap.snapshotId}
                      onClick={() => setPendingRollback(snap)}
                    >
                      回退至此快照…
                    </Button>
                  </div>
                }
              />
            </div>
          ))
        )}
      </FramePanel>

      {/* Safe-focus AlertDialog */}
      <AlertDialog.Root
        open={pendingRollback !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRollback(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content data-upgrade-rollback-dialog="">
            <AlertDialog.Eyebrow tone="warning" leading={<Icon name="rotate-ccw" size="xs" />}>
              原子版本回退确认
            </AlertDialog.Eyebrow>
            <AlertDialog.Title>
              确认将数据回退到快照「{pendingRollback?.snapshotId ?? ""}」？
            </AlertDialog.Title>
            <AlertDialog.Description>
              系统将逐份核验快照完整性并恢复升级前的本地数据库与加密凭据；回退完成后需要立即重启本机 Silan 服务以生效。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <AlertDialog.Cancel
                render={
                  <Button variant="secondary" data-upgrade-rollback-cancel="">
                    先不回退
                  </Button>
                }
              />
              <Button
                variant="danger"
                data-upgrade-rollback-confirm=""
                onClick={() => void handleConfirmRollback()}
              >
                确认回退快照
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </Frame>
  );
}

export default UpgradeRollbackPanel;
