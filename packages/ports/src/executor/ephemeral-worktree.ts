import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type {
  BotCapPreset,
  S2BatchFilePatch,
  WorktreeIsolationConfig,
} from "../../../contracts/src/index.ts";
import { getPatternOnlyLeakFirewall, type OutboundLeakFirewall } from "../../../secrets/src/index.ts";

const SKIP_DIRS = new Set([".git", "node_modules", ".silan-worktree"]);
const MAX_SNAPSHOT_FILES = 1500;
const MAX_FILE_BYTES = 1024 * 1024;

const sha256Buf = (buf: Buffer): string => crypto.createHash("sha256").update(buf).digest("hex");

function walkRegularFiles(root: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const visit = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir).sort()) {
      if (out.size >= MAX_SNAPSHOT_FILES) return;
      if (SKIP_DIRS.has(entry) || entry.startsWith(".silan-tmp-") || entry.startsWith(".silan-conflict-")) continue;
      const full = path.join(dir, entry);
      const rel = relBase ? `${relBase}/${entry}` : entry;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) visit(full, rel);
      else if (st.isFile() && st.size <= MAX_FILE_BYTES) out.set(rel, fs.readFileSync(full));
    }
  };
  visit(root, "");
  return out;
}

export interface EphemeralWorktreeHandle {
  readonly worktreeDir: string;
  readonly sourceMountDir: string;
  readonly strategyUsed: "vcs_worktree" | "copy_on_write";
  collectFilePatches(opts?: { leakFirewall?: OutboundLeakFirewall }): {
    patches: S2BatchFilePatch[];
    unifiedDiffs: Array<{ path: string; diff: string }>;
  };
  cleanup(): void;
}

/**
 * Checks whether native CLI worktree write is explicitly authorized (`Plan §4.2` Decision #4).
 * Requires explicit unrestricted-human-set `allowNativeCliWorktreeWrite === true`, `enabled === true`,
 * and `Commit` + `allowFileWrite` in the attenuated `capCeiling`.
 */
export function isNativeWorktreeWriteAuthorized(
  config: WorktreeIsolationConfig | undefined | null,
  capCeiling: BotCapPreset,
): boolean {
  return Boolean(
    config?.enabled === true &&
      config.allowNativeCliWorktreeWrite === true &&
      capCeiling.allowFileWrite === true &&
      capCeiling.allowedRights.includes("Commit"),
  );
}

/**
 * Allocates a disposable `0700` worktree copy of `mountedFolder` so native CLI writes NEVER touch
 * the real mounted folder directly, and produces verified `S2BatchFilePatch[]` for Ring-0 2PC commit (`<= 140 LOC`).
 */
export function createEphemeralWorktree(params: {
  mountedFolder: string;
  config: WorktreeIsolationConfig;
  capCeiling: BotCapPreset;
}): EphemeralWorktreeHandle {
  if (!isNativeWorktreeWriteAuthorized(params.config, params.capCeiling)) {
    throw new Error("NativeWorktreeNotAuthorized: allowNativeCliWorktreeWrite + Commit + allowFileWrite required");
  }
  const sourceMountDir = fs.realpathSync(params.mountedFolder);
  const baselineFiles = walkRegularFiles(sourceMountDir);
  const worktreeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "silan-wt-")));
  if (process.platform !== "win32") fs.chmodSync(worktreeDir, 0o700);

  const strategyUsed: "vcs_worktree" | "copy_on_write" = "copy_on_write";
  // Strictly populate in-process from captured baselineFiles (zero host `git worktree add` hook execution,
  // zero `.git` mutation before Ring-0 2PC, and lossless preservation of uncommitted human edits).
  for (const [rel, buf] of baselineFiles.entries()) {
    const dst = path.join(worktreeDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dst, buf, { mode: 0o600 });
  }

  return {
    worktreeDir,
    sourceMountDir,
    strategyUsed,
    collectFilePatches(opts) {
      const fw = opts?.leakFirewall ?? getPatternOnlyLeakFirewall();
      const afterFiles = walkRegularFiles(worktreeDir);
      const patches: S2BatchFilePatch[] = [];
      const unifiedDiffs: Array<{ path: string; diff: string }> = [];
      for (const [rel, afterBuf] of afterFiles.entries()) {
        const beforeBuf = baselineFiles.get(rel);
        const afterSha = sha256Buf(afterBuf);
        const beforeSha = beforeBuf ? sha256Buf(beforeBuf) : null;
        if (beforeSha === afterSha) continue;
        const newContent = afterBuf.toString("utf8");
        const verdict = fw.inspect(`${rel}\n${newContent}`);
        if (verdict.action === "block") {
          throw new Error(`SecretLeakBlocked: worktree diff for '${rel}' triggered outbound leak firewall`);
        }
        const beforeText = beforeBuf ? beforeBuf.toString("utf8") : "";
        unifiedDiffs.push({
          path: rel,
          diff: createTwoFilesPatch(`a/${rel}`, `b/${rel}`, beforeText, newContent, undefined, undefined, { context: 3 }),
        });
        patches.push({
          path: rel,
          newContent,
          expectedPreState: beforeSha ? { existed: true, sha256: beforeSha } : { existed: false, sha256: null },
          createParents: true,
        });
      }
      return { patches, unifiedDiffs };
    },
    cleanup() {
      try {
        fs.rmSync(worktreeDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    },
  };
}
