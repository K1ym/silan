import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  stageOrExecuteCoEditBatch,
  type S2ToolBackend,
} from "../../../packages/cognition/src/index.ts";
import {
  S2SuspendedFiberStateSchema,
  attenuateBotCapPreset,
  type S2SuspendedFiberState,
} from "../../../packages/contracts/src/index.ts";
import type { Right } from "../../../packages/kernel/src/index.ts";
import { NoteNotFoundError } from "../../../packages/notes/src/index.ts";
import {
  computeHarnessClosureHash,
  runSandboxedScriptAsync,
} from "../../../packages/sandbox/src/index.ts";
import {
  scrubSecretPatterns,
  type OutboundLeakFirewall,
  type OutputRedactor,
} from "../../../packages/secrets/src/index.ts";
import { computeSpaceMandateFingerprint } from "./routes-trust-cells.ts";
import { resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import {
  S2_CONFIRM_PROGRAM_HASH,
  abortS2RunsForTarget,
  createS2BatchSagaBackend,
  createS2FolderPort,
  mintSpaceS2Cap,
  recoverIncompleteS2BatchesOnStartup,
  withSpaceBatchMutex,
  type CreateS2BackendParams,
} from "./s2-saga-backend.ts";
import type { DaemonRouterDeps } from "./types.ts";

export {
  S2_CONFIRM_PROGRAM_HASH,
  abortS2RunsForTarget,
  createS2BatchSagaBackend,
  mintSpaceS2Cap,
  recoverIncompleteS2BatchesOnStartup,
  withSpaceBatchMutex,
  type CreateS2BackendParams,
};

export function createS2ToolBackend(params: CreateS2BackendParams): S2ToolBackend {
  const { deps, auth, space, bot, actorId, runId } = params;
  const isShared = space?.spaceKind === "shared";
  const fallbackRedactor =
    isShared && space
      ? deps.getRedactorForSpace(space.id)
      : auth.isHuman
        ? deps.getRedactorForAuth(auth)
        : space
          ? deps.getRedactorForSpace(space.id)
          : deps.getRedactorForAuth(auth);
  const redactor = isShared
    ? (params.redactor ?? fallbackRedactor)
    : params.redactor && (params.redactor.size() > 0 || fallbackRedactor.size() === 0)
      ? params.redactor
      : fallbackRedactor;
  const firewall =
    params.leakFirewall ??
    (isShared && space
      ? deps.getLeakFirewallForSpace(space.id)
      : auth.isHuman
        ? deps.getLeakFirewallForAuth(auth)
        : space
          ? deps.getLeakFirewallForSpace(space.id)
          : deps.getLeakFirewallForAuth(auth));
  const redactText = (s: string) => scrubSecretPatterns(redactor.size() > 0 ? redactor.redactText(s) : s);
  const sagaBackend = space ? createS2BatchSagaBackend({ ...params, space, redactor, leakFirewall: firewall }) : null;
  const noteAuthor: "silan" | "persona" = bot || !auth.isHuman ? "persona" : "silan";

  return {
    async docCatalog(args) {
      const files: Array<{ path: string; kind: string; sizeBytes?: number }> = [];
      if (space && space.mountedFolders.length > 0) {
        const port = createS2FolderPort(deps, space);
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
        space && args.includeNotes
          ? deps.noteStore.listNotes({ spaceId: space.id }).map((n) => ({
              noteId: n.id,
              title: redactText(n.title),
              baseRevision: n.revision,
              sections: n.sections.map((s) => ({ sectionId: s.id, title: redactText(s.title) })),
            }))
          : [];
      const connectors =
        space && args.includeConnectors
          ? deps.store.mcp.listConnectors({ spaceId: space.id }).map((c) => ({
              id: c.id,
              label: redactText(c.label),
              transport: c.transport,
            }))
          : [];
      return { spaceId: space?.id ?? null, files, notes, connectors };
    },

    async docReadWindow(args) {
      if (args.targetKind === "note") {
        if (!space) throw new Error("SpaceRequiredForNoteRead");
        const note = deps.noteStore.getNote(args.noteId!);
        if (!note || note.spaceId !== space.id) throw new NoteNotFoundError(args.noteId!);
        if (args.sectionId) {
          const sec = deps.noteStore.readSection(note.id, args.sectionId);
          if (!sec) throw new Error(`NoteSectionNotFound: '${args.sectionId}'`);
          return {
            targetKind: "note",
            noteId: note.id,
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

      if (!space || space.mountedFolders.length === 0) {
        throw new Error("NoMountedFolders: file reads require a Space with mounted folders");
      }
      const port = createS2FolderPort(deps, space);
      const mounts = port.getMountedFolders();
      const target = path.isAbsolute(args.path!) ? args.path! : path.resolve(mounts[0]!, args.path!);
      try {
        const read = port.readFile(target);
        const lines = read.text.split("\n");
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

    async docSearch(args) {
      const qLower = args.query.toLowerCase();
      const fileHits: Array<{ path: string; line: number; snippet: string }> = [];
      if (args.sources.includes("files") && space && space.mountedFolders.length > 0) {
        const port = createS2FolderPort(deps, space);
        const mounts = port.getMountedFolders();
        for (const root of mounts) {
          const scanned = port.scanDirBounded(root, { maxEntries: 200 });
          for (const entry of scanned.entries) {
            if (fileHits.length >= args.limit) break;
            if (entry.kind !== "file" || (entry.sizeBytes ?? 0) > 256 * 1024) continue;
            try {
              const r = port.readFile(entry.path);
              const lines = r.text.split("\n");
              const relPath = path.relative(root, entry.path) || entry.name;
              for (let i = 0; i < lines.length && fileHits.length < args.limit; i++) {
                if (lines[i]!.toLowerCase().includes(qLower)) {
                  fileHits.push({
                    path: relPath,
                    line: i + 1,
                    snippet: redactText(lines[i]!.slice(0, 240)),
                  });
                }
              }
            } catch {
              continue;
            }
          }
        }
      }

      const noteHits =
        args.sources.includes("notes") && space
          ? deps.noteStore.searchNotes({ query: args.query, spaceId: space.id, limit: args.limit }).map((h) => ({
              noteId: h.noteId,
              blockId: h.blockId,
              title: redactText(h.title),
              snippet: redactText(h.snippet),
            }))
          : [];

      const memoryHits =
        args.sources.includes("memory") && params.memoryCtx
          ? deps.memoryStore
              .searchMemory({ query: args.query, limit: args.limit }, params.memoryCtx)
              .map((h) => ({
                memoryId: h.entry.id,
                title: redactText(h.entry.title),
                snippet: redactText(h.entry.content.slice(0, 240)),
              }))
          : [];

      return { query: args.query, files: fileHits, notes: noteHits, memory: memoryHits };
    },

    async sandboxCompute(args, ctx) {
      const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-sbx-")));
      if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
      try {
        const isPy = args.language === "python";
        const scriptFile = path.join(tmpDir, isPy ? "compute.py" : "compute.mjs");
        fs.writeFileSync(scriptFile, args.code, { encoding: "utf8", mode: 0o600 });
        const argv = isPy
          ? ["python3", scriptFile]
          : [fs.realpathSync(process.execPath), scriptFile];
        const sbx = await runSandboxedScriptAsync({
          workspaceDir: tmpDir,
          commandArgv: argv,
          stdinText: args.stdin,
          timeoutMs: args.timeoutMs,
          signal: ctx.signal,
          requireHardIsolation: true,
          silanDataDir: deps.dataDir,
        });
        return {
          isolationMode: sbx.isolationMode,
          verdict: sbx.verdict,
          exitCode: sbx.exitCode,
          stdout: redactText(sbx.stdout),
          stderr: redactText(sbx.stderr),
          ...(sbx.rejectReason ? { rejectReason: sbx.rejectReason } : {}),
        };
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // best-effort cleanup
        }
      }
    },

    async notePatchBlocks(args) {
      if (!space) throw new Error("SpaceRequiredForEffectClass: note_patch_blocks requires a Space");
      const existing = deps.noteStore.getNote(args.noteId);
      if (!existing || existing.spaceId !== space.id) throw new NoteNotFoundError(args.noteId);
      const leakSample = [
        args.title ?? "",
        ...(args.tags ?? []),
        ...args.operations.flatMap((op) => [
          "id" in op && typeof op.id === "string" ? op.id : "",
          "content" in op && typeof op.content === "string" ? op.content : "",
          "sourceRef" in op && typeof op.sourceRef === "string" ? op.sourceRef : "",
        ]),
      ]
        .filter((s) => s.length > 0)
        .join("\n");
      if (leakSample.length > 0) {
        const verdict = firewall.inspect(leakSample);
        if (verdict.action === "block") {
          throw new Error(
            `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in note_patch_blocks"}`,
          );
        }
      }
      params.onBeforeMutatingEffect?.(`note:${args.noteId}`);
      const updated = deps.noteStore.applyEdits(args.noteId, {
        baseRevision: args.baseRevision,
        operations: args.operations,
        author: noteAuthor,
        actorId,
        title: args.title,
        tags: args.tags,
      });
      return {
        noteId: updated.id,
        revision: updated.revision,
        title: updated.title,
        blockCount: updated.blocks.length,
      };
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
        summary: outcome.manifest.summary,
        unifiedDiffs: outcome.unifiedDiffs,
        ...(outcome.error ? { error: outcome.error } : {}),
      };
    },

    async verifyRecipe(args, ctx) {
      if (!space) throw new Error("SpaceRequiredForVerifyRecipe");
      const recipes = space.capabilities?.verificationRecipes ?? [];
      const recipe = args.recipeId
        ? recipes.find((r) => r.id === args.recipeId)
        : args.recipeName
          ? recipes.find((r) => r.label === args.recipeName)
          : recipes[0];
      if (!recipe) {
        return { passed: false, error: "RecipeNotFound: no matching verification recipe configured for this Space" };
      }
      if (recipe.kind === "sandbox_command" && recipe.commandArgv && recipe.commandArgv.length > 0) {
        if (space.mountedFolders.length === 0) {
          return { passed: false, recipeId: recipe.id, error: "NoMountedFolders" };
        }
        const workspaceDir = fs.realpathSync(space.mountedFolders[0]!);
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
      const leakSample = [args.summary, args.details ?? ""].filter((s) => s.length > 0).join("\n");
      const verdict = firewall.inspect(leakSample);
      if (verdict.action === "block") {
        throw new Error(
          `SecretLeakBlocked: ${verdict.findings.map((f) => f.kind).join(",") || "secret detected in request_confirmation"}`,
        );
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

export function createDaemonS2Factories(getDeps: () => DaemonRouterDeps | null) {
  const resolveLiveCapCeiling = (
    deps: DaemonRouterDeps,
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
