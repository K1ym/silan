import { useEffect, useMemo, useRef, useState } from "react";
import type { Space } from "@silan/contracts";
import {
  Button,
  Dialog,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
} from "@silan/ui/components";
import {
  silanApi,
  type SpaceMountEntryView,
  type SpaceMountRootView,
  type UpgradeSharedSpaceResult,
} from "../transport/api.ts";

const QUICK_MOUNT_SUGGESTIONS: readonly string[] = [
  "~/Documents",
  "~/Desktop",
  "~/Downloads",
  "./workspace",
];

async function tryPickNativeTauriDirectory(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
  };
  const invoke = win.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== "function") return null;
  try {
    const picked = await invoke("plugin:dialog|open", {
      options: { directory: true, multiple: false },
    });
    if (typeof picked === "string" && picked.trim()) return picked.trim();
    if (Array.isArray(picked) && typeof picked[0] === "string" && picked[0].trim()) {
      return picked[0].trim();
    }
  } catch {
    // Dialog plugin not registered; caller falls back to quick suggestions & path input
  }
  return null;
}

function buildPathBreadcrumbs(rawPath: string): ReadonlyArray<{ label: string; fullPath: string }> {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed.startsWith("/") && !trimmed.startsWith("~/")) return [];
  const isHome = trimmed.startsWith("~/");
  const clean = isHome ? trimmed.slice(2) : trimmed.slice(1);
  const parts = clean.split("/").filter(Boolean);
  const crumbs: Array<{ label: string; fullPath: string }> = [
    { label: isHome ? "~" : "/", fullPath: isHome ? "~" : "/" },
  ];
  let acc = isHome ? "~" : "";
  for (const seg of parts) {
    acc = acc === "~" ? `~/${seg}` : `${acc}/${seg}`;
    crumbs.push({ label: seg, fullPath: acc });
  }
  return crumbs;
}

export interface SpaceMountedBrowserSectionProps {
  readonly spaceId: string;
  readonly mounts: readonly SpaceMountRootView[];
  readonly unavailableMountCount: number;
  readonly onOpenFile: (filePath: string) => void;
  readonly onRefresh: () => void;
}

