/**
 * Frozen cross-lane pure TypeScript contracts for Silan v0.5.5-W1.
 * Zero DOM/Node imports; mirrors `packages/contracts/src/v05-s2-policy.ts`
 * and defines shared interfaces across `W1-A`, `W1-B`, `W1-C`, `W1-D`, and Hub integration.
 */

// --- S2 Live Stream, Steering & Soft Harness Policy ---

export const S2_HARD_KERNEL_CEILINGS = Object.freeze({
  absoluteMaxToolSteps: 48,
  absoluteMaxFollowUpTurns: 8,
  absoluteMaxConsecutiveLengthTruncations: 4,
  absoluteMaxRetries: 5,
  absoluteMaxRetryDelayMs: 30_000,
  absoluteMaxOverflowRecoveryPerRun: 2,
  absoluteMaxDocReadLines: 400,
  absoluteMaxDocSearchLimit: 100,
  absoluteMaxDocSearchTimeoutMs: 15_000,
  absoluteMaxSandboxTimeoutMs: 30_000,
} as const);

export type S2QueueDrainMode = "all" | "one-at-a-time";

export interface S2SoftHarnessPolicy {
  schemaVersion: 1;
  loop: {
    maxToolSteps: number;
    maxFollowUpTurns: number;
    maxConsecutiveLengthTruncations: number;
    steeringMode: S2QueueDrainMode;
    followUpMode: S2QueueDrainMode;
  };
  folding: {
    chunkSteps: number;
    softInlineTokenCeiling: number;
    targetTokens: number;
  };
  retry: {
    enabled: boolean;
    maxRetries: number;
    baseDelayMs: number;
    maxDelayMs: number;
    jitterRatio: number;
  };
  compaction: {
    enabled: boolean;
    reserveTokensRatio: number;
    reserveTokensCap: number;
    keepRecentTokensRatio: number;
    keepRecentTokensCap: number;
    maxOverflowRecoveryPerRun: number;
    livelockRepeatThreshold: number;
  };
  routing: {
    lightweightToolBudgetTokens: number;
    deferMcpToolThreshold: number;
    deferMcpSchemaTokenCeiling: number;
  };
  tools: {
    docReadDefaultLines: number;
    docReadMaxLines: number;
    docSearchDefaultLimit: number;
    docSearchMaxLimit: number;
    docSearchTimeoutMs: number;
    sandboxDefaultTimeoutMs: number;
    sandboxMountReadOnlyDefault: boolean;
  };
  scopedOverrides?: Record<string, unknown>;
}

export interface S2AssetsSnapshot {
  versionSeq: number;
  loadedAtMs: number;
  promptBundleHash: string;
  policyHash: string;
  policy: S2SoftHarnessPolicy;
  slotSources: Record<string, string>;
  lastReloadError: string | null;
  promptSlots: {
    toolPromptNames: string[];
    templateNames: string[];
  };
}

export interface S2LiveToolStep {
  callId: string;
  toolName: string;
  stepIndex?: number;
  status: "running" | "done" | "error";
  startedAtMs: number;
  endedAtMs?: number;
  durationMs?: number;
  outputPreview?: string;
  outputSha256?: string;
}

export interface S2RuntimeNotice {
  kind: string;
  detail: string;
  attempt?: number;
  maxAttempts?: number;
  atMs: number;
}

export type S2SteerOutcome =
  | { supported: true; queued: boolean; queueDepth?: number; detail?: string }
  | { supported: false; reason: string };

export interface PromptSteeringProps {
  activeRunId?: string | null;
  steeringBusy?: boolean;
  onSteerRun?: (
    message: string,
    mode?: S2QueueDrainMode,
  ) => Promise<{ queued: boolean; unsupported?: boolean; detail?: string }>;
}

// --- Today V1 Layout Preferences Port (W1 localStorage -> W2 backend) ---

export type TodayModuleId = "calendar" | "daily_note" | "followups" | "recent_spaces";
export type TodayZoneLayout = "full" | "split";
export type TodayCalendarMode = "day" | "week" | "month";

export interface TodayLayoutPrefs {
  version: 1;
  order: TodayModuleId[];
  hidden: TodayModuleId[];
  zoneLayout: TodayZoneLayout;
  calendarMode: TodayCalendarMode;
}

export const DEFAULT_TODAY_LAYOUT_PREFS: TodayLayoutPrefs = {
  version: 1,
  order: ["calendar", "daily_note", "followups", "recent_spaces"],
  hidden: [],
  zoneLayout: "full",
  calendarMode: "week",
};

export interface TodayPrefsPort {
  load: () => TodayLayoutPrefs;
  save: (prefs: TodayLayoutPrefs) => void;
  reset: () => TodayLayoutPrefs;
}
