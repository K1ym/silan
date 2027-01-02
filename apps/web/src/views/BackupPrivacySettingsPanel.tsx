import { useCallback, useEffect, useState } from "react";
import type { OpenExportSummary, RuntimeModelSettings } from "@silan/contracts";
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
  readonly labMode?: boolean;
  readonly onToast: (msg: string) => void;
}

const AUDIT_OPERATION_LABELS: Readonly<Record<string, string>> = {
  assemble_l0: "记忆摘要装配",
  assemble_l1: "记忆目录装配",
  open_memory: "打开记忆详情",
  read_evidence: "调取记忆原证",
  mcp_memory_read: "外部工具读取记忆",
  mcp_memory_propose: "外部工具提议记忆",
  list_memory: "查看记忆列表",
  read_memory: "读取记忆",
  search_memory: "搜索记忆",
  hybrid_search_memory: "搜索记忆",
  write_memory: "写入记忆",
  upsert_memory: "写入记忆",
  delete_memory: "遗忘记忆",
  archive_memory: "归档记忆",
  wake_memory: "唤醒记忆",
  consolidate_memory: "整理记忆",
};

const AUDIT_LAYER_LABELS: Readonly<Record<string, string>> = {
  L0: "核心",
  L1: "常用",
  L2: "归档",
};

function formatAuditOperation(operation: string): string {
  return AUDIT_OPERATION_LABELS[operation] ?? operation;
}

function formatAuditActor(actorId: string): string {
  if (actorId === "human:local-session" || actorId === "human" || actorId === "human:owner") {
    return "本机本人";
  }
  if (actorId === "silan" || actorId === "silan:brain") return "Silan";
  if (actorId.startsWith("bot:")) return `AI 助手 · ${actorId.slice(4)}`;
  return actorId;
}

