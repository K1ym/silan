import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn.ts";
import {
  isCalmExecutingStatus,
  isCalmFocusStatus,
  normalizeSilanBotStatus,
  resolveSilanBotEyeColor,
  resolveSilanBotPreset,
  type ResolveSilanBotPresetOptions,
  type SilanBotColorToken,
  type SilanBotMaterial,
  type SilanBotPreset,
  type SilanBotRole,
  type SilanBotShape,
  type SilanBotStatus,
} from "./botPresets.ts";
import {
  applySilanBotShape,
  ensureVelvetBoopInstalled,
  type VelvetBoopElement,
} from "./velvetBoopExt.ts";

export type {
  ResolveSilanBotPresetOptions,
  SilanBotColorToken,
  SilanBotMaterial,
  SilanBotPreset,
  SilanBotRole,
  SilanBotShape,
  SilanBotStatus,
};
export {
  SILAN_BOT_PRESETS,
  normalizeSilanBotStatus,
  resolveSilanBotPreset,
} from "./botPresets.ts";

export interface BotAvatarProps {
  /** Deterministic seed (bot id / handle) mapped to Silan's Velvet role palette. */
  readonly seed?: string;
  /** Explicit pinned preset; overrides seed hashing when set. */
  readonly preset?: SilanBotRole;
  /** Silan role preset (falls back to deterministic seed hashing when seed is also provided for non-core bots). */
  readonly role?: SilanBotRole;
  /** Explicit geometric silhouette; defaults to the resolved preset's signature shape. */
  readonly shape?: SilanBotShape;
  /** Optional explicit hex/rgb color override; defaults to the role's `--color-bot-*` Design Token. */
  readonly color?: string;
  /** Square display size in CSS pixels. Defaults to 40. */
  readonly size?: number;
  /** Live agent status (`"unknown"` normalizes to `"idle"`). Execution keeps eyes calm and steady. */
  readonly status?: SilanBotStatus | "unknown";
  /** Velvet surface finish. Defaults to fine flocked plush ("flocked"). */
  readonly material?: SilanBotMaterial;
  /** Gently tracks cursor gaze at hero sizes (>= 36px). */
  readonly followPointer?: boolean;
  /** Marks the avatar decorative (aria-hidden) when adjacent text already names the bot. */
  readonly decorative?: boolean;
  /** Accessible label when decorative is false (also serves as fallback seed when no role/preset/seed is passed). */
  readonly label?: string;
  /** Optional accessible alt alias (also serves as fallback seed when no role/preset/seed/label is passed). */
  readonly alt?: string;
  readonly className?: string;
}

const DEFAULT_BOT_LABEL = "Silan Bot";

const MATERIAL_TO_SKIN: Readonly<Record<SilanBotMaterial, string>> = {
  flocked: "velvet-flocked",
  silk: "velvet-silk",
  "velvet-3d": "velvet-3d",
};

/**
 * Velvet Forget-Me-Not Bot Companion avatar built on MIT BoopFace.
 * Enforces Silan invariants: fine flocked velvet finish, permanently antenna-free,
 * crisp optical silhouette at <=36px, Design Token palette (`--color-bot-*`),
 * and calm steady eyes while running (zero eye spinning).
 */
