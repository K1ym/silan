#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

/**
 * Discovers top-level `*.test.ts` files inside `testsDir` (matching `npm test` = `node --test tests/*.test.ts`)
 * sorted deterministically by UTF-16 code-point order (locale-independent).
 */
export function discoverTestFiles(testsDir = path.join(REPO_ROOT, "tests")) {
  if (!fs.existsSync(testsDir)) {
    throw new Error(`Tests directory does not exist: ${testsDir}`);
  }
  const entries = fs.readdirSync(testsDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".test.ts")) continue;
    const fullPath = path.join(testsDir, entry.name);
    if (entry.isFile() || (entry.isSymbolicLink() && fs.statSync(fullPath).isFile())) {
      files.push(entry.name);
    }
  }
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

/**
 * Parses `--shard <index>/<total>` (1-indexed). Fails closed on invalid syntax or out-of-range values.
 */
export function parseShardSpec(raw) {
  if (typeof raw !== "string") {
    throw new Error("Invalid --shard value: expected '<index>/<total>' (e.g. 1/3)");
  }
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid --shard '${raw}': expected '<index>/<total>' (e.g. 1/3)`);
  }
  const shardIndex = Number.parseInt(match[1], 10);
  const shardTotal = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(shardTotal) || shardTotal < 1) {
    throw new Error(`Invalid --shard '${raw}': total shards must be >= 1`);
  }
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 1 || shardIndex > shardTotal) {
    throw new Error(`Invalid --shard '${raw}': index must be between 1 and ${shardTotal}`);
  }
  return { shardIndex, shardTotal };
}

/**
 * Deterministic round-robin partition of sorted test files across `shardTotal` shards.
 * Round-robin interleaves wave/prefix families evenly across shards while guaranteeing:
 * - Zero duplicates across shards (disjoint index residues mod shardTotal)
 * - Zero omissions (union of shards 1..shardTotal === exact 100% set of `files`)
 * - Balanced counts (max shard size - min shard size <= 1)
 */
export function selectTestShard(files, shardIndex, shardTotal) {
  if (!Number.isSafeInteger(shardTotal) || shardTotal < 1) {
    throw new Error(`shardTotal must be a positive integer, got ${shardTotal}`);
  }
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 1 || shardIndex > shardTotal) {
    throw new Error(`shardIndex must be in [1, ${shardTotal}], got ${shardIndex}`);
  }
  const targetRemainder = shardIndex - 1;
  return files.filter((_, idx) => idx % shardTotal === targetRemainder);
}

function parseCliArgs(argv) {
  let shardRaw = null;
  let testsDir = path.join(REPO_ROOT, "tests");
  let listMode = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--shard") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --shard");
      shardRaw = argv[++i];
    } else if (arg.startsWith("--shard=")) {
      shardRaw = arg.slice("--shard=".length);
    } else if (arg === "--tests-dir") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --tests-dir");
      testsDir = path.resolve(argv[++i]);
    } else if (arg.startsWith("--tests-dir=")) {
      testsDir = path.resolve(arg.slice("--tests-dir=".length));
    } else if (arg === "--list") {
      listMode = "text";
    } else if (arg === "--list-json") {
      listMode = "json";
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (shardRaw === null) {
    throw new Error("Missing required argument: --shard <index>/<total> (e.g. --shard 1/3)");
  }
  const { shardIndex, shardTotal } = parseShardSpec(shardRaw);
  return { shardIndex, shardTotal, testsDir, listMode };
}

export function main(argv) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    console.error(`[test-shard] ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const { shardIndex, shardTotal, testsDir, listMode } = parsed;
  let allFiles;
  try {
    allFiles = discoverTestFiles(testsDir);
  } catch (err) {
    console.error(`[test-shard] ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  if (allFiles.length === 0) {
    console.error(`[test-shard] No *.test.ts files found in ${testsDir}`);
    return 2;
  }

  const shardNames = selectTestShard(allFiles, shardIndex, shardTotal);
  const shardPaths = shardNames.map((name) => path.join(testsDir, name));

  if (listMode === "json") {
    process.stdout.write(
      `${JSON.stringify({
        shardIndex,
        shardTotal,
        totalFiles: allFiles.length,
        files: shardNames,
      })}\n`,
    );
    return 0;
  }

  if (listMode === "text") {
    for (const name of shardNames) {
      process.stdout.write(`${name}\n`);
    }
    return 0;
  }

  console.log(
    `[test-shard] shard ${shardIndex}/${shardTotal}: running ${shardNames.length}/${allFiles.length} test files`,
  );

  if (shardPaths.length === 0) {
    console.log(`[test-shard] shard ${shardIndex}/${shardTotal}: 0 assigned files (shardTotal > file count)`);
    return 0;
  }

  // Strip nested Node test-runner context vars so `node --test` always runs as a top-level runner
  // with honest non-zero failure exit codes even when invoked from inside a parent `node --test`.
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.NODE_TEST_WORKER_ID;

  const result = spawnSync(process.execPath, ["--test", ...shardPaths], {
    stdio: "inherit",
    shell: false,
    env: childEnv,
  });

  if (result.error) {
    console.error(`[test-shard] Failed to launch node --test: ${result.error.message}`);
    return 1;
  }
  if (typeof result.status === "number") {
    return result.status;
  }
  console.error(`[test-shard] node --test terminated by signal ${result.signal ?? "unknown"}`);
  return 1;
}

const isDirectEntry =
  typeof process.argv[1] === "string" && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  process.exit(main(process.argv.slice(2)));
}
