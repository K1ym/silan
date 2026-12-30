import type { DatabaseSync } from "node:sqlite";
import {
  LIVING_SYNTHESIS_SECTIONS,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  WIKI_COMPILED_SOURCE_REF_PREFIX,
  type NoteDocument,
} from "../../contracts/src/index.ts";
import {
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  type MemoryProjectionStore,
  type MemorySuppression,
  type ProjectedMemoryEntry,
} from "../../memory/src/index.ts";
import type { ApplyNoteEditsInput, ListNotesOptions } from "../../notes/src/index.ts";
import type { CommitmentStore } from "./commitments.ts";
import {
  deleteArtifactMemorySupportEdgesInDb,
  evaluateArtifactMemorySupportInDb,
  pruneDeletedMemorySupportEdgesInDb,
  replaceArtifactMemorySupportEdgesInDb,
} from "./derived-artifact-provenance.ts";
import { recordRetractedDistillerSourceFactsInDb } from "./memory-distiller.ts";
import type { PlaybookV2Store } from "./playbook-v2-store.ts";
import { SeamsEvolutionStore } from "./seams-evolution-store.ts";
import { extractPreferenceDimensionFromTags } from "./preference-samples.ts";
import {
  reviseSynthesis,
  type LivingSynthesisStore,
  type SynthesisRevisionOp,
  type SynthesisSectionKey,
} from "./synthesis.ts";

// ============================================================================
// Ring-1.5 Provenance-Graph Memory Retraction & Sole-Basis Cascade (P1-2)
// Reconciles derived summaries & skills upon memory delete / archive / suppress
// strictly via `derived_artifact_support_edges` (zero prose or regex scraping):
// - Preserves conclusions backed by >= 1 remaining active unsuppressed memory
//   in every required support group.
// - Invalidates LivingSynthesis lines, PersonalWiki compiled blocks/seed pages,
//   Playbook proposals & sole-basis evolved versions, unaccepted proposed
//   commitments, and PreferenceRecorder trial counters when sole basis vanishes.
// - Touches ZERO human-authored Dynamic Note / Wiki blocks.
// ============================================================================

export interface RetractionCascadeNotePort {
  listNotes(opts?: ListNotesOptions): NoteDocument[];
  applyEdits(noteId: string, input: ApplyNoteEditsInput): NoteDocument;
  deleteNote?(noteId: string, spaceId?: string): { deleted: boolean } | boolean;
}

export interface MemoryRetractionCascadeDeps {
  readonly cognitionDb?: DatabaseSync;
  readonly memoryStore: MemoryProjectionStore;
  readonly synthesisStore?: LivingSynthesisStore;
  readonly noteStore?: RetractionCascadeNotePort;
  readonly playbookStore?: PlaybookV2Store;
  readonly seamsStore?: SeamsEvolutionStore;
  readonly commitmentStore?: CommitmentStore;
  readonly resetPreferenceTrialCounter?: (spaceId: string, dimension?: string) => void;
  readonly strictCompartmentIds?: ReadonlySet<string>;
  readonly nowMs?: () => number;
}

export interface MemoryRetractionCascadeInput {
  readonly kind: "deleted" | "archived" | "suppressed";
  readonly compartmentId: string;
  readonly spaceId: string | null;
  readonly retractedEntries?: readonly ProjectedMemoryEntry[];
  readonly suppression?: MemorySuppression;
}

export interface MemoryRetractionCascadeResult {
  readonly recordedDistillerTombstones: number;
  readonly retiredSynthesisLineIds: string[];
  readonly preservedSynthesisLineIds: string[];
  readonly updatedWikiNoteIds: string[];
  readonly deletedOrPrunedWikiNoteIds: string[];
  readonly rejectedPlaybookProposalIds: string[];
  readonly rolledBackPlaybooks: Array<{ slug: string; fromVersion: number; toVersion: number | null }>;
  readonly rejectedSeamsProposalIds?: string[];
  readonly rolledBackSeamsTargets?: Array<{ targetId: string; fromRevision: number; toRevision: number }>;
  readonly cancelledCommitmentIds: string[];
}

function formatRecomputedWikiBlock(docTitle: string, activeMemories: readonly ProjectedMemoryEntry[]): string {
  const lines = [`[Silan 自动整理 · ${docTitle}]`];
  for (const m of activeMemories.slice(0, 12)) {
    lines.push(`- ${m.title}：${m.content.replace(/\s+/g, " ").trim().slice(0, 240)}（来源 ${m.id}）`);
  }
  return lines.join("\n");
}

