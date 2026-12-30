import crypto from "node:crypto";
import path from "node:path";
import { diffLines } from "diff";
import {
  CollaborationEvidenceHintSchema,
  CollaborationEvidenceItemSchema,
  type BotCapPreset,
  type CollaborationEvidenceHint,
  type CollaborationEvidenceItem,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { EncryptedPreimageStore, PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import type { ExecutorToolTranscript } from "../../../../packages/ports/src/executor/index.ts";
import { zeroBuffer } from "../../../../packages/secrets/src/index.ts";
import {
  exportCanonicalNoteEvidenceMarkdown,
  type CollaborationBaselineScope,
  type CollaborationBaselineSnapshot,
} from "./collaboration-baseline.ts";
import { collectLiveMemoryExclusions } from "./bot-turn.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere } from "./basis.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function summarizeDiffChanges(oldText: string, newText: string): { changed: boolean; hunkText: string; summary: string } {
  const parts = diffLines(oldText, newText);
  let added = 0;
  let removed = 0;
  const hunks: string[] = [];
  for (const p of parts) {
    const count = p.count ?? p.value.split("\n").length;
    if (p.added) {
      added += count;
      hunks.push(`+${p.value.slice(0, 300)}`);
    } else if (p.removed) {
      removed += count;
      hunks.push(`-${p.value.slice(0, 300)}`);
    }
  }
  const changed = added > 0 || removed > 0;
  return {
    changed,
    hunkText: hunks.join("\n").slice(0, 2000),
    summary: `+${added}/-${removed} lines`,
  };
}

function createFolderPort(deps: RouteSafeDaemonDeps, space: Space): PlainFolderPort | null {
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

function hasAuthorizedPreimagePreHash(
  deps: RouteSafeDaemonDeps,
  space: Space,
  canonicalTargetPath: string,
  candidatePreSha256: string,
): boolean {
  try {
    const store = new EncryptedPreimageStore({
      dir: path.join(deps.dataDir, "preimages"),
      kernel: deps.kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
    });
    for (const meta of store.listSnapshots()) {
      if (meta.targetPath !== canonicalTargetPath) continue;
      try {
        const loaded = store.loadSnapshot(meta.effectId);
        const preHash = loaded.payload.preHash;
        zeroBuffer(loaded.content);
        if (preHash === candidatePreSha256) return true;
      } catch {
        // Skip unreadable or tampered preimage entries
      }
    }
  } catch {
    // Preimage directory unavailable
  }
  return false;
}

interface ResolvedEvidenceAllowlist {
  readonly allowWorkspaceRead: boolean;
  readonly restrictTargets: boolean;
  readonly allowMemoryEvidence: boolean;
  readonly allowedNoteIds: ReadonlySet<string>;
  readonly allowedFilePaths: ReadonlySet<string>;
}

function resolveFileRefWithinMounts(folderPort: PlainFolderPort, requestedPath: string): string | null {
  try {
    const trimmed = requestedPath.trim();
    const mounts = folderPort.getMountedFolders();
    if (mounts.length === 0) return null;
    return folderPort.resolveSafePath(path.isAbsolute(trimmed) ? trimmed : path.resolve(mounts[0]!, trimmed));
  } catch {
    return null;
  }
}

function buildEvidenceAllowlist(
  scope: CollaborationBaselineScope | undefined,
  folderPort: PlainFolderPort | null,
): ResolvedEvidenceAllowlist | null {
  if (!scope) return null;
  const allowedNoteIds = new Set<string>();
  const allowedFilePaths = new Set<string>();
  const restrictTargets = Boolean(scope.targetRefs && scope.targetRefs.length > 0);
  if (scope.allowWorkspaceRead && restrictTargets && scope.targetRefs) {
    for (const ref of scope.targetRefs) {
      if (ref.kind === "note") {
        const cleanId = ref.ref.startsWith("note:") ? ref.ref.slice(5).trim() : ref.ref.trim();
        if (cleanId) allowedNoteIds.add(cleanId);
      } else if (folderPort) {
        const canon = resolveFileRefWithinMounts(folderPort, ref.ref);
        if (canon) allowedFilePaths.add(canon);
      }
    }
  }
  return {
    allowWorkspaceRead: scope.allowWorkspaceRead,
    restrictTargets,
    allowMemoryEvidence: false,
    allowedNoteIds,
    allowedFilePaths,
  };
}

function isNoteEvidenceAllowed(allowlist: ResolvedEvidenceAllowlist | null, noteId: string): boolean {
  if (!allowlist) return true;
  if (!allowlist.allowWorkspaceRead) return false;
  return !allowlist.restrictTargets || allowlist.allowedNoteIds.has(noteId);
}

function isFileEvidenceAllowed(
  allowlist: ResolvedEvidenceAllowlist | null,
  folderPort: PlainFolderPort | null,
  requestedPath: string,
): boolean {
  if (!allowlist) return true;
  if (!allowlist.allowWorkspaceRead || !folderPort) return false;
  if (!allowlist.restrictTargets) return true;
  const canon = resolveFileRefWithinMounts(folderPort, requestedPath);
  return canon !== null && allowlist.allowedFilePaths.has(canon);
}

function verifySingleCandidate(
  deps: RouteSafeDaemonDeps,
  space: Space,
  folderPort: PlainFolderPort | null,
  capCeiling: BotCapPreset,
  participantBotIds: ReadonlySet<string>,
  candidate: CollaborationEvidenceHint,
  toolTranscripts: readonly ExecutorToolTranscript[],
  redact: (s: string) => string,
  stepBaseline?: CollaborationBaselineSnapshot | null,
  runBaseline?: CollaborationBaselineSnapshot | null,
  allowlist?: ResolvedEvidenceAllowlist | null,
): CollaborationEvidenceItem | null {
  const id = `ev_${crypto.randomUUID().slice(0, 12)}`;

  if (candidate.kind === "note_diff") {
    const noteId = candidate.noteId ?? (candidate.sourceRef.startsWith("note:") ? candidate.sourceRef.slice(5) : candidate.sourceRef);
    if (!isNoteEvidenceAllowed(allowlist ?? null, noteId)) return null;
    try {
      const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
      if (!note || note.revision < 2) return null;
      const currentMd = exportCanonicalNoteEvidenceMarkdown(deps.noteStore, note.id, space.id);
      if (!currentMd.trim()) return null;
      const postSha256 = sha256(currentMd);
      const candidatePreSha = candidate.preContent !== undefined ? sha256(candidate.preContent) : null;
      if (candidatePreSha !== null && candidatePreSha === postSha256) return null;

      // Verify strictly against daemon-owned stepBaseline or runBaseline (`C1-H6`).
      const authorizedBaselines = [stepBaseline?.notes[note.id], runBaseline?.notes[note.id]].filter(
        (b): b is NonNullable<typeof b> => Boolean(b),
      );
      const matched = authorizedBaselines.find((b) => {
        if (b.revision >= note.revision) return false;
        if (b.sha256 === postSha256) return false;
        if (candidate.fromRevision !== undefined && candidate.fromRevision !== b.revision) return false;
        if (candidatePreSha !== null && candidatePreSha !== b.sha256) return false;
        return true;
      });
      if (!matched) return null;

      const diff = summarizeDiffChanges(matched.markdown, currentMd);
      if (!diff.changed) return null;
      const blockIds = note.blocks.map((b) => b.id).slice(0, 64);
      const fromRev = matched.revision;
      const toRev = note.revision;
      const verifiedContentHash = sha256(JSON.stringify([note.id, fromRev, matched.sha256, toRev, postSha256]));
      const summary = redact(
        candidate.summary ?? `Dynamic Note '${note.title}' rev ${fromRev}->${toRev} (${diff.summary})`,
      ).slice(0, 400);
      return CollaborationEvidenceItemSchema.parse({
        id,
        kind: "note_diff",
        sourceRef: `note:${note.id}`,
        verifiedContentHash,
        summary,
        preSha256: matched.sha256,
        postSha256,
        fromRevision: fromRev,
        toRevision: toRev,
        noteId: note.id,
        blockIds,
      });
    } catch {
      return null;
    }
  }

  if (candidate.kind === "file_diff") {
    if (!folderPort || candidate.preContent === undefined) return null;
    if (!isFileEvidenceAllowed(allowlist ?? null, folderPort, candidate.sourceRef)) return null;
    try {
      const read = folderPort.readFile(candidate.sourceRef);
      const preSha256 = sha256(candidate.preContent);
      if (preSha256 === read.sha256) return null;
      const matchesStep = stepBaseline?.files[read.path]?.sha256 === preSha256;
      const matchesRun = runBaseline?.files[read.path]?.sha256 === preSha256;
      const matchesPreimage = !matchesStep && !matchesRun && hasAuthorizedPreimagePreHash(deps, space, read.path, preSha256);
      if (!matchesStep && !matchesRun && !matchesPreimage) return null;
      const diff = summarizeDiffChanges(candidate.preContent, read.text);
      if (!diff.changed) return null;
      const verifiedContentHash = sha256(JSON.stringify([read.path, preSha256, read.sha256]));
      const summary = redact(candidate.summary ?? `File diff ${path.basename(read.path)} (${diff.summary})`).slice(0, 400);
      return CollaborationEvidenceItemSchema.parse({
        id,
        kind: "file_diff",
        sourceRef: read.path,
        verifiedContentHash,
        summary,
        preSha256,
        postSha256: read.sha256,
      });
    } catch {
      return null;
    }
  }

  if (candidate.kind === "file_excerpt") {
    if (candidate.noteId || candidate.sourceRef.startsWith("note:")) {
      const noteId = candidate.noteId ?? candidate.sourceRef.slice(5);
      if (!isNoteEvidenceAllowed(allowlist ?? null, noteId)) return null;
      try {
        if (candidate.sectionId) {
          const sec = deps.noteStore.readSection(noteId, candidate.sectionId, { spaceId: space.id });
          if (!sec) return null;
          const verifiedContentHash = sha256(sec.markdown);
          return CollaborationEvidenceItemSchema.parse({
            id,
            kind: "file_excerpt",
            sourceRef: `note:${noteId}#${candidate.sectionId}`,
            verifiedContentHash,
            summary: redact(candidate.summary ?? sec.markdown.slice(0, 320)).slice(0, 400),
            noteId,
          });
        }
        const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
        if (!note) return null;
        const md = deps.noteStore.exportMarkdown(note.id, { spaceId: space.id });
        return CollaborationEvidenceItemSchema.parse({
          id,
          kind: "file_excerpt",
          sourceRef: `note:${note.id}`,
          verifiedContentHash: sha256(md),
          summary: redact(candidate.summary ?? md.slice(0, 320)).slice(0, 400),
          noteId: note.id,
        });
      } catch {
        return null;
      }
    }
    if (!folderPort) return null;
    if (!isFileEvidenceAllowed(allowlist ?? null, folderPort, candidate.sourceRef)) return null;
    try {
      const read = folderPort.readFile(candidate.sourceRef);
      const lines = read.text.split("\n");
      const start = Math.max(1, candidate.lineStart ?? 1);
      const end = Math.min(lines.length, candidate.lineEnd ?? Math.min(lines.length, start + 40));
      const slice = lines.slice(start - 1, end).join("\n");
      return CollaborationEvidenceItemSchema.parse({
        id,
        kind: "file_excerpt",
        sourceRef: read.path,
        verifiedContentHash: sha256(slice),
        summary: redact(candidate.summary ?? slice.slice(0, 320)).slice(0, 400),
        lineStart: start,
        lineEnd: Math.max(start, end),
      });
    } catch {
      return null;
    }
  }

  if (candidate.kind === "falsifiable_counterexample") {
    const kind = candidate.entityKind;
    const entityId = candidate.entityId;
    const quote = candidate.quote?.trim() ?? "";
    if (!kind || !entityId || !quote) return null;
    if (allowlist) {
      if (!allowlist.allowWorkspaceRead) return null;
      if (kind === "memory") return null;
      if (allowlist.restrictTargets && (kind === "deliberation" || kind === "mandate")) return null;
    }
    let haystack = "";
    if (kind === "deliberation") {
      const d = deps.store.getDeliberation(entityId);
      if (!d || d.spaceId !== space.id) return null;
      haystack = JSON.stringify([d.question, d.chosenOption, d.rationale, d.assumptions, d.flipConditions]);
    } else if (kind === "mandate") {
      const m = deps.store.getMandate(entityId);
      if (!m || m.spaceId !== space.id) return null;
      haystack = JSON.stringify([m.title, m.statement, m.constraints]);
    } else if (kind === "memory") {
      const excl = collectLiveMemoryExclusions(deps);
      const excludedCmps = new Set(excl.excludedCompartmentIds ?? []);
      const excludedBots = new Set(excl.excludedBotIds ?? []);
      const cogQueries = resolveCognitionQueries(deps);
      const found = cogQueries.getMemoryEntryRaw(entityId);
      if (!found || found.spaceId !== space.id) return null;
      if (isCompartmentShreddedAnywhere(deps, found.compartmentId) || excludedCmps.has(found.compartmentId)) return null;
      if (found.botId && excludedBots.has(found.botId)) return null;
      if (!found.isHead || found.supersededAtMs !== null || found.lifecycleState === "archived") return null;
      const now = deps.nowMs();
      if (found.validFromMs > now || (found.validToMs !== null && now >= found.validToMs)) return null;
      if (found.expiresAtMs !== null && now >= found.expiresAtMs) return null;
      if (found.scope === "space") {
        // Space-scoped active memory is visible to collaboration participants in this Space.
      } else if (found.scope === "botInSpace" && typeof found.botId === "string" && participantBotIds.has(found.botId)) {
        const ownerBot = deps.store.bots.getBot(found.botId);
        if (!ownerBot || ownerBot.lifecycleState === "archived" || isBotCompartmentShredded(deps, ownerBot)) return null;
      } else {
        return null;
      }
      if (cogQueries.findMatchingSuppression(found, new Set(listSharedSpaceCompartmentIds(deps))) !== null) return null;
      haystack = `${found.title}\n${found.content}\n${found.evidenceQuote}`;
    } else if (kind === "note_block") {
      try {
        const notes = allowlist?.restrictTargets
          ? [...allowlist.allowedNoteIds].flatMap((nid) => {
              const n = deps.noteStore.getNote(nid, { spaceId: space.id });
              return n ? [n] : [];
            })
          : deps.noteStore.listNotes({ spaceId: space.id });
        const blk = notes.flatMap((n) => n.blocks).find((b) => b.id === entityId);
        if (!blk) return null;
        haystack = blk.content;
      } catch {
        return null;
      }
    } else if (kind === "external_artifact") {
      if (!folderPort || !isFileEvidenceAllowed(allowlist ?? null, folderPort, candidate.sourceRef)) return null;
      try {
        haystack = folderPort.readFile(candidate.sourceRef).text;
      } catch {
        return null;
      }
    }
    if (!haystack.toLowerCase().includes(quote.toLowerCase())) return null;
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "falsifiable_counterexample",
      sourceRef: `${kind}:${entityId}`,
      verifiedContentHash: sha256(JSON.stringify([kind, entityId, quote])),
      summary: redact(candidate.summary ?? `Counterexample citing ${kind}:${entityId}: ${quote}`).slice(0, 400),
      entityKind: kind,
      entityId,
      quote: redact(quote).slice(0, 500),
    });
  }

  if (candidate.kind === "browser_capture") {
    if (!capCeiling.allowBrowser) return null;
    if (candidate.artifactRef) {
      try {
        const stored = deps.envelopeStore.loadCompartmentArtifact<{
          sourceRef?: string;
          verifiedContentHash?: string;
          screenshotSha256?: string;
          capturedAtMs?: number;
          summary?: string;
        }>(space.compartmentId, "evidence", candidate.artifactRef);
        if (!stored || typeof stored.screenshotSha256 !== "string" || typeof stored.verifiedContentHash !== "string") {
          return null;
        }
        return CollaborationEvidenceItemSchema.parse({
          id,
          kind: "browser_capture",
          sourceRef:
            typeof stored.sourceRef === "string" && stored.sourceRef.trim().length > 0
              ? stored.sourceRef
              : `evidence:${candidate.artifactRef}`,
          verifiedContentHash: stored.verifiedContentHash,
          summary: redact(candidate.summary ?? stored.summary ?? `Browser capture ${candidate.artifactRef}`).slice(0, 400),
          screenshotSha256: stored.screenshotSha256,
          capturedAtMs: typeof stored.capturedAtMs === "number" ? stored.capturedAtMs : deps.nowMs(),
          artifactRef: candidate.artifactRef,
        });
      } catch {
        return null;
      }
    }
    const browserTranscript = toolTranscripts.find(
      (t) => t.status === "ok" && /(browser|playwright|screenshot|capture)/i.test(t.toolName),
    );
    if (!browserTranscript) return null;
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "browser_capture",
      sourceRef: `browser:${browserTranscript.toolName}`,
      verifiedContentHash: browserTranscript.outputSha256,
      summary: redact(candidate.summary ?? (browserTranscript.excerpt || `Browser capture ${browserTranscript.toolName}`)).slice(0, 400),
      screenshotSha256: browserTranscript.outputSha256,
      capturedAtMs: deps.nowMs(),
    });
  }

  if (candidate.kind === "tool_output") {
    const matchedTranscript = toolTranscripts.find(
      (t) => t.status === "ok" && (!candidate.toolName || t.toolName === candidate.toolName),
    );
    if (!matchedTranscript) return null;
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "tool_output",
      sourceRef: `tool:${matchedTranscript.toolName}`,
      verifiedContentHash: matchedTranscript.outputSha256,
      summary: redact(candidate.summary ?? (matchedTranscript.excerpt || `Tool output ${matchedTranscript.toolName}`)).slice(0, 400),
      ...(candidate.connectorId ? { connectorId: candidate.connectorId } : {}),
      toolName: matchedTranscript.toolName,
      ...(candidate.statusCode !== undefined ? { statusCode: candidate.statusCode } : {}),
    });
  }

  return null;
}

