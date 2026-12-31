import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  generateHeaderBmpBuffer,
  generateSidebarBmpBuffer,
  HEADER_DIMENSIONS,
  parseAndValidateBmp24,
  SIDEBAR_DIMENSIONS,
} from "../apps/desktop/scripts/generate-nsis-assets.mjs";
import { applyPendingUpgradeRollbackIfPresent } from "../packages/ports/src/backup/upgrade-snapshot.ts";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";
import {
  DEFAULT_NODE24_VERSION,
  parseNodeShasums256,
  resolveNodeDistUrls,
  resolveTargetSpec,
  stageDesktopRuntime,
  validateArchiveEntryPaths,
  validateNode24Version,
  verifyDesktopRuntimeLayout,
} from "../scripts/build-desktop-runtime.mjs";
import { validateReleaseVersion } from "../scripts/build-npm-release.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveTarBin(): string {
  if (process.platform === "win32") {
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(systemTar)) return systemTar;
  }
  return "tar";
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function walkTextFiles(dir: string, exts: ReadonlySet<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === "target" || name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walkTextFiles(full, exts, out);
    else if (st.isFile() && exts.has(path.extname(name).toLowerCase())) out.push(full);
  }
  return out;
}

test("DESKTOP-CONFIG-1: Tauri v2 config, least-privilege capabilities, icons, and Ring-2/brand boundaries stay intact", () => {
  const confPath = path.join(ROOT, "apps", "desktop", "src-tauri", "tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8")) as {
    productName: string;
    version: string;
    identifier: string;
    build: { frontendDist: string };
    app: {
      windows: Array<{
        label: string;
        decorations?: boolean;
        resizable?: boolean;
        minWidth?: number;
        minHeight?: number;
      }>;
      security: { csp: string; capabilities: string[] };
    };
    bundle: {
      active: boolean;
      icon: string[];
      resources: Record<string, string>;
      macOS?: { minimumSystemVersion?: string; signingIdentity?: string | null };
      windows?: {
        nsis?: {
          installMode?: string;
          installerIcon?: string;
          headerImage?: string;
          sidebarImage?: string;
          installerHooks?: string;
          languages?: string[];
          displayLanguageSelector?: boolean;
          startMenuFolder?: string;
        };
      };
    };
  };

  assert.equal(conf.productName, "Silan");
  assert.equal(conf.identifier, "io.silan.app");
  assert.equal(validateReleaseVersion(conf.version), conf.version);
  assert.equal(conf.build.frontendDist, "../shell");
  assert.equal(conf.bundle.active, true);
  assert.equal(conf.bundle.resources["resources/runtime"], "runtime");
  assert.equal(conf.bundle.macOS?.signingIdentity, null, "Alpha phase ships unsigned by default");

  // Frameless modern main window contract
  const mainWin = conf.app.windows.find((w) => w.label === "main");
  assert.ok(mainWin, "Missing main window config in tauri.conf.json");
  assert.equal(mainWin.decorations, false, "Main desktop window must be frameless (decorations: false)");
  assert.equal(mainWin.resizable, true);
  assert.equal(mainWin.minWidth, 960);
  assert.equal(mainWin.minHeight, 640);

  // Modern minimalist Windows NSIS installer configuration & verified 24-bit uncompressed BMP graphics
  const nsis = conf.bundle.windows?.nsis;
  assert.ok(nsis, "Missing bundle.windows.nsis configuration");
  assert.equal(nsis.installMode, "currentUser");
  assert.equal(nsis.installerIcon, "icons/icon.ico");
  assert.equal(nsis.headerImage, "nsis/header.bmp");
  assert.equal(nsis.sidebarImage, "nsis/sidebar.bmp");
  assert.equal(nsis.installerHooks, "nsis/hooks.nsh");
  assert.deepStrictEqual(nsis.languages, ["SimpChinese", "English"]);
  assert.equal(nsis.displayLanguageSelector, false);
  assert.equal(nsis.startMenuFolder, "Silan");

  const headerBmpBuf = fs.readFileSync(path.join(ROOT, "apps", "desktop", "src-tauri", nsis.headerImage!));
  const sidebarBmpBuf = fs.readFileSync(path.join(ROOT, "apps", "desktop", "src-tauri", nsis.sidebarImage!));
  parseAndValidateBmp24(headerBmpBuf, HEADER_DIMENSIONS.width, HEADER_DIMENSIONS.height);
  parseAndValidateBmp24(sidebarBmpBuf, SIDEBAR_DIMENSIONS.width, SIDEBAR_DIMENSIONS.height);
  assert.ok(headerBmpBuf.equals(generateHeaderBmpBuffer()), "header.bmp must match reproducible generator output");
  assert.ok(sidebarBmpBuf.equals(generateSidebarBmpBuffer()), "sidebar.bmp must match reproducible generator output");

  const hooksNsh = fs.readFileSync(path.join(ROOT, "apps", "desktop", "src-tauri", nsis.installerHooks!), "utf8");
  assert.ok(hooksNsh.includes("!macro NSIS_HOOK_PREINSTALL"));
  assert.ok(hooksNsh.includes("!macro NSIS_HOOK_POSTINSTALL"));
  assert.ok(hooksNsh.includes("!macro NSIS_HOOK_PREUNINSTALL"));
  assert.ok(hooksNsh.includes('IfFileExists "$INSTDIR\\Silan.exe"'), "hooks.nsh must probe $INSTDIR\\Silan.exe");
  assert.ok(
    hooksNsh.includes('nsExec::ExecToLog \'"$INSTDIR\\Silan.exe" --quit\''),
    "hooks.nsh must request graceful --quit before force kill",
  );
  assert.ok(
    hooksNsh.includes('nsExec::ExecToLog \'taskkill /F /IM "Silan.exe" /T\''),
    "hooks.nsh must run fail-safe taskkill fallback on Silan.exe",
  );
  assert.ok(
    hooksNsh.includes('IfFileExists "$INSTDIR\\resources\\runtime\\node\\node.exe"'),
    "hooks.nsh must probe embedded runtime node.exe",
  );
  assert.ok(
    hooksNsh.includes("Get-CimInstance Win32_Process") &&
      hooksNsh.includes("Name='node.exe'") &&
      hooksNsh.includes("StartsWith") &&
      hooksNsh.includes("$INSTDIR") &&
      hooksNsh.includes("Stop-Process"),
    "hooks.nsh must terminate any embedded node.exe process under $INSTDIR before NTFS extraction",
  );

  // Desktop Tauri shell must support --quit / --shutdown for NSIS & single-instance graceful exit
  const tauriLibRs = fs.readFileSync(path.join(ROOT, "apps", "desktop", "src-tauri", "src", "lib.rs"), "utf8");
  assert.ok(tauriLibRs.includes('"--quit"') && tauriLibRs.includes('"--shutdown"'));
  assert.ok(tauriLibRs.includes("EXIT_REQUESTED_BY_USER"));
  assert.ok(tauriLibRs.includes("request_graceful_app_exit"));

  // Strict CSP on thin shell surfaces (no wildcard remote connect-src, blocks objects/frames, allows curated HTTPS cover art)
  const csp = conf.app.security.csp;
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(csp.includes("connect-src 'self' http://127.0.0.1:* http://localhost:*"));
  assert.ok(
    csp.includes("img-src 'self' data: blob: https://silan.io https:"),
    "CSP img-src must allow curated https://silan.io/covers/*.webp and custom HTTPS cover artworks",
  );
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.doesNotMatch(csp, /connect-src[^;]*https:/i);
  assert.doesNotMatch(csp, /connect-src[^;]*https?:\s*\*/i);

  // Shell surfaces exist and preserve #desktopBootstrap=slnd_... hash handoff
  const indexHtmlPath = path.join(ROOT, "apps", "desktop", "shell", "index.html");
  assert.ok(fs.existsSync(indexHtmlPath));
  assert.ok(fs.existsSync(path.join(ROOT, "apps", "desktop", "shell", "quick-summon.html")));
  const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
  assert.ok(indexHtml.includes("#desktopBootstrap="), "shell/index.html must validate #desktopBootstrap= hash fragment");
  assert.ok(indexHtml.includes("window.location.replace(info.url)"));

  // Capabilities: least privilege, loopback-only window chrome IPC, zero wildcard HTTPS, zero shell/fs/os/http/process grants
  const capPath = path.join(ROOT, "apps", "desktop", "src-tauri", "capabilities", "default.json");
  const cap = JSON.parse(fs.readFileSync(capPath, "utf8")) as {
    identifier: string;
    windows: string[];
    permissions: string[];
    remote?: { urls?: string[] };
  };
  assert.equal(cap.identifier, "default");
  assert.deepStrictEqual(cap.windows, ["main", "quick-summon"]);
  assert.deepStrictEqual(
    cap.remote,
    { urls: ["http://127.0.0.1:*", "http://localhost:*"] },
    "Remote capability scope must strictly permit loopback HTTP origins only",
  );
  for (const remoteUrl of cap.remote?.urls ?? []) {
    assert.match(
      remoteUrl,
      /^http:\/\/(127\.0\.0\.1|localhost):\*$/,
      `Non-loopback or HTTPS remote capability URL forbidden: ${remoteUrl}`,
    );
  }
  const requiredWindowControls = [
    "core:window:allow-minimize",
    "core:window:allow-maximize",
    "core:window:allow-unmaximize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-internal-toggle-maximize",
    "core:window:allow-close",
    "core:window:allow-is-maximized",
    "core:window:allow-start-dragging",
  ];
  for (const reqPerm of requiredWindowControls) {
    assert.ok(cap.permissions.includes(reqPerm), `Missing required frameless window permission: ${reqPerm}`);
  }
  for (const perm of cap.permissions) {
    assert.ok(!perm.includes("*"), `Wildcard IPC permission forbidden: ${perm}`);
    assert.doesNotMatch(perm, /^(shell|fs|http|os|process):/i, `Over-broad native plugin permission forbidden: ${perm}`);
  }

  // All configured bundle icons + tray icons exist with valid binary magic headers
  const expectedMagic: Record<string, string> = {
    ".png": "89504e470d0a1a0a",
    ".ico": "00000100",
    ".icns": "69636e73",
  };
  const iconPaths = [
    ...conf.bundle.icon,
    "icons/tray-icon.png",
    "icons/tray-icon-template.png",
  ];
  for (const rel of iconPaths) {
    const abs = path.join(ROOT, "apps", "desktop", "src-tauri", rel);
    assert.ok(fs.existsSync(abs), `Missing desktop icon: ${rel}`);
    const magic = expectedMagic[path.extname(rel).toLowerCase()];
    assert.ok(magic, `Unexpected icon extension: ${rel}`);
    const head = fs.readFileSync(abs).subarray(0, magic.length / 2).toString("hex");
    assert.equal(head, magic, `Invalid binary header for ${rel}`);
  }

  // .gitignore prevents staged runtime/target artifacts from entering git
  const desktopGitignore = fs.readFileSync(path.join(ROOT, "apps", "desktop", ".gitignore"), "utf8");
  assert.ok(desktopGitignore.includes("src-tauri/resources/runtime/*"));
  assert.ok(desktopGitignore.includes("!src-tauri/resources/runtime/.gitkeep"));
  assert.ok(desktopGitignore.includes("src-tauri/target/"));

  // Zero banned legacy brand terms across desktop, docker, bundler, and workflow files
  const scanFiles = [
    ...walkTextFiles(path.join(ROOT, "apps", "desktop"), new Set([".rs", ".html", ".json", ".toml", ".md", ".mjs", ".nsh"])),
    ...walkTextFiles(path.join(ROOT, "distribution", "docker"), new Set([".yml", ".yaml", ".md"])),
    path.join(ROOT, "scripts", "build-desktop-runtime.mjs"),
    path.join(ROOT, ".github", "workflows", "desktop-release.yml"),
    path.join(ROOT, "Dockerfile"),
  ];
  const bannedRx = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");
  const hits: string[] = [];
  for (const file of scanFiles) {
    const content = fs.readFileSync(file, "utf8");
    const matched = content.match(bannedRx);
    if (matched) hits.push(`${path.relative(ROOT, file)}: ${[...new Set(matched)].join(", ")}`);
  }
  assert.deepStrictEqual(hits, [], `Banned legacy brand terms detected:\n${hits.join("\n")}`);

  // Pure Ring-2 desktop shell must NEVER import Ring-0/Ring-1 directly
  const rustFiles = walkTextFiles(path.join(ROOT, "apps", "desktop", "src-tauri"), new Set([".rs"]));
  assert.ok(rustFiles.length >= 8);
  for (const rs of rustFiles) {
    const body = fs.readFileSync(rs, "utf8");
    assert.doesNotMatch(body, /packages\/kernel|packages\/vm|rusqlite|sqlite3_open/i, `Ring-2 desktop shell violated boundary in ${rs}`);
  }
});

