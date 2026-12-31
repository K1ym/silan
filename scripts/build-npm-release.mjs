#!/usr/bin/env node
/**
 * Builds reproducible release artifacts for the `@eremion/silan` npm distribution takeover:
 *   1. `silan-runtime-v<version>.tar.gz` — self-contained clean-room 4-ring runtime + `apps/web/dist`
 *   2. `SHA256SUMS.txt` — SHA-256 checksum manifest verified fail-closed by the launcher
 *   3. `eremion-silan-<version>.tgz` — publishable `@eremion/silan` npm package tarball (zero deps)
 *
 * Enforces SemVer `major >= 2` so `@eremion/silan` never downgrades below legacy `1.3.1`.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const SEMVER_V2_RX = /^([2-9]|[1-9]\d+)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/u;

function parseArgs(argv) {
  const opts = {
    version: "",
    outDir: path.join(repoRoot, "release-artifacts"),
    webDistDir: path.join(repoRoot, "apps", "web", "dist"),
    skipWebBuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" && argv[i + 1]) {
      opts.version = argv[++i].replace(/^v/u, "").trim();
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length).replace(/^v/u, "").trim();
    } else if (arg === "--out-dir" && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg.startsWith("--out-dir=")) {
      opts.outDir = path.resolve(arg.slice("--out-dir=".length));
    } else if (arg === "--web-dist-dir" && argv[i + 1]) {
      opts.webDistDir = path.resolve(argv[++i]);
    } else if (arg.startsWith("--web-dist-dir=")) {
      opts.webDistDir = path.resolve(arg.slice("--web-dist-dir=".length));
    } else if (arg === "--skip-web-build") {
      opts.skipWebBuild = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/build-npm-release.mjs --version <2.x.y[-alpha.N]> [--out-dir <dir>] [--web-dist-dir <dir>] [--skip-web-build]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function validateReleaseVersion(raw) {
  const clean = raw.replace(/^v/u, "").trim();
  if (!SEMVER_V2_RX.test(clean)) {
    throw new Error(
      `InvalidReleaseVersion: '${raw}' must be SemVer >= 2.0.0 (e.g. 2.0.0-alpha.1 or 2.0.0) to cleanly supersede legacy @eremion/silan@1.3.1`,
    );
  }
  return clean;
}

export const RUNTIME_DIRS = [
  "packages/kernel",
  "packages/vm",
  "packages/sandbox",
  "packages/contracts",
  "packages/secrets",
  "packages/memory",
  "packages/notes",
  "packages/cognition",
  "packages/ports",
  "apps/daemon",
  "apps/cli",
  "config",
];

export function copyFiltered(src, dst) {
  const SKIP = new Set(["node_modules", ".git", ".silan", "coverage", ".DS_Store", "tests"]);
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) return;
  if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return;
  }
  if (!st.isDirectory()) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src).sort()) {
    if (SKIP.has(name) || name.endsWith(".test.ts") || name.endsWith(".test.tsx")) continue;
    copyFiltered(path.join(src, name), path.join(dst, name));
  }
}

export function stageRuntimeTree({ version, webDistDir, destDir, repoRoot: rootDir = repoRoot }) {
  const cleanVersion = validateReleaseVersion(version);
  const webDistIndex = path.join(webDistDir, "index.html");
  if (!fs.existsSync(webDistIndex)) {
    throw new Error(`MissingWebDist: ${webDistIndex} not found (run apps/web build first)`);
  }

  fs.mkdirSync(destDir, { recursive: true });

  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  rootPkg.version = cleanVersion;
  fs.writeFileSync(path.join(destDir, "package.json"), `${JSON.stringify(rootPkg, null, 2)}\n`, "utf8");

  const rootLock = JSON.parse(fs.readFileSync(path.join(rootDir, "package-lock.json"), "utf8"));
  rootLock.version = cleanVersion;
  if (rootLock.packages?.[""]) rootLock.packages[""].version = cleanVersion;
  fs.writeFileSync(path.join(destDir, "package-lock.json"), `${JSON.stringify(rootLock, null, 2)}\n`, "utf8");

  for (const rel of RUNTIME_DIRS) {
    const absSrc = path.join(rootDir, rel);
    if (fs.existsSync(absSrc)) {
      copyFiltered(absSrc, path.join(destDir, rel));
    }
  }
  copyFiltered(webDistDir, path.join(destDir, "apps", "web", "dist"));
  return { version: cleanVersion, destDir };
}

export function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const version = validateReleaseVersion(opts.version);

  if (!opts.skipWebBuild) {
    console.log("[build-npm-release] Building apps/web -> apps/web/dist...");
    execFileSync("npm", ["--prefix", "apps/web", "run", "build"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
  }

  const webDistIndex = path.join(opts.webDistDir, "index.html");
  if (!fs.existsSync(webDistIndex)) {
    throw new Error(`MissingWebDist: ${webDistIndex} not found (run apps/web build first)`);
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const stageRoot = fs.mkdtempSync(path.join(opts.outDir, ".stage-"));

  try {
    // 1. Stage runtime archive tree
    const runtimeStage = path.join(stageRoot, "runtime");
    stageRuntimeTree({
      version,
      webDistDir: opts.webDistDir,
      destDir: runtimeStage,
      repoRoot,
    });

    const runtimeTarballName = `silan-runtime-v${version}.tar.gz`;
    const runtimeTarballPath = path.join(opts.outDir, runtimeTarballName);
    execFileSync("tar", ["-czf", runtimeTarballPath, "-C", runtimeStage, "."], { stdio: "inherit" });

    // 2. Stage publishable @eremion/silan npm launcher package
    const npmStage = path.join(stageRoot, "npm");
    copyFiltered(path.join(repoRoot, "distribution", "npm"), npmStage);
    const launcherBin = path.join(npmStage, "bin", "silan.mjs");
    fs.chmodSync(launcherBin, 0o755);

    const npmPkgPath = path.join(npmStage, "package.json");
    const npmPkg = JSON.parse(fs.readFileSync(npmPkgPath, "utf8"));
    if (npmPkg.name !== "@eremion/silan") {
      throw new Error(`UnexpectedPackageName: expected '@eremion/silan', got '${npmPkg.name}'`);
    }
    if (npmPkg.bin?.silan !== "bin/silan.mjs") {
      throw new Error("UnexpectedBinEntry: expected bin.silan === 'bin/silan.mjs'");
    }
    npmPkg.version = version;
    fs.writeFileSync(npmPkgPath, `${JSON.stringify(npmPkg, null, 2)}\n`, "utf8");

    const packOut = execFileSync("npm", ["pack", "--pack-destination", opts.outDir, "--json"], {
      cwd: npmStage,
      encoding: "utf8",
    });
    const packMeta = JSON.parse(packOut);
    const npmTarballName = Array.isArray(packMeta) && packMeta[0]?.filename ? packMeta[0].filename : `eremion-silan-${version}.tgz`;
    const npmTarballPath = path.join(opts.outDir, npmTarballName);

    // 3. Generate SHA256SUMS.txt
    const runtimeHash = sha256(runtimeTarballPath);
    const npmHash = sha256(npmTarballPath);
    const sumsPath = path.join(opts.outDir, "SHA256SUMS.txt");
    fs.writeFileSync(
      sumsPath,
      `${runtimeHash}  ${runtimeTarballName}\n${npmHash}  ${npmTarballName}\n`,
      "utf8",
    );

    const summary = {
      package: "@eremion/silan",
      version,
      distTagSuggestion: version.includes("-") ? "next" : "latest",
      runtimeTarball: runtimeTarballPath,
      runtimeSha256: runtimeHash,
      npmTarball: npmTarballPath,
      npmSha256: npmHash,
      checksumsFile: sumsPath,
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
