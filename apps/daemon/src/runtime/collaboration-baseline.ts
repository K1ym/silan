import crypto from "node:crypto";
import path from "node:path";
import type { Bot, CollaborationParticipant, CollaborationRunStatus, Space } from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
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

export function captureCollaborationBaseline(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
): CollaborationBaselineSnapshot {
  const notes: Record<string, NoteEvidenceBaselineEntry> = {};
  try {
    const listed = deps.noteStore.listNotes({ spaceId: space.id }).slice(0, MAX_BASELINE_NOTES);
    for (const note of listed) {
      const md = exportCanonicalNoteEvidenceMarkdown(deps.noteStore, note.id, space.id);
      if (md.length <= MAX_BASELINE_NOTE_CHARS) {
        notes[note.id] = { revision: note.revision, sha256: sha256(md), markdown: md };
      }
    }
  } catch {
    // Space may have no notes or compartment unavailable
  }

  const files: Record<string, FileEvidenceBaselineEntry> = {};
  if (space.mountedFolders.length > 0) {
    try {
      const folderPort = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        preimageDir: path.join(deps.dataDir, "preimages"),
        nowMs: deps.nowMs,
      });
      const startedAtMs = deps.nowMs();
      const queue: Array<{ dir: string; depth: number }> = folderPort.getMountedFolders().map((dir) => ({ dir, depth: 0 }));
      while (queue.length > 0 && Object.keys(files).length < MAX_BASELINE_FILES) {
        const cur = queue.shift()!;
        const scanned = folderPort.scanDirBounded(cur.dir, {
          maxEntries: MAX_BASELINE_FILES,
          maxDurationMs: 500,
          startedAtMs,
          nowMs: deps.nowMs,
        });
        for (const entry of scanned.entries) {
          if (Object.keys(files).length >= MAX_BASELINE_FILES) break;
          if (entry.kind === "directory" && cur.depth < 3) {
            queue.push({ dir: entry.path, depth: cur.depth + 1 });
          } else if (entry.kind === "file" && (entry.sizeBytes ?? 0) <= MAX_BASELINE_FILE_BYTES) {
            try {
              const read = folderPort.readFile(entry.path);
              files[read.path] = { sha256: read.sha256, sizeBytes: read.sizeBytes };
            } catch {
              // Ignore unreadable/sensitive files excluded by PathGuard
            }
          }
        }
      }
    } catch {
      // Mounted folders unavailable
    }
  }

  return { version: 1, runId, spaceId: space.id, capturedAtMs: deps.nowMs(), notes, files };
}

export function saveCollaborationRunBaseline(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
): CollaborationBaselineSnapshot {
  const snapshot = captureCollaborationBaseline(deps, space, runId);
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
  bot: Bot;
  participant: CollaborationParticipant;
  runId: string;
  redactor: OutputRedactor;
  signal: AbortSignal;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
}): Promise<{ mcpBridge: { socketPath: string; token: string }; cleanup: () => Promise<void> } | null> {
  if (!EXTERNAL_CLI_HARNESSES.has(params.participant.harness)) return null;
  const sockDir = createIsolatedTempDir("silan-collab-mcp-");
  try {
    const actor = `bot:${params.bot.id}`;
    const backend = createS2ToolBackend({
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
    const cap = mintSpaceS2Cap({
      deps: params.deps,
      spaceId: params.space.id,
      compartmentId: params.space.compartmentId,
      subject: actor,
      allowedRights: params.participant.capCeiling.allowedRights as Right[],
      allowFileWrite: params.participant.capCeiling.allowFileWrite,
    });
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir.dir,
      spaceId: params.space.id,
      backend,
      cap,
      allowedRights: params.participant.capCeiling.allowedRights as Right[],
      allowFileWrite: params.participant.capCeiling.allowFileWrite,
      allowedToolNames: params.bot.toolWhitelist.length > 0 ? params.bot.toolWhitelist : undefined,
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
