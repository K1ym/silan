import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  applyPendingUpgradeRollbackIfPresent,
  createPreUpgradeSnapshot,
  stagePendingUpgradeRollback,
  verifyPreUpgradeSnapshot,
} from "../packages/ports/src/backup/upgrade-snapshot.ts";
import { listDirChecked, PathGuard, scanDirBoundedChecked } from "../packages/ports/src/index.ts";
import {
  atomicWriteSecretFile,
  fsyncDir,
  readSecretFileChecked,
  secureDeleteFile,
  withDirectoryIdentityGuard,
} from "../packages/secrets/src/index.ts";

/**
 * Cross-platform (Linux / macOS / Windows) end-to-end smoke gate covering the exact OS-sensitive
 * filesystem primitives that historically break on Win32 (`fsyncDir`, read-only `fsyncSync`,
 * `O_DIRECTORY` dirfd open, SQLite `VACUUM INTO` pre-upgrade snapshots, daemon startup, and
 * mounted folder listing/reading). Executed natively on every OS runner in `desktop-release.yml`.
 */
test("CROSS-OS-RUNTIME-1: Secrets atomic I/O, pre-upgrade SQLite snapshot + rollback, daemon boot, and mounted folder reads work across Linux, macOS, and Windows", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "silan-cross-os-"));
  const dataDir = path.join(root, "data");
  const mountDir = path.join(root, "workspace");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mountDir, { recursive: true });
  const sampleFile = path.join(mountDir, "hello.md");
  fs.writeFileSync(sampleFile, "# Silan Cross-OS\nEverything works natively.\n", "utf8");

  try {
    // 1. Atomic secrets I/O + fsyncDir + secureDeleteFile + directory identity guard
    const secPath = path.join(dataDir, "secrets", "probe.key");
    atomicWriteSecretFile(secPath, Buffer.from("secret-cross-os-value", "utf8"));
    assert.equal(readSecretFileChecked(secPath).toString("utf8"), "secret-cross-os-value");
    fsyncDir(path.dirname(secPath));
    const guarded = withDirectoryIdentityGuard(mountDir, (st) => st.isDirectory());
    assert.equal(guarded, true);
    secureDeleteFile(secPath);
    assert.equal(fs.existsSync(secPath), false);

    // 2. Real daemon startup on this OS + space creation + mounted folder list/scan/read + note create
    const daemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      authToken: "tok_cross_os_smoke_0123456789abcdef",
      watchS2Assets: false,
    });

    try {
      const healthRes = await fetch(`${daemon.url}/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; status: string };
      assert.equal(health.ok, true);
      assert.equal(health.status, "ready");

      const authHeaders = {
        Authorization: `Bearer ${daemon.authToken!}`,
        "Content-Type": "application/json",
      };
      const spRes = await fetch(`${daemon.url}/api/spaces`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "Cross-OS Space", mountedFolders: [mountDir] }),
      });
      assert.equal(spRes.status, 201);
      const spJson = (await spRes.json()) as { space?: { id: string }; id?: string };
      const spaceId = spJson.space?.id ?? spJson.id;
      assert.ok(spaceId);

      // Mounted folder HTTP list, read, and Ring-0 2PC file write (proving fsyncDirBestEffort reaches Confirmed on Win32)
      const listRes = await fetch(`${daemon.url}/api/spaces/${spaceId}/files/list`, {
        headers: authHeaders,
      });
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { entries: Array<{ name: string; kind: string }> };
      assert.ok(listJson.entries.some((e) => e.name === "hello.md" && e.kind === "file"));

      const readHttpRes = await fetch(
        `${daemon.url}/api/spaces/${spaceId}/files/read?path=${encodeURIComponent(sampleFile)}`,
        { headers: authHeaders },
      );
      assert.equal(readHttpRes.status, 200);
      const readHttpJson = (await readHttpRes.json()) as { content: string };
      assert.match(readHttpJson.content, /Silan Cross-OS/);

      const writeHttpRes = await fetch(`${daemon.url}/api/spaces/${spaceId}/files/write`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          path: sampleFile,
          content: "# Silan Cross-OS\nUpdated via Ring-0 2PC on native OS.\n",
          confirm: true,
        }),
      });
      assert.equal(writeHttpRes.status, 200);
      const writeHttpJson = (await writeHttpRes.json()) as { state?: string; status?: string };
      assert.equal(
        writeHttpJson.state ?? writeHttpJson.status,
        "Confirmed",
        `Expected Ring-0 file write to confirm cleanly on ${process.platform}, got ${JSON.stringify(writeHttpJson)}`,
      );
      assert.match(fs.readFileSync(sampleFile, "utf8"), /Updated via Ring-0 2PC/);

      // Direct PathGuard checks (no O_DIRECTORY failure on Win32)
      const guard = new PathGuard({
        mountedFolders: [mountDir],
        secretsDir: path.join(dataDir, "secrets"),
        preimageDir: path.join(dataDir, "preimages"),
        kernelDir: dataDir,
      });
      const listed = listDirChecked(guard);
      assert.ok(listed.entries.some((e) => e.name === "hello.md" && e.kind === "file"));
      const scanned = scanDirBoundedChecked(guard, undefined, { maxEntries: 20 });
      assert.ok(scanned.entries.some((e) => e.name === "hello.md"));
      const resolved = guard.resolveAndValidate(sampleFile);
      const readRes = guard.readRegularFileChecked(resolved, 64 * 1024);
      assert.equal(readRes.existed, true);
      if (readRes.existed) {
        assert.match(readRes.content.toString("utf8"), /Updated via Ring-0 2PC/);
      }

      // Dynamic note write + read
      const noteRes = await fetch(`${daemon.url}/api/spaces/${spaceId}/notes`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Cross-OS Note", markdown: "Initial body" }),
      });
      assert.equal(noteRes.status, 201);
    } finally {
      await daemon.close();
    }

    // 3. Pre-upgrade SQLite VACUUM INTO snapshot + verification + offline rollback on real daemon dataDir
    const snap = createPreUpgradeSnapshot({
      dataDir,
      fromVersion: "2.0.0-alpha.1",
      toVersion: "2.0.0-alpha.2",
    });
    assert.ok(snap.summary.sqliteCount >= 1);
    const verified = verifyPreUpgradeSnapshot({ dataDir, snapshotId: snap.snapshotId });
    assert.equal(verified.valid, true, `Snapshot verify errors: ${verified.errors.join("; ")}`);

    await stagePendingUpgradeRollback(dataDir, snap.snapshotId);
    const applied = await applyPendingUpgradeRollbackIfPresent(dataDir);
    assert.equal(applied.applied, true);
    assert.equal(applied.snapshotId, snap.snapshotId);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
