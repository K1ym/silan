import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
  recoverIncompleteBatchCoEdits,
  type S2BatchSagaBackend,
} from "../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2SuspendedFiberStateSchema,
  attenuateBotCapPreset,
  type BatchCoEditManifest,
  type Bot,
  type DaemonEventType,
  type Space,
} from "../../../packages/contracts/src/index.ts";
import type { CapToken, Microkernel, Right } from "../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../packages/memory/src/index.ts";
import {
  applyEditOperationsToBlocks,
  formatNoteBlockMarkdown,
  NoteNotFoundError,
  RevisionConflictError,
  type NoteBlock,
} from "../../../packages/notes/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
} from "../../../packages/ports/src/effects/index.ts";
import {
  PlainFolderPort,
  PreStateMismatchError,
} from "../../../packages/ports/src/fs/index.ts";
import {
  scrubSecretPatterns,
  secureDeleteFile,
  type OutboundLeakFirewall,
  type OutputRedactor,
} from "../../../packages/secrets/src/index.ts";
import { computeSpaceMandateFingerprint } from "./routes-trust-cells.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";
import type { DaemonStore } from "./store.ts";
import type { ActiveS2RunAbort, DaemonAuthContext, DaemonRouterDeps } from "./types.ts";

export const S2_CONFIRM_PROGRAM_HASH = crypto
  .createHash("sha256")
  .update("silan:s2:confirmation:v1")
  .digest("hex");

const spaceBatchQueues = new Map<string, Promise<void>>();

/** Serializes concurrent S2 batch co-edit, resume, and undo mutations within the same Space. */
export async function withSpaceBatchMutex<T>(spaceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = spaceBatchQueues.get(spaceId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.catch(() => {}).then(() => current);
  spaceBatchQueues.set(spaceId, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (spaceBatchQueues.get(spaceId) === chained) {
      spaceBatchQueues.delete(spaceId);
    }
  }
}

export function abortS2RunsForTarget(
  aborts: Map<string, ActiveS2RunAbort> | undefined,
  target: { spaceId?: string; botId?: string },
  reason: string,
): void {
  if (!aborts) return;
  if (target.spaceId === undefined && target.botId === undefined) return;
  for (const entry of aborts.values()) {
    const matchSpace = target.spaceId === undefined || entry.spaceId === target.spaceId;
    const matchBot = target.botId === undefined || entry.botId === target.botId;
    if (matchSpace && matchBot) {
      entry.steerQueue?.close();
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(new Error(reason));
      }
    }
  }
}

