/**
 * Gentle "water & porcelain" Web Audio cues (`<= 75 LOC`).
 * Honors `silan-micro-sound` preference and safely no-ops when AudioContext is unavailable.
 */

export type SoundCueKind = "confirm" | "attention" | "done";

const MICRO_SOUND_KEY = "silan-micro-sound";

const CUE_PROFILES: Record<SoundCueKind, { startHz: number; endHz: number; peakGain: number; durSec: number }> = {
  confirm: { startHz: 520, endHz: 880, peakGain: 0.06, durSec: 0.2 },
  attention: { startHz: 440, endHz: 660, peakGain: 0.05, durSec: 0.22 },
  done: { startHz: 587, endHz: 784, peakGain: 0.045, durSec: 0.18 },
};

export function isMicroSoundEnabled(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(MICRO_SOUND_KEY) === "true";
  } catch {
    return false;
  }
}

export function playSoundCue(
  kind: SoundCueKind = "confirm",
  opts?: { force?: boolean },
): boolean {
  if (!opts?.force && !isMicroSoundEnabled()) return false;
  if (typeof window === "undefined") return false;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return false;

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    const activeCtx = ctx;
    const profile = CUE_PROFILES[kind];
    const now = activeCtx.currentTime;
    const osc = activeCtx.createOscillator();
    const gain = activeCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(profile.startHz, now);
    osc.frequency.exponentialRampToValueAtTime(profile.endHz, now + profile.durSec * 0.8);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(profile.peakGain, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + profile.durSec);
    osc.connect(gain);
    gain.connect(activeCtx.destination);
    osc.onended = () => {
      try { osc.disconnect(); } catch { /* ignore */ }
      try { gain.disconnect(); } catch { /* ignore */ }
      void activeCtx.close().catch(() => {});
    };
    osc.start(now);
    osc.stop(now + profile.durSec + 0.02);
    return true;
  } catch {
    if (ctx) void ctx.close().catch(() => {});
    return false;
  }
}
