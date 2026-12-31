#!/usr/bin/env node
/**
 * Ring-2 Desktop Pre-Upgrade Consistency Snapshot Helper (`F-09.03`).
 *
 * Executed by the Tauri v2 desktop thin shell using the embedded Node 24 runtime
 * before starting an upgraded Silan runtime against an existing dataDir, and to
 * stage an offline rollback if the upgraded daemon fails startup health checks.
 *
 * Delegates 100% of SQLite WAL-safe `VACUUM INTO`, SHA-256 verification, symlink
 * guards, and `pending-rollback.json` staging to `packages/ports/src/backup/upgrade-snapshot.ts`.
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const command = argv[0] ?? "";
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else if (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        flags[arg.slice(2)] = argv[++i];
      } else {
        flags[arg.slice(2)] = "true";
      }
    }
  }
  return { command, flags };
}

async function loadUpgradeSnapshotModule(runtimeRoot) {
  const modPath = path.join(
    runtimeRoot,
    "packages",
    "ports",
    "src",
    "backup",
    "upgrade-snapshot.ts",
  );
  return await import(pathToFileURL(modPath).href);
}

function resolveRuntimeRoot(flags) {
  if (flags["runtime-root"]) return path.resolve(flags["runtime-root"]);
  const siblingRuntime = path.join(__dirname, "silan-runtime");
  // When staged under `resources/runtime/desktop-pre-upgrade-snapshot.mjs`,
  // `silan-runtime/` is a direct sibling; in dev workspace checkout, repo root is 3 levels up.
  if (path.basename(__dirname) === "scripts" && path.basename(path.dirname(__dirname)) === "desktop") {
    return path.resolve(__dirname, "..", "..", "..");
  }
  return siblingRuntime;
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const dataDir = flags["data-dir"]?.trim();
  if (!command || !dataDir) {
    process.stderr.write(
      "Usage: desktop-pre-upgrade-snapshot.mjs <create|stage-rollback|verify|list> --data-dir <dir> [--from-version <v>] [--to-version <v>] [--snapshot-id <id>] [--runtime-root <dir>]\n",
    );
    process.exit(2);
  }

  const runtimeRoot = resolveRuntimeRoot(flags);
  const mod = await loadUpgradeSnapshotModule(runtimeRoot);

  if (command === "create") {
    const fromVersion = flags["from-version"]?.trim();
    const toVersion = flags["to-version"]?.trim();
    if (!fromVersion || !toVersion) {
      throw new Error("MissingVersionArgs: create requires --from-version and --to-version");
    }
    const created = mod.createPreUpgradeSnapshot({
      dataDir,
      fromVersion,
      toVersion,
      ...(flags["snapshot-id"] ? { snapshotId: flags["snapshot-id"].trim() } : {}),
    });
    const verified = mod.verifyPreUpgradeSnapshot({
      dataDir,
      snapshotId: created.snapshotId,
    });
    if (!verified.valid) {
      throw new Error(
        `SnapshotVerificationFailed: ${verified.errors.join("; ") || "unknown verification failure"}`,
      );
    }
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        action: "create",
        snapshotId: created.snapshotId,
        fromVersion: created.fromVersion,
        toVersion: created.toVersion,
        entriesCount: created.entriesCount,
        sqliteChecked: verified.sqliteChecked,
        checkedFiles: verified.checkedFiles,
        prunedSnapshotIds: created.prunedSnapshotIds,
      })}\n`,
    );
    return;
  }

  if (command === "stage-rollback") {
    const snapshotId = flags["snapshot-id"]?.trim();
    if (!snapshotId) {
      throw new Error("MissingSnapshotId: stage-rollback requires --snapshot-id");
    }
    const staged = await mod.stagePendingUpgradeRollback(dataDir, snapshotId);
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        action: "stage-rollback",
        staged: true,
        snapshotId: staged.snapshotId,
        stagedAtMs: staged.stagedAtMs,
        fromVersion: staged.manifest.fromVersion,
        toVersion: staged.manifest.toVersion,
      })}\n`,
    );
    return;
  }

  if (command === "verify") {
    const snapshotId = flags["snapshot-id"]?.trim();
    if (!snapshotId) {
      throw new Error("MissingSnapshotId: verify requires --snapshot-id");
    }
    const result = mod.verifyPreUpgradeSnapshot({ dataDir, snapshotId });
    process.stdout.write(`${JSON.stringify({ ok: result.valid, action: "verify", ...result })}\n`);
    if (!result.valid) process.exit(1);
    return;
  }

  if (command === "list") {
    const snapshots = mod.listPreUpgradeSnapshots({ dataDir });
    process.stdout.write(`${JSON.stringify({ ok: true, action: "list", snapshots })}\n`);
    return;
  }

  throw new Error(`UnknownCommand: '${command}'`);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  process.exit(1);
});
