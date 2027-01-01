export type SilanBotRole =
  | "core"
  | "researcher"
  | "writer"
  | "planner"
  | "verifier"
  | "coder";

export type SilanBotShape =
  | "flower"
  | "circle"
  | "squircle"
  | "cloud"
  | "drop"
  | "hexagon";

export type SilanBotMaterial = "flocked" | "silk" | "velvet-3d";

export type SilanBotStatus =
  | "idle"
  | "thinking"
  | "running"
  | "waiting"
  | "done"
  | "interrupted";

export type SilanBotColorToken = `--color-bot-${SilanBotRole}`;

export interface SilanBotPreset {
  readonly role: SilanBotRole;
  readonly shape: SilanBotShape;
  readonly colorToken: SilanBotColorToken;
  readonly color: string;
}

export interface ResolveSilanBotPresetOptions {
  readonly preset?: SilanBotRole;
  readonly role?: SilanBotRole;
  readonly seed?: string;
  readonly shape?: SilanBotShape;
  readonly color?: string;
}

export const SILAN_BOT_EYE_TOKEN = "--color-bot-eye" as const;
const SILAN_BOT_EYE_FALLBACK = "#F8FAFF";

/**
 * Canonical Velvet Bot companion role definitions.
 * Runtime colors resolve from Design Tokens (`--color-bot-*` in `foundation/tokens.css`)
 * with deterministic SSR / happy-dom fallbacks matching the light-mode tokens.
 */
export const SILAN_BOT_PRESETS: Readonly<Record<SilanBotRole, SilanBotPreset>> = {
  core: { role: "core", shape: "flower", colorToken: "--color-bot-core", color: "#164CE0" },
  researcher: { role: "researcher", shape: "circle", colorToken: "--color-bot-researcher", color: "#1A2342" },
  writer: { role: "writer", shape: "squircle", colorToken: "--color-bot-writer", color: "#1C1D21" },
  planner: { role: "planner", shape: "cloud", colorToken: "--color-bot-planner", color: "#2F6A5B" },
  verifier: { role: "verifier", shape: "drop", colorToken: "--color-bot-verifier", color: "#B95234" },
  coder: { role: "coder", shape: "hexagon", colorToken: "--color-bot-coder", color: "#5A498E" },
};

const NON_CORE_ROLES: readonly SilanBotRole[] = [
  "researcher",
  "writer",
  "planner",
  "verifier",
  "coder",
];

const NON_CORE_SHAPES: readonly SilanBotShape[] = [
  "circle",
  "squircle",
  "cloud",
  "drop",
  "hexagon",
];

const VALID_BOT_STATUSES: ReadonlySet<string> = new Set<SilanBotStatus>([
  "idle",
  "thinking",
  "running",
  "waiting",
  "done",
  "interrupted",
]);

/**
 * Position-invertible mod-25 hash (`gcd(7, 25) === 1`) mapping each distinct assistant seed
 * across all `5 NON_CORE_ROLES × 5 NON_CORE_SHAPES = 25` distinct `(colorToken, shape)` pairs
 * so sequential IDs (`bot_1..3`, `a..c`) and CJK names never render identical clone avatars.
 */
function hashAssistantPresetIndex(rawSeed: string): {
  readonly role: SilanBotRole;
  readonly shape: SilanBotShape;
} {
  const key = rawSeed.trim().toLowerCase();
  const bucketCount = NON_CORE_ROLES.length * NON_CORE_SHAPES.length;
  let acc = 11;
  for (let i = 0; i < key.length; i++) {
    acc = (Math.imul(acc, 7) + Math.imul(key.charCodeAt(i), 7)) % bucketCount;
  }
  const idx = (acc + key.length * 13) % bucketCount;
  const roleIdx = idx % NON_CORE_ROLES.length;
  const shapeIdx = (roleIdx + Math.floor(idx / NON_CORE_ROLES.length)) % NON_CORE_SHAPES.length;
  return {
    role: NON_CORE_ROLES[roleIdx] ?? "researcher",
    shape: NON_CORE_SHAPES[shapeIdx] ?? "circle",
  };
}

export function readBotTokenColor(tokenName: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  if (typeof window.getComputedStyle !== "function" || !document.documentElement) {
    return fallback;
  }
  try {
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue(tokenName).trim();
    return raw.length > 0 ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function resolveSilanBotEyeColor(): string {
  return readBotTokenColor(SILAN_BOT_EYE_TOKEN, SILAN_BOT_EYE_FALLBACK);
}

export function resolveSilanBotPreset(options: ResolveSilanBotPresetOptions): SilanBotPreset {
  const normalizedSeed = options.seed?.trim() ?? "";
  let resolvedRole: SilanBotRole;
  let resolvedShape: SilanBotShape;

  if (options.preset) {
    const pinned = SILAN_BOT_PRESETS[options.preset];
    resolvedRole = pinned.role;
    resolvedShape = options.shape ?? pinned.shape;
  } else if (options.role === "core") {
    resolvedRole = "core";
    resolvedShape = options.shape ?? SILAN_BOT_PRESETS.core.shape;
  } else if (normalizedSeed.length > 0) {
    const hashed = hashAssistantPresetIndex(normalizedSeed);
    resolvedRole = hashed.role;
    resolvedShape = options.shape ?? hashed.shape;
  } else if (options.role) {
    const byRole = SILAN_BOT_PRESETS[options.role];
    resolvedRole = byRole.role;
    resolvedShape = options.shape ?? byRole.shape;
  } else {
    resolvedRole = "core";
    resolvedShape = options.shape ?? SILAN_BOT_PRESETS.core.shape;
  }

  const base = SILAN_BOT_PRESETS[resolvedRole];
  const explicitColor = options.color?.trim();
  const color =
    explicitColor && explicitColor.length > 0
      ? explicitColor
      : readBotTokenColor(base.colorToken, base.color);
  return {
    role: base.role,
    shape: resolvedShape,
    colorToken: base.colorToken,
    color,
  };
}

export function normalizeSilanBotStatus(
  status?: SilanBotStatus | "unknown" | null,
): SilanBotStatus {
  if (status && VALID_BOT_STATUSES.has(status)) {
    return status as SilanBotStatus;
  }
  return "idle";
}

export function isCalmExecutingStatus(status: SilanBotStatus): boolean {
  return status === "running" || status === "thinking";
}

export function isCalmFocusStatus(status: SilanBotStatus): boolean {
  return status === "running" || status === "thinking" || status === "waiting";
}