export function mintSpaceS2Cap(params: {
  deps: DaemonRouterDeps;
  spaceId: string | null;
  compartmentId: string;
  subject: string;
  allowedRights: readonly Right[];
  allowFileWrite?: boolean;
  ttlMs?: number;
}): CapToken {
  const bootNow = params.deps.kernel.clock.bootNowMs();
  const ttl = Math.max(30_000, params.ttlMs ?? 10 * 60_000);
  const rights = new Set<Right>(params.allowedRights);
  rights.add("ReadPlain");
  if (params.spaceId === null) rights.delete("Commit");
  const canWriteFiles = rights.has("Commit") && (params.allowFileWrite ?? true) && params.spaceId !== null;
  const target = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;
  return {
    id: `cap_s2_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "daemon-s2",
    subject: params.subject,
    compartment: params.compartmentId,
    allowedActions: [
      ...[...rights].map((right) => ({ right, target, purpose: "*", worldScope: "real" as const })),
      ...(canWriteFiles ? [{ right: "Commit" as const, target: "*", purpose: "file_write", worldScope: "real" as const }] : []),
    ],
    issuedEpoch: params.deps.kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + ttl,
    kekExpiresBootMs: bootNow + ttl,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export function createS2FolderPort(deps: DaemonRouterDeps, space: Space): PlainFolderPort {
  deps.kernel.getActiveKekBuffer(space.compartmentId);
  if (space.mountedFolders.length === 0) {
    throw new Error(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
  }
  return new PlainFolderPort({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    mountedFolders: space.mountedFolders,
    secretsDir: deps.kekManager.secretsDir,
    nowMs: deps.nowMs,
  });
}

function resolveMountRootForPath(mountedFolders: readonly string[], canonicalPath: string): string {
  for (const m of mountedFolders) {
    const prefix = m.endsWith(path.sep) ? m : `${m}${path.sep}`;
    if (canonicalPath === m || canonicalPath.startsWith(prefix)) return m;
  }
  return mountedFolders[0] ?? path.dirname(canonicalPath);
}

function renderBlocksForDiff(title: string, blocks: readonly NoteBlock[]): string {
  const body = blocks.map((b) => formatNoteBlockMarkdown(b, { includeAnchors: false })).join("\n\n");
  return `# ${title}\n\n${body}\n`;
}

export interface CreateS2BackendParams {
  deps: DaemonRouterDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  bot?: Bot | null;
  actorId: string;
  actorScope?: string;
  runId: string | null;
  memoryCtx?: MemoryAccessContext;
  redactor?: OutputRedactor;
  leakFirewall?: OutboundLeakFirewall;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  onBeforeMutatingEffect?: (effectRef: string) => void;
}

const SHREDDED_S2_FIBER_META_PREFIX = "shredded_s2_fiber_sha256:";

function hashS2FiberId(spaceId: string, fiberId: string): string {
  return crypto.createHash("sha256").update(`${spaceId}:${fiberId}`).digest("hex");
}

export function isS2FiberShredded(store: DaemonStore, spaceId: string, fiberId: string): boolean {
  const row = store
    .getDatabase()
    .prepare(`SELECT 1 AS found FROM daemon_meta WHERE key = ?`)
    .get(`${SHREDDED_S2_FIBER_META_PREFIX}${hashS2FiberId(spaceId, fiberId)}`) as { found: number } | undefined;
  return Boolean(row?.found);
}

export function createS2BatchSagaBackend(
  params: CreateS2BackendParams & { space: Space },
): S2BatchSagaBackend {
  const { deps, auth, space, bot, actorId, runId } = params;
  const noteAuthor: "silan" | "persona" = bot || !auth.isHuman ? "persona" : "silan";
  const actorScope =
    params.actorScope ??
    (bot ? `bot:${bot.id}` : auth.isHuman ? "silan:brain" : `agent:${auth.principal?.trim() || "unknown"}`);
  const isShared = space.spaceKind === "shared";
  const firewall =
    params.leakFirewall ??
    (isShared || !auth.isHuman ? deps.getLeakFirewallForSpace(space.id) : deps.getLeakFirewallForAuth(auth));
  const fallbackRedactor =
    isShared || !auth.isHuman ? deps.getRedactorForSpace(space.id) : deps.getRedactorForAuth(auth);
  const redactor = isShared
    ? (params.redactor ?? fallbackRedactor)
    : params.redactor && (params.redactor.size() > 0 || fallbackRedactor.size() === 0)
      ? params.redactor
      : fallbackRedactor;
  const getPort = () => createS2FolderPort(deps, space);

  return {
    spaceId: space.id,
    compartmentId: space.compartmentId,
    kekId: space.compartmentId,
    actorScope,
    noteAuthor,
    actorId,
    botId: bot?.id ?? null,
    botCompartmentId: bot?.compartmentId ?? null,
    runId,
    authorityEpoch: () => deps.kernel.getAuthorityEpoch(),
    mandateFingerprint: () => computeSpaceMandateFingerprint(deps.store, space.id),
    prestateBudgetBytes: () => deps.prestateBudgetBytes ?? S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
    validateRunBasis: () => {
      if (isSpaceCompartmentShredded(deps, space)) return { ok: false, reason: "compartment_shredded" };
      const liveSpace = deps.store.getSpace(space.id);
      if (!liveSpace || liveSpace.lifecycleState === "archived") return { ok: false, reason: "space_archived" };
      if (params.validateRunBasis) return params.validateRunBasis();
      return { ok: true };
    },
    validateOriginatingActor: ({ botId, botCompartmentId, filesCount }) => {
      if (botCompartmentId && isCompartmentShreddedAnywhere(deps, botCompartmentId)) {
        return { ok: false, shredded: true, reason: `bot compartment '${botCompartmentId}' was crypto-shredded` };
      }
      if (!botId) return { ok: true };
      const curBot = deps.store.bots.getBot(botId);
      if (!curBot) return { ok: false, shredded: false, reason: `BotNotFound: '${botId}'` };
      if (isBotCompartmentShredded(deps, curBot)) {
        return { ok: false, shredded: true, reason: `bot '${botId}' was crypto-shredded` };
      }
      if (curBot.lifecycleState === "archived") {
        return { ok: false, shredded: false, reason: `BotArchived: '${botId}'` };
      }
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === curBot.id);
      if (!mount || mount.status !== "active") {
        return { ok: false, shredded: false, reason: `BotNotActiveInSpace: '${botId}'` };
      }
      const effCap = attenuateBotCapPreset(curBot.capPreset, mount.capCeiling);
      if (!effCap.allowedRights.includes("Commit") || (filesCount > 0 && !effCap.allowFileWrite)) {
        return { ok: false, shredded: false, reason: `CapCeilingDenied: bot '${botId}' no longer holds required write capability` };
      }
      return { ok: true };
    },
    redactDiffText: (diff) => scrubSecretPatterns(redactor.size() > 0 ? redactor.redactText(diff) : diff),
    withSpaceBatchMutex: (fn) => withSpaceBatchMutex(space.id, fn),
    async preflightFile(patch) {
      const port = getPort();
      const mounts = port.getMountedFolders();
      const baseDir = mounts[0]!;
      const resolvedInput = path.isAbsolute(patch.path) ? patch.path : path.resolve(baseDir, patch.path);
      let currentExisted = false;
      let currentContent = "";
      let currentSha256: string | null = null;
      let canonicalPath = resolvedInput;
      try {
        const read = port.readFile(resolvedInput);
        currentExisted = true;
        currentContent = read.text;
        currentSha256 = read.sha256;
        canonicalPath = read.path;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (!msg.includes("FileNotFound") && code !== "ENOENT") throw err;
        const absTarget = path.resolve(resolvedInput);
        let probe = absTarget;
        const tailParts: string[] = [];
        while (!fs.existsSync(probe)) {
          const parent = path.dirname(probe);
          if (parent === probe) break;
          tailParts.unshift(path.basename(probe));
          probe = parent;
        }
        const realAncestor = fs.realpathSync(probe);
        canonicalPath = tailParts.length > 0 ? path.join(realAncestor, ...tailParts) : realAncestor;
        const insideMount = mounts.some((m) => {
          const pfx = m.endsWith(path.sep) ? m : `${m}${path.sep}`;
          return canonicalPath === m || canonicalPath.startsWith(pfx);
        });
        if (!insideMount) throw new Error(`SymlinkEscapeDenied: '${patch.path}' resolves outside mounted folders`);
      }

      const preOk =
        patch.expectedPreState.existed === currentExisted &&
        (currentExisted
          ? patch.expectedPreState.sha256 === currentSha256
          : patch.expectedPreState.sha256 === null);
      if (!preOk) {
        throw new PreStateMismatchError(patch.path, patch.expectedPreState, {
          existed: currentExisted,
          sha256: currentSha256,
        });
      }

      const mountRoot = resolveMountRootForPath(mounts, canonicalPath);
      const bytesChanged = Math.max(
        Buffer.byteLength(patch.newContent, "utf8"),
        Buffer.byteLength(currentContent, "utf8"),
      );
      return { canonicalPath, mountRoot, currentExisted, currentContent, currentSha256, bytesChanged };
    },
    async preflightNote(patch, authorOverride) {
      const note = deps.noteStore.getNote(patch.noteId);
      if (!note || note.spaceId !== space.id) throw new NoteNotFoundError(patch.noteId);
      if (note.revision !== patch.baseRevision) {
        throw new RevisionConflictError({
          noteId: note.id,
          expectedRevision: patch.baseRevision,
          actualRevision: note.revision,
          conflicts: [
            {
              blockId: note.id,
              kind: "revision_stale",
              reason: `Expected revision ${patch.baseRevision}, got ${note.revision}`,
            },
          ],
        });
      }
      const previewBlocks = applyEditOperationsToBlocks({
        current: note,
        operations: patch.operations,
        callerAuthor: authorOverride?.noteAuthor ?? noteAuthor,
        callerActorId: authorOverride?.actorId ?? actorId,
        nextRevision: note.revision + 1,
        now: deps.nowMs(),
      });
      const currentRendered = renderBlocksForDiff(note.title, note.blocks);
      const previewRendered = renderBlocksForDiff(patch.title ?? note.title, previewBlocks);
      const bytesChanged = Math.max(
        Buffer.byteLength(currentRendered, "utf8"),
        Buffer.byteLength(previewRendered, "utf8"),
      );
      return { currentRevision: note.revision, currentTitle: note.title, currentRendered, previewRendered, bytesChanged };
    },
    inspectOutboundLeak(content) {
      const verdict = firewall.inspect(content);
      if (verdict.action === "block") {
        return { allowed: false, reason: verdict.findings.map((f) => f.kind).join(",") || "outbound_leak_blocked" };
      }
      return { allowed: true };
    },
    saveBatchManifest(manifest) {
      params.onBeforeMutatingEffect?.(`batch:${manifest.batchId}`);
      deps.envelopeStore.saveCompartmentArtifact(
        space.compartmentId,
        "sessions",
        `batch_${manifest.batchId}`,
        manifest,
        deps.nowMs(),
      );
    },
    loadBatchManifest(batchId) {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
        space.compartmentId,
        "sessions",
        `batch_${batchId}`,
      );
      return raw ? BatchCoEditManifestSchema.parse(raw) : undefined;
    },
    listBatchManifests() {
      const ids = deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "batch_");
      const out: BatchCoEditManifest[] = [];
      for (const id of ids) {
        try {
          const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", id);
          if (raw) out.push(BatchCoEditManifestSchema.parse(raw));
        } catch {
          continue;
        }
      }
      return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    },
    saveSuspendedFiber(state) {
      params.onBeforeMutatingEffect?.(`fiber:${state.fiberId}`);
      deps.envelopeStore.saveCompartmentArtifact(
        space.compartmentId,
        "sessions",
        `s2_fiber_${state.fiberId}`,
        state,
        deps.nowMs(),
      );
    },
    loadSuspendedFiber(fiberId) {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
        space.compartmentId,
        "sessions",
        `s2_fiber_${fiberId}`,
      );
      return raw ? S2SuspendedFiberStateSchema.parse(raw) : undefined;
    },
    isFiberShredded(fiberId) {
      return isS2FiberShredded(deps.store, space.id, fiberId);
    },
    applyNoteBatch(items) {
      params.onBeforeMutatingEffect?.(`note_batch:${items.map((i) => i.noteId).join(",")}`);
      const applied = deps.noteStore.applyBatchEdits(
        items.map((it) => ({
          noteId: it.noteId,
          input: {
            baseRevision: it.baseRevision,
            operations: it.operations,
            author: it.author,
            actorId: it.actorId,
            title: it.title,
            tags: it.tags,
          },
        })),
      );
      return applied.map((a) => a.priorSnapshot);
    },
    restoreNoteBatch(items) {
      const res = deps.noteStore.restoreBatchSnapshots(items);
      if (res.status === "Restored") {
        return { status: "Restored", restoredCount: res.restored.length };
      }
      return res;
    },
    async writeFileWithEffect(p) {
      params.onBeforeMutatingEffect?.(p.effectId);
      const port = getPort();
      const res = port.writeFile(p.path, p.content, {
        effectId: p.effectId,
        expectedPreState: p.expectedPreState,
        createParents: p.createParents,
        cap: p.cap,
        authorizedByHuman: p.authorizedByHuman,
      });
      if (res.state === "Confirmed") {
        return { effectId: res.effectId, state: "Confirmed", sha256: res.postHash };
      }
      if (res.state === "OutcomeUnknown") {
        return { effectId: res.effectId, state: "OutcomeUnknown", sha256: res.postHash };
      }
      if (res.state === "Prepared" || res.state === "Authorized") {
        try {
          deps.kernel.cancelEffect(res.effectId);
        } catch {
          // best-effort cancel before triggering Saga rollback
        }
        throw new Error(`FileEffectNotConfirmed: effect '${res.effectId}' halted in state ${res.state}`);
      }
      if (res.state === "Reconciled" && res.conflictPath) {
        try {
          const mounts = port.getMountedFolders();
          const absConflict = path.resolve(res.conflictPath);
          const insideMount = mounts.some((m) => {
            const pfx = m.endsWith(path.sep) ? m : `${m}${path.sep}`;
            return absConflict.startsWith(pfx);
          });
          if (insideMount) {
            const st = fs.lstatSync(absConflict);
            if (!st.isSymbolicLink() && st.isFile()) fs.unlinkSync(absConflict);
          }
        } catch {
          // best-effort cleanup of Ring-0 ConflictDraft aborted batch payload
        }
      }
      throw new Error(
        `FileEffectReconciledNotConfirmed: effect '${res.effectId}' settled as ${res.state} (${res.outcomeDetail ?? "aborted"})`,
      );
    },
    async undoFileEffect(effectId) {
      const port = getPort();
      const res = port.undoFileEffect(effectId, { authorizedByHuman: true });
      if (res.status === "Undone") return { status: "Undone" };
      if (res.status === "ConflictPreservedUserEdit") {
        return { status: "ConflictPreservedUserEdit", conflictPath: res.conflictPath };
      }
      throw new Error(`UndoPendingApproval: effect '${effectId}' requires explicit approval`);
    },
    getKernelEffectState(effectId) {
      const eff = deps.kernel.getEffect(effectId);
      return typeof eff?.state === "string" ? eff.state : undefined;
    },
    emitDaemonEvent(type, payload) {
      const enrichedPayload =
        bot && !("botId" in payload)
          ? { ...payload, botId: bot.id, botCompartmentId: bot.compartmentId }
          : payload;
      deps.store.emitEvent({
        type: type as DaemonEventType,
        spaceId: space.id,
        entityId: String(payload.batchId ?? payload.fiberId ?? space.id),
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: enrichedPayload,
      });
    },
    nowMs: deps.nowMs,
  };
}

