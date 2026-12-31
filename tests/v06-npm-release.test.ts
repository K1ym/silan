import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ensureVerifiedRuntime,
  parseSha256Sums,
  readLauncherPackageMeta,
  runLauncherCli,
  validateTarEntryPaths,
} from "../distribution/npm/lib/launcher.mjs";
import { validateReleaseVersion } from "../scripts/build-npm-release.mjs";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("NPM-RELEASE-1: @eremion/silan takeover rejects <2.0.0 downgrade, builds verified tarballs, and enforces fail-closed SHA-256", async () => {
  // 1. Version guard prevents accidental downgrade below legacy @eremion/silan@1.3.1
  assert.throws(() => validateReleaseVersion("1.3.1"), /InvalidReleaseVersion/);
  assert.throws(() => validateReleaseVersion("0.5.9"), /InvalidReleaseVersion/);
  assert.equal(validateReleaseVersion("v2.0.0-alpha.1"), "2.0.0-alpha.1");
  assert.equal(validateReleaseVersion("2.0.0"), "2.0.0");

  // 2. Archive path traversal guard
  assert.throws(() => validateTarEntryPaths(["../evil.sh"]), /UnsafeArchiveEntry/);
  assert.throws(() => validateTarEntryPaths(["/etc/passwd"]), /UnsafeArchiveEntry/);
  validateTarEntryPaths(["./package.json", "apps/cli/src/bin.ts"]);

  // 3. Build real release artifacts into a temp outDir using a self-contained web-dist fixture
  const outDir = makeTempDir("silan-npm-release-");
  const cacheDir = makeTempDir("silan-npm-cache-");
  const webDistFixture = makeTempDir("silan-npm-webdist-");
  fs.mkdirSync(path.join(webDistFixture, "assets"), { recursive: true });
  fs.writeFileSync(path.join(webDistFixture, "index.html"), "<!doctype html><title>Silan</title>\n", "utf8");
  fs.writeFileSync(path.join(webDistFixture, "assets", "app.js"), "console.log('silan');\n", "utf8");
  try {
    const out = execFileSync(
      process.execPath,
      [
        "scripts/build-npm-release.mjs",
        "--version",
        "2.0.0-alpha.1",
        "--out-dir",
        outDir,
        "--web-dist-dir",
        webDistFixture,
        "--skip-web-build",
      ],
      { encoding: "utf8" },
    );
    const summary = JSON.parse(out) as {
      package: string;
      version: string;
      distTagSuggestion: string;
      runtimeTarball: string;
      npmTarball: string;
      checksumsFile: string;
    };
    assert.equal(summary.package, "@eremion/silan");
    assert.equal(summary.version, "2.0.0-alpha.1");
    assert.equal(summary.distTagSuggestion, "next");
    assert.equal(fs.existsSync(summary.runtimeTarball), true);
    assert.equal(fs.existsSync(summary.npmTarball), true);
    assert.equal(fs.existsSync(summary.checksumsFile), true);

    // Inspect packed @eremion/silan tarball metadata
    const packedPkgRaw = execFileSync("tar", ["-xOzf", summary.npmTarball, "package/package.json"], {
      encoding: "utf8",
    });
    const packedPkg = JSON.parse(packedPkgRaw) as {
      name: string;
      version: string;
      bin: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    assert.equal(packedPkg.name, "@eremion/silan");
    assert.equal(packedPkg.version, "2.0.0-alpha.1");
    assert.equal(packedPkg.bin.silan, "bin/silan.mjs");
    assert.equal(packedPkg.dependencies, undefined, "npm launcher must have zero external dependencies");

    const sums = parseSha256Sums(fs.readFileSync(summary.checksumsFile, "utf8"));
    assert.equal(sums.size, 2);

    // 4. Serve artifacts over local HTTP and test verified download + tampered checksum rejection
    let tamperChecksum = false;
    const srv = http.createServer((req, res) => {
      const name = path.basename(req.url ?? "");
      if (name === "SHA256SUMS.txt") {
        const content = fs.readFileSync(summary.checksumsFile, "utf8");
        res.statusCode = 200;
        res.end(tamperChecksum ? content.replace(/[0-9a-f]{64}/, "0".repeat(64)) : content);
        return;
      }
      if (name === "silan-runtime-v2.0.0-alpha.1.tar.gz") {
        res.statusCode = 200;
        res.end(fs.readFileSync(summary.runtimeTarball));
        return;
      }
      res.statusCode = 404;
      res.end("NotFound");
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Tampered checksum MUST fail closed
      tamperChecksum = true;
      await assert.rejects(
        () =>
          ensureVerifiedRuntime({
            meta: { name: "@eremion/silan", version: "2.0.0-alpha.1" },
            env: {
              ...process.env,
              SILAN_RUNTIME_CACHE_DIR: cacheDir,
              SILAN_RELEASE_BASE_URL: baseUrl,
              SILAN_SKIP_RUNTIME_NPM_CI: "1",
            },
          }),
        /ChecksumMismatch/,
      );

      // Valid checksum installs and caches cleanly
      tamperChecksum = false;
      const first = await ensureVerifiedRuntime({
        meta: { name: "@eremion/silan", version: "2.0.0-alpha.1" },
        env: {
          ...process.env,
          SILAN_RUNTIME_CACHE_DIR: cacheDir,
          SILAN_RELEASE_BASE_URL: baseUrl,
          SILAN_SKIP_RUNTIME_NPM_CI: "1",
        },
      });
      assert.equal(first.source, "downloaded");
      assert.equal(fs.existsSync(first.cliEntry), true);
      assert.equal(fs.existsSync(path.join(first.runtimeDir, "apps", "web", "dist", "index.html")), true);

      // Second call uses local cache without redownloading
      const second = await ensureVerifiedRuntime({
        meta: { name: "@eremion/silan", version: "2.0.0-alpha.1" },
        env: {
          ...process.env,
          SILAN_RUNTIME_CACHE_DIR: cacheDir,
          SILAN_RELEASE_BASE_URL: baseUrl,
          SILAN_SKIP_RUNTIME_NPM_CI: "1",
        },
      });
      assert.equal(second.source, "cache");

      // Launcher meta flags work cleanly
      let outBuf = "";
      const code = await runLauncherCli(["--launcher-info"], {
        env: { ...process.env, SILAN_RUNTIME_CACHE_DIR: cacheDir, SILAN_RELEASE_BASE_URL: baseUrl },
        stdout: { write: (s: string) => { outBuf += s; return true; } },
      });
      assert.equal(code, 0);
      const info = JSON.parse(outBuf) as { package: string; version: string };
      assert.equal(info.package, "@eremion/silan");
      assert.equal(info.version, readLauncherPackageMeta().version);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(webDistFixture, { recursive: true, force: true });
  }
});
