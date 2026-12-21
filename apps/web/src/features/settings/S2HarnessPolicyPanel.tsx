import { useCallback, useEffect, useState } from "react";
import { ArrowClockwise, CaretDown, CaretRight } from "@/ui/icons";
import {
  cloneAndPatchS2Policy,
  fetchS2Assets,
  reloadS2Assets,
  saveS2Policy,
  validateS2SoftPolicy,
} from "@/features/settings/s2AssetsApi";
import {
  S2_HARD_KERNEL_CEILINGS,
  type S2AssetsSnapshot,
  type S2QueueDrainMode,
} from "@/lib/v055Contracts";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { SelectField } from "@/ui/SelectField";

const DRAIN_MODE_OPTIONS = [
  { value: "one-at-a-time", label: "逐条依次处理（one-at-a-time）" },
  { value: "all", label: "批量合并处理（all）" },
] as const;

function shortHash(hash?: string | null): string {
  const clean = (hash ?? "").trim();
  return clean ? clean.slice(0, 10) : "—";
}

/**
 * Collapsible secondary S2 Soft Harness Policy & Externalized Asset Hot-Reload Panel.
 * Mounted inside `ModelRoutingSection` without adding a 7th settings tab.
 * Lazily loads `/api/settings/s2-assets` only when expanded; hides errors calmly on 404/503.
 */