export function reconcileCompiledWikiPagesOnRetraction(params: {
  readonly cognitionDb: DatabaseSync;
  readonly noteStore: RetractionCascadeNotePort;
  readonly compartmentId: string;
  readonly kind: "deleted" | "archived" | "suppressed";
  readonly strictCompartmentIds: ReadonlySet<string>;
  readonly nowMs: number;
}): { updatedWikiNoteIds: string[]; deletedOrPrunedWikiNoteIds: string[] } {
  const updatedWikiNoteIds: string[] = [];
  const deletedOrPrunedWikiNoteIds: string[] = [];
  const targetCmps = [...new Set<string>([params.compartmentId, PERSONAL_KNOWLEDGE_COMPARTMENT_ID])];

  const blockSupport = evaluateArtifactMemorySupportInDb(params.cognitionDb, {
    artifactKind: "wiki_block",
    artifactCompartmentIds: targetCmps,
    strictCompartmentIds: params.strictCompartmentIds,
  });
  if (blockSupport.size === 0) {
    return { updatedWikiNoteIds, deletedOrPrunedWikiNoteIds };
  }

  for (const cmpId of targetCmps) {
    let wikiDocs: NoteDocument[] = [];
    try {
      wikiDocs = params.noteStore.listNotes({ pageKind: "wiki", compartmentId: cmpId });
    } catch {
      continue;
    }
    for (const doc of wikiDocs) {
      if (doc.wikiStatus === "archived") continue;
      const compiledBlocks = doc.blocks.filter(
        (b) =>
          b.author === "silan" &&
          b.kind !== "heading" &&
          typeof b.attribution.sourceRef === "string" &&
          b.attribution.sourceRef.startsWith(WIKI_COMPILED_SOURCE_REF_PREFIX),
      );
      if (compiledBlocks.length === 0) continue;

      let docChanged = false;
      let docDeleted = false;

      for (const blk of compiledBlocks) {
        const artifactId = `${doc.id}:${blk.id}`;
        const support = blockSupport.get(artifactId);
        if (!support || !support.hadInactiveEdge) continue;

        if (!support.hasBrokenGroup && support.survivingMemories.length > 0) {
          const nextContent = formatRecomputedWikiBlock(doc.title, support.survivingMemories);
          if (nextContent !== blk.content) {
            params.noteStore.applyEdits(doc.id, {
              baseRevision: doc.revision,
              author: "silan",
              actorId: "silan:wiki_compiler",
              spaceId: doc.spaceId,
              nowMs: params.nowMs,
              operations: [
                {
                  op: "update",
                  blockId: blk.id,
                  content: nextContent,
                  sourceRef: blk.attribution.sourceRef ?? undefined,
                },
              ],
            });
            docChanged = true;
          }
          if (params.kind === "deleted") {
            replaceArtifactMemorySupportEdgesInDb(params.cognitionDb, {
              artifactKind: "wiki_block",
              artifactId,
              artifactSpaceId: doc.spaceId,
              artifactCompartmentId: doc.compartmentId,
              supportingEntries: support.survivingMemories,
              nowMs: params.nowMs,
            });
          }
        } else {
          deleteArtifactMemorySupportEdgesInDb(params.cognitionDb, "wiki_block", artifactId);
          const hasHumanOrCustomBlock = doc.blocks.some(
            (b) =>
              b.author === "user" ||
              !(
                typeof b.attribution.sourceRef === "string" &&
                b.attribution.sourceRef.startsWith(WIKI_COMPILED_SOURCE_REF_PREFIX)
              ),
          );
          if (!hasHumanOrCustomBlock && typeof params.noteStore.deleteNote === "function") {
            const delRes = params.noteStore.deleteNote(doc.id, doc.spaceId);
            const deleted = typeof delRes === "boolean" ? delRes : delRes.deleted;
            if (deleted) {
              deletedOrPrunedWikiNoteIds.push(doc.id);
              docDeleted = true;
              break;
            }
          }
          params.noteStore.applyEdits(doc.id, {
            baseRevision: doc.revision,
            author: "silan",
            actorId: "silan:wiki_compiler",
            spaceId: doc.spaceId,
            ...(!hasHumanOrCustomBlock ? { wikiStatus: "archived" as const } : {}),
            nowMs: params.nowMs,
            operations: [{ op: "delete", blockId: blk.id }],
          });
          deletedOrPrunedWikiNoteIds.push(doc.id);
          docDeleted = true;
          break;
        }
      }

      if (docChanged && !docDeleted) {
        updatedWikiNoteIds.push(doc.id);
      }
    }
  }

  return { updatedWikiNoteIds, deletedOrPrunedWikiNoteIds };
}