function formatAuditLayer(layer: string): string {
  if (AUDIT_LAYER_LABELS[layer]) return AUDIT_LAYER_LABELS[layer]!;
  if (layer === "all") return "全部层级";
  if (layer.includes(",") || layer.includes("/")) {
    return layer
      .split(/[,/]/)
      .map((part) => AUDIT_LAYER_LABELS[part.trim()] ?? part.trim())
      .join(" / ");
  }
  return layer;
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
 * Privacy Access Audit, Encrypted Backup Download, Open Markdown/JSON Export,
 * and (in Lab Mode) Pre-Upgrade Snapshot & Rollback management panel.
 */
export function BackupPrivacySettingsPanel({
  open,
  labMode = false,
  onToast,
}: BackupPrivacySettingsPanelProps) {
  const [audit, setAudit] = useState<PrivacyAuditResponse | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [modelSettings, setModelSettings] = useState<RuntimeModelSettings | null>(null);
  const [shareGlobalChatMemory, setShareGlobalChatMemory] = useState(true);
  const [savingMemoryShare, setSavingMemoryShare] = useState(false);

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

  const [openExportDir, setOpenExportDir] = useState("");
  const [exportingOpen, setExportingOpen] = useState(false);
  const [openExportResult, setOpenExportResult] = useState<OpenExportSummary | null>(null);
  const [openExportError, setOpenExportError] = useState<string | null>(null);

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
      setAuditError(err instanceof Error ? err.message : "读取隐私访问记录失败");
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

  const loadModelMemorySetting = useCallback(async () => {
    try {
      const res = await systemApi.getModelSettings();
      if (res?.settings) {
        setModelSettings(res.settings);
        setShareGlobalChatMemory(res.settings.shareGlobalChatMemoryWithSpaces ?? true);
      }
    } catch {
      // Keep default true when model settings endpoint is unavailable
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmRollbackId(null);
    void loadAudit();
    void loadModelMemorySetting();
    if (labMode) void loadSnapshots();
  }, [open, labMode, loadAudit, loadModelMemorySetting, loadSnapshots]);

  const handleToggleShareGlobalMemory = async (nextChecked: boolean) => {
    const prevChecked = shareGlobalChatMemory;
    setShareGlobalChatMemory(nextChecked);
    setSavingMemoryShare(true);
    try {
      const base: RuntimeModelSettings = modelSettings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "off",
        customGateways: [],
      };
      const saved = await systemApi.saveModelSettings({
        ...base,
        shareGlobalChatMemoryWithSpaces: nextChecked,
      });
      if (saved?.settings) {
        setModelSettings(saved.settings);
        setShareGlobalChatMemory(
          saved.settings.shareGlobalChatMemoryWithSpaces ?? nextChecked,
        );
      }
      onToast(
        nextChecked
          ? "已开启在个人空间中共享全局对话记忆"
          : "已关闭在个人空间中共享全局对话记忆",
      );
    } catch (err) {
      setShareGlobalChatMemory(prevChecked);
      onToast(`保存记忆共享设置失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setSavingMemoryShare(false);
    }
  };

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
      setBackupError("包含本机密钥材料时，请先开启下方二次确认开关");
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
      onToast(`已创建数据快照 ${res.snapshot.snapshotId}`);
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
      onToast("回滚已校验并暂存，重启本机服务后即可完成恢复");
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
      {/* Section 0: Global Chat Memory Sharing Across Personal Spaces */}
      <section
        aria-label="跨空间对话记忆共享"
        className="rounded-card border border-hairline bg-surface px-4 py-3 flex items-center justify-between gap-4"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="text-caption font-medium text-ink">在个人空间中共享全局对话记忆</div>
          <p className="text-micro text-ink-muted">
            开启后，统一对话流中沉淀的长期偏好与背景记忆可在各个人空间中按需引用。
          </p>
        </div>
        <Switch
          ariaLabel="在个人空间中共享全局对话记忆"
          checked={shareGlobalChatMemory}
          disabled={savingMemoryShare}
          onCheckedChange={(next) => void handleToggleShareGlobalMemory(next)}
        />
      </section>

      {/* Section 1: Privacy Access Audit & Integrity */}
      <section className="space-y-4" aria-label="隐私访问审计">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">隐私访问审计</h3>
          <Button
            variant="ghost"
            size="xs"
            disabled={loadingAudit}
            onClick={() => void loadAudit()}
          >
            <Icon name="refresh" size="sm" className={loadingAudit ? "animate-spin" : undefined} />
            刷新记录
          </Button>
        </div>

        {auditError ? (
          <ErrorBanner
            title="读取隐私访问审计失败"
            message={auditError}
            onRetry={() => void loadAudit()}
          />
        ) : null}

        {loadingAudit && !audit ? (
          <p className="text-caption text-ink-muted py-2">正在加载系统安全校验记录与访问审计…</p>
        ) : audit ? (
          <div className="space-y-4">
            <div className="rounded-control bg-recessed p-4 flex flex-wrap items-center gap-2">
              <Badge tone={audit.ring0ChainValid ? "success" : "danger"} size="xs" dot>
                {audit.ring0ChainValid ? "系统安全校验记录完整" : "系统安全校验记录异常"}
              </Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">
                安全版本 #{audit.authorityEpoch}
              </Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">
                独立空间 {audit.compartments.length} · 协作者 {audit.botCompartments.length}
              </Badge>
              {audit.pendingShredCompartments.length > 0 ? (
                <Badge tone="confirm" size="xs" className="tabular-nums">
                  待彻底遗忘 {audit.pendingShredCompartments.length}
                </Badge>
              ) : null}
              <span className="text-micro text-ink-muted tabular-nums ml-auto">
                检查时间 {formatTimeShort(audit.auditedAtMs)}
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
                        <span className="text-caption text-ink">
                          {formatAuditOperation(row.operation)}
                        </span>
                        <span className="text-micro text-ink-muted">
                          {formatAuditActor(row.actorId)}
                        </span>
                        {row.crossSpace ? (
                          <Badge tone="confirm" size="xs">
                            跨空间
                          </Badge>
                        ) : null}
                      </div>
                      <span className="text-micro text-ink-muted tabular-nums">
                        {formatAuditLayer(row.layer)} · {row.resultCount} 条 · {formatTimeShort(row.tsMs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h4 className="text-caption font-semibold text-ink-secondary">
                文件与外部操作记录（{audit.fileEffects.length}）
              </h4>
              {audit.fileEffects.length === 0 ? (
                <p className="text-micro text-ink-muted">暂无外部操作记录。</p>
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

      {/* Section 2: Encrypted Backup File */}
      <section className="pt-6 border-t border-hairline space-y-4" aria-label="加密备份文件">
        <div className="space-y-1">
          <h3 className="text-ui font-semibold text-ink">加密备份文件</h3>
          <p className="text-micro text-ink-muted">
            使用你设定的口令加密打包，口令不会保存在本机。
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
              placeholder="至少 8 位口令"
            />
            <Input
              label="确认加密口令"
              aria-label="确认备份加密口令"
              size="sm"
              type="password"
              autoComplete="new-password"
              value={backupConfirmPassphrase}
              onValueChange={setBackupConfirmPassphrase}
              placeholder="再次输入口令"
            />
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div className="text-caption font-medium text-ink">包含本机密钥材料</div>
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
                二次确认：我了解该备份包含加密密钥材料，将离线妥善保管。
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
              <div className="font-mono break-all">校验摘要：{backupReceipt.sha256}</div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Section 3: Open Markdown/JSON Export */}
      <section className="pt-6 border-t border-hairline space-y-3" aria-label="开放格式无锁导出">
        <h3 className="text-ui font-semibold text-ink">无锁开放导出（Markdown 与 JSON）</h3>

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
              label="目标导出目录路径"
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
              {openExportResult.counts.memories} · 跟进 {openExportResult.counts.commitments}
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 4 (Lab Mode): Pre-Upgrade Manual Snapshots & Rollback */}
      {labMode ? (
        <section className="pt-6 border-t border-hairline space-y-4" aria-label="升级前手动快照与回滚">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-ui font-semibold text-ink">升级前手动快照与回滚</h3>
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
                label="目标版本或备注"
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
            <EmptyState compact icon="hardDrive" title="暂无升级前快照" />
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
                          {formatTimeShort(snap.createdAtMs)} · 数据库 {snap.summary.sqliteCount} · 凭据{" "}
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
                          将校验快照完整性并写入待回滚标记，服务重启后覆盖当前数据。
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
      ) : null}
    </div>
  );
}
