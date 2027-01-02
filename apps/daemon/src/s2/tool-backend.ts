import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveValidAtIsoMs,
  stageOrExecuteCoEditBatch,
  type S2ToolBackend,
} from "../../../../packages/cognition/src/index.ts";
import {
  S2SuspendedFiberStateSchema,
  S2_HARD_KERNEL_CEILINGS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  attenuateBotCapPreset,
  type S2SuspendedFiberState,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { NoteNotFoundError } from "../../../../packages/notes/src/index.ts";
import { createStreamingChunkRedactor } from "../../../../packages/ports/src/model/index.ts";
import {
  computeHarnessClosureHash,
  resolveSandboxPythonCommand,
  runSandboxedScriptAsync,
  type BwrapRoBindMount,
} from "../../../../packages/sandbox/src/index.ts";
import {
  scrubSecretPatterns,
  type OutboundLeakFirewall,
  type OutputRedactor,
} from "../../../../packages/secrets/src/index.ts";
import { inspectSensitiveWritePayload } from "../security/sensitive-write-guard.ts";
import { buildSpaceActivityView, type SpaceActivityView } from "../services/space-activity.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { proposeDirectoryGrantOrRevokeConfirmation } from "../services/workspace-grants.ts";
import { resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { isCompartmentShreddedAnywhere } from "../runtime/basis.ts";
import { resolveLivePersonalContextSpace } from "./context-space.ts";
import { searchMountedSpaceFiles, validateDocSearchArgs } from "./doc-search.ts";
import { readSovereignHistoryTurnWindow, searchSovereignHistory } from "./history-search.ts";
import {
  buildS2MemoryCatalogIndex,
  collectRecentRetractedMemoryIds,
  formatStructuredMemorySearchHit,
  readS2MemoryEntryWindow,
} from "./memory-progressive-read.ts";
import { buildSpaceNodeS2Tools, getPreDiscoveredRunExtraTools } from "./node-tools-plugin.ts";
import { emitS2NoteUpdatedEvents } from "./note-events.ts";
import {
  executeSpreadsheetWrite,
  isPdfPath,
  isXlsxPath,
  readMountedOfficeDocument,
} from "./office-document-tools.ts";
import {
  checkOrSuspendWindowsRestrictedSandboxCompute,
  executeS2BotCreate,
  executeS2CanvasCreate,
  executeS2NoteCreate,
} from "./os-creation-tools.ts";
import {
  S2_CONFIRM_PROGRAM_HASH,
  abortS2RunsForTarget,
  createS2BatchSagaBackend,
  createS2FolderPort,
  mintSpaceS2Cap,
  recoverIncompleteS2BatchesOnStartup,
  resolveSpaceOwnerGrantEligible,
  scopeAuthToSpace,
  withSpaceBatchMutex,
  type CreateS2BackendParams,
} from "./saga-backend.ts";
import { saveSandboxResumeProposal } from "./sandbox-resume.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

export {
  S2_CONFIRM_PROGRAM_HASH,
  abortS2RunsForTarget,
  createS2BatchSagaBackend,
  mintSpaceS2Cap,
  recoverIncompleteS2BatchesOnStartup,
  resolveSpaceOwnerGrantEligible,
  scopeAuthToSpace,
  withSpaceBatchMutex,
  type CreateS2BackendParams,
};

export function createS2ToolBackend(params: CreateS2BackendParams): S2ToolBackend {
  const { deps, auth, space, bot, actorId, runId } = params;
  const effectiveAuth = scopeAuthToSpace(auth, space);
  const resolvedOwnerGrantEligible =
    params.ownerGrantEligible !== undefined
      ? params.ownerGrantEligible
      : resolveSpaceOwnerGrantEligible({
          deps,
          auth,
          space,
          bot,
          actorId,
          actorScope: params.actorScope,
        });
  const namedRedactor = space
    ? deps.getRedactorForSpace(space.id)
    : deps.getRedactorForAuth({ ...effectiveAuth, spaceId: null });
  const firewall =
    params.leakFirewall ??
    (space
      ? typeof deps.getLeakFirewallForSpace === "function"
        ? deps.getLeakFirewallForSpace(space.id)
        : deps.getLeakFirewallForAuth(effectiveAuth)
      : deps.getLeakFirewallForAuth(effectiveAuth));
  const redactText = (s: string) => {
    let out = namedRedactor.size() > 0 ? namedRedactor.redactText(s) : s;
    if (params.redactor && params.redactor !== namedRedactor && params.redactor.size() > 0) {
      out = params.redactor.redactText(out, { anonymous: true });
    }
    if (deps.redactor && deps.redactor !== namedRedactor && deps.redactor.size() > 0) {
      out = deps.redactor.redactText(out, { anonymous: true });
    }
    return scrubSecretPatterns(out);
  };
  const makeStreamRedactor = () => {
    const primary = createStreamingChunkRedactor(namedRedactor, {
      outboundRedactor: deps.redactor !== namedRedactor ? deps.redactor : undefined,
      scrubUnregisteredPatterns: true,
    });
    const extra =
      params.redactor && params.redactor !== namedRedactor && params.redactor !== deps.redactor
        ? createStreamingChunkRedactor(undefined, { outboundRedactor: params.redactor })
        : null;
    return {
      push: (c: string) => { const p = primary.push(c); return extra ? (p ? extra.push(p) : "") : p; },
      flush: () => { const p = primary.flush(); return extra ? `${p ? extra.push(p) : ""}${extra.flush()}` : p; },
    };
  };
  const sagaBackend = space
    ? createS2BatchSagaBackend({
        ...params,
        auth: effectiveAuth,
        ownerGrantEligible: resolvedOwnerGrantEligible,
        space,
        redactor: params.redactor,
        leakFirewall: firewall,
      })
    : null;
  const noteAuthor: "silan" | "persona" =
    bot ? "persona" : effectiveAuth.isHuman || actorId === "silan:brain" || params.actorScope === "silan:brain" ? "silan" : "persona";
  const effectivePlatform: NodeJS.Platform =
    params.platform ?? (process.env.SILAN_SANDBOX_PLATFORM_OVERRIDE === "win32" ? "win32" : process.platform);
  const effectiveActorScope =
    params.actorScope ?? (bot ? `bot:${bot.id}` : effectiveAuth.isHuman ? "silan:brain" : `agent:${effectiveAuth.principal?.trim() || "unknown"}`);
  const verifiedInitiatedBy =
    effectiveAuth.isHuman && actorId.startsWith("human:") && actorId !== "human:unknown" && actorId !== "human:anonymous"
      ? actorId
      : null;
  const requiredCtxSpaceId = params.requiredContextSpaceId ?? params.personalContextSpace?.id ?? null;
  const resolveLiveWorkspaceSpace = () => {
    if (!space) return null;
    if (requiredCtxSpaceId) {
      const liveCtx = resolveLivePersonalContextSpace(deps, space, requiredCtxSpaceId);
      if (!liveCtx.ok || !liveCtx.space) {
        if (liveCtx.shredded) {
          throw new Error(`CompartmentShredded: context space '${requiredCtxSpaceId}' was crypto-shredded`);
        }
        throw new Error(`StaleRunBasis: ${liveCtx.reason ?? "context_space_inactive"}`);
      }
      return liveCtx.space;
    }
    return deps.store.getSpace(space.id) ?? space;
  };
  const creationToolEnv = {
    deps,
    effectiveAuth,
    space,
    preferredDestinationSpaceId: params.contextSpace?.id ?? params.personalContextSpace?.id ?? null,
    bot: bot ?? null,
    actorId,
    verifiedInitiatedBy,
    firewall,
    redactText,
    onBeforeMutatingEffect: params.onBeforeMutatingEffect,
    onNotePatchCommitted: params.onNotePatchCommitted,
  };
  const hasSpaceNodes = Boolean(
    space && deps.store.nodes.listNodes().some((n) => n.allowedSpaceIds.includes(space.id)),
  );
  const nodeExtraTools = hasSpaceNodes
    ? buildSpaceNodeS2Tools({
        deps,
        auth,
        space,
        bot,
        runId,
        redactor: params.redactor,
        onBeforeMutatingEffect: params.onBeforeMutatingEffect,
      })
    : [];

  return {
    get enableExplicitDirectoryGrants() {
      return Boolean(resolvedOwnerGrantEligible && deps.authorizationMode === "explicit_default_b");
    },
    leakFirewall: firewall,
    get extraTools() {
      const preDiscovered = getPreDiscoveredRunExtraTools(runId);
      return preDiscovered.length > 0 ? [...nodeExtraTools, ...preDiscovered] : nodeExtraTools;
    },

    async docCatalog(args, ctx) {
      const wsSpace = resolveLiveWorkspaceSpace();
      const files: Array<{ path: string; kind: string; sizeBytes?: number }> = [];
      if (wsSpace && wsSpace.mountedFolders.length > 0) {
        const port = createS2FolderPort(deps, wsSpace);
        const mounts = port.getMountedFolders();
        const root = args.subdir
          ? path.isAbsolute(args.subdir)
            ? args.subdir
            : path.resolve(mounts[0]!, args.subdir)
          : mounts[0]!;
        const scanned = port.scanDirBounded(root, { maxEntries: args.maxEntries });
        for (const e of scanned.entries) {
          const rel = path.relative(mounts[0]!, e.path) || e.name;
          files.push({
            path: rel,
            kind: e.kind,
            ...(e.sizeBytes !== null ? { sizeBytes: e.sizeBytes } : {}),
          });
        }
      }
      const notes =
        wsSpace && args.includeNotes
          ? deps.noteStore.listNotes({ spaceId: wsSpace.id }).map((n) => ({
              noteId: n.id,
              title: redactText(n.title),
              baseRevision: n.revision,
              sections: n.sections.map((s) => ({ sectionId: s.id, title: redactText(s.title) })),
            }))
          : [];
      const connectors =
        wsSpace && args.includeConnectors
          ? deps.store.mcp.listConnectors({ spaceId: wsSpace.id }).map((c) => ({
              id: c.id,
              label: redactText(c.label),
              transport: c.transport,
            }))
          : [];
      const includeGrants =
        args.includeGrants === true &&
        space !== null &&
        deps.authorizationMode === "explicit_default_b" &&
        sagaBackend?.isExplicitDefaultBEligible?.() === true &&
        deps.workspaceGrantStore?.hasSchema() === true;
      const grants = includeGrants
        ? deps.workspaceGrantStore!
            .listGrants(space.id, { activeOnly: true })
            .filter(
              (g) =>
                g.ownerActorId === actorId &&
                g.actorScope === WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
            )
            .map((g) => ({
              grantId: g.id,
              canonicalMountRoot: redactText(g.canonicalMountRoot),
              grantVersion: g.grantVersion,
              term: g.term,
            }))
        : undefined;
      let activity: SpaceActivityView | undefined;
      if (space !== null && args.includeActivity === true) {
        const actRes = buildSpaceActivityView(deps, effectiveAuth, space, {
          afterCursor: args.activityAfterCursor,
          window: args.activityAfterCursor !== undefined ? "forward" : "latest",
          limit: args.activityLimit ?? 10,
          includeAnnotations: args.includeAnnotations === true,
          includeArchived: false,
          explicitBot: bot ?? null,
          compactForAgent: true,
          extraRedactor: params.redactor,
          capToken: ctx?.cap,
          preAttenuatedMemoryCtx: params.memoryCtx ?? null,
          validateRunBasis: params.validateRunBasis,
        });
        if (actRes.ok) {
          activity = actRes.view;
        }
      }
      const memoryIndex =
        space !== null && args.includeMemoryIndex === true && params.memoryCtx
          ? buildS2MemoryCatalogIndex({
              deps,
              space,
              memoryCtx: params.memoryCtx,
              maxEntries: args.maxEntries,
              redactText,
            })
          : undefined;
      return {
        spaceId: space?.id ?? null,
        files,
        notes,
        connectors,
        ...(grants !== undefined ? { grants } : {}),
        ...(memoryIndex !== undefined ? { memoryIndex } : {}),
        ...(activity !== undefined ? { activity } : {}),
      };
    },

    async docReadWindow(args) {
      if (args.targetKind === "memory") {
        return readS2MemoryEntryWindow({
          deps,
          space,
          memoryCtx: params.memoryCtx,
          memoryId: args.memoryId!,
          redactText,
        });
      }

      if (args.targetKind === "history_turn") {
        return readSovereignHistoryTurnWindow({
          deps,
          auth: effectiveAuth,
          space,
          bot: bot ?? null,
          memoryCtx: params.memoryCtx,
          args,
          redactText,
        });
      }

      if (args.targetKind === "note") {
        const wsSpace = resolveLiveWorkspaceSpace();
        if (!space || !wsSpace) throw new Error("SpaceRequiredForNoteRead");
        const note = deps.noteStore.getNote(args.noteId!);
        if (
          !note ||
          (note.spaceId !== space.id && note.spaceId !== wsSpace.id) ||
          isCompartmentShreddedAnywhere(deps, note.compartmentId)
        ) {
          throw new NoteNotFoundError(args.noteId!);
        }
        if (args.sectionId) {
          const sec = deps.noteStore.readSection(note.id, args.sectionId);
          if (!sec) throw new Error(`NoteSectionNotFound: '${args.sectionId}'`);
          return {
            targetKind: "note",
            noteId: note.id,
            spaceId: note.spaceId,
            title: redactText(note.title),
            baseRevision: note.revision,
            sectionId: args.sectionId,
            blocks: sec.blocks.map((b) => ({ ...b, content: redactText(b.content) })),
            markdown: redactText(sec.markdown),
          };
        }
        return {
          targetKind: "note",
          noteId: note.id,
          spaceId: note.spaceId,
          title: redactText(note.title),
          baseRevision: note.revision,
          sections: note.sections.map((s) => ({
            ...s,
            title: redactText(s.title),
            summary: redactText(s.summary),
          })),
          blocks: note.blocks.map((b) => ({ ...b, content: redactText(b.content) })),
        };
      }

      const wsSpace = resolveLiveWorkspaceSpace();
      if (!wsSpace || wsSpace.mountedFolders.length === 0) {
        throw new Error("NoMountedFolders: 当前空间尚未关联本地文件夹，请先在空间设置中关联本地目录后再读取本地文件");
      }
      const port = createS2FolderPort(deps, wsSpace);
      if (isPdfPath(args.path!) || isXlsxPath(args.path!)) {
        return readMountedOfficeDocument({
          port,
          requestedPath: args.path!,
          startLine: args.startLine,
          maxLines: args.maxLines,
          sheet: args.sheet,
          redactText,
        });
      }
      const mounts = port.getMountedFolders();
      const target = path.isAbsolute(args.path!) ? args.path! : path.resolve(mounts[0]!, args.path!);
      try {
        const read = port.readFile(target);
        const lines = read.text.length === 0 ? [] : read.text.split("\n");
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        const startIdx = Math.max(0, args.startLine - 1);
        const slice = lines.slice(startIdx, startIdx + args.maxLines);
        return {
          targetKind: "file",
          path: args.path!,
          canonicalPath: read.path,
          existed: true,
          sha256: read.sha256,
          totalLines: lines.length,
          startLine: startIdx + 1,
          linesReturned: slice.length,
          content: redactText(slice.join("\n")),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (msg.includes("FileNotFound") || code === "ENOENT") {
          return {
            targetKind: "file",
            path: args.path!,
            existed: false,
            sha256: null,
            totalLines: 0,
            startLine: 1,
            linesReturned: 0,
            content: "",
          };
        }
        throw err;
      }
    },

    async docSearch(args, ctx) {
      validateDocSearchArgs(args);
      const wsSpace = resolveLiveWorkspaceSpace();
      let fileSearchRes: Awaited<ReturnType<typeof searchMountedSpaceFiles>> | null = null;
      if (args.sources.includes("files") && wsSpace && wsSpace.mountedFolders.length > 0) {
        deps.kernel.getActiveKekBuffer(wsSpace.compartmentId);
        const timeoutMs =
          ctx.policyTools?.docSearchTimeoutMs ??
          deps.s2AssetRegistry?.getSnapshot().policy.tools.docSearchTimeoutMs ??
          5_000;
        fileSearchRes = await searchMountedSpaceFiles({
          args,
          mountedFolders: wsSpace.mountedFolders,
          secretsDir: deps.kekManager.secretsDir,
          kernelDir: deps.kernel.dir,
          timeoutMs,
          signal: ctx.signal,
          redactText,
          onProgress: (delta) => ctx.onProgress?.({ stream: "progress", delta }),
        });
      }

      const noteHits =
        args.sources.includes("notes") && wsSpace
          ? deps.noteStore.searchNotes({ query: args.query, spaceId: wsSpace.id, limit: args.limit }).map((h) => ({
              noteId: h.noteId,
              blockId: h.blockId,
              title: redactText(h.title),
              snippet: redactText(h.snippet),
            }))
          : [];

      // Resolve bare local dates and wall-clock timestamps in the caller's timezone
      // while preserving explicit UTC/offset timestamps.
      let validAtMs: number | undefined;
      if (args.validAtIso !== undefined) {
        const resolved = resolveValidAtIsoMs(args.validAtIso, params.memoryCtx?.timeZone);
        if (resolved === null) throw new Error("InvalidValidAtIso: expected a real calendar date");
        validAtMs = resolved;
      }
      const memoryHits =
        args.sources.includes("memory") && params.memoryCtx
          ? deps.memoryStore
              .searchMemory(
                {
                  query: args.query,
                  limit: args.limit,
                  ...(validAtMs !== undefined ? { validAtMs } : {}),
                  ...(args.targetRef !== undefined ? { targetRef: args.targetRef } : {}),
                },
                params.memoryCtx,
              )
              .map((h) => formatStructuredMemorySearchHit(h.entry, redactText))
          : [];

      const retractedMemoryIds =
        args.sources.includes("memory") && space && params.memoryCtx
          ? collectRecentRetractedMemoryIds({ deps, space, memoryCtx: params.memoryCtx })
          : [];

      const historySearchRes = args.sources.includes("history")
        ? await searchSovereignHistory({
            deps,
            auth: effectiveAuth,
            space,
            bot: bot ?? null,
            memoryCtx: params.memoryCtx,
            args,
            redactText,
            timeoutMs:
              ctx.policyTools?.docSearchTimeoutMs ??
              deps.s2AssetRegistry?.getSnapshot().policy.tools.docSearchTimeoutMs ??
              5_000,
            signal: ctx.signal,
          })
        : null;

      return {
        query: redactText(args.query),
        engine: fileSearchRes?.engine ?? "node",
        truncated: Boolean(fileSearchRes?.truncated || historySearchRes?.truncated),
        ...(fileSearchRes?.timedOut || historySearchRes?.timedOut ? { timedOut: true } : {}),
        files: fileSearchRes?.hits ?? [],
        notes: noteHits,
        memory: memoryHits,
        ...(retractedMemoryIds.length > 0 ? { retractedMemoryIds } : {}),
        ...(historySearchRes ? { history: historySearchRes.hits } : {}),
      };
    },

    async sandboxCompute(args, ctx) {
      if (effectivePlatform === "win32") {
        const gated = checkOrSuspendWindowsRestrictedSandboxCompute({
          deps,
          space,
          bot: bot ?? null,
          actorId,
          effectiveActorScope,
          resolvedOwnerGrantEligible,
          runId,
          callId: ctx.callId,
          sagaBackend,
          onBeforeMutatingEffect: params.onBeforeMutatingEffect,
        });
        if (gated) {
          if (space && typeof gated.fiberId === "string" && gated.suspended === true) {
            saveSandboxResumeProposal(deps.envelopeStore, {
              version: 1,
              fiberId: gated.fiberId,
              spaceId: space.id,
              compartmentId: space.compartmentId,
              callId: ctx.callId,
              args: args as unknown as Record<string, unknown>,
              createdAtMs: deps.nowMs(),
            });
          }
          return gated;
        }
      }

      const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-sbx-")));
      if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
      const policyTools = ctx.policyTools ?? deps.s2AssetRegistry?.getSnapshot().policy.tools;
      const mountReadOnly = args.mountWorkspaceReadOnly ?? policyTools?.sandboxMountReadOnlyDefault ?? true;
      const timeoutMs = Math.min(
        args.timeoutMs ?? policyTools?.sandboxDefaultTimeoutMs ?? 8_000,
        S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs,
      );
      let roBindMounts: BwrapRoBindMount[] | undefined;
      const sbxSpace = resolveLiveWorkspaceSpace();
      if (mountReadOnly && sbxSpace && sbxSpace.mountedFolders.length > 0) {
        deps.kernel.getActiveKekBuffer(sbxSpace.compartmentId);
        const mounts = createS2FolderPort(deps, sbxSpace).getMountedFolders();
        roBindMounts = mounts.map((hostPath, idx) => ({
          hostPath,
          sandboxPath: `/workspace/mounts/${idx}`,
        }));
      }
      const outRedactor = makeStreamRedactor();
      const errRedactor = makeStreamRedactor();
      try {
        const isPy = args.language === "python";
        const scriptFile = path.join(tmpDir, isPy ? "compute.py" : "compute.mjs");
        fs.writeFileSync(scriptFile, args.code, { encoding: "utf8", mode: 0o600 });
        const pyResolved = isPy ? resolveSandboxPythonCommand(effectivePlatform) : null;
        const argv = pyResolved
          ? [pyResolved.command, ...pyResolved.prefixArgs, scriptFile]
          : [fs.realpathSync(process.execPath), scriptFile];
        let sbx: Awaited<ReturnType<typeof runSandboxedScriptAsync>>;
        try {
          sbx = await runSandboxedScriptAsync({
            workspaceDir: tmpDir,
            commandArgv: argv,
            stdinText: args.stdin,
            timeoutMs,
            signal: ctx.signal,
            requireHardIsolation: true,
            allowWindowsRestricted: effectivePlatform === "win32",
            platformOverride: effectivePlatform,
            silanDataDir: deps.dataDir,
            roBindMounts,
            onStdoutChunk: (chunk) => {
              const safe = outRedactor.push(chunk);
              if (safe) ctx.onProgress?.({ stream: "stdout", delta: safe });
            },
            onStderrChunk: (chunk) => {
              const safe = errRedactor.push(chunk);
              if (safe) ctx.onProgress?.({ stream: "stderr", delta: safe });
            },
          });
        } finally {
          const remOut = outRedactor.flush();
          if (remOut) ctx.onProgress?.({ stream: "stdout", delta: remOut });
          const remErr = errRedactor.flush();
          if (remErr) ctx.onProgress?.({ stream: "stderr", delta: remErr });
        }
        if (ctx.signal?.aborted || sbx.rejectReason === "SandboxAborted") {
          throw new Error("S2Aborted: SandboxAborted");
        }
        return {
          isolationMode: sbx.isolationMode,
          verdict: sbx.verdict,
          exitCode: sbx.exitCode,
          stdout: redactText(sbx.stdout),
          stderr: redactText(sbx.stderr),
          mountedDirs: roBindMounts?.map((m) => m.sandboxPath) ?? [],
          ...(sbx.rejectReason ? { rejectReason: redactText(sbx.rejectReason) } : {}),
        };
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // best-effort cleanup
        }
      }
    },

    async noteCreate(args) {
      return executeS2NoteCreate(creationToolEnv, args);
    },

    async notePatchBlocks(args) {
      const wsSpace = resolveLiveWorkspaceSpace();
      if (!space || !wsSpace) throw new Error("SpaceRequiredForEffectClass: note_patch_blocks requires a Space");
      const existing = deps.noteStore.getNote(args.noteId);
      if (
        !existing ||
        (existing.spaceId !== space.id && existing.spaceId !== wsSpace.id) ||
        isCompartmentShreddedAnywhere(deps, existing.compartmentId)
      ) {
        throw new NoteNotFoundError(args.noteId);
      }
      const leakTexts = [
        args.title,
        ...(args.tags ?? []),
        ...args.operations.flatMap((op) => [
          "id" in op && typeof op.id === "string" ? op.id : undefined,
          "content" in op && typeof op.content === "string" ? op.content : undefined,
          "sourceRef" in op && typeof op.sourceRef === "string" ? op.sourceRef : undefined,
        ]),
      ];
      const verdict = inspectSensitiveWritePayload({ firewall, texts: leakTexts, sourceKind: "note" });
      if (verdict.action !== "allow") {
        throw new Error(
          `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in note_patch_blocks"}`,
        );
      }
      params.onBeforeMutatingEffect?.(`note:${args.noteId}`);
      let updated: ReturnType<typeof deps.noteStore.applyEdits>;
      try {
        updated = deps.noteStore.applyEdits(args.noteId, {
          baseRevision: args.baseRevision,
          operations: args.operations,
          author: noteAuthor,
          actorId,
          spaceId: existing.spaceId,
          title: args.title,
          tags: args.tags,
        });
      } catch (err) {
        params.onNotePatchFailed?.(args.noteId);
        throw err;
      }
      params.onNotePatchCommitted?.({ noteId: updated.id, revision: updated.revision });
      const editedIds = new Set<string>();
      for (const op of args.operations) {
        if (op.op === "insert") {
          if (op.id) editedIds.add(op.id);
        } else {
          editedIds.add(op.blockId);
        }
      }
      for (const blk of updated.blocks) {
        if (blk.attribution.revision === updated.revision) editedIds.add(blk.id);
      }
      emitS2NoteUpdatedEvents({
        deps,
        notes: [updated],
        source: "note_patch_blocks",
        primarySpaceId: existing.spaceId,
        updatedBlockIdsByNote: new Map([[updated.id, [...editedIds]]]),
        redactErrorMessage: redactText,
      });
      return {
        noteId: updated.id,
        revision: updated.revision,
        title: updated.title,
        blockCount: updated.blocks.length,
      };
    },

    async canvasCreate(args) {
      return executeS2CanvasCreate(creationToolEnv, args);
    },

    async botCreate(args) {
      return executeS2BotCreate(creationToolEnv, args);
    },

    async filesPatchBatch(args, ctx) {
      if (!space || !sagaBackend) {
        throw new Error("SpaceRequiredForEffectClass: files_patch_batch requires a Space");
      }
      const outcome = await stageOrExecuteCoEditBatch({
        input: args,
        backend: sagaBackend,
        kernel: deps.kernel,
        trustCellStore: deps.trustCellStore,
        cap: ctx.cap,
        signal: ctx.signal,
      });
      return {
        status: outcome.status,
        batchId: outcome.batchId,
        fiberId: outcome.fiberId,
        summary: redactText(outcome.manifest.summary),
        unifiedDiffs: outcome.unifiedDiffs,
        ...(outcome.explicitOnceEligible !== undefined ? { explicitOnceEligible: outcome.explicitOnceEligible } : {}),
        ...(outcome.manifest.grantId !== undefined ? { grantId: outcome.manifest.grantId } : {}),
        ...(outcome.manifest.grantVersion !== undefined ? { grantVersion: outcome.manifest.grantVersion } : {}),
        ...(outcome.grantProposal !== undefined ? { grantProposal: outcome.grantProposal } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
      };
    },

    async spreadsheetWrite(args, ctx) {
      return executeSpreadsheetWrite({
        deps,
        space: resolveLiveWorkspaceSpace(),
        portFactory: createS2FolderPort,
        sagaBackend,
        firewall,
        args,
        ctx,
        redactText,
      });
    },

    async verifyRecipe(args, ctx) {
      const wsSpace = resolveLiveWorkspaceSpace();
      if (!wsSpace) throw new Error("SpaceRequiredForVerifyRecipe");
      const recipes = wsSpace.capabilities?.verificationRecipes ?? [];
      const recipe = args.recipeId
        ? recipes.find((r) => r.id === args.recipeId)
        : args.recipeName
          ? recipes.find((r) => r.label === args.recipeName)
          : recipes[0];
      if (!recipe) {
        return { passed: false, error: "RecipeNotFound: no matching verification recipe configured for this Space" };
      }
      if (recipe.kind === "sandbox_command" && recipe.commandArgv && recipe.commandArgv.length > 0) {
        if (wsSpace.mountedFolders.length === 0) {
          return { passed: false, recipeId: recipe.id, error: "NoMountedFolders" };
        }
        const workspaceDir = fs.realpathSync(wsSpace.mountedFolders[0]!);
        const harnessClosureHash = computeHarnessClosureHash(workspaceDir);
        const sbx = await runSandboxedScriptAsync({
          workspaceDir,
          commandArgv: recipe.commandArgv,
          baselineHarnessHash: harnessClosureHash,
          timeoutMs: recipe.timeoutMs,
          signal: ctx.signal,
          requireHardIsolation: true,
          silanDataDir: deps.dataDir,
        });
        if (ctx.signal?.aborted || sbx.rejectReason === "SandboxAborted") {
          throw new Error("S2Aborted: SandboxAborted");
        }
        return {
          passed: sbx.verdict === "accept",
          recipeId: recipe.id,
          kind: recipe.kind,
          harnessClosureHash,
          isolationMode: sbx.isolationMode,
          exitCode: sbx.exitCode,
          stdout: redactText(sbx.stdout),
          stderr: redactText(sbx.stderr),
          ...(sbx.rejectReason ? { rejectReason: sbx.rejectReason } : {}),
        };
      }
      return {
        passed: true,
        recipeId: recipe.id,
        kind: recipe.kind,
        assertions: recipe.assertions ?? [],
      };
    },

    async requestConfirmation(args) {
      if (!space || !sagaBackend) {
        throw new Error("SpaceRequiredForConfirmation: request_confirmation requires a Space");
      }
      const verdict = inspectSensitiveWritePayload({
        firewall,
        texts: [args.summary, args.details, args.entrustmentTargetPath],
        sourceKind: "note",
      });
      if (verdict.action !== "allow") {
        throw new Error(
          `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in request_confirmation"}`,
        );
      }

      // S3 C2/C3: explicit standing directory entrustment or revocation proposal without fabricating any empty batch.
      // Ordinary `request_confirmation` (`proposeDirectoryGrant !== true && proposeDirectoryRevoke !== true`) stays 100% unchanged below.
      if (args.proposeDirectoryGrant === true || args.proposeDirectoryRevoke === true) {
        return proposeDirectoryGrantOrRevokeConfirmation({
          deps,
          space,
          bot,
          actorId,
          runId,
          sagaBackend,
          args,
          onBeforeMutatingEffect: params.onBeforeMutatingEffect,
        });
      }

      const fiberId = `fib_s2_${crypto.randomBytes(8).toString("hex")}`;
      const ts = deps.nowMs();
      const epoch = deps.kernel.getAuthorityEpoch();
      params.onBeforeMutatingEffect?.(`fiber:${fiberId}`);
      deps.kernel.suspendFiber(fiberId, 1, S2_CONFIRM_PROGRAM_HASH);
      const fiberState: S2SuspendedFiberState = S2SuspendedFiberStateSchema.parse({
        version: 1,
        fiberId,
        generation: 1,
        programHash: S2_CONFIRM_PROGRAM_HASH,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        kind: "confirmation",
        batchId: null,
        summary: args.summary,
        unifiedDiffs: [],
        authorityEpoch: epoch,
        mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id),
        status: "suspended",
        ownership: {
          ownerSpaceId: space.id,
          ownerBotId: bot?.id ?? null,
          runId,
        },
        createdAtMs: ts,
        updatedAtMs: ts,
      });
      sagaBackend.saveSuspendedFiber(fiberState);
      sagaBackend.emitDaemonEvent?.("s2.fiber_suspended", {
        spaceId: space.id,
        fiberId,
        batchId: null,
        kind: "confirmation",
        summary: args.summary,
        ...(bot ? { botId: bot.id, botCompartmentId: bot.compartmentId } : {}),
      });
      return { suspended: true, fiberId, summary: args.summary };
    },
  };
}

export function createDaemonS2Factories(getDeps: () => RouteSafeDaemonDeps | null) {
  const resolveLiveCapCeiling = (
    deps: RouteSafeDaemonDeps,
    req: {
      spaceId: string | null;
      botId: string | null;
      capCeiling: { allowedRights: readonly string[]; allowFileWrite?: boolean };
    },
  ): { allowedRights: Right[]; allowFileWrite: boolean } => {
    let allowedRights = req.capCeiling.allowedRights as Right[];
    let allowFileWrite = Boolean(req.capCeiling.allowFileWrite) && req.spaceId !== null;
    if (req.spaceId && req.botId) {
      const bot = deps.store.bots.getBot(req.botId);
      const mount = deps.store.bots.listSpaceBots(req.spaceId).find((sb) => sb.botId === req.botId);
      if (!bot || bot.lifecycleState === "archived" || !mount || mount.status !== "active") {
        return { allowedRights: ["ReadTelemetry"], allowFileWrite: false };
      }
      const eff = attenuateBotCapPreset(bot.capPreset, mount.capCeiling);
      const reqSet = new Set(req.capCeiling.allowedRights);
      const narrowed = (eff.allowedRights as Right[]).filter((r) => reqSet.has(r));
      allowedRights = narrowed.length > 0 ? narrowed : ["ReadTelemetry"];
      allowFileWrite = allowFileWrite && eff.allowFileWrite && allowedRights.includes("Commit");
    }
    return { allowedRights, allowFileWrite };
  };

  return {
    s2BackendFactory: (req: {
      spaceId: string | null;
      botId: string | null;
      runId: string;
      redactor?: OutputRedactor;
      leakFirewall?: OutboundLeakFirewall;
      validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
    }) => {
      const deps = getDeps();
      if (!deps) throw new Error("DaemonNotReady");
      const space = req.spaceId ? (deps.store.getSpace(req.spaceId) ?? null) : null;
      const bot = req.botId ? (deps.store.bots.getBot(req.botId) ?? null) : null;
      const actor = bot ? `bot:${bot.id}` : "silan:brain";
      const auth = { ok: true, principal: actor, isHuman: false, spaceId: space?.id ?? null };
      const memAccess = space
        ? resolveMemoryReadAccess(deps, auth, {
            spaceId: space.id,
            botId: bot?.id ?? null,
            callerMode: bot ? "bot" : undefined,
          })
        : null;
      return createS2ToolBackend({
        deps,
        auth,
        space,
        bot,
        actorId: actor,
        actorScope: actor,
        runId: req.runId,
        memoryCtx: memAccess && memAccess.ok ? memAccess.ctx : undefined,
        redactor: req.redactor,
        leakFirewall: req.leakFirewall,
        validateRunBasis: req.validateRunBasis,
      });
    },
    s2CapCeilingResolver: (req: {
      spaceId: string | null;
      botId: string | null;
      capCeiling: { allowedRights: readonly string[]; allowFileWrite?: boolean };
    }) => {
      const deps = getDeps();
      if (!deps) throw new Error("DaemonNotReady");
      return resolveLiveCapCeiling(deps, req);
    },
    s2CapFactory: (req: {
      spaceId: string | null;
      compartmentId: string;
      botId: string | null;
      capCeiling: { allowedRights: readonly string[]; allowFileWrite?: boolean };
    }) => {
      const deps = getDeps();
      if (!deps) throw new Error("DaemonNotReady");
      const { allowedRights, allowFileWrite } = resolveLiveCapCeiling(deps, req);
      return mintSpaceS2Cap({
        deps,
        spaceId: req.spaceId,
        compartmentId: req.compartmentId,
        subject: req.botId ? `bot:${req.botId}` : "brain",
        allowedRights,
        allowFileWrite,
      });
    },
  };
}
