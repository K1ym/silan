import { useCallback, useEffect, useState } from "react";
import type { OpenExportSummary } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  Switch,
} from "@silan/ui/components";
import {
  systemApi,
  type PrivacyAuditResponse,
  type UpgradeSnapshotRollbackResponse,
  type UpgradeSnapshotSummaryView,
} from "../transport/system-api.ts";

export interface BackupPrivacySettingsPanelProps {
  readonly open: boolean;
  readonly onToast: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.floor(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimeShort(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return "暂无";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "近期";
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Real-backend-wired Privacy Audit Log, Encrypted Backup Download, Open Markdown/JSON
 * Export, and Pre-Upgrade SQLite/Secrets Snapshot & Rollback management panel.
 */
export function BackupPrivacySettingsPanel({
  open,
  onToast,
}: BackupPrivacySettingsPanelProps) {
  // --- Privacy Audit State ---
  const [audit, setAudit] = useState<PrivacyAuditResponse | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  // --- Encrypted Backup Download State ---
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupConfirmPassphrase, setBackupConfirmPassphrase] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [confirmIncludeSecrets, setConfirmIncludeSecrets] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupReceipt, setBackupReceipt] = useState<{
    readonly filename: string;
    readonly sha256: string | null;
    readonly bytes: number;
  } | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  // --- Open Markdown/JSON Export State ---
  const [openExportDir, setOpenExportDir] = useState("");
  const [exportingOpen, setExportingOpen] = useState(false);
  const [openExportResult, setOpenExportResult] = useState<OpenExportSummary | null>(null);
  const [openExportError, setOpenExportError] = useState<string | null>(null);

  // --- Upgrade Snapshots State ---
  const [snapshots, setSnapshots] = useState<UpgradeSnapshotSummaryView[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [toVersionInput, setToVersionInput] = useState("");
  const [fromVersionInput, setFromVersionInput] = useState("current");
  const [creatingSnapshot, setCreatingSnapshot] = useState(false);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [rollbackReceipt, setRollbackReceipt] = useState<UpgradeSnapshotRollbackResponse | null>(
    null,
  );

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const res = await systemApi.getPrivacyAudit({ limit: 30, order: "desc" });
      setAudit(res);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : "读取隐私审计日志失败");
    } finally {
      setLoadingAudit(false);
    }
  }, []);

  const loadSnapshots = useCallback(async () => {
    setLoadingSnapshots(true);
    setSnapshotsError(null);
    try {
      const list = await systemApi.listUpgradeSnapshots();
      setSnapshots(list);
    } catch (err) {
      setSnapshotsError(err instanceof Error ? err.message : "读取升级快照列表失败");
    } finally {
      setLoadingSnapshots(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmRollbackId(null);
    void loadAudit();
    void loadSnapshots();
  }, [open, loadAudit, loadSnapshots]);

  const handleDownloadBackup = async () => {
    setBackupError(null);
    if (backupPassphrase.length < 8) {
      setBackupError("加密口令至少需要 8 位字符");
      return;
    }
    if (backupPassphrase !== backupConfirmPassphrase) {
      setBackupError("两次输入的加密口令不一致");
      return;
    }
    if (includeSecrets && !confirmIncludeSecrets) {
      setBackupError("包含本机密钥材料时，请先勾选下方二次确认开关");
      return;
    }

    setDownloadingBackup(true);
    try {
      const result = await systemApi.downloadEncryptedBackup({
        passphrase: backupPassphrase,
        includeSecrets,
        confirmIncludeSecrets: includeSecrets ? confirmIncludeSecrets : false,
      });
      triggerBlobDownload(result.blob, result.filename);
      setBackupReceipt({
        filename: result.filename,
        sha256: result.sha256,
        bytes: result.bytes,
      });
      setBackupPassphrase("");
      setBackupConfirmPassphrase("");
      onToast(`加密备份已生成并开始下载（${formatBytes(result.bytes)}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "生成加密备份失败";
      setBackupError(msg);
      onToast(`备份失败：${msg}`);
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleOpenExport = async () => {
    const cleanDir = openExportDir.trim();
    if (!cleanDir) {
      setOpenExportError("请输入位于数据目录之外的目标导出目录路径");
      return;
    }
    setExportingOpen(true);
    setOpenExportError(null);
    try {
      const res = await systemApi.exportOpenArchive(cleanDir);
      setOpenExportResult(res.export);
      onToast(`开放档案已导出，共 ${res.export.files.length} 个文件`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "开放导出失败";
      setOpenExportError(msg);
      onToast(`导出失败：${msg}`);
    } finally {
      setExportingOpen(false);
    }
  };

  const handleCreateSnapshot = async () => {
    const toVer = toVersionInput.trim();
    if (!toVer) {
      setSnapshotsError("请填写目标版本或快照标签（例如 0.5.0）");
      return;
    }
    setCreatingSnapshot(true);
    setSnapshotsError(null);
    try {
      const res = await systemApi.createUpgradeSnapshot({
        fromVersion: fromVersionInput.trim() || "current",
        toVersion: toVer,
      });
      setToVersionInput("");
      await loadSnapshots();
      onToast(`已创建原子快照 ${res.snapshot.snapshotId}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "创建升级快照失败";
      setSnapshotsError(msg);
      onToast(`创建快照失败：${msg}`);
    } finally {
      setCreatingSnapshot(false);
    }
  };

  const handleRollbackSnapshot = async (snapshotId: string) => {
    setRollingBackId(snapshotId);
    setSnapshotsError(null);
    try {
      const res = await systemApi.rollbackUpgradeSnapshot(snapshotId);
      setConfirmRollbackId(null);
      setRollbackReceipt(res);
      onToast("回滚已校验并暂存，请重启守护进程以离线完成恢复");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "暂存回滚失败";
      setSnapshotsError(msg);
      onToast(`回滚失败：${msg}`);
    } finally {
      setRollingBackId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Section 1: Privacy Audit & Ring-0 Integrity */}
      <section className="space-y-4" aria-label="隐私审计日志">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">隐私控制中心审计</h3>
          <Button
            variant="ghost"
            size="xs"
            disabled={loadingAudit}
            onClick={() => void loadAudit()}
          >
            <Icon name="refresh" size="sm" className={loadingAudit ? "animate-spin" : undefined} />
            刷新审计
          </Button>
        </div>

        {auditError ? (
          <ErrorBanner
            title="读取隐私审计失败"
            message={auditError}
            onRetry={() => void loadAudit()}
          />
        ) : null}

        {loadingAudit && !audit ? (
          <p className="text-caption text-ink-muted py-2">正在加载 Ring-0 链与访问审计记录…</p>
        ) : audit ? (
          <div className="space-y-4">
            <div className="rounded-control bg-recessed p-4 flex flex-wrap items-center gap-2">
              <Badge tone={audit.ring0ChainValid ? "success" : "danger"} size="xs" dot>
                {audit.ring0ChainValid ? "内核证据链完整" : "内核证据链异常"}
              </Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">
                权限纪元 #{audit.authorityEpoch}
              </Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">
                空间隔舱 {audit.compartments.length} · Bot 隔舱 {audit.botCompartments.length}
              </Badge>
              {audit.pendingShredCompartments.length > 0 ? (
                <Badge tone="confirm" size="xs" className="tabular-nums">
                  待完成粉碎 {audit.pendingShredCompartments.length}
                </Badge>
              ) : null}
              <span className="text-micro text-ink-muted tabular-nums ml-auto">
                审计时间 {formatTimeShort(audit.auditedAtMs)}
              </span>
            </div>

            <div className="space-y-2">
              <h4 className="text-caption font-semibold text-ink-secondary">
                最近记忆访问记录（{audit.memoryAccessLog.length}）
              </h4>
              {audit.memoryAccessLog.length === 0 ? (
                <p className="text-micro text-ink-muted">暂无记忆访问记录。</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {audit.memoryAccessLog.slice(0, 6).map((row) => (
                    <div
                      key={row.id}
                      className="py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex flex-wrap items-center gap-2">
                        <Badge tone={row.allowed ? "success" : "danger"} size="xs">
                          {row.allowed ? "允许" : "拦截"}
                        </Badge>
                        <span className="text-caption text-ink">{row.operation}</span>
                        <span className="font-mono text-micro text-ink-muted">{row.actorId}</span>
                        {row.crossSpace ? (
                          <Badge tone="confirm" size="xs">
                            跨空间
                          </Badge>
                        ) : null}
                      </div>
                      <span className="text-micro text-ink-muted tabular-nums">
                        {row.layer} · {row.resultCount} 条 · {formatTimeShort(row.tsMs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h4 className="text-caption font-semibold text-ink-secondary">
                文件与外部副作用记录（{audit.fileEffects.length}）
              </h4>
              {audit.fileEffects.length === 0 ? (
                <p className="text-micro text-ink-muted">暂无副作用审计记录。</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {audit.fileEffects.slice(0, 5).map((fx) => (
                    <div
                      key={fx.effectId}
                      className="py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone="neutral" size="xs">
                            {fx.state}
                          </Badge>
                          <span className="font-mono text-micro text-ink">{fx.sinkId}</span>
                          <Badge tone="neutral" size="xs">
                            {fx.effectiveClass}
                          </Badge>
                        </div>
                        {fx.targetPath ? (
                          <div className="font-mono text-micro text-ink-muted truncate">
                            {fx.targetPath}
                          </div>
                        ) : null}
                      </div>
                      <span className="font-mono text-micro text-ink-muted tabular-nums">
                        {fx.effectId.slice(0, 14)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 2: Encrypted Backup Download */}
      <section className="pt-6 border-t border-hairline space-y-4" aria-label="加密备份下载">
        <div className="space-y-1">
          <h3 className="text-ui font-semibold text-ink">端到端加密备份（.slnbk）</h3>
          <p className="text-micro text-ink-muted">
            使用 scrypt + 认证加密打包本机数据与内核状态，口令永不落盘或记入日志。
          </p>
        </div>

        {backupError ? (
          <ErrorBanner
            title="加密备份提示"
            message={backupError}
            onDismiss={() => setBackupError(null)}
          />
        ) : null}

        <div className="rounded-control bg-recessed p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="备份加密口令（至少 8 位）"
              aria-label="备份加密口令"
              size="sm"
              type="password"
              revealable
              autoComplete="new-password"
              value={backupPassphrase}
              onValueChange={setBackupPassphrase}
              placeholder="输入用于解密备份的强口令"
            />
            <Input
              label="确认加密口令"
              aria-label="确认备份加密口令"
              size="sm"
              type="password"
              autoComplete="new-password"
              value={backupConfirmPassphrase}
              onValueChange={setBackupConfirmPassphrase}
              placeholder="再次输入以核对"
            />
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div className="space-y-1">
              <div className="text-caption font-medium text-ink">包含本机密钥材料</div>
              <div className="text-micro text-ink-muted">
                默认不包含密钥文件；仅在跨机完整迁移时开启。
              </div>
            </div>
            <Switch
              checked={includeSecrets}
              onCheckedChange={(next) => {
                setIncludeSecrets(next);
                if (!next) setConfirmIncludeSecrets(false);
              }}
              ariaLabel="备份中包含本机密钥材料"
            />
          </div>

          {includeSecrets ? (
            <div className="rounded-sm bg-confirm-surface px-3 py-2 flex items-center justify-between gap-3">
              <span className="text-micro text-confirm">
                二次确认：我了解该备份包内含加密密钥材料，将离线妥善保管。
              </span>
              <Switch
                checked={confirmIncludeSecrets}
                onCheckedChange={setConfirmIncludeSecrets}
                ariaLabel="二次确认备份包含本机密钥材料"
              />
            </div>
          ) : null}

          <div className="flex justify-end">
            <Button
              variant="primary"
              size="sm"
              disabled={downloadingBackup || backupPassphrase.length < 8}
              onClick={() => void handleDownloadBackup()}
            >
              <Icon name="download" size="sm" />
              {downloadingBackup ? "打包加密中…" : "下载加密备份"}
            </Button>
          </div>
        </div>

        {backupReceipt ? (
          <div className="rounded-control bg-success-surface px-4 py-3 text-micro text-success space-y-1">
            <div className="font-medium">
              已完成加密备份：{backupReceipt.filename}（{formatBytes(backupReceipt.bytes)}）
            </div>
            {backupReceipt.sha256 ? (
              <div className="font-mono break-all">SHA-256：{backupReceipt.sha256}</div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Section 3: Open Markdown/JSON Export */}
      <section className="pt-6 border-t border-hairline space-y-3" aria-label="开放格式无锁导出">
        <div className="space-y-1">
          <h3 className="text-ui font-semibold text-ink">无锁开放导出（Markdown + JSON）</h3>
          <p className="text-micro text-ink-muted">
            无供应商锁定：自动脱敏并永久排除密钥文件，将空间、笔记、记忆与承诺导出至本机空目录。
          </p>
        </div>

        {openExportError ? (
          <ErrorBanner
            title="开放导出失败"
            message={openExportError}
            onDismiss={() => setOpenExportError(null)}
          />
        ) : null}

        <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
          <div className="flex-1 min-w-0">
            <Input
              label="目标导出目录绝对路径"
              aria-label="开放导出目标目录"
              prefixIcon="folder"
              size="sm"
              value={openExportDir}
              onValueChange={setOpenExportDir}
              placeholder="例如 /Users/you/Exports/silan-open"
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={exportingOpen || !openExportDir.trim()}
            onClick={() => void handleOpenExport()}
          >
            <Icon name="externalLink" size="sm" />
            {exportingOpen ? "导出中…" : "导出开放档案"}
          </Button>
        </div>

        {openExportResult ? (
          <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary space-y-1 tabular-nums">
            <div className="font-medium text-ink">
              已导出 {openExportResult.files.length} 个开放文件（密钥已自动排除）
            </div>
            <div>
              空间 {openExportResult.counts.spaces} · 笔记 {openExportResult.counts.notes} · 记忆{" "}
              {openExportResult.counts.memories} · 承诺 {openExportResult.counts.commitments}
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 4: Pre-Upgrade Snapshots & Rollback */}
      <section className="pt-6 border-t border-hairline space-y-4" aria-label="升级前快照与回滚">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h3 className="text-ui font-semibold text-ink">升级前原子快照与回滚</h3>
            <p className="text-micro text-ink-muted">
              通过 SQLite 一致性快照保留升级前状态，回滚先经 SHA-256 校验并暂存，重启后离线生效。
            </p>
          </div>
          <Badge tone="neutral" size="xs" className="tabular-nums">
            已保留 {snapshots.length} / 5
          </Badge>
        </div>

        {snapshotsError ? (
          <ErrorBanner
            title="快照操作提示"
            message={snapshotsError}
            onRetry={() => void loadSnapshots()}
          />
        ) : null}

        {rollbackReceipt ? (
          <ErrorBanner
            tone="confirm"
            title={`回滚已暂存：${rollbackReceipt.snapshotId}`}
            message={`${rollbackReceipt.notice}（已校验 ${rollbackReceipt.rollback.verifiedChecksums} 个文件摘要）`}
            onDismiss={() => setRollbackReceipt(null)}
          />
        ) : null}

        <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
          <div className="flex-1 min-w-0">
            <Input
              label="当前版本标签"
              aria-label="当前版本标签"
              size="sm"
              value={fromVersionInput}
              onValueChange={setFromVersionInput}
              placeholder="current"
            />
          </div>
          <div className="flex-1 min-w-0">
            <Input
              label="目标版本或快照备注"
              aria-label="目标版本标签"
              size="sm"
              value={toVersionInput}
              onValueChange={setToVersionInput}
              placeholder="例如 0.5.0"
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={creatingSnapshot || !toVersionInput.trim()}
            onClick={() => void handleCreateSnapshot()}
          >
            <Icon name="hardDrive" size="sm" />
            {creatingSnapshot ? "创建中…" : "创建快照"}
          </Button>
        </div>

        {loadingSnapshots && snapshots.length === 0 ? (
          <p className="text-caption text-ink-muted py-2">正在读取升级快照…</p>
        ) : snapshots.length === 0 ? (
          <EmptyState
            compact
            icon="hardDrive"
            title="暂无升级前快照"
            description="在版本升级或大改动前创建原子快照，可随时离线无损回滚。"
          />
        ) : (
          <div className="divide-y divide-hairline">
            {snapshots.map((snap) => {
              const confirming = confirmRollbackId === snap.snapshotId;
              const busy = rollingBackId === snap.snapshotId;
              return (
                <div key={snap.snapshotId} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-caption font-medium text-ink">
                          {snap.snapshotId}
                        </span>
                        <Badge tone="neutral" size="xs">
                          {snap.fromVersion} → {snap.toVersion}
                        </Badge>
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">
                        {formatTimeShort(snap.createdAtMs)} · 数据库 {snap.summary.sqliteCount} · 密钥{" "}
                        {snap.summary.secretCount} · {formatBytes(snap.summary.totalBytes)}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={busy}
                      onClick={() => setConfirmRollbackId(snap.snapshotId)}
                    >
                      <Icon name="undo" size="sm" />
                      回滚到此快照
                    </Button>
                  </div>

                  {confirming ? (
                    <div className="rounded-sm bg-confirm-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-micro text-confirm">
                        将校验快照完整性并写入待回滚标记，守护进程重启后覆盖当前数据库。
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleRollbackSnapshot(snap.snapshotId)}
                        >
                          {busy ? "暂存中…" : "确认暂存回滚"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => setConfirmRollbackId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