export function BotAvatar({
  seed,
  preset: pinnedPreset,
  role,
  shape,
  color,
  size = 40,
  status = "idle",
  material = "flocked",
  followPointer,
  decorative = false,
  label,
  alt,
  className,
}: BotAvatarProps) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const botRef = useRef<VelvetBoopElement | null>(null);
  const normalizedStatus = normalizeSilanBotStatus(status);
  const prevStatusRef = useRef<SilanBotStatus>(normalizedStatus);
  const [, setThemeRevision] = useState(0);

  // Re-read `--color-bot-*` Design Tokens automatically when `data-theme` switches
  useEffect(() => {
    if (color?.trim()) return;
    if (
      typeof window === "undefined" ||
      typeof document === "undefined" ||
      !document.documentElement ||
      typeof window.MutationObserver !== "function"
    ) {
      return;
    }
    const observer = new window.MutationObserver(() => {
      setThemeRevision((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style", "class"],
    });
    return () => observer.disconnect();
  }, [color]);

  const trimmedLabel = label?.trim();
  const trimmedAlt = alt?.trim();
  const fallbackLabelSeed =
    !pinnedPreset && !role
      ? (trimmedLabel && trimmedLabel !== DEFAULT_BOT_LABEL ? trimmedLabel : undefined) ??
        (trimmedAlt && trimmedAlt !== DEFAULT_BOT_LABEL ? trimmedAlt : undefined)
      : undefined;
  const effectiveSeed = seed?.trim() || fallbackLabelSeed;
  const accessibleLabel = trimmedLabel || trimmedAlt || DEFAULT_BOT_LABEL;

  const preset = resolveSilanBotPreset({
    preset: pinnedPreset,
    role,
    seed: effectiveSeed,
    shape,
    color,
  });
  const eyeColor = resolveSilanBotEyeColor();
  const skinName = MATERIAL_TO_SKIN[material];
  const viewMode: "2d" | "3d" = material === "velvet-3d" ? "3d" : "2d";
  const shouldFollow = followPointer ?? size >= 36;
  const isCalmExecuting = isCalmExecutingStatus(normalizedStatus);
  const isCalmFocus = isCalmFocusStatus(normalizedStatus);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof document === "undefined") return;
    ensureVelvetBoopInstalled();

    const el = document.createElement("boop-face") as VelvetBoopElement;
    // Silan invariants: permanently antenna-free, calm non-sleeping presence
    el.setAttribute("antenna", "false");
    el.setAttribute("auto-sleep", "0");
    el.setAttribute("eye-color", eyeColor);
    el.setAttribute("idle-gaze", isCalmFocus ? "false" : size >= 36 ? "true" : "false");
    el.setAttribute("size", String(size));
    el.setAttribute("color", preset.color);
    el.setAttribute("skin", skinName);
    el.setAttribute("view", viewMode);
    host.replaceChildren(el);
    botRef.current = el;

    applySilanBotShape(el, preset.shape);
    el.setSkin?.(skinName);
    el.setView?.(viewMode);
    el.setPointerFollow?.(shouldFollow && !isCalmFocus);

    return () => {
      el.stopWaiting?.();
      botRef.current = null;
      host.replaceChildren();
    };
  }, []);

  useEffect(() => {
    const el = botRef.current;
    if (!el) return;
    el.setAttribute("antenna", "false");
    el.setAttribute("eye-color", eyeColor);
    el.setAttribute("size", String(size));
    el.setAttribute("color", preset.color);
    el.setAttribute("view", viewMode);
    el.setSkin?.(skinName);
    el.setView?.(viewMode);
  }, [eyeColor, preset.color, size, skinName, viewMode]);

  useEffect(() => {
    const el = botRef.current;
    if (!el) return;
    applySilanBotShape(el, preset.shape);
  }, [preset.shape]);

  useEffect(() => {
    const el = botRef.current;
    const prev = prevStatusRef.current;
    prevStatusRef.current = normalizedStatus;
    if (!el) return;

    // Never spin or dart eyes while executing/waiting — keep gaze calm and focused
    el.stopWaiting?.();
    if (isCalmFocus) {
      el.setAttribute("idle-gaze", "false");
      el.setIdleGaze?.(false);
      el.setPointerFollow?.(false);
      el.reset?.();
      return;
    }

    const idleGazeEnabled = size >= 36;
    el.setAttribute("idle-gaze", idleGazeEnabled ? "true" : "false");
    el.setIdleGaze?.(idleGazeEnabled);
    el.setPointerFollow?.(shouldFollow);

    if (
      normalizedStatus === "done" &&
      (prev === "running" || prev === "thinking" || prev === "waiting")
    ) {
      el.play?.("affirm");
    } else if (normalizedStatus === "interrupted" && prev !== "interrupted") {
      el.play?.("wary");
    } else if (normalizedStatus === "idle") {
      el.reset?.();
    }
  }, [isCalmFocus, normalizedStatus, shouldFollow, size]);

  return (
    <span
      ref={hostRef}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : accessibleLabel}
      aria-hidden={decorative ? true : undefined}
      data-bot-role={preset.role}
      data-bot-shape={preset.shape}
      data-bot-material={material}
      data-bot-status={normalizedStatus}
      data-bot-color-token={color?.trim() ? undefined : preset.colorToken}
      className={cn(
        "inline-flex items-center justify-center shrink-0 select-none leading-none",
        isCalmExecuting && "silan-bot-running",
        className,
      )}
      style={{ width: size, height: size }}
    />
  );
}