/**
 * Quiescent daemon-startup Saga recovery across all non-shredded active Spaces.
 * MUST be invoked ONLY at startup right after `kernel.reconcileFileEffects()`.
 */
export async function recoverIncompleteS2BatchesOnStartup(deps: DaemonRouterDeps): Promise<
  Array<{ spaceId: string; batchId: string; fromStatus: string; toStatus: string }>
> {
  const results: Array<{ spaceId: string; batchId: string; fromStatus: string; toStatus: string }> = [];
  const systemAuth: DaemonAuthContext = { ok: true, principal: "daemon:startup", isHuman: true };
  for (const space of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, space)) continue;
    try {
      const backend = createS2BatchSagaBackend({
        deps,
        auth: systemAuth,
        space,
        actorId: "daemon:startup",
        runId: null,
      });
      const recovered = await recoverIncompleteBatchCoEdits({ backend, kernel: deps.kernel });
      for (const r of recovered) results.push({ spaceId: space.id, ...r });
    } catch {
      continue;
    }
  }
  return results;
}

/**
 * Securely wipes Space-scoped `batch_*.enc.json` and `s2_fiber_*.enc.json` session artifacts owned
 * by a crypto-shredded Bot, records zero-identity hashed fiber tombstones for 410 enforcement, and
 * returns all purged entity IDs so caller purges Bot-authored `daemon_events` (`RT-B3`, `RT2-B3`).
 */