/**
 * Extracts and server-verifies all candidate external evidence items from executor structured output
 * and optional caller hints against local stores (NoteStore, PlainFolderPort, Mandates/Deliberations/Memory).
 */
export function verifyRoundEvidenceCandidates(params: {
  deps: RouteSafeDaemonDeps;
  space: Space;
  capCeiling: BotCapPreset;
  participantBotIds: readonly string[];
  structuredPayload?: Record<string, unknown>;
  evidenceHints?: readonly CollaborationEvidenceHint[];
  toolTranscripts: readonly ExecutorToolTranscript[];
  redact: (s: string) => string;
  stepBaseline?: CollaborationBaselineSnapshot | null;
  runBaseline?: CollaborationBaselineSnapshot | null;
  evidenceScope?: CollaborationBaselineScope;
}): { verified: CollaborationEvidenceItem[]; unverifiableCount: number } {
  const rawCandidates: unknown[] = [];
  const payloadEv = params.structuredPayload?.evidence;
  if (Array.isArray(payloadEv)) rawCandidates.push(...payloadEv);
  if (params.evidenceHints) rawCandidates.push(...params.evidenceHints);

  const folderPort = params.evidenceScope?.allowWorkspaceRead === false ? null : createFolderPort(params.deps, params.space);
  const allowlist = buildEvidenceAllowlist(params.evidenceScope, folderPort);
  const participantSet = new Set(params.participantBotIds);
  const verified: CollaborationEvidenceItem[] = [];
  let unverifiableCount = 0;

  for (const raw of rawCandidates.slice(0, 16)) {
    const parsed = CollaborationEvidenceHintSchema.safeParse(raw);
    if (!parsed.success) {
      unverifiableCount += 1;
      continue;
    }
    const item = verifySingleCandidate(
      params.deps,
      params.space,
      folderPort,
      params.capCeiling,
      participantSet,
      parsed.data,
      params.toolTranscripts,
      params.redact,
      params.stepBaseline,
      params.runBaseline,
      allowlist,
    );
    if (item) verified.push(item);
    else unverifiableCount += 1;
  }
  return { verified, unverifiableCount };
}
