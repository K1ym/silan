import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushEventLoopTicks, isPidAliveAndNotZombie, waitFor } from "./helpers/wait-for.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TESTS_DIR, "..");
const SHARD_SCRIPT = path.join(REPO_ROOT, "scripts", "run-test-shard.mjs");

interface ShardListJson {
  readonly shardIndex: number;
  readonly shardTotal: number;
  readonly totalFiles: number;
  readonly files: string[];
}

function runShardListJson(shardSpec: string, testsDir?: string): ShardListJson {
  const args = [SHARD_SCRIPT, "--shard", shardSpec, "--list-json"];
  if (testsDir) args.push("--tests-dir", testsDir);
  const raw = execFileSync(process.execPath, args, { encoding: "utf8" });
  return JSON.parse(raw) as ShardListJson;
}

test("SHARD-1: Deterministic shards 1..N form an exact, disjoint, balanced 100% cover of tests/*.test.ts", () => {
  const expectedFiles = fs
    .readdirSync(TESTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  assert.ok(expectedFiles.length >= 100, `Expected full test suite (>= 100 files), found ${expectedFiles.length}`);
  assert.ok(expectedFiles.includes("test-shard-runner.test.ts"), "Self test file must be included in discovered set");

  for (const total of [1, 2, 3, 4, 7]) {
    const seen = new Set<string>();
    const counts: number[] = [];

    for (let idx = 1; idx <= total; idx++) {
      const shard = runShardListJson(`${idx}/${total}`);
      assert.equal(shard.shardIndex, idx);
      assert.equal(shard.shardTotal, total);
      assert.equal(shard.totalFiles, expectedFiles.length);
      counts.push(shard.files.length);

      for (const file of shard.files) {
        assert.equal(file.endsWith(".test.ts"), true, `Non-test file assigned: ${file}`);
        assert.equal(file.includes("/"), false, `Subdirectory helper must not be assigned: ${file}`);
        assert.equal(seen.has(file), false, `Duplicate assignment of ${file} in N=${total}`);
        seen.add(file);
      }
    }

    const unionSorted = [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepStrictEqual(
      unionSorted,
      expectedFiles,
      `Union of shards 1..${total} must equal exact 100% set of tests/*.test.ts`,
    );

    const minCount = Math.min(...counts);
    const maxCount = Math.max(...counts);
    assert.ok(maxCount - minCount <= 1, `Shards for N=${total} must be balanced (counts=${counts.join(",")})`);
  }

  // Determinism check across repeated invocations
  const runA = runShardListJson("2/3");
  const runB = runShardListJson("2/3");
  assert.deepStrictEqual(runA, runB, "Shard assignment must be 100% deterministic");
});

test("SHARD-2: CLI fails closed on invalid --shard flags and executes synthetic shards end-to-end with honest exit codes", () => {
  for (const badArgs of [
    [],
    ["--shard"],
    ["--shard", "0/3"],
    ["--shard", "4/3"],
    ["--shard", "1/0"],
    ["--shard", "abc"],
    ["--shard", "1/3", "--unknown-flag"],
  ]) {
    const res = spawnSync(process.execPath, [SHARD_SCRIPT, ...badArgs], { encoding: "utf8" });
    assert.equal(res.status, 2, `Expected exit code 2 for args ${JSON.stringify(badArgs)}, got ${res.status}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-shard-runner-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "helpers"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "helpers", "helper.test.ts"), "export const ignored = true;\n");
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# ignored\n");
    fs.writeFileSync(
      path.join(tmpDir, "a-pass.test.ts"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("a", () => assert.equal(1 + 1, 2));\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "b-fail.test.ts"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("b", () => assert.equal(1, 2));\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "c-pass.test.ts"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("c", () => assert.equal(2 + 2, 4));\n`,
    );

    // Shard 1/2 gets indices 0, 2 -> a-pass.test.ts, c-pass.test.ts (both pass)
    const list1 = runShardListJson("1/2", tmpDir);
    assert.deepStrictEqual(list1.files, ["a-pass.test.ts", "c-pass.test.ts"]);
    const execPass = spawnSync(process.execPath, [SHARD_SCRIPT, "--shard", "1/2", "--tests-dir", tmpDir], {
      encoding: "utf8",
    });
    assert.equal(execPass.status, 0, `Expected passing shard to exit 0, stderr=${execPass.stderr}`);

    // Shard 2/2 gets index 1 -> b-fail.test.ts (must propagate non-zero failure, zero fake green)
    const list2 = runShardListJson("2/2", tmpDir);
    assert.deepStrictEqual(list2.files, ["b-fail.test.ts"]);
    const execFail = spawnSync(process.execPath, [SHARD_SCRIPT, "--shard", "2/2", "--tests-dir", tmpDir], {
      encoding: "utf8",
    });
    assert.notEqual(execFail.status, 0, "Failing shard MUST exit non-zero");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HELPER-WAITFOR-1: waitFor, flushEventLoopTicks, and isPidAliveAndNotZombie behave accurately for live, exited, and zombie processes", async () => {
  // Immediate truthy return
  const immediate = await waitFor(() => "ready", { timeoutMs: 200 });
  assert.equal(immediate, "ready");

  // Async condition becoming true
  let ready = false;
  setImmediate(() => {
    ready = true;
  });
  const becameTrue = await waitFor(() => ready, { timeoutMs: 500, intervalMs: 5 });
  assert.equal(becameTrue, true);

  // Timeout throws with message
  await assert.rejects(
    () => waitFor(() => false, { timeoutMs: 40, intervalMs: 10, message: "never-ready" }),
    /waitFor timed out after 40ms: never-ready/,
  );

  // flushEventLoopTicks resolves cleanly
  let immediateRan = false;
  setImmediate(() => {
    immediateRan = true;
  });
  await flushEventLoopTicks(2);
  assert.equal(immediateRan, true);

  // Invalid / self PID checks
  assert.equal(isPidAliveAndNotZombie(0), false);
  assert.equal(isPidAliveAndNotZombie(-1), false);
  assert.equal(isPidAliveAndNotZombie(Number.NaN), false);
  assert.equal(isPidAliveAndNotZombie(process.pid), true);

  // Real spawned child: alive while running, dead after SIGKILL
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const pid = child.pid!;
  try {
    assert.ok(pid > 0);
    assert.equal(isPidAliveAndNotZombie(pid), true);
    child.kill("SIGKILL");
    await waitFor(() => !isPidAliveAndNotZombie(pid), {
      timeoutMs: 3_000,
      message: `Expected child PID ${pid} to exit after SIGKILL`,
    });
    assert.equal(isPidAliveAndNotZombie(pid), false);
  } finally {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already exited */
    }
  }
});
