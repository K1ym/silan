import { useEffect, useState } from "react";
import { ArrowsClockwise, SpeakerHigh } from "@/ui/icons";
import type { DaemonConnectionStatus } from "@/api/silanTypes";
import type { ThemeMode } from "@/hooks/useViewportAndShortcuts";
import { useUiStore, type PerfMode } from "@/stores/useUiStore";
import type { AuthSessionInfo, DaemonSyncState } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

function playPorcelainCue(): void {
  let ctx: AudioContext | null = null;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    ctx = new AudioCtx();
    const activeCtx = ctx;
    const now = activeCtx.currentTime;
    const osc = activeCtx.createOscillator();
    const gain = activeCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.18);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    osc.connect(gain);
    gain.connect(activeCtx.destination);
    osc.onended = () => {
      try { osc.disconnect(); } catch { /* ignore */ }
      try { gain.disconnect(); } catch { /* ignore */ }
      void activeCtx.close().catch(() => {});
    };
    osc.start(now);
    osc.stop(now + 0.24);
  } catch {
    if (ctx) void ctx.close().catch(() => {});
  }
}

function readBoolPref(key: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(key) === "true";
  } catch {
    return false;
  }
}

export function AppearanceFluencySection({
  themeMode,
  onChangeThemeMode,
  daemonState,
  daemonStatus,
  daemonVersion,
  authSession,
  onRefreshDaemon,
  onNotify,
}: {
  themeMode: ThemeMode;
  onChangeThemeMode: (mode: ThemeMode) => void;
  daemonState: DaemonSyncState;
  daemonStatus: DaemonConnectionStatus;
  daemonVersion: string | null;
  authSession: AuthSessionInfo | null;
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const perfMode = useUiStore((s) => s.perfMode);
  const setPerfMode = useUiStore((s) => s.setPerfMode);
  const [reducedMotion, setReducedMotion] = useState(() => readBoolPref("silan-reduced-motion"));
  const [soundEnabled, setSoundEnabled] = useState(() => readBoolPref("silan-micro-sound"));
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-reduced-motion", String(reducedMotion));
    try { window.localStorage?.setItem("silan-reduced-motion", String(reducedMotion)); } catch { /* ignore */ }
  }, [reducedMotion]);

  useEffect(() => {
    try { window.localStorage?.setItem("silan-micro-sound", String(soundEnabled)); } catch { /* ignore */ }
  }, [soundEnabled]);

  const daemonReady = daemonState === "ready";
  const handlePerfChange = (next: PerfMode) => {
    setPerfMode(next);
    onNotify(next === "smooth" ? "已切换为高帧率轻量模式（关闭模糊）" : "已恢复标准流畅度");
  };

  return (
    <div className="divide-y divide-line-soft">
      <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">外观</div>
          <div className="mt-0.5 text-meta text-ink-3">纯白、黑曜或跟随系统外观自动切换</div>
        </div>
        <div role="group" aria-label="外观模式" className="mat-segmented inline-flex items-center gap-0.5 rounded-row p-0.5">
          {([{ id: "light", label: "浅色" }, { id: "dark", label: "深色" }, { id: "system", label: "跟随系统" }] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={themeMode === opt.id}
              onClick={() => onChangeThemeMode(opt.id)}
              className={cn("h-6.5 rounded-control px-2.5 text-meta transition-colors", themeMode === opt.id ? "bg-surface font-medium text-ink shadow-pill" : "text-ink-3 hover:text-ink")}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">界面流畅度</div>
          <div className="mt-0.5 text-meta text-ink-3">高帧率轻量模式关闭背景模糊，适合低功耗设备保持 60fps 滚动</div>
        </div>
        <div role="group" aria-label="界面流畅度" className="mat-segmented inline-flex items-center gap-0.5 rounded-row p-0.5">
          {([{ id: "balanced", label: "标准" }, { id: "smooth", label: "高帧率轻量" }] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={perfMode === opt.id}
              onClick={() => handlePerfChange(opt.id)}
              className={cn("h-6.5 rounded-control px-2.5 text-meta transition-colors", perfMode === opt.id ? "bg-surface font-medium text-ink shadow-pill" : "text-ink-3 hover:text-ink")}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">减弱动态效果</div>
          <div className="mt-0.5 text-meta text-ink-3">关闭浮层与视图切换过渡动画</div>
        </div>
        <Switch checked={reducedMotion} onChange={setReducedMotion} label="减弱动态效果" />
      </div>

      <div className="flex items-center justify-between gap-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">微提示音（水与瓷）</div>
          <div className="mt-0.5 flex items-center gap-2 text-meta text-ink-3">
            <span>任务完成或等待确认时发出极轻提示音</span>
            <button type="button" onClick={() => { playPorcelainCue(); onNotify("已试听水与瓷轻提示音"); }} className="inline-flex items-center gap-1 text-accent-ink hover:underline underline-offset-4">
              <SpeakerHigh size={12} />
              <span>试听</span>
            </button>
          </div>
        </div>
        <Switch checked={soundEnabled} onChange={(v) => { setSoundEnabled(v); if (v) playPorcelainCue(); }} label="微提示音" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-base text-ink">
            <span aria-hidden className={cn("size-1.5 rounded-full", daemonReady ? "bg-green" : "bg-red")} />
            <span>{daemonReady ? "本机 Silan 宿主在线" : "本机宿主未就绪"}</span>
          </div>
          <div className="mt-0.5 font-mono text-micro text-ink-3">
            {daemonReady ? `${daemonVersion ?? "v0.4"} · ${authSession?.principal ?? "human"} · 实时通道${daemonStatus === "connected" ? "正常" : "重连中"}` : "请确认本机 Silan 宿主正在运行"}
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={syncing}
          onClick={() => {
            setSyncing(true);
            void onRefreshDaemon().then((ok) => { setSyncing(false); onNotify(ok ? "已同步最新宿主状态" : "连接本机宿主失败"); });
          }}
        >
          <ArrowsClockwise size={12.5} className={syncing ? "animate-spin" : ""} />
          <span>同步</span>
        </Button>
      </div>
    </div>
  );
}
