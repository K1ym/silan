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
} from "../../../packages/contracts/src/index.ts";
import { getMemoryEntryRawInDb } from "../../../packages/memory/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import type { ExecutorToolTranscript } from "../../../packages/ports/src/executor/index.ts";
import type { DaemonRouterDeps } from "./types.ts";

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

function createFolderPort(deps: DaemonRouterDeps, space: Space): PlainFolderPort | null {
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

function verifySingleCandidate(
  deps: DaemonRouterDeps,
  space: Space,
  folderPort: PlainFolderPort | null,
  capCeiling: BotCapPreset,
  candidate: CollaborationEvidenceHint,
  toolTranscripts: readonly ExecutorToolTranscript[],
  redact: (s: string) => string,
): CollaborationEvidenceItem | null {
  const id = `ev_${crypto.randomUUID().slice(0, 12)}`;

  if (candidate.kind === "note_diff") {
    const noteId = candidate.noteId ?? (candidate.sourceRef.startsWith("note:") ? candidate.sourceRef.slice(5) : candidate.sourceRef);
    const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
    if (!note) return null;
    const currentMd = deps.noteStore.exportMarkdown(note.id, { spaceId: space.id });
    const diff = summarizeDiffChanges(candidate.preContent ?? "", currentMd);
    if (!diff.changed && !currentMd.trim()) return null;
    const blockIds = note.blocks.map((b) => b.id).slice(0, 64);
    const fromRev = candidate.fromRevision ?? Math.max(0, note.revision - 1);
    const toRev = note.revision;
    const verifiedContentHash = sha256(
      JSON.stringify([note.id, fromRev, toRev, diff.hunkText, blockIds, sha256(currentMd)]),
    );
    const summary = redact(candidate.summary ?? `Dynamic Note '${note.title}' rev ${fromRev}->${toRev} (${diff.summary})`).slice(0, 400);
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "note_diff",
      sourceRef: `note:${note.id}`,
      verifiedContentHash,
      summary,
      preSha256: sha256(candidate.preContent ?? ""),
      postSha256: sha256(currentMd),
      fromRevision: fromRev,
      toRevision: toRev,
      noteId: note.id,
      blockIds,
    });
  }

  if (candidate.kind === "file_diff") {
    if (!folderPort) return null;
    try {
      const read = folderPort.readFile(candidate.sourceRef);
      const diff = summarizeDiffChanges(candidate.preContent ?? "", read.text);
      if (!diff.changed && candidate.preContent !== undefined) return null;
      const preSha256 = sha256(candidate.preContent ?? "");
      const verifiedContentHash = sha256(JSON.stringify([read.path, preSha256, read.sha256, diff.hunkText]));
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
      const found = getMemoryEntryRawInDb(deps.memoryStore.getDatabase(), entityId);
      if (!found || found.spaceId !== space.id || deps.memoryStore.isCompartmentShredded(found.compartmentId)) return null;
      haystack = `${found.title}\n${found.content}\n${found.evidenceQuote}`;
    } else if (kind === "note_block") {
      const notes = deps.noteStore.listNotes({ spaceId: space.id });
      const blk = notes.flatMap((n) => n.blocks).find((b) => b.id === entityId);
      if (!blk) return null;
      haystack = blk.content;
    } else if (kind === "external_artifact") {
      if (!folderPort) return null;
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
    if (!candidate.screenshotSha256 || !candidate.verifiedContentHash) return null;
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "browser_capture",
      sourceRef: candidate.sourceRef,
      verifiedContentHash: candidate.verifiedContentHash,
      summary: redact(candidate.summary ?? `Browser capture ${candidate.sourceRef}`).slice(0, 400),
      screenshotSha256: candidate.screenshotSha256,
      capturedAtMs: candidate.capturedAtMs ?? deps.nowMs(),
    });
  }

  if (candidate.kind === "tool_output") {
    const matchedTranscript = toolTranscripts.find(
      (t) => t.status === "ok" && (!candidate.toolName || t.toolName === candidate.toolName),
    );
    if (!matchedTranscript && !capCeiling.allowExternalEgress) return null;
    const outputHash = matchedTranscript
      ? matchedTranscript.outputSha256
      : candidate.outputText
        ? sha256(candidate.outputText)
        : candidate.verifiedContentHash;
    if (!outputHash) return null;
    return CollaborationEvidenceItemSchema.parse({
      id,
      kind: "tool_output",
      sourceRef: candidate.sourceRef,
      verifiedContentHash: outputHash,
      summary: redact(candidate.summary ?? matchedTranscript?.excerpt ?? candidate.outputText?.slice(0, 320) ?? candidate.sourceRef).slice(0, 400),
      ...(candidate.connectorId ? { connectorId: candidate.connectorId } : {}),
      ...(candidate.toolName || matchedTranscript?.toolName ? { toolName: candidate.toolName ?? matchedTranscript?.toolName } : {}),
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
  deps: DaemonRouterDeps;
  space: Space;
  capCeiling: BotCapPreset;
  structuredPayload?: Record<string, unknown>;
  evidenceHints?: readonly CollaborationEvidenceHint[];
  toolTranscripts: readonly ExecutorToolTranscript[];
  redact: (s: string) => string;
}): { verified: CollaborationEvidenceItem[]; unverifiableCount: number } {
  const rawCandidates: unknown[] = [];
  const payloadEv = params.structuredPayload?.evidence;
  if (Array.isArray(payloadEv)) rawCandidates.push(...payloadEv);
  if (params.evidenceHints) rawCandidates.push(...params.evidenceHints);

  const folderPort = createFolderPort(params.deps, params.space);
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
      parsed.data,
      params.toolTranscripts,
      params.redact,
    );
    if (item) verified.push(item);
    else unverifiableCount += 1;
  }
  return { verified, unverifiableCount };
}