export function S2HarnessPolicyPanel({
  daemonReady,
  onNotify,
}: {
  daemonReady: boolean;
  onNotify: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"reload" | "save" | null>(null);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<S2AssetsSnapshot | null>(null);

  const [maxToolSteps, setMaxToolSteps] = useState("12");
  const [maxRetries, setMaxRetries] = useState("2");
  const [steeringMode, setSteeringMode] = useState<S2QueueDrainMode>("one-at-a-time");
  const [followUpMode, setFollowUpMode] = useState<S2QueueDrainMode>("one-at-a-time");

  const syncForm = (snap: S2AssetsSnapshot) => {
    setSnapshot(snap);
    setMaxToolSteps(String(snap.policy.loop.maxToolSteps));
    setMaxRetries(String(snap.policy.retry.maxRetries));
    setSteeringMode(snap.policy.loop.steeringMode);
    setFollowUpMode(snap.policy.loop.followUpMode);
  };

  const loadSnapshot = useCallback(async () => {
    if (!daemonReady) return;
    setLoading(true);
    setErrorText(null);
    setUnavailableReason(null);
    try {
      const res = await fetchS2Assets();
      if (!res.available) {
        setSnapshot(null);
        setUnavailableReason(res.reason);
      } else {
        syncForm(res.snapshot);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "读取 S2 策略配置失败");
    } finally {
      setLoading(false);
    }
  }, [daemonReady]);

  useEffect(() => {
    if (open && daemonReady && !snapshot && !unavailableReason && !loading) {
      void loadSnapshot();
    }
  }, [daemonReady, loadSnapshot, loading, open, snapshot, unavailableReason]);

  const handleReload = async () => {
    if (!daemonReady || busy) return;
    setBusy("reload");
    setErrorText(null);
    try {
      const res = await reloadS2Assets();
      if (!res.available) {
        setUnavailableReason(res.reason);
        return;
      }
      if (!res.ok) {
        setErrorText(res.error || "热重载失败，已保留上一份有效配置");
        onNotify("S2 资产热重载失败");
      } else {
        onNotify("已热重载 S2 提示词与策略资产");
        await loadSnapshot();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "热重载失败";
      setErrorText(msg);
      onNotify(`热重载失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    if (!daemonReady || !snapshot || busy) return;
    if (maxToolSteps.trim() === "" || maxRetries.trim() === "") {
      setErrorText("请填写单轮最大工具步数与失败重试次数");
      return;
    }
    const parsedSteps = Number(maxToolSteps);
    const parsedRetries = Number(maxRetries);
    const merged = cloneAndPatchS2Policy(snapshot.policy, {
      maxToolSteps: parsedSteps,
      maxRetries: parsedRetries,
      steeringMode,
      followUpMode,
    });
    const issue = validateS2SoftPolicy(merged);
    if (issue) {
      setErrorText(issue);
      return;
    }
    setBusy("save");
    setErrorText(null);
    try {
      const res = await saveS2Policy(merged);
      if (!res.available) {
        setUnavailableReason(res.reason);
        return;
      }
      if (!res.ok) {
        setErrorText(res.error || "保存策略失败");
        onNotify("保存 S2 软限额策略失败");
        return;
      }
      onNotify("已保存 S2 软限额策略并即时生效");
      await loadSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存失败";
      setErrorText(msg);
      onNotify(`保存 S2 软限额失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4 border-t border-line-soft pt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between py-1.5 text-meta font-medium text-ink-4 hover:text-ink"
      >
        <span>高级：S2 执行核软限额与资产热重载</span>
        {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
      </button>

      {open && (
        <div className="mat-card-subtle anim-fade-in mt-2 flex flex-col gap-3 rounded-card p-3.5">
          {!daemonReady ? (
            <div className="text-meta text-ink-3">本地服务就绪后可查看或调整执行核软限额与资产快照。</div>
          ) : loading && !snapshot ? (
            <div className="text-meta text-ink-3">正在读取当前 S2 资产与策略快照…</div>
          ) : unavailableReason ? (
            <div className="text-meta text-ink-3">{unavailableReason}。</div>
          ) : snapshot ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-micro text-ink-3">
                  <span>版本 <span className="font-mono text-ink-2">#{snapshot.versionSeq}</span></span>
                  <span>提示词包 <span className="font-mono text-ink-2">{shortHash(snapshot.promptBundleHash)}</span></span>
                  <span>策略摘要 <span className="font-mono text-ink-2">{shortHash(snapshot.policyHash)}</span></span>
                  <span>模板 {snapshot.promptSlots.templateNames.length} · 工具说明 {snapshot.promptSlots.toolPromptNames.length}</span>
                </div>
                <Button variant="secondary" size="xs" disabled={busy !== null} onClick={() => void handleReload()}>
                  <ArrowClockwise size={12} className={busy === "reload" ? "animate-spin" : undefined} />
                  <span>{busy === "reload" ? "重载中…" : "热重载资产"}</span>
                </Button>
              </div>

              {snapshot.lastReloadError && (
                <div role="status" className="rounded-control border border-line-amber bg-amber-tint px-2.5 py-1.5 text-micro text-ink">
                  上次热重载提示：{snapshot.lastReloadError}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="s2-max-tool-steps" className="mb-1 block text-micro text-ink-3">
                    单轮最大工具步数（1–{S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps}）
                  </label>
                  <Input
                    id="s2-max-tool-steps"
                    uiSize="sm"
                    tone="surface"
                    mono
                    type="number"
                    min={1}
                    max={S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps}
                    step={1}
                    value={maxToolSteps}
                    onChange={(e) => setMaxToolSteps(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="s2-max-retries" className="mb-1 block text-micro text-ink-3">
                    瞬时失败重试次数（0–{S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries}）
                  </label>
                  <Input
                    id="s2-max-retries"
                    uiSize="sm"
                    tone="surface"
                    mono
                    type="number"
                    min={0}
                    max={S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries}
                    step={1}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="s2-steering-mode" className="mb-1 block text-micro text-ink-3">运行中插话排队方式</label>
                  <SelectField
                    id="s2-steering-mode"
                    ariaLabel="运行中插话排队方式"
                    className="w-full"
                    value={steeringMode}
                    onValueChange={(v) => setSteeringMode(v as S2QueueDrainMode)}
                    options={DRAIN_MODE_OPTIONS}
                  />
                </div>
                <div>
                  <label htmlFor="s2-followup-mode" className="mb-1 block text-micro text-ink-3">后续追问排队方式</label>
                  <SelectField
                    id="s2-followup-mode"
                    ariaLabel="后续追问排队方式"
                    className="w-full"
                    value={followUpMode}
                    onValueChange={(v) => setFollowUpMode(v as S2QueueDrainMode)}
                    options={DRAIN_MODE_OPTIONS}
                  />
                </div>
              </div>

              {errorText && <div role="alert" className="text-meta text-red">{errorText}</div>}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5">
                <span className="text-micro text-ink-4">保存时完整保留其余分区配置与空间覆写，不越过安全硬上限。</span>
                <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void handleSave()}>
                  {busy === "save" ? "保存中…" : "保存软限额"}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 text-meta text-red">
              <span>{errorText || "无法加载 S2 策略配置"}</span>
              <Button variant="secondary" size="xs" onClick={() => void loadSnapshot()}>重试</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