export function reconcileDerivedArtifactsAfterMemoryRetraction(
  deps: MemoryRetractionCascadeDeps,
  input: MemoryRetractionCascadeInput,
): MemoryRetractionCascadeResult {
  const now = deps.nowMs?.() ?? Date.now();
  const cogDb = deps.cognitionDb ?? deps.memoryStore.getDatabase();
  const strictCmps = deps.strictCompartmentIds ?? new Set<string>();
  const retractedEntries = input.retractedEntries ?? [];

  // 1. Non-resurrection distiller tombstones on explicit memory delete (0 plaintext stored)
  let recordedDistillerTombstones = 0;
  if (input.kind === "deleted" && retractedEntries.length > 0) {
    recordedDistillerTombstones = recordRetractedDistillerSourceFactsInDb(cogDb, retractedEntries, now);
  }

  // 2. PreferenceRecorder in-memory trial counter reset via structured `dimension:<dim>` tags
  if (input.spaceId && deps.resetPreferenceTrialCounter) {
    let matchedPrefDim = false;
    for (const entry of retractedEntries) {
      const dim = extractPreferenceDimensionFromTags(entry.tags);
      if (dim) {
        deps.resetPreferenceTrialCounter(input.spaceId, dim);
        matchedPrefDim = true;
      }
    }
    if (!matchedPrefDim && input.suppression) {
      deps.resetPreferenceTrialCounter(input.spaceId);
    }
  }

  // 3. LivingSynthesis sole-basis retirement vs independent-source preservation (via support graph)
  const retiredSynthesisLineIds: string[] = [];
  const preservedSynthesisLineIds: string[] = [];
  if (input.spaceId && deps.synthesisStore) {
    const latest = deps.synthesisStore.getLatest(input.spaceId);
    if (latest) {
      const allLineIds: string[] = [];
      for (const sec of LIVING_SYNTHESIS_SECTIONS as readonly SynthesisSectionKey[]) {
        for (const line of latest[sec]) allLineIds.push(line.id);
      }
      const lineSupport = evaluateArtifactMemorySupportInDb(cogDb, {
        artifactKind: "synthesis_line",
        artifactIds: allLineIds,
        artifactSpaceId: input.spaceId,
        strictCompartmentIds: strictCmps,
      });

      const ops: SynthesisRevisionOp[] = [];
      const retiredToPurge: string[] = [];
      for (const sec of LIVING_SYNTHESIS_SECTIONS as readonly SynthesisSectionKey[]) {
        for (const line of latest[sec]) {
          const support = lineSupport.get(line.id);
          if (!support || !support.hadInactiveEdge) continue;

          if (!support.hasBrokenGroup && support.survivingMemories.length > 0) {
            preservedSynthesisLineIds.push(line.id);
            const stillHasValidQuote = support.survivingMemories.some(
              (m) => m.evidenceQuote.slice(0, 500) === line.evidenceQuote,
            );
            if (!stillHasValidQuote) {
              ops.push({
                op: "update",
                section: sec,
                lineId: line.id,
                expectedLineHash: line.lineHash,
                text: line.text,
                evidenceQuote: support.survivingMemories[0]!.evidenceQuote.slice(0, 500),
                humanStated: line.humanStated,
                explicitHumanOverride: true,
              });
            }
            continue;
          }

          retiredSynthesisLineIds.push(line.id);
          retiredToPurge.push(line.id);
          ops.push({
            op: "retire",
            section: sec,
            lineId: line.id,
            expectedLineHash: line.lineHash,
            explicitHumanOverride: true,
            reason: `Sole supporting memory ${input.kind}`,
          });
        }
      }
      if (ops.length > 0) {
        const revised = reviseSynthesis(latest, {
          expectedBaseRevision: latest.revision,
          nowMs: now,
          maxRetirementRatio: 1.0,
          operations: ops,
        });
        deps.synthesisStore.save(revised.synthesis);
        for (const retiredId of retiredToPurge) {
          deleteArtifactMemorySupportEdgesInDb(cogDb, "synthesis_line", retiredId);
        }
      }
    }
  }

  // 4. PersonalWiki compiled blocks & sole-basis seed pages (via support graph, 0 human blocks touched)
  let updatedWikiNoteIds: string[] = [];
  let deletedOrPrunedWikiNoteIds: string[] = [];
  if (deps.noteStore) {
    const wikiRes = reconcileCompiledWikiPagesOnRetraction({
      cognitionDb: cogDb,
      noteStore: deps.noteStore,
      compartmentId: input.compartmentId,
      kind: input.kind,
      strictCompartmentIds: strictCmps,
      nowMs: now,
    });
    updatedWikiNoteIds = wikiRes.updatedWikiNoteIds;
    deletedOrPrunedWikiNoteIds = wikiRes.deletedOrPrunedWikiNoteIds;
  }

  // 5. Playbook derived proposals & active versions (via support graph)
  let rejectedPlaybookProposalIds: string[] = [];
  let rolledBackPlaybooks: Array<{ slug: string; fromVersion: number; toVersion: number | null }> = [];
  if (input.spaceId && deps.playbookStore) {
    const pbRes = deps.playbookStore.reconcileRetractedMemoryEvidence({
      spaceId: input.spaceId,
      strictCompartmentIds: strictCmps,
      nowMs: now,
    });
    rejectedPlaybookProposalIds = pbRes.rejectedProposalIds;
    rolledBackPlaybooks = pbRes.rolledBackPlaybooks;
  }

  // 5b. SEAMS atomic soft-harness proposals & active revisions (via support graph, including global `spaceId === null` retractions)
  let rejectedSeamsProposalIds: string[] = [];
  let rolledBackSeamsTargets: Array<{ targetId: string; fromRevision: number; toRevision: number }> = [];
  const hasSeamsTable = Boolean(
    cogDb
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'seams_active_revisions'`)
      .get(),
  );
  const activeSeamsStore =
    deps.seamsStore ?? (hasSeamsTable ? new SeamsEvolutionStore({ db: cogDb, nowMs: () => now }) : null);
  if (activeSeamsStore) {
    const targetSpaceIds = new Set<string>();
    if (input.spaceId) {
      targetSpaceIds.add(input.spaceId);
    } else if (
      cogDb
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'derived_artifact_support_edges'`)
        .get()
    ) {
      const spaceRows = cogDb
        .prepare(
          `SELECT DISTINCT artifact_space_id FROM derived_artifact_support_edges
           WHERE artifact_kind IN ('seams_proposal', 'seams_revision') AND artifact_space_id IS NOT NULL`,
        )
        .all() as Array<{ artifact_space_id: string }>;
      for (const r of spaceRows) targetSpaceIds.add(r.artifact_space_id);
    }
    for (const spId of targetSpaceIds) {
      const seamsRes = activeSeamsStore.reconcileRetractedMemoryEvidence({
        spaceId: spId,
        strictCompartmentIds: strictCmps,
        nowMs: now,
      });
      rejectedSeamsProposalIds.push(...seamsRes.rejectedProposalIds);
      rolledBackSeamsTargets.push(...seamsRes.rolledBackTargets);
    }
  }
  const cancelledCommitmentIds: string[] = [];
  if (input.spaceId && deps.commitmentStore) {
    const openProposed = deps.commitmentStore.listCommitments({ spaceId: input.spaceId, status: "proposed" });
    if (openProposed.length > 0) {
      const cmtSupport = evaluateArtifactMemorySupportInDb(cogDb, {
        artifactKind: "proposed_commitment",
        artifactIds: openProposed.map((c) => c.id),
        artifactSpaceId: input.spaceId,
        strictCompartmentIds: strictCmps,
      });
      const compiledSups = input.suppression ? loadCompiledSuppressions(cogDb) : [];

      for (const cmt of openProposed) {
        const hitBrokenEdge = cmtSupport.get(cmt.id)?.hasBrokenGroup === true;
        const hitSuppression =
          compiledSups.length > 0 &&
          matchesCompiledSuppression(
            compiledSups,
            {
              compartmentId: cmt.compartmentId,
              scope: "space",
              spaceId: cmt.spaceId,
              conversationId: null,
              botId: null,
              provenance: "inferred",
              title: cmt.title,
              content: cmt.description ?? cmt.title,
              evidenceQuote: cmt.description ?? cmt.title,
              tags: [],
            },
            strictCmps,
          ) !== null;
        if (!hitBrokenEdge && !hitSuppression) continue;
        try {
          deps.commitmentStore.transitionStatus(cmt.id, "cancelled", { spaceId: input.spaceId, nowMs: now });
          deleteArtifactMemorySupportEdgesInDb(cogDb, "proposed_commitment", cmt.id);
          cancelledCommitmentIds.push(cmt.id);
        } catch {
          // Ignore already-transitioned commitments
        }
      }
    }
  }

  // 7. Prune edges referencing permanently deleted memory lineages after all dependents reconciled
  if (input.kind === "deleted" && retractedEntries.length > 0) {
    pruneDeletedMemorySupportEdgesInDb(
      cogDb,
      retractedEntries.map((e) => e.id),
      retractedEntries.map((e) => e.lineageId),
    );
  }

  return {
    recordedDistillerTombstones,
    retiredSynthesisLineIds,
    preservedSynthesisLineIds,
    updatedWikiNoteIds,
    deletedOrPrunedWikiNoteIds,
    rejectedPlaybookProposalIds,
    rolledBackPlaybooks,
    rejectedSeamsProposalIds,
    rolledBackSeamsTargets,
    cancelledCommitmentIds,
  };
}