export function purgeBotOwnedSpaceS2Artifacts(params: {
  dataDir: string;
  kernel: Microkernel;
  store: DaemonStore;
  botId: string;
  botCompartmentId: string;
}): { purgedCount: number; purgedEntityIds: string[] } {
  const envStore = new CompartmentEnvelopeStore({ dataDir: params.dataDir, kernel: params.kernel });
  const artifactsRoot = path.join(path.resolve(params.dataDir), "artifacts");
  const purgedEntityIds = new Set<string>();
  const purgedFiberKeys = new Set<string>();
  let deleted = 0;
  for (const space of params.store.listSpaces({ includeArchived: true })) {
    const cmp = space.compartmentId;
    try {
      assertArtifactsDirIntegrity(params.dataDir, cmp);
    } catch {
      continue;
    }
    for (const prefix of ["batch_", "s2_fiber_"]) {
      let ids: string[];
      try {
        ids = envStore.listCompartmentArtifactIds(cmp, "sessions", prefix);
      } catch {
        continue;
      }
      for (const id of ids) {
        try {
          const obj = envStore.loadCompartmentArtifact<Record<string, unknown>>(cmp, "sessions", id);
          if (!obj) continue;
          const own = obj.ownership as { ownerBotId?: string | null } | undefined;
          const matchesBot =
            own?.ownerBotId === params.botId ||
            obj.botId === params.botId ||
            obj.botCompartmentId === params.botCompartmentId;
          if (!matchesBot) continue;
          if (typeof obj.batchId === "string" && obj.batchId.length > 0) purgedEntityIds.add(obj.batchId);
          if (typeof obj.fiberId === "string" && obj.fiberId.length > 0) {
            purgedEntityIds.add(obj.fiberId);
            purgedFiberKeys.add(`${SHREDDED_S2_FIBER_META_PREFIX}${hashS2FiberId(space.id, obj.fiberId)}`);
          }
          const filePath = path.join(artifactsRoot, cmp, "sessions", `${id}.enc.json`);
          const st = fs.lstatSync(filePath);
          if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1) {
            if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(filePath, 0o600);
            secureDeleteFile(filePath);
            deleted += 1;
          } else if (st.isSymbolicLink() || st.isFile()) {
            fs.unlinkSync(filePath);
            deleted += 1;
          }
        } catch {
          continue;
        }
      }
    }
  }
  if (purgedFiberKeys.size > 0) {
    const stmt = params.store.getDatabase().prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, '1')`);
    for (const key of purgedFiberKeys) {
      stmt.run(key);
    }
  }
  return { purgedCount: deleted, purgedEntityIds: [...purgedEntityIds] };
}
