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

const VALID_BOT_STATUSES: ReadonlySet<string> = new Set<SilanBotStatus>([
  "idle",
  "thinking",
  "running",
  "waiting",
  "done",
  "interrupted",
]);

function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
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
  const role: SilanBotRole =
    options.role ??
    (options.seed && options.seed.trim().length > 0
      ? NON_CORE_ROLES[fnv1a(options.seed.trim().toLowerCase()) % NON_CORE_ROLES.length] ?? "researcher"
      : "core");
  const base = SILAN_BOT_PRESETS[role];
  const explicitColor = options.color?.trim();
  const color =
    explicitColor && explicitColor.length > 0
      ? explicitColor
      : readBotTokenColor(base.colorToken, base.color);
  return {
    role: base.role,
    shape: options.shape ?? base.shape,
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
