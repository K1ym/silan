#!/usr/bin/env node
/**
 * Stages the self-contained desktop runtime payload into `apps/desktop/src-tauri/resources/runtime/`:
 *   1. Official slim Node 24 executable (verified fail-closed against official `SHASUMS256.txt`)
 *   2. `silan-runtime/` tree (reusing the exact same runtime assembly as `scripts/build-npm-release.mjs`)
 *   3. `desktop-pre-upgrade-snapshot.mjs` helper (WAL-safe pre-upgrade snapshot + offline rollback)
 *   4. `manifest.json` recording target, versions, relative entrypoints, and SHA-256 digests
 *
 * Ensures Windows (`.exe`/`.msi`), macOS (`.dmg`), and Linux (`.AppImage`/`.deb`) installers
 * run out of the box with zero external Node installation and identical `node:sqlite` behavior.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  sha256 as sha256File,
  stageRuntimeTree,
  validateReleaseVersion,
} from "./build-npm-release.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

export const DEFAULT_NODE24_VERSION = "24.24.0";
export const DEFAULT_NODE_DIST_BASE_URL = "https://nodejs.org/dist";
const NODE24_SEMVER_RX = /^24\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export const SUPPORTED_DESKTOP_TARGETS = Object.freeze({
  "win32-x64": Object.freeze({
    target: "win32-x64",
    nodePlatform: "win",
    nodeArch: "x64",
    archiveExt: "zip",
    binaryName: "node.exe",
    nodeBinaryRelPath: "node/node.exe",
    isWindows: true,
  }),
  "darwin-arm64": Object.freeze({
    target: "darwin-arm64",
    nodePlatform: "darwin",
    nodeArch: "arm64",
    archiveExt: "tar.gz",
    binaryName: "node",
    nodeBinaryRelPath: "node/node",
    isWindows: false,
  }),
  "darwin-x64": Object.freeze({
    target: "darwin-x64",
    nodePlatform: "darwin",
    nodeArch: "x64",
    archiveExt: "tar.gz",
    binaryName: "node",
    nodeBinaryRelPath: "node/node",
    isWindows: false,
  }),
  "linux-x64": Object.freeze({
    target: "linux-x64",
    nodePlatform: "linux",
    nodeArch: "x64",
    archiveExt: "tar.gz",
    binaryName: "node",
    nodeBinaryRelPath: "node/node",
    isWindows: false,
  }),
  "linux-arm64": Object.freeze({
    target: "linux-arm64",
    nodePlatform: "linux",
    nodeArch: "arm64",
    archiveExt: "tar.gz",
    binaryName: "node",
    nodeBinaryRelPath: "node/node",
    isWindows: false,
  }),
});

export function resolveTargetSpec(rawTarget) {
  const normalized = (rawTarget || `${process.platform}-${process.arch}`).trim().toLowerCase();
  const aliasMap = {
    "windows-x64": "win32-x64",
    "x86_64-pc-windows-msvc": "win32-x64",
    "aarch64-apple-darwin": "darwin-arm64",
    "x86_64-apple-darwin": "darwin-x64",
    "x86_64-unknown-linux-gnu": "linux-x64",
    "aarch64-unknown-linux-gnu": "linux-arm64",
  };
  const key = aliasMap[normalized] ?? normalized;
  const spec = SUPPORTED_DESKTOP_TARGETS[key];
  if (!spec) {
    throw new Error(
      `UnsupportedDesktopTarget: '${rawTarget}' (supported: ${Object.keys(SUPPORTED_DESKTOP_TARGETS).join(", ")})`,
    );
  }
  return spec;
}

export function validateNode24Version(raw) {
  const clean = String(raw ?? "").replace(/^v/u, "").trim();
  if (!NODE24_SEMVER_RX.test(clean)) {
    throw new Error(
      `InvalidNode24Version: '${raw}' must be an exact Node 24 LTS version (e.g. ${DEFAULT_NODE24_VERSION})`,
    );
  }
  return clean;
}

export function validateDistBaseUrl(rawUrl) {
  const trimmed = (rawUrl || DEFAULT_NODE_DIST_BASE_URL).trim().replace(/\/+$/u, "");
  const parsed = new URL(trimmed);
  const isLoopback =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(`InsecureNodeDistUrl: base URL must use https:// (got ${parsed.protocol})`);
  }
  return trimmed;
}

export function resolveNodeDistUrls(nodeVersion, targetSpec, baseUrl = DEFAULT_NODE_DIST_BASE_URL) {
  const cleanNodeVer = validateNode24Version(nodeVersion);
  const safeBase = validateDistBaseUrl(baseUrl);
  const stem = `node-v${cleanNodeVer}-${targetSpec.nodePlatform}-${targetSpec.nodeArch}`;
  const archiveName = `${stem}.${targetSpec.archiveExt}`;
  const innerNodePath = targetSpec.isWindows ? `${stem}/node.exe` : `${stem}/bin/node`;
  return {
    nodeVersion: cleanNodeVer,
    stem,
    archiveName,
    archiveUrl: `${safeBase}/v${cleanNodeVer}/${archiveName}`,
    shasumsUrl: `${safeBase}/v${cleanNodeVer}/SHASUMS256.txt`,
    innerNodePath,
  };
}

export function parseNodeShasums256(text) {
  const map = new Map();
  for (const rawLine of String(text).split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/u.exec(line);
    if (match?.[1] && match[2]) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

export function validateArchiveEntryPaths(entries) {
  for (const raw of entries) {
    const entry = String(raw).trim();
    if (!entry) continue;
    if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/u.test(entry)) {
      throw new Error(`UnsafeArchiveEntry: absolute path rejected (${entry})`);
    }
    const normalized = entry.replace(/\\/gu, "/");
    if (normalized.split("/").some((seg) => seg === "..")) {
      throw new Error(`UnsafeArchiveEntry: parent traversal rejected (${entry})`);
    }
  }
}

export function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function fetchBuffer(url, fetchFn = globalThis.fetch) {
  const res = await fetchFn(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`NodeDownloadFailed: HTTP ${res.status} fetching ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function runNpmSync(args, options) {
  if (process.platform === "win32") {
    const bundledNpmCli = path.join(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    if (fs.existsSync(bundledNpmCli)) {
      return execFileSync(process.execPath, [bundledNpmCli, ...args], options);
    }
    return execFileSync("cmd.exe", ["/d", "/s", "/c", "npm.cmd", ...args], options);
  }
  return execFileSync("npm", args, options);
}

function resolveTarBinary() {
  if (process.platform === "win32") {
    // Explicitly prefer Windows System32 bsdtar (`tar.exe`) so Git Bash's GNU `tar` never shadows it.
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(systemTar)) return systemTar;
  }
  return "tar";
}

function extractNodeBinaryFromArchive(archivePath, targetSpec, distMeta, workDir) {
  const extractDir = path.join(workDir, "extracted");
  fs.mkdirSync(extractDir, { recursive: true });

  if (targetSpec.archiveExt === "tar.gz") {
    const tarBin = resolveTarBinary();
    const listed = execFileSync(tarBin, ["-tzf", archivePath], { encoding: "utf8" });
    validateArchiveEntryPaths(listed.split(/\r?\n/u));
    execFileSync(tarBin, ["-xzf", archivePath, "-C", extractDir, distMeta.innerNodePath], {
      stdio: "ignore",
    });
  } else if (targetSpec.archiveExt === "zip") {
    if (process.platform === "win32") {
      const tarBin = resolveTarBinary();
      const listed = execFileSync(tarBin, ["-tf", archivePath], { encoding: "utf8" });
      validateArchiveEntryPaths(listed.split(/\r?\n/u));
      execFileSync(tarBin, ["-xf", archivePath, "-C", extractDir, distMeta.innerNodePath], {
        stdio: "ignore",
      });
    } else {
      const listed = execFileSync("unzip", ["-Z1", archivePath], { encoding: "utf8" });
      validateArchiveEntryPaths(listed.split(/\r?\n/u));
      execFileSync("unzip", ["-q", archivePath, distMeta.innerNodePath, "-d", extractDir], {
        stdio: "ignore",
      });
    }
  } else {
    throw new Error(`UnsupportedArchiveExt: ${targetSpec.archiveExt}`);
  }

  const extractedBin = path.join(extractDir, ...distMeta.innerNodePath.split("/"));
  const st = fs.lstatSync(extractedBin);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`InvalidExtractedNodeBinary: '${extractedBin}' is missing or a symlink`);
  }
  return extractedBin;
}

export async function acquireVerifiedNodeBinary(options) {
  const {
    nodeVersion,
    targetSpec,
    destPath,
    nodeBinOverride,
    nodeCacheDir,
    nodeDistBaseUrl = DEFAULT_NODE_DIST_BASE_URL,
    fetchFn = globalThis.fetch,
  } = options;

  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  if (nodeBinOverride) {
    const src = path.resolve(nodeBinOverride);
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`InvalidNodeBinOverride: '${src}' must be a regular file`);
    }
    fs.copyFileSync(src, destPath);
    if (!targetSpec.isWindows && process.platform !== "win32") {
      fs.chmodSync(destPath, 0o755);
    }
    return {
      source: "local-override",
      archiveName: null,
      archiveSha256: null,
      binarySha256: sha256File(destPath),
      binaryBytes: fs.statSync(destPath).size,
    };
  }

  const distMeta = resolveNodeDistUrls(nodeVersion, targetSpec, nodeDistBaseUrl);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-node24-"));

  try {
    const cachedSumsPath = nodeCacheDir
      ? path.join(nodeCacheDir, `v${distMeta.nodeVersion}`, "SHASUMS256.txt")
      : null;
    const cachedArchivePath = nodeCacheDir
      ? path.join(nodeCacheDir, `v${distMeta.nodeVersion}`, distMeta.archiveName)
      : null;

    let shasumsText;
    if (cachedSumsPath && fs.existsSync(cachedSumsPath)) {
      shasumsText = fs.readFileSync(cachedSumsPath, "utf8");
    } else {
      const sumsBuf = await fetchBuffer(distMeta.shasumsUrl, fetchFn);
      shasumsText = sumsBuf.toString("utf8");
      if (cachedSumsPath) {
        fs.mkdirSync(path.dirname(cachedSumsPath), { recursive: true });
        fs.writeFileSync(cachedSumsPath, shasumsText, "utf8");
      }
    }

    const sums = parseNodeShasums256(shasumsText);
    const expectedArchiveHash = sums.get(distMeta.archiveName);
    if (!expectedArchiveHash) {
      throw new Error(
        `MissingNodeChecksum: '${distMeta.archiveName}' not found in official SHASUMS256.txt`,
      );
    }

    let archivePath;
    let source = "downloaded";
    if (cachedArchivePath && fs.existsSync(cachedArchivePath)) {
      const cachedHash = sha256File(cachedArchivePath);
      if (cachedHash === expectedArchiveHash) {
        archivePath = cachedArchivePath;
        source = "cache";
      }
    }

    if (!archivePath) {
      const archiveBuf = await fetchBuffer(distMeta.archiveUrl, fetchFn);
      const actualHash = sha256Buffer(archiveBuf);
      if (actualHash !== expectedArchiveHash) {
        throw new Error(
          `NodeChecksumMismatch: ${distMeta.archiveName} expected ${expectedArchiveHash}, got ${actualHash}`,
        );
      }
      archivePath = cachedArchivePath ?? path.join(workDir, distMeta.archiveName);
      fs.mkdirSync(path.dirname(archivePath), { recursive: true });
      fs.writeFileSync(archivePath, archiveBuf);
    }

    const extractedBin = extractNodeBinaryFromArchive(archivePath, targetSpec, distMeta, workDir);
    fs.copyFileSync(extractedBin, destPath);
    if (!targetSpec.isWindows && process.platform !== "win32") {
      fs.chmodSync(destPath, 0o755);
    }
    return {
      source,
      archiveName: distMeta.archiveName,
      archiveSha256: expectedArchiveHash,
      binarySha256: sha256File(destPath),
      binaryBytes: fs.statSync(destPath).size,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export function verifyDesktopRuntimeLayout(outDir, expectedTarget) {
  const resolvedOut = path.resolve(outDir);
  const errors = [];
  const manifestPath = path.join(resolvedOut, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, outDir: resolvedOut, errors: ["Missing manifest.json"] };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      outDir: resolvedOut,
      errors: [`Corrupt manifest.json: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (manifest.schemaVersion !== 1) errors.push(`Unexpected schemaVersion: ${manifest.schemaVersion}`);
  if (typeof manifest.runtimeVersion !== "string" || !manifest.runtimeVersion) {
    errors.push("Missing runtimeVersion in manifest.json");
  }
  if (typeof manifest.target !== "string" || !(manifest.target in SUPPORTED_DESKTOP_TARGETS)) {
    errors.push(`Invalid target in manifest.json: ${manifest.target}`);
  }
  if (expectedTarget) {
    const expectedSpec = resolveTargetSpec(expectedTarget);
    if (manifest.target !== expectedSpec.target) {
      errors.push(`Target mismatch: expected ${expectedSpec.target}, got ${manifest.target}`);
    }
  }

  const requiredFiles = [
    manifest.node?.relativePath,
    manifest.entrypoints?.cli,
    manifest.entrypoints?.webDistIndex,
    manifest.entrypoints?.preUpgradeSnapshotHelper,
  ];
  for (const rel of requiredFiles) {
    if (typeof rel !== "string" || !rel || rel.includes("..") || path.isAbsolute(rel)) {
      errors.push(`Invalid manifest path: ${String(rel)}`);
      continue;
    }
    const abs = path.join(resolvedOut, ...rel.split("/"));
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) {
        errors.push(`Required staged file is missing or symlinked: ${rel}`);
      }
    } catch {
      errors.push(`Missing staged file: ${rel}`);
    }
  }

  if (manifest.node?.relativePath && manifest.node?.sha256) {
    const nodeAbs = path.join(resolvedOut, ...manifest.node.relativePath.split("/"));
    if (fs.existsSync(nodeAbs)) {
      const actualNodeSha = sha256File(nodeAbs);
      if (actualNodeSha !== manifest.node.sha256) {
        errors.push(
          `Node binary SHA-256 mismatch: expected ${manifest.node.sha256}, got ${actualNodeSha}`,
        );
      }
    }
  }

  if (manifest.entrypoints?.preUpgradeSnapshotHelper && manifest.hashes?.preUpgradeSnapshotHelperSha256) {
    const helperAbs = path.join(
      resolvedOut,
      ...manifest.entrypoints.preUpgradeSnapshotHelper.split("/"),
    );
    if (fs.existsSync(helperAbs)) {
      const actualHelperSha = sha256File(helperAbs);
      if (actualHelperSha !== manifest.hashes.preUpgradeSnapshotHelperSha256) {
        errors.push("Pre-upgrade snapshot helper SHA-256 mismatch");
      }
    }
  }

  return { ok: errors.length === 0, outDir: resolvedOut, manifest, errors };
}

export async function stageDesktopRuntime(options) {
  const version = validateReleaseVersion(options.version);
  const nodeVersion = validateNode24Version(options.nodeVersion ?? DEFAULT_NODE24_VERSION);
  const targetSpec = resolveTargetSpec(options.target);
  const outDir = path.resolve(
    options.outDir ?? path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "runtime"),
  );
  const webDistDir = path.resolve(options.webDistDir ?? path.join(repoRoot, "apps", "web", "dist"));
  const distMeta = resolveNodeDistUrls(nodeVersion, targetSpec, options.nodeDistBaseUrl);

  const plan = {
    mode: options.dryRun ? "dry-run" : "stage",
    runtimeVersion: version,
    nodeVersion,
    target: targetSpec.target,
    outDir,
    webDistDir,
    nodeSource: options.nodeBin ? path.resolve(options.nodeBin) : distMeta.archiveUrl,
    nodeShasumsUrl: options.nodeBin ? null : distMeta.shasumsUrl,
    expectedLayout: {
      manifest: "manifest.json",
      nodeBinary: targetSpec.nodeBinaryRelPath,
      runtimeDir: "silan-runtime",
      cliEntry: "silan-runtime/apps/cli/src/bin.ts",
      webDistIndex: "silan-runtime/apps/web/dist/index.html",
      preUpgradeSnapshotHelper: "desktop-pre-upgrade-snapshot.mjs",
    },
  };

  if (options.dryRun) {
    return plan;
  }

  if (!options.skipWebBuild) {
    runNpmSync(["--prefix", "apps/web", "run", "build"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
  }

  // Stage into a sibling temporary directory first, then swap cleanly (preserving `.gitkeep` in outDir).
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(path.dirname(outDir), ".desktop-runtime-stage-"));

  try {
    const runtimeDest = path.join(stageDir, "silan-runtime");
    stageRuntimeTree({
      version,
      webDistDir,
      destDir: runtimeDest,
      repoRoot,
    });

    if (!options.skipNpmCi) {
      runNpmSync(["ci", "--omit=dev"], {
        cwd: runtimeDest,
        stdio: "inherit",
      });
    }

    const helperSrc = path.join(
      repoRoot,
      "apps",
      "desktop",
      "scripts",
      "desktop-pre-upgrade-snapshot.mjs",
    );
    const helperDst = path.join(stageDir, "desktop-pre-upgrade-snapshot.mjs");
    fs.copyFileSync(helperSrc, helperDst);
    if (process.platform !== "win32") {
      fs.chmodSync(helperDst, 0o755);
    }

    const nodeDest = path.join(stageDir, ...targetSpec.nodeBinaryRelPath.split("/"));
    const nodeMeta = await acquireVerifiedNodeBinary({
      nodeVersion,
      targetSpec,
      destPath: nodeDest,
      nodeBinOverride: options.nodeBin,
      nodeCacheDir: options.nodeCacheDir,
      nodeDistBaseUrl: options.nodeDistBaseUrl,
      fetchFn: options.fetchFn,
    });

    const manifest = {
      schemaVersion: 1,
      runtimeVersion: version,
      target: targetSpec.target,
      builtAt: new Date().toISOString(),
      node: {
        version: nodeVersion,
        relativePath: targetSpec.nodeBinaryRelPath,
        binaryName: targetSpec.binaryName,
        source: nodeMeta.source,
        archiveName: nodeMeta.archiveName,
        archiveSha256: nodeMeta.archiveSha256,
        sha256: nodeMeta.binarySha256,
        sizeBytes: nodeMeta.binaryBytes,
      },
      entrypoints: {
        runtimeRoot: "silan-runtime",
        cli: "silan-runtime/apps/cli/src/bin.ts",
        webDistDir: "silan-runtime/apps/web/dist",
        webDistIndex: "silan-runtime/apps/web/dist/index.html",
        preUpgradeSnapshotHelper: "desktop-pre-upgrade-snapshot.mjs",
      },
      hashes: {
        preUpgradeSnapshotHelperSha256: sha256File(helperDst),
      },
    };
    fs.writeFileSync(
      path.join(stageDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    // Preserve `.gitkeep` if present inside `outDir` while replacing all staged runtime entries cleanly.
    const hadGitkeep = fs.existsSync(path.join(outDir, ".gitkeep"));
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    if (hadGitkeep) {
      fs.writeFileSync(path.join(outDir, ".gitkeep"), "", "utf8");
    }
    for (const entry of fs.readdirSync(stageDir)) {
      fs.renameSync(path.join(stageDir, entry), path.join(outDir, entry));
    }

    const verification = verifyDesktopRuntimeLayout(outDir, targetSpec.target);
    if (!verification.ok) {
      throw new Error(`StagedLayoutVerificationFailed: ${verification.errors.join("; ")}`);
    }

    return {
      ...plan,
      manifest,
      verified: true,
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {
    version: "",
    target: `${process.platform}-${process.arch}`,
    nodeVersion: DEFAULT_NODE24_VERSION,
    outDir: path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "runtime"),
    webDistDir: path.join(repoRoot, "apps", "web", "dist"),
    nodeBin: undefined,
    nodeCacheDir: process.env.SILAN_NODE_CACHE_DIR || undefined,
    nodeDistBaseUrl: process.env.SILAN_NODE_DIST_BASE_URL || DEFAULT_NODE_DIST_BASE_URL,
    skipWebBuild: false,
    skipNpmCi: false,
    dryRun: false,
    verifyLayout: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" && argv[i + 1]) opts.version = argv[++i];
    else if (arg.startsWith("--version=")) opts.version = arg.slice("--version=".length);
    else if (arg === "--target" && argv[i + 1]) opts.target = argv[++i];
    else if (arg.startsWith("--target=")) opts.target = arg.slice("--target=".length);
    else if (arg === "--node-version" && argv[i + 1]) opts.nodeVersion = argv[++i];
    else if (arg.startsWith("--node-version=")) opts.nodeVersion = arg.slice("--node-version=".length);
    else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg.startsWith("--out-dir=")) opts.outDir = path.resolve(arg.slice("--out-dir=".length));
    else if (arg === "--web-dist-dir" && argv[i + 1]) opts.webDistDir = path.resolve(argv[++i]);
    else if (arg.startsWith("--web-dist-dir=")) opts.webDistDir = path.resolve(arg.slice("--web-dist-dir=".length));
    else if (arg === "--node-bin" && argv[i + 1]) opts.nodeBin = path.resolve(argv[++i]);
    else if (arg.startsWith("--node-bin=")) opts.nodeBin = path.resolve(arg.slice("--node-bin=".length));
    else if (arg === "--node-cache-dir" && argv[i + 1]) opts.nodeCacheDir = path.resolve(argv[++i]);
    else if (arg.startsWith("--node-cache-dir=")) opts.nodeCacheDir = path.resolve(arg.slice("--node-cache-dir=".length));
    else if (arg === "--node-dist-base-url" && argv[i + 1]) opts.nodeDistBaseUrl = argv[++i];
    else if (arg.startsWith("--node-dist-base-url=")) opts.nodeDistBaseUrl = arg.slice("--node-dist-base-url=".length);
    else if (arg === "--skip-web-build") opts.skipWebBuild = true;
    else if (arg === "--skip-npm-ci") opts.skipNpmCi = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--verify-layout") opts.verifyLayout = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/build-desktop-runtime.mjs --version <2.x.y[-alpha.N]> [--target <win32-x64|darwin-arm64|darwin-x64|linux-x64|linux-arm64>] [--node-version <24.x.y>] [--out-dir <dir>] [--web-dist-dir <dir>] [--node-bin <path>] [--node-cache-dir <dir>] [--skip-web-build] [--skip-npm-ci] [--dry-run] [--verify-layout]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.verifyLayout) {
    const res = verifyDesktopRuntimeLayout(opts.outDir, opts.target);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }
  const result = await stageDesktopRuntime(opts);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[build-desktop-runtime] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
