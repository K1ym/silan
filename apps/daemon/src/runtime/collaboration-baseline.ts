import crypto from "node:crypto";
import path from "node:path";
import {
  DEFAULT_S2_PROMPT_FRAGMENTS,
  type S2ToolBackend,
} from "../../../../packages/cognition/src/index.ts";
import type { Bot, CollaborationParticipant, CollaborationRunStatus, S2PromptBundle, Space } from "../../../../packages/contracts/src/index.ts";
import type { CapToken, Right } from "../../../../packages/kernel/src/index.ts";
import {
  createIsolatedTempDir,
  startEphemeralMcpBridge,
  type ExecutorPort,
  type ObservedUsageTelemetry,
} from "../../../../packages/ports/src/executor/index.ts";
import { PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { EXTERNAL_CLI_HARNESSES } from "./executor-failover-runner.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../s2/tool-backend.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps, RouteSafeNoteStore } from "../types.ts";

export const ASYNC_SUBTASK_RECIPE_TAG = "s2-async-subtask";
export const SILAN_SUBTASK_PARTICIPANT_ID = "silan:subtask";

export interface AsyncSubtaskTargetRef {
  readonly kind: "note" | "file";
  readonly ref: string;
}

export interface CollaborationBaselineScope {
  readonly allowWorkspaceRead: boolean;
  readonly targetRefs?: ReadonlyArray<AsyncSubtaskTargetRef>;
}

export interface SubtaskBasisFreshness {
  readonly capturedAtMs: number | null;
  readonly basisCurrent: boolean | null;
  readonly freshnessStatus: "current" | "stale" | "unknown";
  readonly staleNotes: ReadonlyArray<{
    readonly noteId: string;
    readonly title: string;
    readonly baselineRevision: number;
    readonly currentRevision: number | null;
    readonly deleted: boolean;
  }>;
  readonly staleFiles: ReadonlyArray<{
    readonly path: string;
    readonly baselineSha256: string;
    readonly currentSha256: string | null;
    readonly deleted: boolean;
  }>;
  readonly unknownReasons?: readonly string[];
  readonly warning?: string;
}

/**
 * Single source of truth distinguishing independent Silan delegated subtasks (botless, space-compartment scoped)
 * from real mounted Bot participants in `collaboration_participants`.
 */
export function isIndependentSubtaskParticipant(params: {
  readonly recipeTag?: string | null;
  readonly spaceCompartmentId: string;
  readonly participant: Pick<CollaborationParticipant, "botId" | "botCompartmentId">;
  readonly runBasisJson?: string;
}): boolean {
  if (params.participant.botId !== SILAN_SUBTASK_PARTICIPANT_ID) return false;
  if (params.participant.botCompartmentId !== params.spaceCompartmentId) return false;
  if (params.recipeTag !== undefined && params.recipeTag !== ASYNC_SUBTASK_RECIPE_TAG) return false;
  if (params.runBasisJson !== undefined) {
    try {
      const parsed = JSON.parse(params.runBasisJson) as { participantBots?: unknown[] };
      if (!parsed || typeof parsed !== "object") return false;
      if (Array.isArray(parsed.participantBots) && parsed.participantBots.length > 0) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface NoteEvidenceBaselineEntry {
  revision: number;
  sha256: string;
  markdown: string;
}

export interface FileEvidenceBaselineEntry {
  sha256: string;
  sizeBytes: number;
}

export interface CollaborationBaselineSnapshot {
  version: 1;
  runId: string;
  spaceId: string;
  capturedAtMs: number;
  notes: Record<string, NoteEvidenceBaselineEntry>;
  files: Record<string, FileEvidenceBaselineEntry>;
  scopeKind?: "disabled" | "targets" | "space";
  mountedFoldersSnapshot?: string[];
  complete?: boolean;
  incompleteReasons?: string[];
}

const MAX_BASELINE_NOTES = 64;
const MAX_BASELINE_NOTE_CHARS = 256 * 1024;
const MAX_BASELINE_FILES = 128;
const MAX_BASELINE_FILE_BYTES = 512 * 1024;

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Single canonical Dynamic Note serializer for collaboration evidence baselines and diff checks (`C1-H6`).
 * Uses `includeAnchors: false` uniformly so attribution/block-revision-only edits never masquerade as content diffs.
 */
export function exportCanonicalNoteEvidenceMarkdown(
  noteStore: Pick<RouteSafeNoteStore, "exportMarkdown">,
  noteId: string,
  spaceId: string,
): string {
  return noteStore.exportMarkdown(noteId, { spaceId, includeAnchors: false });
}

function isPathWithinMount(filePath: string, mountRoot: string): boolean {
  const normMount = mountRoot.endsWith(path.sep) ? mountRoot : `${mountRoot}${path.sep}`;
  return filePath === mountRoot || filePath.startsWith(normMount);
}

export function captureCollaborationBaseline(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
  scope?: CollaborationBaselineScope,
): CollaborationBaselineSnapshot {
  if (scope?.allowWorkspaceRead === false) {
    return {
      version: 1,
      runId,
      spaceId: space.id,
      capturedAtMs: deps.nowMs(),
      notes: {},
      files: {},
      scopeKind: "disabled",
      mountedFoldersSnapshot: [],
      complete: true,
      incompleteReasons: [],
    };
  }

  const notes: Record<string, NoteEvidenceBaselineEntry> = {};
  const files: Record<string, FileEvidenceBaselineEntry> = {};
  const incompleteReasons = new Set<string>();

  if (scope?.targetRefs && scope.targetRefs.length > 0) {
    const wantsFiles = scope.targetRefs.some((r) => r.kind === "file");
    const folderPort = wantsFiles ? createBaselineFolderPort(deps, space) : null;
    const mountRoots = folderPort ? folderPort.getMountedFolders() : [];
    const capturedMounts = new Set<string>();
    for (const ref of scope.targetRefs) {
      if (ref.kind === "note") {
        const cleanId = ref.ref.startsWith("note:") ? ref.ref.slice(5).trim() : ref.ref.trim();
        try {
          const note = deps.noteStore.getNote(cleanId, { spaceId: space.id });
          if (!note || note.spaceId !== space.id) {
            incompleteReasons.add("target_note_missing");
            continue;
          }
          const md = exportCanonicalNoteEvidenceMarkdown(deps.noteStore, note.id, space.id);
          if (md.length > MAX_BASELINE_NOTE_CHARS) {
            incompleteReasons.add("note_oversized");
            continue;
          }
          notes[note.id] = { revision: note.revision, sha256: sha256(md), markdown: md };
        } catch {
          incompleteReasons.add("note_capture_failed");
        }
      } else {
        if (!folderPort) {
          incompleteReasons.add("mounted_folder_unavailable");
          continue;
        }
        try {
          const resolvedPath = resolveSpaceFileRef(folderPort, ref.ref);
          const read = folderPort.readFile(resolvedPath);
          if (read.sizeBytes > MAX_BASELINE_FILE_BYTES) {
            incompleteReasons.add("file_oversized");
            continue;
          }
          files[read.path] = { sha256: read.sha256, sizeBytes: read.sizeBytes };
          const ownerMount = mountRoots.find((m) => isPathWithinMount(read.path, m));
          if (ownerMount) capturedMounts.add(ownerMount);
        } catch {
          incompleteReasons.add("file_capture_failed");
        }
      }
    }
    return {
      version: 1,
      runId,
      spaceId: space.id,
      capturedAtMs: deps.nowMs(),
      notes,
      files,
      scopeKind: "targets",
      mountedFoldersSnapshot: [...capturedMounts],
      complete: incompleteReasons.size === 0,
      incompleteReasons: [...incompleteReasons],
    };
  }

  try {
    const allNotes = deps.noteStore.listNotes({ spaceId: space.id });
    if (allNotes.length > MAX_BASELINE_NOTES) incompleteReasons.add("notes_limit_exceeded");
    for (const note of allNotes.slice(0, MAX_BASELINE_NOTES)) {
      const md = exportCanonicalNoteEvidenceMarkdown(deps.noteStore, note.id, space.id);
      if (md.length <= MAX_BASELINE_NOTE_CHARS) {
        notes[note.id] = { revision: note.revision, sha256: sha256(md), markdown: md };
      } else {
        incompleteReasons.add("note_oversized");
      }
    }
  } catch {
    incompleteReasons.add("note_store_unavailable");
  }

  let mountedFoldersSnapshot: string[] = [];
  if (space.mountedFolders.length > 0) {
    try {
      const folderPort = createBaselineFolderPort(deps, space)!;
      mountedFoldersSnapshot = [...folderPort.getMountedFolders()];
      const startedAtMs = deps.nowMs();
      const queue: Array<{ dir: string; depth: number }> = mountedFoldersSnapshot.map((dir) => ({ dir, depth: 0 }));
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const scanned = folderPort.scanDirBounded(cur.dir, {
          maxEntries: MAX_BASELINE_FILES,
          maxDurationMs: 500,
          startedAtMs,
          nowMs: deps.nowMs,
        });
        if (scanned.truncated) incompleteReasons.add("scan_truncated");
        for (const entry of scanned.entries) {
          if (entry.kind === "directory") {
            if (cur.depth < 3) queue.push({ dir: entry.path, depth: cur.depth + 1 });
            else incompleteReasons.add("directory_depth_limit_exceeded");
          } else if (entry.kind === "file") {
            if (Object.keys(files).length >= MAX_BASELINE_FILES) {
              incompleteReasons.add("files_limit_exceeded");
              continue;
            }
            if ((entry.sizeBytes ?? 0) > MAX_BASELINE_FILE_BYTES) {
              incompleteReasons.add("file_oversized");
              continue;
            }
            try {
              const read = folderPort.readFile(entry.path);
              files[read.path] = { sha256: read.sha256, sizeBytes: read.sizeBytes };
            } catch {
              incompleteReasons.add("file_read_skipped");
            }
          }
        }
      }
    } catch {
      mountedFoldersSnapshot = [...space.mountedFolders];
      incompleteReasons.add("mounted_folder_unavailable");
    }
  }

  return {
    version: 1,
    runId,
    spaceId: space.id,
    capturedAtMs: deps.nowMs(),
    notes,
    files,
    scopeKind: "space",
    mountedFoldersSnapshot,
    complete: incompleteReasons.size === 0,
    incompleteReasons: [...incompleteReasons],
  };
}

export function saveCollaborationRunBaseline(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
  scope?: CollaborationBaselineScope,
): CollaborationBaselineSnapshot {
  const snapshot = captureCollaborationBaseline(deps, space, runId, scope);
  deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "evidence", `collab_base_${runId}`, snapshot, deps.nowMs());
  return snapshot;
}

export function loadCollaborationRunBaseline(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
): CollaborationBaselineSnapshot | null {
  return deps.envelopeStore.loadCompartmentArtifact<CollaborationBaselineSnapshot>(
    space.compartmentId,
    "evidence",
    `collab_base_${runId}`,
  );
}

function createBaselineFolderPort(deps: RouteSafeDaemonDeps, space: Space): PlainFolderPort | null {
  if (space.mountedFolders.length === 0) return null;
  return new PlainFolderPort({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    mountedFolders: space.mountedFolders,
    secretsDir: deps.kekManager.secretsDir,
    preimageDir: path.join(deps.dataDir, "preimages"),
    nowMs: deps.nowMs,
  });
}

function resolveSpaceFileRef(port: PlainFolderPort, requestedPath: string): string {
  const trimmed = requestedPath.trim();
  const mounts = port.getMountedFolders();
  return port.resolveSafePath(path.isAbsolute(trimmed) ? trimmed : path.resolve(mounts[0]!, trimmed));
}

/** Compares the Space baseline captured at launch against live note revisions and mounted files (`J6`). */
export function inspectCollaborationBaselineFreshness(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
  redactText: (text: string) => string,
): SubtaskBasisFreshness {
  const baseline = loadCollaborationRunBaseline(deps, space, runId);
  if (!baseline) {
    return {
      capturedAtMs: null,
      basisCurrent: null,
      freshnessStatus: "unknown",
      staleNotes: [],
      staleFiles: [],
      unknownReasons: ["baseline_missing"],
      warning: DEFAULT_S2_PROMPT_FRAGMENTS.delegation.basisUnknownWarning,
    };
  }

  const unknownReasons = new Set<string>(baseline.incompleteReasons ?? []);
  if (baseline.complete !== true) {
    unknownReasons.add(baseline.complete === false ? "baseline_incomplete" : "baseline_completeness_unknown");
  }
  if (baseline.scopeKind === "disabled" && unknownReasons.size === 0) {
    return { capturedAtMs: baseline.capturedAtMs, basisCurrent: true, freshnessStatus: "current", staleNotes: [], staleFiles: [] };
  }

  const staleNotes: Array<{
    noteId: string;
    title: string;
    baselineRevision: number;
    currentRevision: number | null;
    deleted: boolean;
  }> = [];
  for (const [noteId, entry] of Object.entries(baseline.notes)) {
    try {
      const live = deps.noteStore.getNote(noteId, { spaceId: space.id });
      if (!live) {
        staleNotes.push({ noteId, title: redactText(noteId), baselineRevision: entry.revision, currentRevision: null, deleted: true });
        continue;
      }
      const liveSha = sha256(exportCanonicalNoteEvidenceMarkdown(deps.noteStore, live.id, space.id));
      if (live.revision !== entry.revision || liveSha !== entry.sha256) {
        staleNotes.push({ noteId, title: redactText(live.title), baselineRevision: entry.revision, currentRevision: live.revision, deleted: false });
      }
    } catch {
      unknownReasons.add("note_verification_failed");
    }
  }

  const staleFiles: Array<{ path: string; baselineSha256: string; currentSha256: string | null; deleted: boolean }> = [];
  let folderPort: PlainFolderPort | null = null;
  if (space.mountedFolders.length > 0) {
    try {
      folderPort = createBaselineFolderPort(deps, space);
    } catch {
      unknownReasons.add("mounted_folder_unavailable");
    }
  }
  const currentMounts = folderPort ? folderPort.getMountedFolders() : [];
  if (baseline.mountedFoldersSnapshot) {
    for (const prevMount of baseline.mountedFoldersSnapshot) {
      if (!currentMounts.includes(prevMount)) unknownReasons.add("mounted_folder_unmounted");
    }
  }
  const fileEntries = Object.entries(baseline.files);
  if (fileEntries.length > 0) {
    if (!folderPort) {
      unknownReasons.add("mounted_folder_unmounted");
    } else {
      for (const [filePath, entry] of fileEntries) {
        if (!currentMounts.some((m) => isPathWithinMount(filePath, m))) {
          unknownReasons.add("mounted_folder_unmounted");
          continue;
        }
        try {
          const read = folderPort.readFile(filePath);
          if (read.sha256 !== entry.sha256) {
            staleFiles.push({ path: redactText(filePath), baselineSha256: entry.sha256, currentSha256: read.sha256, deleted: false });
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
            staleFiles.push({ path: redactText(filePath), baselineSha256: entry.sha256, currentSha256: null, deleted: true });
          } else {
            unknownReasons.add("file_verification_failed");
          }
        }
      }
    }
  }

  if (baseline.scopeKind === "space") {
    try {
      const liveNotes = deps.noteStore.listNotes({ spaceId: space.id });
      if (liveNotes.some((n) => !(n.id in baseline.notes))) unknownReasons.add("space_notes_changed");
    } catch {
      unknownReasons.add("note_verification_failed");
    }
    const snapMounts = baseline.mountedFoldersSnapshot ?? [];
    if (currentMounts.some((m) => !snapMounts.includes(m))) unknownReasons.add("mounted_folders_changed");
  }

  const reasons = [...unknownReasons];
  if (staleNotes.length > 0 || staleFiles.length > 0) {
    return {
      capturedAtMs: baseline.capturedAtMs,
      basisCurrent: false,
      freshnessStatus: "stale",
      staleNotes,
      staleFiles,
      ...(reasons.length > 0 ? { unknownReasons: reasons } : {}),
      warning: DEFAULT_S2_PROMPT_FRAGMENTS.delegation.basisStaleWarning,
    };
  }
  if (reasons.length > 0) {
    return {
      capturedAtMs: baseline.capturedAtMs,
      basisCurrent: null,
      freshnessStatus: "unknown",
      staleNotes: [],
      staleFiles: [],
      unknownReasons: reasons,
      warning: DEFAULT_S2_PROMPT_FRAGMENTS.delegation.basisUnknownWarning,
    };
  }
  return {
    capturedAtMs: baseline.capturedAtMs,
    basisCurrent: true,
    freshnessStatus: "current",
    staleNotes: [],
    staleFiles: [],
  };
}

/**
 * Validates and canonicalizes disclosed `targetRefs` into a deterministic sorted unique allowlist
 * shared across minimal-disclosure enforcement and idempotency authorization binding.
 */
export function canonicalizeSubtaskTargetRefs(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly allowWorkspaceRead: boolean;
  readonly targetRefs?: ReadonlyArray<AsyncSubtaskTargetRef>;
}): AsyncSubtaskTargetRef[] | undefined {
  if (!params.targetRefs || params.targetRefs.length === 0) return undefined;
  const folderPort = params.allowWorkspaceRead ? createBaselineFolderPort(params.deps, params.space) : null;
  const dedup = new Map<string, AsyncSubtaskTargetRef>();
  for (const ref of params.targetRefs) {
    if (ref.kind === "note") {
      const cleanId = ref.ref.startsWith("note:") ? ref.ref.slice(5).trim() : ref.ref.trim();
      if (!cleanId) throw new Error("InvalidTargetRef: note reference must be non-empty");
      if (params.allowWorkspaceRead) {
        const liveNote = params.deps.noteStore.getNote(cleanId, { spaceId: params.space.id });
        if (!liveNote || liveNote.spaceId !== params.space.id) {
          throw new Error(`TargetNoteNotFound: note '${cleanId}' is not accessible in this Space`);
        }
      }
      dedup.set(`note\0${cleanId}`, { kind: "note", ref: cleanId });
    } else {
      const cleanPath = ref.ref.trim();
      if (!cleanPath) throw new Error("InvalidTargetRef: file reference must be non-empty");
      const canonicalRef = params.allowWorkspaceRead
        ? (() => {
            if (!folderPort) throw new Error("NoMountedFolders: file targetRef requires mounted folders in this Space");
            return resolveSpaceFileRef(folderPort, cleanPath);
          })()
        : cleanPath;
      dedup.set(`file\0${canonicalRef}`, { kind: "file", ref: canonicalRef });
    }
  }
  return [...dedup.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
}

/**
 * Enforces minimal disclosure for read-only isolated subtasks (`s2` in-process and confined CLI MCP bridge):
 * blocks `history_turn` reads, strips `history`/`memory` search sources, denies all mutations/compute,
 * and narrows catalog/read/search strictly to disclosed `targetRefs` when provided.
 */
export function createMinimalDisclosureSubtaskBackend(params: {
  readonly baseBackend: S2ToolBackend;
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly allowWorkspaceRead: boolean;
  readonly targetRefs?: ReadonlyArray<AsyncSubtaskTargetRef>;
}): S2ToolBackend {
  const { baseBackend, deps, space, allowWorkspaceRead, targetRefs } = params;
  const hasAllowlist = Boolean(targetRefs && targetRefs.length > 0);
  const allowedNoteIds = new Set<string>();
  const allowedFilePaths = new Set<string>();
  const folderPort = hasAllowlist && allowWorkspaceRead ? createBaselineFolderPort(deps, space) : null;

  if (hasAllowlist && allowWorkspaceRead && targetRefs) {
    for (const ref of targetRefs) {
      if (ref.kind === "note") {
        const cleanId = ref.ref.startsWith("note:") ? ref.ref.slice(5).trim() : ref.ref.trim();
        if (!cleanId) throw new Error("InvalidTargetRef: note reference must be non-empty");
        const liveNote = deps.noteStore.getNote(cleanId, { spaceId: space.id });
        if (!liveNote || liveNote.spaceId !== space.id) {
          throw new Error(`TargetNoteNotFound: note '${cleanId}' is not accessible in this Space`);
        }
        allowedNoteIds.add(cleanId);
      } else {
        if (!folderPort) throw new Error("NoMountedFolders: file targetRef requires mounted folders in this Space");
        allowedFilePaths.add(resolveSpaceFileRef(folderPort, ref.ref));
      }
    }
  }

  const assertReadAllowed = () => {
    if (!allowWorkspaceRead) throw new Error("MinimalDisclosureDenied: workspace read is disabled for this subtask");
  };
  const resolveCanonicalOrNull = (filePath: string): string | null => {
    if (!folderPort) return null;
    try { return resolveSpaceFileRef(folderPort, filePath); } catch { return null; }
  };
  const denyMutation = async (toolName: string): Promise<never> => {
    throw new Error(`MinimalDisclosureDenied: '${toolName}' is not permitted in read-only async subtasks`);
  };

  return {
    async docCatalog(args, ctx) {
      assertReadAllowed();
      const raw = (await baseBackend.docCatalog(
        { ...args, includeConnectors: false, includeGrants: false, includeMemoryIndex: false },
        ctx,
      )) as {
        spaceId?: string | null;
        files?: Array<{ path: string; kind: string; sizeBytes?: number }>;
        notes?: Array<{ noteId: string; title: string; baseRevision: number; sections: unknown[] }>;
      };
      if (!hasAllowlist) return { spaceId: raw.spaceId ?? space.id, files: raw.files ?? [], notes: raw.notes ?? [], connectors: [] };
      const files = (raw.files ?? []).filter((f) => {
        const canon = resolveCanonicalOrNull(f.path);
        if (canon === null) return false;
        if (f.kind === "file") return allowedFilePaths.has(canon);
        if (f.kind === "directory") {
          const prefix = canon.endsWith(path.sep) ? canon : `${canon}${path.sep}`;
          for (const allowed of allowedFilePaths) if (allowed.startsWith(prefix)) return true;
        }
        return false;
      });
      return { spaceId: raw.spaceId ?? space.id, files, notes: (raw.notes ?? []).filter((n) => allowedNoteIds.has(n.noteId)), connectors: [] };
    },
    async docReadWindow(args, ctx) {
      assertReadAllowed();
      if (args.targetKind === "history_turn") {
        throw new Error("MinimalDisclosureDenied: parent conversation history is not disclosed to subtasks");
      }
      if (args.targetKind === "memory") {
        throw new Error("MinimalDisclosureDenied: Space memory is not disclosed to isolated subtasks");
      }
      if (hasAllowlist) {
        if (args.targetKind === "note" && (!args.noteId || !allowedNoteIds.has(args.noteId))) {
          throw new Error("MinimalDisclosureDenied: note is outside disclosed subtask targetRefs");
        }
        if (args.targetKind === "file") {
          const canon = args.path ? resolveCanonicalOrNull(args.path) : null;
          if (!canon || !allowedFilePaths.has(canon)) {
            throw new Error("MinimalDisclosureDenied: file is outside disclosed subtask targetRefs");
          }
        }
      }
      return baseBackend.docReadWindow(args, ctx);
    },
    async docSearch(args, ctx) {
      assertReadAllowed();
      const safeSources = args.sources.filter((s): s is "files" | "notes" => s === "files" || s === "notes");
      if (safeSources.length === 0) return { query: args.query, engine: "node", truncated: false, files: [], notes: [], memory: [] };
      const raw = (await baseBackend.docSearch({ ...args, sources: safeSources }, ctx)) as {
        query: string; engine: string; truncated: boolean; timedOut?: boolean;
        files?: Array<{ path: string; [k: string]: unknown }>;
        notes?: Array<{ noteId: string; [k: string]: unknown }>;
      };
      const files = hasAllowlist
        ? (raw.files ?? []).filter((h) => {
            const canon = typeof h.path === "string" ? resolveCanonicalOrNull(h.path) : null;
            return canon !== null && allowedFilePaths.has(canon);
          })
        : (raw.files ?? []);
      const notes = hasAllowlist
        ? (raw.notes ?? []).filter((h) => typeof h.noteId === "string" && allowedNoteIds.has(h.noteId))
        : (raw.notes ?? []);
      return { query: raw.query, engine: raw.engine, truncated: raw.truncated, ...(raw.timedOut ? { timedOut: true } : {}), files, notes, memory: [] };
    },
    sandboxCompute: () => denyMutation("sandbox_compute"),
    notePatchBlocks: () => denyMutation("note_patch_blocks"),
    filesPatchBatch: () => denyMutation("files_patch_batch"),
    spreadsheetWrite: () => denyMutation("spreadsheet_write"),
    verifyRecipe: () => denyMutation("verify_recipe"),
    requestConfirmation: () => denyMutation("request_confirmation"),
  };
}

/**
 * Single-owner idempotent spend settlement for a collaboration step attempt (`C1-H6`).
 * Advances `collaboration_runs.spent_usd` once per `attemptId` and persists `spend_records`
 * idempotently ONLY when `!adapter.recordsSpendDirectly`.
 */
export function settleCollaborationStepAttemptSpend(params: {
  deps: RouteSafeDaemonDeps;
  adapter: ExecutorPort;
  attemptId: string | null;
  runId: string;
  spaceId: string;
  participant: Pick<CollaborationParticipant, "provider" | "modelId">;
  fallbackSpentUsd: number;
  fallbackStatus: CollaborationRunStatus;
  usage: ObservedUsageTelemetry | null;
}): { settled: boolean; updatedSpentUsd: number; runStatus: CollaborationRunStatus | null } {
  const { deps, adapter, attemptId, runId, spaceId, participant, usage } = params;
  if (!attemptId) {
    return { settled: false, updatedSpentUsd: params.fallbackSpentUsd, runStatus: params.fallbackStatus };
  }
  const actualCostUsd = Number(Math.max(0, Number.isFinite(usage?.costUsd) ? (usage?.costUsd ?? 0) : 0).toFixed(6));
  const usageOrigin = usage?.usageOrigin ?? "unavailable";
  const settled = deps.store.collaborations.settleCollaborationAttemptSpend({
    attemptId,
    runId,
    costUsd: actualCostUsd,
    usageOrigin,
  });
  const totalIn = Math.max(0, Math.round(usage?.inputTokens ?? 0));
  const totalOut = Math.max(0, Math.round(usage?.outputTokens ?? 0));
  if (!adapter.recordsSpendDirectly && (actualCostUsd > 0 || totalIn > 0 || totalOut > 0)) {
    const cacheRead = Math.max(0, Math.round(usage?.cacheReadTokens ?? 0));
    deps.store.recordSpend(
      {
        id: `spd_col_${attemptId}`,
        taskId: `collab:${runId}`,
        spaceId,
        usageOrigin,
        provider: participant.provider,
        model: participant.modelId,
        inputTokens: totalIn,
        outputTokens: totalOut,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: Math.max(0, Math.round(usage?.cacheWriteTokens ?? 0)),
        costUsd: actualCostUsd,
        cachedRatio: totalIn > 0 ? Math.min(1, cacheRead / totalIn) : 0,
        turnWeight: "heavyweight",
        recordedAtMs: deps.nowMs(),
      },
      deps.kernel.getAuthorityEpoch(),
      { enforceBudget: false, idempotent: true },
    );
  }
  return settled;
}

/**
 * Starts a step-scoped `/run/silan/mcp.sock` bridge for external CLI participants in `/api/collaborations/:id/step`
 * so confined CLIs can call capability-filtered Silan tools (`doc_catalog`, `doc_read_window`, etc.) (`QA-E2-NB2`).
 */
export async function prepareCollaborationMcpBridge(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  bot: Bot | null;
  participant: CollaborationParticipant;
  runId: string;
  redactor: OutputRedactor;
  signal: AbortSignal;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
  promptBundle?: S2PromptBundle;
  backendOverride?: S2ToolBackend;
  capOverride?: CapToken;
  allowedToolNamesOverride?: readonly string[];
  disableMcpBridge?: boolean;
}): Promise<{ mcpBridge: { socketPath: string; token: string }; cleanup: () => Promise<void> } | null> {
  if (params.disableMcpBridge === true) return null;
  if (!EXTERNAL_CLI_HARNESSES.has(params.participant.harness)) return null;
  if (params.allowedToolNamesOverride && params.allowedToolNamesOverride.length === 0) return null;
  const sockDir = createIsolatedTempDir("silan-collab-mcp-");
  try {
    const actor = params.bot ? `bot:${params.bot.id}` : SILAN_SUBTASK_PARTICIPANT_ID;
    const backend =
      params.backendOverride ??
      createS2ToolBackend({
        deps: params.deps,
        auth: params.auth,
        space: params.space,
        bot: params.bot,
        actorId: actor,
        actorScope: actor,
        runId: params.runId,
        redactor: params.redactor,
        validateRunBasis: params.validateRunBasis,
      });
    const cap =
      params.capOverride ??
      mintSpaceS2Cap({
        deps: params.deps,
        spaceId: params.space.id,
        compartmentId: params.space.compartmentId,
        subject: actor,
        allowedRights: params.participant.capCeiling.allowedRights as Right[],
        allowFileWrite: params.participant.capCeiling.allowFileWrite,
      });
    const allowedToolNames =
      params.allowedToolNamesOverride !== undefined
        ? [...params.allowedToolNamesOverride]
        : params.bot && params.bot.toolWhitelist.length > 0
          ? params.bot.toolWhitelist
          : undefined;
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir.dir,
      spaceId: params.space.id,
      backend,
      cap,
      allowedRights: params.participant.capCeiling.allowedRights as Right[],
      allowFileWrite: params.participant.capCeiling.allowFileWrite,
      allowedToolNames,
      promptBundle: params.promptBundle ?? params.deps.s2AssetRegistry?.getSnapshot().prompts,
      kernel: params.deps.kernel,
      validateRunBasis: params.validateRunBasis,
      redactor: params.redactor,
      outboundRedactor: params.deps.redactor,
      signal: params.signal,
    });
    return {
      mcpBridge: { socketPath: bridge.socketPath, token: bridge.token },
      cleanup: async () => {
        await bridge.close().catch(() => {});
        sockDir.cleanup();
      },
    };
  } catch (err) {
    sockDir.cleanup();
    throw err;
  }
}