export function SpaceMountedBrowserSection({
  spaceId,
  mounts,
  unavailableMountCount,
  onOpenFile,
  onRefresh,
}: SpaceMountedBrowserSectionProps) {
  const [expandedMountRef, setExpandedMountRef] = useState<string | null>(null);
  const [mountSubpath, setMountSubpath] = useState<string | undefined>(undefined);
  const [mountEntries, setMountEntries] = useState<readonly SpaceMountEntryView[]>([]);
  const [mountLoading, setMountLoading] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const autoExpandedKeyRef = useRef<string | null>(null);

  const loadMount = async (mount: SpaceMountRootView, subpath?: string) => {
    setExpandedMountRef(mount.snapshotRef);
    setMountSubpath(subpath);
    setMountLoading(true);
    setMountError(null);
    try {
      const entries = await silanApi.browseMountFolder(spaceId, mount, subpath);
      setMountEntries(entries);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : "目录暂不可读取，请刷新文件夹");
      setMountEntries([]);
    } finally {
      setMountLoading(false);
    }
  };

  useEffect(() => {
    const first = mounts[0];
    if (!first) return;
    const autoKey = `${spaceId}:${first.snapshotRef}`;
    if (autoExpandedKeyRef.current === autoKey) return;
    autoExpandedKeyRef.current = autoKey;
    void loadMount(first);
  }, [mounts, spaceId]);

  if (mounts.length === 0) return null;

  return (
    <div className="space-y-2.5">
      {unavailableMountCount > 0 ? (
        <ErrorBanner
          tone="confirm"
          message={`有 ${unavailableMountCount} 个挂载目录当前不可访问，其余可见目录仍可正常浏览。`}
          onRetry={onRefresh}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        {mounts.map((mnt) => {
          const active = expandedMountRef === mnt.snapshotRef;
          return (
            <button
              key={mnt.snapshotRef}
              type="button"
              onClick={() => {
                if (active) {
                  setExpandedMountRef(null);
                  setMountSubpath(undefined);
                } else {
                  void loadMount(mnt);
                }
              }}
              className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-control border text-caption font-medium transition-colors cursor-pointer ${
                active
                  ? "border-accent bg-accent-soft text-accent-text"
                  : "border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <Icon name={active ? "folderOpen" : "folder"} size="sm" />
              <span>
                {mnt.name}
                {mnt.duplicateNameOrdinal ? ` (${mnt.duplicateNameOrdinal})` : ""}
              </span>
            </button>
          );
        })}
        <Button variant="ghost" size="xs" onClick={onRefresh}>
          <Icon name="refresh" size="sm" />
          刷新目录
        </Button>
      </div>

      {expandedMountRef ? (
        <div className="rounded-card border border-hairline bg-surface overflow-hidden">
          <div className="px-3.5 py-2 flex items-center justify-between gap-2 text-micro text-ink-muted border-b border-hairline bg-inspector">
            <span className="truncate">
              {mountSubpath ? `目录：${mountSubpath}` : "本机挂载目录"}
            </span>
            {mountSubpath ? (
              <button
                type="button"
                onClick={() => {
                  const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                  if (mnt) void loadMount(mnt, undefined);
                }}
                className="text-accent-text hover:underline cursor-pointer shrink-0"
              >
                返回上一级
              </button>
            ) : null}
          </div>
          {mountLoading ? (
            <div className="px-4 py-5 text-caption text-ink-muted">正在读取目录条目…</div>
          ) : mountError ? (
            <div className="p-3">
              <ErrorBanner
                message={mountError}
                onRetry={() => {
                  const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                  if (mnt) void loadMount(mnt, mountSubpath);
                }}
              />
            </div>
          ) : mountEntries.length === 0 ? (
            <EmptyState compact icon="folderOpen" title="此目录下暂无可见文件" />
          ) : (
            <div className="divide-y divide-hairline max-h-64 overflow-y-auto">
              {mountEntries.map((entry) => (
                <button
                  key={entry.relativePath}
                  type="button"
                  onClick={() => {
                    const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                    if (entry.kind === "directory" && mnt) {
                      void loadMount(mnt, entry.relativePath);
                    } else {
                      onOpenFile(entry.relativePath);
                    }
                  }}
                  className="w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0 text-caption text-ink">
                    <Icon
                      name={entry.kind === "directory" ? "folder" : "file"}
                      size="sm"
                      className="text-ink-muted shrink-0"
                    />
                    <span className="truncate">{entry.name}</span>
                  </span>
                  <span className="text-micro text-ink-muted shrink-0">
                    {entry.kind === "directory"
                      ? "打开目录"
                      : entry.sizeBytes !== null
                        ? `${Math.max(1, Math.round(entry.sizeBytes / 1024))} KB`
                        : "查看原件"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export interface SpaceMountFolderDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaceName: string;
  readonly onMountFolder: (folderPath: string) => Promise<void>;
  readonly onToast?: (msg: string) => void;
}

export function SpaceMountFolderDialog({
  open,
  onOpenChange,
  spaceName,
  onMountFolder,
  onToast,
}: SpaceMountFolderDialogProps) {
  const [mountInput, setMountInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pathCrumbs = useMemo(() => buildPathBreadcrumbs(mountInput), [mountInput]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = mountInput.trim();
    if (!trimmed) {
      setValidationError("请输入或点选要关联的本机文件夹路径");
      return;
    }
    setValidationError(null);
    setBusy(true);
    try {
      await onMountFolder(trimmed);
      setMountInput("");
      onOpenChange(false);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : "关联目录未成功，请检查路径");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setValidationError(null);
      }}
      title="关联本地文件夹"
      width="sm"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
        <p className="text-caption text-ink-secondary">
          将本机目录以只读或按需授权方式挂载到「{spaceName}」，原文件始终留在你的磁盘原处。
        </p>

        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <Input
              size="sm"
              variant="surface"
              prefixIcon="folder"
              aria-label="本机目录绝对路径"
              value={mountInput}
              onValueChange={(next) => {
                setMountInput(next);
                if (validationError) setValidationError(null);
              }}
              error={validationError ?? undefined}
              placeholder="例如 ~/Documents/Project 或 /Users/you/Notes"
              autoFocus
            />
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void tryPickNativeTauriDirectory().then((picked) => {
                if (picked) {
                  setMountInput(picked);
                  setValidationError(null);
                } else {
                  onToast?.("可直接点选下方常用目录或输入路径");
                }
              });
            }}
          >
            浏览…
          </Button>
        </div>

        {pathCrumbs.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1 text-micro text-ink-muted">
            <span>路径层级：</span>
            {pathCrumbs.map((crumb, idx) => (
              <button
                key={crumb.fullPath}
                type="button"
                onClick={() => setMountInput(crumb.fullPath)}
                className="px-1.5 py-0.5 rounded-xs hover:bg-surface-hover text-ink-secondary hover:text-ink cursor-pointer"
              >
                {idx > 0 ? `/ ${crumb.label}` : crumb.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <div className="text-micro font-medium text-ink-muted">常用路径快捷选择</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_MOUNT_SUGGESTIONS.map((sug) => (
              <button
                key={sug}
                type="button"
                onClick={() => {
                  setMountInput(sug);
                  setValidationError(null);
                }}
                className="h-7 px-2.5 rounded-sm border border-hairline bg-surface hover:bg-surface-hover text-micro font-mono text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                {sug}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={busy}>
            {busy ? "关联中…" : "确认关联"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export interface SpaceInviteUpgradeDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly space: Space;
  readonly spaceName: string;
  readonly onSpaceUpgraded?: (newSharedSpaceId?: string) => void;
  readonly onRefresh: () => void;
  readonly onToast?: (msg: string) => void;
}

export function SpaceInviteUpgradeDialog({
  open,
  onOpenChange,
  space,
  spaceName,
  onSpaceUpgraded,
  onRefresh,
  onToast,
}: SpaceInviteUpgradeDialogProps) {
  const [upgradingShared, setUpgradingShared] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteResult, setInviteResult] = useState<UpgradeSharedSpaceResult | null>(null);

  const handleUpgradeAndInvite = async () => {
    setUpgradingShared(true);
    setInviteError(null);
    try {
      const res = await silanApi.upgradeSpaceToShared(space.id);
      setInviteResult(res);
      onToast?.("已升级为共享空间并生成邀请码");
      onSpaceUpgraded?.(res.sharedSpaceId);
      onRefresh();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : "升级共享空间失败，请稍后重试");
    } finally {
      setUpgradingShared(false);
    }
  };

  const inviteCopyValue = inviteResult
    ? inviteResult.inviteLink ||
      (inviteResult.inviteCode
        ? `silan://join/${inviteResult.inviteCode}`
        : `silan://join/${inviteResult.sharedSpaceId ?? space.id}`)
    : "";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setInviteError(null);
          setInviteResult(null);
        }
      }}
      title="邀请成员协作"
      width="sm"
    >
      <div className="p-5 space-y-4">
        <div className="space-y-1">
          <div className="text-ui font-medium text-ink">
            {space.spaceKind === "shared"
              ? `生成「${spaceName}」协作邀请码`
              : `将「${spaceName}」升级为共享空间`}
          </div>
          <p className="text-caption text-ink-secondary">
            邀请协作成员后，此文件夹自动升级为端到端加密的共享空间，所有改动与授权保持独立溯源。
          </p>
        </div>

        {inviteError ? (
          <ErrorBanner message={inviteError} onDismiss={() => setInviteError(null)} />
        ) : null}

        {inviteResult ? (
          <div className="space-y-4">
            <div className="rounded-control border border-subtle bg-recessed px-3 h-9 flex items-center justify-between gap-2">
              <span className="font-mono text-micro text-ink truncate">{inviteCopyValue}</span>
              <Button
                variant="secondary"
                size="xs"
                aria-label="复制邀请码"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteCopyValue);
                  onToast?.("已复制邀请码");
                }}
              >
                <Icon name="copy" size="sm" />
                复制
              </Button>
            </div>

            <div className="flex items-center justify-end">
              <Button variant="primary" size="sm" onClick={() => onOpenChange(false)}>
                完成
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={upgradingShared}
              onClick={() => void handleUpgradeAndInvite()}
            >
              <Icon name="users" size="sm" />
              {upgradingShared ? "正在升级并生成…" : "升级并生成邀请码"}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
