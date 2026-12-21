import type { NoteDocument } from "./v03-cognition.ts";
import type {
  DailyCalendarMonthSummary,
  DailyDateKey,
  DailyMonthKey,
  DailySnapshot,
  DetectEmbeddingsResult,
  HybridMemorySearchInput,
  HybridMemorySearchResult,
  ModelCapabilityType,
  ModelCatalogDocument,
  MountRecommendation,
  NoteBacklinkSummary,
  NoteMountScope,
  NoteOwnershipMode,
  NoteSpaceMount,
  NoteWikiLink,
  WikiPageStatus,
} from "./v055-memory-wiki.ts";

// ============================================================================
// Pure Cross-Lane Adapter Ports (zero node:sqlite; enables disjoint parallelism)
// ============================================================================

export interface WikiNoteStoragePort {
  findWikiPageBySlug(slug: string, opts?: { compartmentId?: string }): NoteDocument | null;
  listWikiPages(opts?: {
    compartmentId?: string;
    spaceId?: string;
    status?: WikiPageStatus;
    query?: string;
    excludedCompartmentIds?: readonly string[];
  }): NoteDocument[];
  createWikiPage(input: {
    title: string;
    canonicalSlug: string;
    compartmentId: string;
    spaceId: string;
    ownershipMode: NoteOwnershipMode;
    wikiStatus: WikiPageStatus;
    aliases?: readonly string[];
    tags?: readonly string[];
    actorId: string;
    blocks: ReadonlyArray<{
      id?: string;
      kind: "heading" | "paragraph" | "list" | "quote";
      headingLevel?: number | null;
      content: string;
      sourceRef?: string;
    }>;
    nowMs?: number;
  }): NoteDocument;
  registerBlockSourceCompartments(noteId: string, blockId: string, sourceCompartmentIds: readonly string[]): void;
  listBacklinks(noteId: string, opts?: { excludedCompartmentIds?: readonly string[] }): NoteBacklinkSummary;
  listAllWikiLinks(opts?: { compartmentId?: string; excludedCompartmentIds?: readonly string[] }): NoteWikiLink[];
  deleteNoteIfUntouched(noteId: string, expectedRevision: number): boolean;
}

export interface TodayNoteRoutePort {
  getDailyCalendarMonth(params: {
    month: DailyMonthKey;
    excludedCompartmentIds?: readonly string[];
    excludedBotIds?: readonly string[];
    includeArchived?: boolean;
  }): DailyCalendarMonthSummary;
  getDailySnapshot(params: {
    date: DailyDateKey;
    ensureNote?: boolean;
    actorId: string;
    excludedCompartmentIds?: readonly string[];
    excludedBotIds?: readonly string[];
  }): DailySnapshot;
  upsertDailyNote(params: {
    date: DailyDateKey;
    actorId: string;
    author: "user" | "silan" | "persona";
    baseRevision?: number;
    title?: string;
    markdown?: string;
    blocks?: ReadonlyArray<{
      id?: string;
      kind: "heading" | "paragraph" | "list" | "code" | "quote" | "table" | "divider" | "surface";
      headingLevel?: number | null;
      content: string;
      sourceRef?: string;
    }>;
    tags?: readonly string[];
    nowMs?: number;
  }): NoteDocument;
}

export interface NoteMountRoutePort {
  listMounts(noteId: string): { ownershipMode: NoteOwnershipMode; mounts: NoteSpaceMount[] } | null;
  replaceMounts(params: {
    noteId: string;
    mounts: ReadonlyArray<{
      spaceId: string;
      spaceCompartmentId: string;
      mountScope: NoteMountScope;
      blockId?: string;
    }>;
    mountedBy: string;
    nowMs?: number;
  }): NoteSpaceMount[];
  recommendMounts(params: {
    noteId: string;
    candidateSpaces: ReadonlyArray<{
      id: string;
      name: string;
      description?: string;
      tags: readonly string[];
      compartmentId: string;
    }>;
    limit?: number;
  }): MountRecommendation[];
  createSharedSpaceSnapshot(params: {
    sourceNoteId: string;
    targetSpaceId: string;
    targetCompartmentId: string;
    actorId: string;
    sanitizedBlocks?: ReadonlyArray<{
      kind: "heading" | "paragraph" | "list" | "code" | "quote" | "table" | "divider" | "surface";
      headingLevel?: number | null;
      content: string;
    }>;
    nowMs?: number;
  }): NoteDocument;
}

export interface ModelCatalogRoutePort {
  getCatalog(modelType?: ModelCapabilityType): ModelCatalogDocument;
  detectEmbeddings(params: {
    baseUrl: string;
    apiFormat: "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
    apiKey?: string;
    probeUnknownDims?: boolean;
    signal?: AbortSignal;
  }): Promise<DetectEmbeddingsResult>;
}

export interface HybridMemoryRoutePort {
  searchHybrid(
    params: HybridMemorySearchInput & {
      actorId: string;
      strictCompartmentId?: string | null;
      excludedCompartmentIds?: readonly string[];
      excludedBotIds?: readonly string[];
      includeAllBots?: boolean;
      shareOwnPrivateInSpaces?: boolean;
      grantedMemoryIds?: readonly string[];
      grantedCompartmentIds?: readonly string[];
    },
  ): HybridMemorySearchResult;
}