test("DESKTOP-RUNTIME-1: build-desktop-runtime.mjs validates targets, verifies Node 24 SHASUMS256 fail-closed, stages runtime, and detects tampering", async () => {
  // Node 24 version enforcement
  assert.equal(validateNode24Version(DEFAULT_NODE24_VERSION), DEFAULT_NODE24_VERSION);
  assert.equal(validateNode24Version("v24.24.0"), "24.24.0");
  assert.throws(() => validateNode24Version("22.14.0"), /InvalidNode24Version/);
  assert.throws(() => validateNode24Version("25.0.0"), /InvalidNode24Version/);
  assert.throws(() => validateNode24Version("24.24"), /InvalidNode24Version/);

  // Target spec resolution & cross-platform binary paths
  const winSpec = resolveTargetSpec("win32-x64");
  assert.equal(winSpec.nodeBinaryRelPath, "node/node.exe");
  assert.equal(winSpec.archiveExt, "zip");
  assert.equal(resolveTargetSpec("aarch64-apple-darwin").target, "darwin-arm64");
  assert.equal(resolveTargetSpec("x86_64-apple-darwin").target, "darwin-x64");
  assert.equal(resolveTargetSpec("x86_64-unknown-linux-gnu").target, "linux-x64");
  assert.throws(() => resolveTargetSpec("freebsd-mips"), /UnsupportedDesktopTarget/);

  // Dist URL generation & HTTPS guard
  const winUrls = resolveNodeDistUrls("24.24.0", winSpec);
  assert.equal(winUrls.archiveName, "node-v24.24.0-win-x64.zip");
  assert.equal(winUrls.innerNodePath, "node-v24.24.0-win-x64/node.exe");
  assert.throws(
    () => resolveNodeDistUrls("24.24.0", winSpec, "http://nodejs.org/dist"),
    /InsecureNodeDistUrl/,
  );

  // Archive path traversal guard
  assert.throws(() => validateArchiveEntryPaths(["../escape"]), /UnsafeArchiveEntry/);
  assert.throws(() => validateArchiveEntryPaths(["/etc/passwd"]), /UnsafeArchiveEntry/);
  validateArchiveEntryPaths(["node-v24.24.0-linux-x64/bin/node"]);

  // Parse official-format SHASUMS256.txt
  const sampleHash = "a".repeat(64);
  const parsedSums = parseNodeShasums256(`${sampleHash}  node-v24.24.0-linux-x64.tar.gz\n`);
  assert.equal(parsedSums.get("node-v24.24.0-linux-x64.tar.gz"), sampleHash);

  // CLI --dry-run works without network or writing files
  const dryOut = execFileSync(
    process.execPath,
    [
      "scripts/build-desktop-runtime.mjs",
      "--version",
      "2.0.0-alpha.1",
      "--target",
      "darwin-arm64",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  const dryPlan = JSON.parse(dryOut) as { mode: string; target: string; runtimeVersion: string };
  assert.equal(dryPlan.mode, "dry-run");
  assert.equal(dryPlan.target, "darwin-arm64");
  assert.equal(dryPlan.runtimeVersion, "2.0.0-alpha.1");

  // Full staging test against local loopback Node dist server (with tamper rejection + layout check)
  const tmpRoot = makeTempDir("silan-desk-rt-");
  const webFixture = path.join(tmpRoot, "web-dist");
  const fakeArchiveSrc = path.join(tmpRoot, "fake-node-src");
  const outDir = path.join(tmpRoot, "staged-runtime");
  const cacheDir = path.join(tmpRoot, "node-cache");
  const targetSpec = resolveTargetSpec("linux-x64");
  const stem = "node-v24.24.0-linux-x64";

  fs.mkdirSync(path.join(webFixture, "assets"), { recursive: true });
  fs.writeFileSync(path.join(webFixture, "index.html"), "<!doctype html><title>Silan</title>\n");
  fs.mkdirSync(path.join(fakeArchiveSrc, stem, "bin"), { recursive: true });
  fs.writeFileSync(path.join(fakeArchiveSrc, stem, "bin", "node"), "#!/bin/sh\necho node24-fixture\n", { mode: 0o755 });

  const archiveName = `${stem}.tar.gz`;
  const archivePath = path.join(tmpRoot, archiveName);
  execFileSync(resolveTarBin(), ["-czf", archivePath, "-C", fakeArchiveSrc, stem]);
  const archiveBytes = fs.readFileSync(archivePath);
  const archiveSha = sha256Buf(archiveBytes);

  let tamperSums = false;
  const srv = http.createServer((req, res) => {
    const pathname = req.url ?? "";
    if (pathname.endsWith("/SHASUMS256.txt")) {
      const hash = tamperSums ? "f".repeat(64) : archiveSha;
      res.statusCode = 200;
      res.end(`${hash}  ${archiveName}\n`);
      return;
    }
    if (pathname.endsWith(`/${archiveName}`)) {
      res.statusCode = 200;
      res.end(archiveBytes);
      return;
    }
    res.statusCode = 404;
    res.end("NotFound");
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    // 1. Tampered SHASUMS256.txt MUST fail closed
    tamperSums = true;
    await assert.rejects(
      () =>
        stageDesktopRuntime({
          version: "2.0.0-alpha.1",
          target: targetSpec.target,
          nodeVersion: "24.24.0",
          outDir,
          webDistDir: webFixture,
          nodeDistBaseUrl: baseUrl,
          skipWebBuild: true,
          skipNpmCi: true,
        }),
      /NodeChecksumMismatch/,
    );

    // 2. Valid checksum stages cleanly and passes layout verification
    tamperSums = false;
    const staged = await stageDesktopRuntime({
      version: "2.0.0-alpha.1",
      target: targetSpec.target,
      nodeVersion: "24.24.0",
      outDir,
      webDistDir: webFixture,
      nodeCacheDir: cacheDir,
      nodeDistBaseUrl: baseUrl,
      skipWebBuild: true,
      skipNpmCi: true,
    });
    assert.equal(staged.verified, true);
    assert.equal(fs.existsSync(path.join(outDir, "node", "node")), true);
    assert.equal(fs.existsSync(path.join(outDir, "silan-runtime", "apps", "cli", "src", "bin.ts")), true);
    assert.equal(fs.existsSync(path.join(outDir, "silan-runtime", "apps", "web", "dist", "index.html")), true);
    assert.equal(fs.existsSync(path.join(outDir, "desktop-pre-upgrade-snapshot.mjs")), true);

    const checkOk = verifyDesktopRuntimeLayout(outDir, "linux-x64");
    assert.equal(checkOk.ok, true);
    assert.deepStrictEqual(checkOk.errors, []);

    // 3. Target mismatch fails verification
    const wrongTarget = verifyDesktopRuntimeLayout(outDir, "win32-x64");
    assert.equal(wrongTarget.ok, false);

    // 4. Post-staging tampering of embedded node binary fails SHA-256 layout check
    fs.appendFileSync(path.join(outDir, "node", "node"), "# tampered\n");
    const tampered = verifyDesktopRuntimeLayout(outDir, "linux-x64");
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e: string) => e.includes("SHA-256 mismatch")));
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("DESKTOP-SNAPSHOT-1: desktop-pre-upgrade-snapshot.mjs captures WAL-safe SQLite snapshot and stages verified offline rollback", async () => {
  const dataDir = makeTempDir("silan-desk-snap-");
  const helperPath = path.join(ROOT, "apps", "desktop", "scripts", "desktop-pre-upgrade-snapshot.mjs");

  try {
    // Seed a real SQLite DB in WAL mode + 0600 local daemon.token
    const dbPath = path.join(dataDir, "workspace.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT NOT NULL);");
    db.exec("INSERT INTO items(id, val) VALUES (1, 'before-upgrade');");
    db.close();

    const secretsDir = path.join(dataDir, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(secretsDir, "daemon.token"), "a".repeat(64), { mode: 0o600 });

    // 1. Create and verify pre-upgrade snapshot via helper CLI
    const createOut = execFileSync(
      process.execPath,
      [
        helperPath,
        "create",
        "--data-dir",
        dataDir,
        "--from-version",
        "2.0.0-alpha.1",
        "--to-version",
        "2.0.0-alpha.2",
        "--runtime-root",
        ROOT,
      ],
      { encoding: "utf8" },
    );
    const created = JSON.parse(createOut) as {
      ok: boolean;
      snapshotId: string;
      sqliteChecked: number;
      entriesCount: number;
    };
    assert.equal(created.ok, true);
    assert.ok(created.snapshotId.startsWith("upsnap_"));
    assert.equal(created.sqliteChecked, 1);
    assert.ok(created.entriesCount >= 1);

    // 2. Simulate failed upgrade mutating live SQLite data
    const mutated = new DatabaseSync(dbPath);
    mutated.exec("UPDATE items SET val = 'broken-upgrade' WHERE id = 1;");
    mutated.close();

    // 3. Stage offline rollback via helper CLI
    const stageOut = execFileSync(
      process.execPath,
      [
        helperPath,
        "stage-rollback",
        "--data-dir",
        dataDir,
        "--snapshot-id",
        created.snapshotId,
        "--runtime-root",
        ROOT,
      ],
      { encoding: "utf8" },
    );
    const staged = JSON.parse(stageOut) as { ok: boolean; staged: boolean; snapshotId: string };
    assert.equal(staged.ok, true);
    assert.equal(staged.staged, true);
    assert.equal(staged.snapshotId, created.snapshotId);

    // 4. Apply staged rollback offline (exact hook called at daemon boot before opening SQLite)
    const applied = await applyPendingUpgradeRollbackIfPresent(dataDir);
    assert.equal(applied.applied, true);
    assert.equal(applied.snapshotId, created.snapshotId);

    const checkDb = new DatabaseSync(dbPath, { readOnly: true });
    const row = checkDb.prepare("SELECT val FROM items WHERE id = 1;").get() as { val: string };
    checkDb.close();
    assert.equal(row.val, "before-upgrade");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("DESKTOP-CI-DOCKER-1: desktop-release.yml cross-platform matrix and VPS self-host Docker files meet security & packaging invariants", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github", "workflows", "desktop-release.yml"), "utf8");
  assert.ok(wf.includes("workflow_dispatch:"));
  assert.ok(wf.includes("dry_run:"));
  assert.ok(wf.includes("attach_release:"));
  assert.ok(wf.includes("windows-latest"));
  assert.ok(wf.includes("nsis,msi"));
  assert.ok(wf.includes("macos-latest"));
  assert.ok(wf.includes("darwin-arm64"));
  assert.ok(wf.includes("darwin-x64"));
  assert.ok(wf.includes("ubuntu-24.04"));
  assert.ok(wf.includes("appimage,deb"));
  assert.ok(wf.includes("scripts/build-desktop-runtime.mjs"));
  assert.ok(wf.includes("--verify-layout"));
  assert.ok(wf.includes("DESKTOP-SHA256SUMS.txt"));
  assert.ok(wf.includes("dry_run != 'true' && needs.validate.outputs.attach_release == 'true'"));
  assert.ok(wf.includes("APPLE_SIGNING_IDENTITY"));
  assert.ok(wf.includes("WINDOWS_CERT_PFX_BASE64"));

  const dockerfile = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
  assert.ok(dockerfile.includes("FROM node:24-slim AS web-builder"));
  assert.ok(dockerfile.includes("scripts/vite-cjk-fonts.ts"));
  assert.ok(dockerfile.includes("FROM node:24-slim AS runtime-deps"));
  assert.ok(dockerfile.includes("FROM node:24-slim AS runtime"));
  assert.ok(dockerfile.includes("USER silan"));
  assert.ok(dockerfile.includes('VOLUME ["/data"]'));
  assert.ok(dockerfile.includes("HEALTHCHECK"));
  assert.ok(dockerfile.includes("/health"));
  assert.ok(dockerfile.includes("bubblewrap"));
  assert.ok(dockerfile.includes("ripgrep"));
  assert.ok(dockerfile.includes("--allow-non-loopback"));
  assert.ok(dockerfile.includes("--web-dist"));

  const dockerignore = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  assert.ok(dockerignore.includes(".git"));
  assert.ok(dockerignore.includes("apps/desktop/"));
  assert.ok(dockerignore.includes("node_modules/"));

  const compose = fs.readFileSync(
    path.join(ROOT, "distribution", "docker", "docker-compose.yml"),
    "utf8",
  );
  assert.ok(compose.includes("127.0.0.1"));
  assert.ok(compose.includes("silan_data:/data"));
  assert.ok(compose.includes("no-new-privileges:true"));
  assert.ok(compose.includes("read_only: true"));
  assert.ok(compose.includes("/health"));

  const dockerReadme = fs.readFileSync(
    path.join(ROOT, "distribution", "docker", "README.md"),
    "utf8",
  );
  assert.ok(dockerReadme.includes("/api/system/upgrade-snapshots"));
  assert.ok(dockerReadme.includes("pending-rollback.json"));
  assert.ok(dockerReadme.includes("bubblewrap"));
  assert.ok(dockerReadme.includes("ripgrep"));
});
