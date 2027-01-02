import { z } from "zod";
import {
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SYSTEM_TAG,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { CompartmentEnvelopeStore } from "../../../../packages/ports/src/effects/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";
import { isPersonalChatSpaceAlias } from "./space-instructions.ts";

export type ContextSpaceLookupDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<Pick<AuthSecurityDeps, "kekManager">>;

const PersistedContextSpaceBindingSchema = z
  .object({
    version: z.literal(1),
    spaceId: z.string().trim().min(1).max(200),
    contextSpaceId: z.string().trim().min(1).max(200),
    createdAtMs: z.number().int().nonnegative(),
  })
  .strict();

export function isPersonalInboxSpace(space: Pick<Space, "id" | "tags"> | null | undefined): boolean {
  if (!space) return false;
  return space.id === PERSONAL_INBOX_SPACE_ID || space.tags.includes(PERSONAL_INBOX_SYSTEM_TAG);
}

export function isActiveUserContextSpace(deps: ContextSpaceLookupDeps, candidate: Space | null | undefined): candidate is Space {
  if (!candidate) return false;
  if (isPersonalInboxSpace(candidate)) return false;
  if (candidate.lifecycleState !== "active" || candidate.status !== "active" || candidate.archivedAtMs !== null) {
    return false;
  }
  if (isSpaceCompartmentShredded(deps, candidate)) return false;
  return true;
}

/**
 * Resolves `body.contextSpaceId` for unified `spc_personal_inbox` conversations (`P0-1` & `P0-3`):
 * - `contextSpace`: any active, non-archived, non-shredded user Space (`preferredDestinationSpaceId` for `note_create`/`canvas_create`).
 * - `personalContextSpace`: populated strictly when `contextSpace.spaceKind === "personal"` (binds `mountedFolders` & Space notes).
 */
export function resolveUnifiedTurnContextSpace(
  deps: ContextSpaceLookupDeps,
  auth: DaemonAuthContext,
  turnSpace: Space,
  rawContextSpaceId: string | null | undefined,
): { readonly contextSpace: Space | null; readonly personalContextSpace: Space | null } {
  if (!isPersonalInboxSpace(turnSpace) || !isUnrestrictedHuman(auth) || typeof rawContextSpaceId !== "string") {
    return { contextSpace: null, personalContextSpace: null };
  }
  const trimmed = rawContextSpaceId.trim();
  if (!trimmed || isPersonalChatSpaceAlias(trimmed)) {
    return { contextSpace: null, personalContextSpace: null };
  }
  const candidate = deps.store.getSpace(trimmed);
  if (!isActiveUserContextSpace(deps, candidate)) {
    return { contextSpace: null, personalContextSpace: null };
  }
  deps.kekManager?.ensureCompartmentKek(deps.kernel, candidate.compartmentId);
  return {
    contextSpace: candidate,
    personalContextSpace: candidate.spaceKind === "personal" ? candidate : null,
  };
}

/**
 * Live re-verification of a bound personal `contextSpaceId` during tool execution, 2PC fiber resume, or recovery.
 */
export function resolveLivePersonalContextSpace(
  deps: ContextSpaceLookupDeps,
  turnSpace: Space | null | undefined,
  contextSpaceId: string | null | undefined,
): {
  readonly ok: boolean;
  readonly space: Space | null;
  readonly shredded: boolean;
  readonly reason?: string;
} {
  if (!turnSpace || !isPersonalInboxSpace(turnSpace) || !contextSpaceId) {
    return { ok: true, space: null, shredded: false };
  }
  const trimmed = contextSpaceId.trim();
  if (!trimmed || isPersonalChatSpaceAlias(trimmed)) {
    return { ok: true, space: null, shredded: false };
  }
  const candidate = deps.store.getSpace(trimmed);
  if (!candidate) {
    return { ok: false, space: null, shredded: false, reason: "context_space_not_found" };
  }
  if (isSpaceCompartmentShredded(deps, candidate) || isCompartmentShreddedAnywhere(deps, candidate.compartmentId)) {
    return { ok: false, space: null, shredded: true, reason: "compartment_shredded" };
  }
  if (
    isPersonalInboxSpace(candidate) ||
    candidate.spaceKind !== "personal" ||
    candidate.lifecycleState !== "active" ||
    candidate.status !== "active" ||
    candidate.archivedAtMs !== null
  ) {
    return { ok: false, space: null, shredded: false, reason: "context_space_inactive" };
  }
  deps.kekManager?.ensureCompartmentKek(deps.kernel, candidate.compartmentId);
  return { ok: true, space: candidate, shredded: false };
}

export function saveFiberContextSpaceBinding(params: {
  readonly envelopeStore: CompartmentEnvelopeStore;
  readonly compartmentId: string;
  readonly spaceId: string;
  readonly fiberId: string;
  readonly contextSpaceId: string;
  readonly nowMs: number;
}): void {
  const payload = PersistedContextSpaceBindingSchema.parse({
    version: 1,
    spaceId: params.spaceId,
    contextSpaceId: params.contextSpaceId,
    createdAtMs: params.nowMs,
  });
  params.envelopeStore.saveCompartmentArtifact(
    params.compartmentId,
    "sessions",
    `s2_ctx_fiber_${params.fiberId}`,
    payload,
    params.nowMs,
  );
}

export function saveBatchContextSpaceBinding(params: {
  readonly envelopeStore: CompartmentEnvelopeStore;
  readonly compartmentId: string;
  readonly spaceId: string;
  readonly batchId: string;
  readonly contextSpaceId: string;
  readonly nowMs: number;
}): void {
  const payload = PersistedContextSpaceBindingSchema.parse({
    version: 1,
    spaceId: params.spaceId,
    contextSpaceId: params.contextSpaceId,
    createdAtMs: params.nowMs,
  });
  params.envelopeStore.saveCompartmentArtifact(
    params.compartmentId,
    "sessions",
    `s2_ctx_batch_${params.batchId}`,
    payload,
    params.nowMs,
  );
}

export function loadFiberContextSpaceId(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  spaceId: string,
  fiberId: string,
): string | null {
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "sessions", `s2_ctx_fiber_${fiberId}`);
    const parsed = raw ? PersistedContextSpaceBindingSchema.safeParse(raw) : null;
    if (parsed?.success && parsed.data.spaceId === spaceId) {
      return parsed.data.contextSpaceId;
    }
  } catch {
    // ignore missing or unreadable sidecar
  }
  return null;
}

