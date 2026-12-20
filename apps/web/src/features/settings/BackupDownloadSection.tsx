import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle, DownloadSimple, ShieldWarning } from "@/ui/icons";
import { restoreEncryptedBackup } from "@/api/governanceApi";
import { silanClient, type WorkspaceBootstrapResponse } from "@/api/silanClient";
import type { PrivacyAuditResponse } from "@/api/silanTypes";
import { queryKeys } from "@/lib/queryKeys";
import type { BackupRestoreResult } from "@/lib/v04Contracts";
import type { ActionOutcome, SpaceItem, SpaceNote } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { Switch } from "@/ui/Switch";

type ForgetTarget = {
  compartmentId: string;
  name: string;
  kindLabel: string;
  subtitle: string;
};

/**
 * Floating Settings Tab 5 (`数据与备份`):
 * - Honest local asset counts + local audit chain integrity.
 * - `.slnbk` encrypted download, encrypted restore, open export & 2-step `彻底遗忘`.
 */
export function BackupDownloadSection({
  daemonReady,
  spaces,
  notesBySpace,
  memoriesCount,
  audit,
  onShredCompartment,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  notesBySpace: Record<string, SpaceNote[]>;
  memoriesCount: number;
  audit: PrivacyAuditResponse | null;
  onShredCompartment: (compartmentId: string) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [backupOpen, setBackupOpen] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [lastSha, setLastSha] = useState<string | null>(null);

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreArchive, setRestoreArchive] = useState("");
  const [restoreTargetDir, setRestoreTargetDir] = useState("./silan-restored");
  const [restorePass, setRestorePass] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [lastRestore, setLastRestore] = useState<BackupRestoreResult | null>(null);

  const [openExportOpen, setOpenExportOpen] = useState(false);
  const [exportDir, setExportDir] = useState("./silan-open-export");
  const [exporting, setExporting] = useState(false);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  const [forgetTarget, setForgetTarget] = useState<ForgetTarget | null>(null);
  const [typedName, setTypedName] = useState("");
  const [shredding, setShredding] = useState(false);

  useEffect(() => () => { setPassphrase(""); setConfirmPass(""); setRestorePass(""); }, []);

  const queryClient = useQueryClient();
  const bootstrap = queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap);
  const bootstrapNoteCountBySpace = new Map(
    (bootstrap?.spaces ?? []).map((sp) => [sp.id, sp.counts?.notes ?? 0]),
  );
  const totalNotes = spaces.reduce((acc, sp) => {
    const loaded = notesBySpace[sp.id];
    if (loaded) return acc + loaded.length;
    const directCount = (sp as SpaceItem & { counts?: { notes?: number } }).counts?.notes;
    if (typeof directCount === "number") return acc + directCount;
    return acc + (bootstrapNoteCountBySpace.get(sp.id) ?? 0);
  }, 0);
  const spaceCompartments = audit?.compartments ?? [];
  const botCompartments = audit?.botCompartments ?? [];
  const passReady = passphrase.length >= 8 && passphrase === confirmPass;
  const restoreReady = Boolean(restoreArchive.trim() && restoreTargetDir.trim() && restorePass.length >= 8);

  const handleDownloadBackup = async () => {
    if (!daemonReady || downloading || !passReady) return;
    const secretCopy = passphrase;
    setPassphrase("");
    setConfirmPass("");
    setDownloading(true);
    try {
      const res = await silanClient.downloadEncryptedBackup({
        passphrase: secretCopy,
        includeSecrets,
        confirmIncludeSecrets: includeSecrets,
      });
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setLastSha(res.sha256);
      setBackupOpen(false);
      onNotify(`已下载加密备份 ${res.filename}`);
    } catch (err) {
      onNotify(`加密备份下载失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setDownloading(false); }
  };

  const handleRestoreBackup = async () => {
    if (!daemonReady || restoring || !restoreReady) return;
    const passCopy = restorePass;
    const archivePath = restoreArchive.trim();
    const targetDir = restoreTargetDir.trim();
    setRestorePass("");
    setRestoring(true);
    try {
      const res = await restoreEncryptedBackup({ archivePath, targetDir, passphrase: passCopy });
      setLastRestore(res.restore);
      onNotify(`已恢复 ${res.restore.restoredEntries} 项数据至 ${res.restore.targetDir}`);
    } catch (err) {
      onNotify(`加密备份恢复失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setRestoring(false); }
  };

  const handleOpenExport = async () => {
    const dir = exportDir.trim();
    if (!daemonReady || exporting || !dir) return;
    setExporting(true);
    try {
      const res = await silanClient.openExportBackup({ outputDir: dir });
      setLastExportPath(res.export.outputDir || dir);
      setOpenExportOpen(false);
      onNotify(`已导出开放格式至 ${res.export.outputDir || dir}（0 明文密钥）`);
    } catch (err) {
      onNotify(`开放格式导出失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setExporting(false); }
  };

  const handleConfirmForget = async () => {
    if (!forgetTarget || typedName.trim() !== forgetTarget.name || shredding) return;
    setShredding(true);
    const res = await onShredCompartment(forgetTarget.compartmentId);
    setShredding(false);
    setForgetTarget(null);
    setTypedName("");
    onNotify(res.message);
  };

  return (
    <div>
      {/* 1. Honest Local Overview */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">本地数据概览</div>
          <div className="mt-0.5 text-meta text-ink-3 tabular-nums">
            {spaces.length} 个空间 · {totalNotes} 篇动态笔记 · {memoriesCount} 条记忆 ·{" "}
            {audit ? (audit.ring0ChainValid ? "本地审计链完整" : "审计链待核验") : "本地私有存储"}
          </div>
        </div>
        <span className="font-mono text-micro text-ink-4">~/.silan-data</span>
      </div>

      {/* 2. Encrypted .slnbk Backup */}
      <div className="border-b border-line-soft py-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">加密备份包（.slnbk）</div>
            <div className="mt-0.5 text-meta text-ink-3">
              {lastSha ? (
                <span className="inline-flex items-center gap-1 text-green">
                  <CheckCircle size={12.5} weight="duotone" />
                  <span className="font-mono">SHA-256 {lastSha.slice(0, 16)}…</span>
                </span>
              ) : "使用自定义口令端到端加密并下载到浏览器，适合换机恢复"}
            </div>
          </div>
          <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setBackupOpen((v) => { if (v) { setPassphrase(""); setConfirmPass(""); } return !v; })}>
            {backupOpen ? "收起" : "下载备份"}
          </Button>
        </div>

        {backupOpen && (
          <div className="mat-card-subtle anim-fade-in mt-3 flex flex-col gap-3 rounded-card p-3.5">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Input type="password" uiSize="sm" tone="surface" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="备份口令（至少 8 位）" aria-label="备份口令" />
              <Input type="password" uiSize="sm" tone="surface" autoComplete="new-password" value={confirmPass} onChange={(e) => setConfirmPass(e.target.value)} placeholder="再次确认口令" aria-label="确认口令" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-meta text-ink-2">
                <Switch checked={includeSecrets} onChange={setIncludeSecrets} label="包含加密密钥库" />
                <span>包含加密密钥库（默认关闭）</span>
              </label>
              <Button variant="primary" size="sm" disabled={!passReady || downloading} onClick={() => void handleDownloadBackup()}>
                <DownloadSimple size={13} />
                <span>{downloading ? "打包中…" : "下载 .slnbk"}</span>
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 3. Restore From Encrypted Backup */}
      <div className="border-b border-line-soft py-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">从加密备份恢复</div>
            <div className="mt-0.5 text-meta text-ink-3">
              {lastRestore ? (
                <span className="inline-flex items-center gap-1 text-green tabular-nums">
                  <CheckCircle size={12.5} weight="duotone" />
                  <span>已恢复 {lastRestore.restoredEntries} 项 · 校验通过 {lastRestore.verifiedChecksums} 项</span>
                </span>
              ) : "校验并解密本地 .slnbk 备份包至指定新目录，不覆盖当前活跃数据"}
            </div>
          </div>
          <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => { setRestorePass(""); setRestoreOpen((v) => !v); }}>
            {restoreOpen ? "收起" : "恢复备份"}
          </Button>
        </div>

        {restoreOpen && (
          <div className="mat-card-subtle anim-fade-in mt-3 flex flex-col gap-2.5 rounded-card p-3.5">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Input uiSize="sm" tone="surface" mono value={restoreArchive} onChange={(e) => setRestoreArchive(e.target.value)} placeholder="备份文件路径（如 ./silan-backup.slnbk）" aria-label="加密备份文件路径" />
              <Input uiSize="sm" tone="surface" mono value={restoreTargetDir} onChange={(e) => setRestoreTargetDir(e.target.value)} placeholder="恢复目标目录（如 ./silan-restored）" aria-label="恢复目标目录" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="password" uiSize="sm" tone="surface" autoComplete="off" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} placeholder="输入备份口令（至少 8 位，提交后立即清除）" aria-label="恢复口令" className="min-w-[180px] flex-1" />
              <Button variant="primary" size="sm" disabled={!restoreReady || restoring} onClick={() => void handleRestoreBackup()}>
                {restoring ? "校验恢复中…" : "开始恢复"}
              </Button>
            </div>
            {lastRestore && (
              <div className="flex flex-col gap-1 border-t border-line-soft pt-2 text-meta text-ink-2 tabular-nums">
                <div>目标目录：<span className="font-mono text-ink">{lastRestore.targetDir}</span>（恢复 {lastRestore.restoredEntries} 项，校验 {lastRestore.verifiedChecksums} 项）</div>
                {lastRestore.secretWarning && (
                  <div className="flex items-start gap-1.5 text-micro text-amber">
                    <ShieldWarning size={13} className="mt-0.5 shrink-0" />
                    <span>{lastRestore.secretWarning}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. Open Format Export (Markdown + JSON) */}
      <div className="py-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">开放格式导出（Markdown + JSON）</div>
            <div className="mt-0.5 text-meta text-ink-3">
              {lastExportPath ? `已写入本机目录 ${lastExportPath}（0 明文密钥）` : "将动态笔记与承诺导出至指定本机空目录，自动剔除一切密钥"}
            </div>
          </div>
          <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setOpenExportOpen((v) => !v)}>
            {openExportOpen ? "收起" : "导出目录"}
          </Button>
        </div>

        {openExportOpen && (
          <div className="mat-card-subtle anim-fade-in mt-3 flex flex-wrap items-center gap-2 rounded-card p-3.5">
            <Input uiSize="sm" tone="surface" mono value={exportDir} onChange={(e) => setExportDir(e.target.value)} placeholder="./silan-open-export" aria-label="导出目标目录" className="min-w-[200px] flex-1" />
            <Button variant="primary" size="sm" disabled={exporting || !exportDir.trim()} onClick={() => void handleOpenExport()}>
              {exporting ? "导出中…" : "确认导出"}
            </Button>
          </div>
        )}
      </div>

      {/* 5. Understated Bottom Danger Zone: Forget Space & Collaborator Compartments */}
      <div className="mt-4 border-t border-line-soft pt-4">
        <div className="text-meta font-medium text-red">彻底遗忘（不可恢复）</div>
        <p className="mt-1 mb-2 text-meta text-ink-3">
          日常收起建议使用归档；彻底遗忘将销毁隔离舱加密密钥并永久清除全部关联投影，无法找回。
        </p>

        {!daemonReady || (spaceCompartments.length === 0 && botCompartments.length === 0) ? (
          <div className="py-2 text-meta text-ink-3">连接本机宿主并同步隐私审计后，可在此逐舱执行彻底遗忘。</div>
        ) : (
          <div className="divide-y divide-line-soft">
            {[
              ...spaceCompartments.map((c) => ({ compartmentId: c.compartmentId, name: c.spaceName, handle: null as string | null, kindLabel: "空间", lifecycle: c.lifecycleState, activeLegalHolds: c.activeLegalHolds })),
              ...botCompartments.map((b) => ({ compartmentId: b.compartmentId, name: b.botName, handle: `@${b.handle.replace(/^@/, "")}`, kindLabel: "协作者", lifecycle: b.lifecycleState, activeLegalHolds: b.activeLegalHolds })),
            ].map((item) => {
              const held = item.activeLegalHolds > 0;
              return (
                <div key={item.compartmentId} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-base text-ink">
                      <span className="truncate">{item.name}</span>
                      {item.handle && <span className="font-mono text-meta text-ink-4">{item.handle}</span>}
                    </div>
                    <div className={held ? "mt-0.5 text-meta text-amber" : "mt-0.5 text-meta text-ink-3"}>
                      {held ? `存在 ${item.activeLegalHolds} 项保全冻结，解除前禁止彻底遗忘` : `${item.kindLabel}隔离舱 · ${item.lifecycle === "archived" ? "已归档" : "活跃"}`}
                    </div>
                  </div>
                  <Button variant="secondary" size="sm" disabled={held} onClick={() => { setTypedName(""); setForgetTarget({ compartmentId: item.compartmentId, name: item.name, kindLabel: item.kindLabel, subtitle: item.compartmentId }); }} className={held ? undefined : "border-line-danger text-red hover:bg-red-tint"}>
                    {held ? "保全锁定中" : "彻底遗忘…"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Nested Name-Typed Forget Confirmation <OverlayModal> */}
      <OverlayModal open={Boolean(forgetTarget)} forceBackdrop label="彻底遗忘二次确认" maxWidthClass="max-w-[420px]" onClose={() => setForgetTarget(null)}>
        {forgetTarget && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-red">彻底遗忘{forgetTarget.kindLabel}「{forgetTarget.name}」？</div>
            <p className="text-ui text-ink-2">
              此操作永久不可撤销，将销毁隔离舱（<span className="font-mono text-meta">{forgetTarget.subtitle}</span>）的加密密钥并清除全部内容。
            </p>
            <div>
              <label className="mb-1 block text-micro text-ink-3" htmlFor="silan-forget-confirm">请输入「{forgetTarget.name}」以确认</label>
              <Input id="silan-forget-confirm" uiSize="sm" tone="field" value={typedName} onChange={(e) => setTypedName(e.target.value)} placeholder={forgetTarget.name} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setForgetTarget(null)}>取消</Button>
              <Button variant="danger" size="sm" disabled={shredding || typedName.trim() !== forgetTarget.name} onClick={() => void handleConfirmForget()}>
                {shredding ? "销毁中…" : "确认彻底遗忘"}
              </Button>
            </div>
          </div>
        )}
      </OverlayModal>
    </div>
  );
}
