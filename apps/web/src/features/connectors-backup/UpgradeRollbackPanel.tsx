import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertDialog, Badge, Button, Icon, Input } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3bClient, type SilanW3bClient, type W3bShredded410Handler } from "../../transport/w3b-client.ts";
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
 * Atomic Pre-Upgrade Snapshot & Safe Rollback Panel:
 * 1:1 wired to BE-W3:
 * - GET `/api/system/upgrade-snapshots`
 * - POST `/api/system/upgrade-snapshots`
 * - POST `/api/system/upgrade-snapshots/:snapshotId/rollback`
 *
 * - Uses safe-focus AlertDialog (initial focus locked on Cancel) before rollback.
 * - Honestly renders `restartRequired: true` restart guidance after rollback completes.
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
        onNotify(`已创建升级前加密快照（${created.snapshotId}）。`);
        return;
      }

      const res = await w3bClient.createUpgradeSnapshot({
        fromVersion: "current",
        toVersion,
      });
      setSnapshots((prev) => [res.snapshot, ...prev.filter((s) => s.snapshotId !== res.snapshot.snapshotId)]);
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
        onNotify("快照回退完成，请重启本机服务以加载恢复状态。");
        return;
      }

      const res = await w3bClient.rollbackUpgradeSnapshot(target.snapshotId);
      setRestartNotice(
        `已恢复快照「${res.rollback.snapshotId}」（还原 ${res.rollback.restoredEntries} 份文件，完整性核验 ${res.rollback.verifiedChecksums} 项全部通过）。需要立即重启本机 Silan 服务以重新加载恢复后的数据。`,
      );
      onNotify("本地数据已安全回退，请重启本机 Silan 服务。");
    } catch (err) {
      const msg = describeDaemonError(err, "执行升级快照回退失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <section
      className="wb-section-card"
      aria-label="数据保护与版本回退"
      data-upgrade-rollback-panel=""
    >
      <div className="w3a-row">
        <div>
          <h2 className="w3a-card-title">数据保护与升级版本回退</h2>
          <p className="w3a-card-sub">
            升级前一键留存本地数据库与加密凭据原子快照；如新版本不满意，可校验后单步回退。
          </p>
        </div>
        {isLive ? (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadSnapshots()}>
            刷新快照
          </Button>
        ) : null}
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert" data-upgrade-rollback-error="">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
        </div>
      ) : null}

      {restartNotice ? (
        <div
          className="w3a-banner w3a-banner-warn"
          role="status"
          data-upgrade-restart-required="true"
        >
          <div className="w3a-banner-left">
            <Icon name="alert-triangle" size="xs" />
            <span>{restartNotice}</span>
          </div>
        </div>
      ) : null}

      <div className="w3b-field-col">
        <label className="w3b-field-label" htmlFor="w3b-upgrade-target-version">
          拟升级目标版本
        </label>
        <div className="w3a-inline-form">
          <div className="w3a-inline-form-grow">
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
      </div>

      {loading && snapshots.length === 0 ? (
        <div className="w3a-empty-box">正在读取升级前安全快照…</div>
      ) : snapshots.length === 0 ? (
        <div className="w3a-empty-box" data-upgrade-snapshots-empty="">
          <Icon name="shield" size="sm" />
          <span>尚未留存升级前加密快照；点击上方按钮即可在本机创建一份可校验恢复点。</span>
        </div>
      ) : (
        <div className="w3a-stack-sm">
          {snapshots.map((snap) => (
            <div key={snap.snapshotId} className="w3a-version-row" data-upgrade-snapshot={snap.snapshotId}>
              <div className="w3a-stack-sm">
                <div className="w3a-row-nowrap">
                  <Badge variant="outline">
                    {snap.fromVersion} → {snap.toVersion}
                  </Badge>
                  <span className="w3a-mono-chip">{snap.snapshotId}</span>
                </div>
                <span className="w3a-muted">
                  保存于 {formatTimestampShort(snap.createdAtMs)} · {snap.entriesCount} 份受保护文件 ·{" "}
                  {formatBytesCompact(snap.summary.totalBytes)}
                </span>
              </div>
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
          ))}
        </div>
      )}

      {/* Safe-focus AlertDialog (initial focus locked on Cancel) */}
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
    </section>
  );
}

export default UpgradeRollbackPanel;
