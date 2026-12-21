import { useEffect, useState } from "react";
import { Button, SegmentedControl, Switch } from "@silan/ui/core";
import { SettingsRow } from "@silan/ui/workspace";
import { ArrowsClockwise, SpeakerHigh } from "@/ui/icons";
import type { DaemonConnectionStatus } from "@/api/silanTypes";
import type { ThemeMode } from "@/hooks/useViewportAndShortcuts";
import { isMicroSoundEnabled, playSoundCue } from "@/lib/soundCues";
import { useUiStore, type PerfMode } from "@/stores/useUiStore";
import type { AuthSessionInfo, DaemonSyncState } from "@/types/domain";

const THEME_OPTIONS: readonly ThemeMode[] = ["light", "dark", "system"];
const THEME_LABELS: Record<ThemeMode, string> = { light: "浅色", dark: "深色", system: "跟随系统" };

const PERF_OPTIONS: readonly PerfMode[] = ["balanced", "smooth"];
const PERF_LABELS: Record<PerfMode, string> = { balanced: "标准", smooth: "高帧率轻量" };

function readBoolPref(key: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(key) === "true";
  } catch {
    return false;
  }
}

function notifyMotionPreferenceChanged(detail: { reducedMotion?: boolean; perfMode?: PerfMode }): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("silan-motion-pref-changed", { detail }));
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
  const [soundEnabled, setSoundEnabled] = useState(() => isMicroSoundEnabled());
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-reduced-motion", String(reducedMotion));
    try { window.localStorage?.setItem("silan-reduced-motion", String(reducedMotion)); } catch { /* ignore */ }
    notifyMotionPreferenceChanged({ reducedMotion });
  }, [reducedMotion]);

  useEffect(() => {
    try { window.localStorage?.setItem("silan-micro-sound", String(soundEnabled)); } catch { /* ignore */ }
  }, [soundEnabled]);

  const daemonReady = daemonState === "ready";
  const handlePerfChange = (next: PerfMode) => {
    setPerfMode(next);
    notifyMotionPreferenceChanged({ perfMode: next });
    onNotify(next === "smooth" ? "已切换为高帧率轻量模式（关闭模糊）" : "已恢复标准流畅度");
  };

  return (
    <div className="divide-y divide-line-soft">
      <SettingsRow
        title="外观"
        description="纯白、黑曜或跟随系统外观自动切换"
        control={
          <SegmentedControl
            options={THEME_OPTIONS}
            value={themeMode}
            onChange={onChangeThemeMode}
            labels={THEME_LABELS}
          />
        }
      />

      <SettingsRow
        title="界面流畅度"
        description="高帧率轻量模式关闭背景模糊与多余动效，减少设备负载并保持原生高刷流畅滚动"
        control={
          <SegmentedControl
            options={PERF_OPTIONS}
            value={perfMode}
            onChange={handlePerfChange}
            labels={PERF_LABELS}
          />
        }
      />

      <SettingsRow
        title="减弱动态效果"
        description="关闭浮层与视图切换过渡动画"
        control={<Switch checked={reducedMotion} onChange={setReducedMotion} label="减弱动态效果" />}
      />

      <SettingsRow
        title="微提示音（水与瓷）"
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>任务完成或等待确认时发出极轻提示音</span>
            <button
              type="button"
              onClick={() => {
                const played = playSoundCue("confirm", { force: true });
                onNotify(played ? "已试听水与瓷轻提示音" : "当前浏览器音频上下文不可用");
              }}
              className="inline-flex items-center gap-1 text-accent-ink hover:underline underline-offset-4"
            >
              <SpeakerHigh size={12} />
              <span>试听</span>
            </button>
          </span>
        }
        control={
          <Switch
            checked={soundEnabled}
            onChange={(v) => {
              setSoundEnabled(v);
              try { window.localStorage?.setItem("silan-micro-sound", String(v)); } catch { /* ignore */ }
              if (v) playSoundCue("confirm", { force: true });
            }}
            label="微提示音"
          />
        }
      />

      <SettingsRow
        statusDot={daemonReady ? "green" : "red"}
        title={daemonReady ? "本机 Silan 宿主在线" : "本机宿主未就绪"}
        description={
          <span className="font-mono text-micro">
            {daemonReady
              ? `${daemonVersion ?? "v0.4"} · ${authSession?.principal ?? "human"} · 实时通道${daemonStatus === "connected" ? "正常" : "重连中"}`
              : "请确认本机 Silan 宿主正在运行"}
          </span>
        }
        control={
          <Button
            variant="secondary"
            size="sm"
            disabled={syncing}
            onClick={() => {
              setSyncing(true);
              void onRefreshDaemon().then((ok) => {
                setSyncing(false);
                onNotify(ok ? "已同步最新宿主状态" : "连接本机宿主失败");
              });
            }}
          >
            <ArrowsClockwise size={12.5} className={syncing ? "animate-spin" : ""} />
            <span>同步</span>
          </Button>
        }
      />
    </div>
  );
}