export function loadBatchContextSpaceId(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  spaceId: string,
  batchId: string,
): string | null {
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "sessions", `s2_ctx_batch_${batchId}`);
    const parsed = raw ? PersistedContextSpaceBindingSchema.safeParse(raw) : null;
    if (parsed?.success && parsed.data.spaceId === spaceId) {
      return parsed.data.contextSpaceId;
    }
  } catch {
    // ignore missing or unreadable sidecar
  }
  return null;
}

/**
 * Re-binds a valid `spc_personal_inbox` file-write CapToken onto `targetSpace.compartmentId`
 * while preserving the caller's exact expiration ceiling and verifying BOTH compartments are active.
 */
export function rebindFileWriteCapToContextCompartment(
  kernel: Microkernel,
  baseCap: CapToken,
  targetSpace: Space,
): CapToken {
  if (baseCap.compartment === targetSpace.compartmentId) return baseCap;
  kernel.getActiveKekBuffer(baseCap.compartment);
  kernel.getActiveKekBuffer(targetSpace.compartmentId);
  const bootNow = kernel.clock.bootNowMs();
  if (baseCap.execExpiresBootMs <= bootNow || baseCap.kekExpiresBootMs <= bootNow) {
    throw new Error("CapDeadlineExpired: base capability token expired before context-space file write");
  }
  const hasFileWriteCommit = baseCap.allowedActions.some(
    (a) => a.right === "Commit" && (a.purpose === "file_write" || a.purpose === "*") && (a.target === "*" || a.target === `space:${targetSpace.id}`),
  );
  if (!hasFileWriteCommit) {
    throw new Error("CapCeilingDenied: base capability lacks file_write Commit permission");
  }
  return {
    ...baseCap,
    id: `${baseCap.id}_ctx`,
    compartment: targetSpace.compartmentId,
    allowedActions: [{ right: "Commit", target: "*", purpose: "file_write", worldScope: "real" }],
  };
}

const CLEAN_UNMOUNTED_FOLDER_NOTICE =
  "当前空间尚未连接本地文件夹，请先在空间设置中连接本地目录后再读写本地文件。";

/** Ensures raw JSON tool errors or internal stack traces for unmounted folders are never exposed directly in assistant replies. */
export function sanitizeUnmountedFolderReplyText(text: string): string {
  if (!/NoMountedFolders?/i.test(text)) return text;
  const trimmed = text.trim();
  const unwrapped = trimmed.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1").trim();
  if (unwrapped.startsWith("{") && unwrapped.endsWith("}")) {
    try {
      const parsed = JSON.parse(unwrapped) as Record<string, unknown>;
      if (typeof parsed.error === "string" && /NoMountedFolders?/i.test(parsed.error)) {
        return CLEAN_UNMOUNTED_FOLDER_NOTICE;
      }
    } catch {
      // Fall through to inline replacement
    }
  }
  const cleaned = text
    .replace(/```(?:json)?\s*\{[\s\S]*?NoMountedFolders?[\s\S]*?\}\s*```/gi, CLEAN_UNMOUNTED_FOLDER_NOTICE)
    .replace(/\{[^{}]*"error"\s*:\s*"[^"]*NoMountedFolders?[^"]*"[^{}]*\}/gi, CLEAN_UNMOUNTED_FOLDER_NOTICE)
    .replace(/NoMountedFolders?:\s*[^\n]+(?:\n\s+at\s+[^\n]+)*/gi, CLEAN_UNMOUNTED_FOLDER_NOTICE)
    .replace(/(?:\r?\n\s+at\s+[^\r\n]+)+/g, "");
  return cleaned.trim() || CLEAN_UNMOUNTED_FOLDER_NOTICE;
}
