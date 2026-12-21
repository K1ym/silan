import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, GitBranch, ShieldCheck, Warning } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import { queryKeys } from "@/lib/queryKeys";
import type { SpaceCapabilities, WorktreeIsolationConfig } from "@/lib/v04Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

export const FALLBACK_PROVIDER_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI" },
  { id: "google", label: "Google" },
  { id: "deepseek", label: "DeepSeek" },
];

const DEFAULT_WORKTREE: WorktreeIsolationConfig = {
  enabled: true,
  allowNativeCliWorktreeWrite: false,
  strategy: "vcs_worktree",
  requireCleanDiffBeforeMerge: true,
  requireOutboundLeakFirewall: true,
};

export function mergeCapabilities(
  cur: SpaceCapabilities | undefined,
  patch: { allowedFallbackProviders?: string[]; allowNativeCliWorktreeWrite?: boolean },
): SpaceCapabilities {
  const nextWorktree =
    patch.allowNativeCliWorktreeWrite !== undefined
      ? {
          ...(cur?.worktreeIsolation ?? DEFAULT_WORKTREE),
          allowNativeCliWorktreeWrite: patch.allowNativeCliWorktreeWrite,
        }
      : cur?.worktreeIsolation;
  return {
    verificationRecipes: cur?.verificationRecipes ?? [],
    reviewRecipes: cur?.reviewRecipes ?? [],
    remoteComputeGates: cur?.remoteComputeGates ?? [],
    allowedFallbackProviders: patch.allowedFallbackProviders ?? cur?.allowedFallbackProviders ?? [],
    ...(nextWorktree ? { worktreeIsolation: nextWorktree } : {}),
  };
}

export interface SpaceWorktreeFallbackControlProps {
  space: SpaceItem | null;
  onNotify?: (msg: string) => void;
}

/** Progressive Disclosure Guard: returns `null` on personal non-code spaces (ZERO worktree UI). */
export function SpaceWorktreeFallbackControl({ space, onNotify }: SpaceWorktreeFallbackControlProps) {
  if (!space || (!space.isCode && !space.capabilities?.worktreeIsolation?.enabled)) return null;
  return <SpaceWorktreeFallbackControlInner key={space.id} space={space} onNotify={onNotify} />;
}

function SpaceWorktreeFallbackControlInner({ space, onNotify }: { space: SpaceItem; onNotify?: (msg: string) => void }) {
  const queryClient = useQueryClient();
  const [capsOverride, setCapsOverride] = useState<SpaceCapabilities | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmEnableOpen, setConfirmEnableOpen] = useState(false);

  useEffect(() => { setCapsOverride(null); }, [space.capabilities]);

  const effectiveCaps = capsOverride ?? space.capabilities;
  const allowedProviders = effectiveCaps?.allowedFallbackProviders ?? [];
  const worktreeWriteEnabled = Boolean(effectiveCaps?.worktreeIsolation?.allowNativeCliWorktreeWrite);

  const persistCapabilities = async (nextCaps: SpaceCapabilities, successMsg: string) => {
    setSaving(true);
    try {
      const res = await silanClient.updateSpace(space.id, { capabilities: nextCaps });
      setCapsOverride(res.space.capabilities ?? nextCaps);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceBootstrap });
      onNotify?.(successMsg);
    } catch (err) {
      onNotify?.(`保存空间执行边界失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setSaving(false); }
  };

  const toggleProvider = (providerId: string) => {
    if (saving) return;
    const nextList = allowedProviders.includes(providerId)
      ? allowedProviders.filter((p) => p !== providerId)
      : [...allowedProviders, providerId];
    void persistCapabilities(
      mergeCapabilities(effectiveCaps, { allowedFallbackProviders: nextList }),
      nextList.length === 0 ? "已恢复默认拒绝：不自动切换至其他供应商" : `已更新备用通道白名单（${nextList.length} 家）`,
    );
  };

  const handleToggleWorktreeWrite = (next: boolean) => {
    if (saving) return;
    if (next) { setConfirmEnableOpen(true); return; }
    setConfirmEnableOpen(false);
    void persistCapabilities(
      mergeCapabilities(effectiveCaps, { allowNativeCliWorktreeWrite: false }),
      "已关闭隔离分支写入，外部执行器保持只读边界",
    );
  };

  const confirmEnableWorktreeWrite = () => {
    setConfirmEnableOpen(false);
    void persistCapabilities(
      mergeCapabilities(effectiveCaps, { allowNativeCliWorktreeWrite: true }),
      "已开启受控隔离分支写入（合并前仍需审阅差异）",
    );
  };

  return (
    <section className="px-4 py-4" aria-label="代码工作区执行边界">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-meta font-medium text-ink-3">
          <GitBranch size={13.5} className="text-ink-3" /><span>多执行器切换与隔离分支</span>
        </span>
        <span className="font-mono text-micro text-ink-3">代码工作区</span>
      </div>

      <div className="mat-card-subtle flex flex-col gap-3 rounded-card p-3">
        <div>
          <div className="flex items-center justify-between gap-2 text-meta font-medium text-ink">
            <span>允许自动切换的备用供应商</span>
            <span className="text-micro font-normal text-ink-3">
              {allowedProviders.length === 0 ? "默认拒绝" : `已允许 ${allowedProviders.length} 项`}
            </span>
          </div>
          <p className="mt-0.5 text-micro leading-relaxed text-ink-3">
            仅在当前执行器额度耗尽或限流时按白名单接续；留空则默认拒绝跨供应商切换。
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {FALLBACK_PROVIDER_OPTIONS.map((opt) => {
              const active = allowedProviders.includes(opt.id);
              return (
                <button
                  key={opt.id} type="button" disabled={saving} aria-pressed={active}
                  onClick={() => toggleProvider(opt.id)}
                  className={cn(
                    "inline-flex h-6.5 items-center gap-1 rounded-control border px-2 text-micro transition-colors disabled:opacity-45",
                    active ? "border-line-accent bg-accent-tint font-medium text-accent-ink" : "border-line bg-surface text-ink-3 hover:bg-hover hover:text-ink",
                  )}
                >
                  {active && <Check size={11} weight="bold" />}<span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-t border-line-soft pt-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-meta font-medium text-ink">
                <ShieldCheck size={13} className="shrink-0 text-ink-3" /><span>允许外部执行器在隔离分支写入</span>
              </div>
              <p className="mt-0.5 text-micro leading-relaxed text-ink-3">默认关闭，开启前需二次人工确认，写入仅限独立隔离副本。</p>
            </div>
            <Switch checked={worktreeWriteEnabled} disabled={saving} onChange={handleToggleWorktreeWrite} label="切换受控隔离分支写入" />
          </div>

          {confirmEnableOpen && !worktreeWriteEnabled && (
            <div className="mt-2.5 rounded-row border border-line-amber bg-amber-tint p-2.5 text-meta">
              <div className="flex items-start gap-1.5 text-ink">
                <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
                <span>开启后允许受控隔离分支写入，默认仍受安全边界约束。确认仅为当前代码空间启用？</span>
              </div>
              <div className="mt-2 flex justify-end gap-1.5">
                <Button size="xs" variant="secondary" disabled={saving} onClick={() => setConfirmEnableOpen(false)}>取消</Button>
                <Button size="xs" variant="primary" disabled={saving} onClick={confirmEnableWorktreeWrite}>确认开启</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
