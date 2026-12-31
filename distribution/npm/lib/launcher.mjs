import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgJsonPath = path.resolve(__dirname, "..", "package.json");

export const DEFAULT_GITHUB_REPO = "K1ym/silan";

export function readLauncherPackageMeta() {
  const raw = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  return {
    name: String(raw.name ?? "@eremion/silan"),
    version: String(raw.version ?? "2.0.0-alpha.1"),
  };
}

export function resolveRuntimeBaseDir(env = process.env) {
  const override = env.SILAN_RUNTIME_CACHE_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".silan", "runtime", "versions");
}

export function resolveReleaseBaseUrl(version, env = process.env) {
  const override = env.SILAN_RELEASE_BASE_URL?.trim();
  if (override) {
    const parsed = new URL(override);
    const isLoopback =
      parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
      throw new Error(`InsecureReleaseUrl: SILAN_RELEASE_BASE_URL must use https:// (got ${parsed.protocol})`);
    }
    return override.replace(/\/+$/u, "");
  }
  const repo = (env.SILAN_RELEASE_REPO?.trim() || DEFAULT_GITHUB_REPO).replace(/^\/+|\/+$/gu, "");
  return `https://github.com/${repo}/releases/download/v${version}`;
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/u.exec(line);
    if (m?.[1] && m[2]) {
      map.set(m[2].trim(), m[1].toLowerCase());
    }
  }
  return map;
}

export function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function validateTarEntryPaths(entries) {
  for (const raw of entries) {
    const entry = raw.trim();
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

async function downloadToFile(url, dstPath, fetchFn = globalThis.fetch) {
  const res = await fetchFn(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`DownloadFailed: HTTP ${res.status} fetching ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dstPath, buf, { mode: 0o600 });
}

export async function ensureVerifiedRuntime(options = {}) {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const meta = options.meta ?? readLauncherPackageMeta();

  const explicitRuntimeDir = env.SILAN_RUNTIME_DIR?.trim();
  if (explicitRuntimeDir) {
    const resolved = path.resolve(explicitRuntimeDir);
    const cliEntry = path.join(resolved, "apps", "cli", "src", "bin.ts");
    if (!fs.existsSync(cliEntry)) {
      throw new Error(`InvalidRuntimeDir: missing ${cliEntry}`);
    }
    return { runtimeDir: resolved, cliEntry, version: meta.version, source: "env" };
  }

  const versionDir = path.join(resolveRuntimeBaseDir(env), meta.version);
  const readyMarker = path.join(versionDir, ".silan-runtime-ready");
  const cliEntry = path.join(versionDir, "apps", "cli", "src", "bin.ts");
  if (fs.existsSync(readyMarker) && fs.existsSync(cliEntry)) {
    return { runtimeDir: versionDir, cliEntry, version: meta.version, source: "cache" };
  }

  const baseUrl = resolveReleaseBaseUrl(meta.version, env);
  const tarballName = `silan-runtime-v${meta.version}.tar.gz`;
  const sumsUrl = `${baseUrl}/SHA256SUMS.txt`;
  const tarballUrl = `${baseUrl}/${tarballName}`;

  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "silan-launcher-"));
  try {
    const sumsPath = path.join(tmpStage, "SHA256SUMS.txt");
    const tarballPath = path.join(tmpStage, tarballName);
    await downloadToFile(sumsUrl, sumsPath, fetchFn);
    const sums = parseSha256Sums(fs.readFileSync(sumsPath, "utf8"));
    const expectedHash = sums.get(tarballName);
    if (!expectedHash) {
      throw new Error(`MissingChecksum: '${tarballName}' not found in SHA256SUMS.txt`);
    }

    await downloadToFile(tarballUrl, tarballPath, fetchFn);
    const actualHash = sha256File(tarballPath);
    if (actualHash !== expectedHash) {
      throw new Error(
        `ChecksumMismatch: ${tarballName} expected ${expectedHash}, got ${actualHash}`,
      );
    }

    const listed = execFileSync("tar", ["-tzf", tarballPath], { encoding: "utf8" });
    validateTarEntryPaths(listed.split(/\r?\n/u));

    const extractDir = path.join(tmpStage, "extracted");
    fs.mkdirSync(extractDir, { recursive: true, mode: 0o700 });
    execFileSync("tar", ["-xzf", tarballPath, "-C", extractDir], { stdio: "ignore" });

    const extractedCli = path.join(extractDir, "apps", "cli", "src", "bin.ts");
    if (!fs.existsSync(extractedCli)) {
      throw new Error(`InvalidRuntimeArchive: extracted archive missing apps/cli/src/bin.ts`);
    }

    fs.mkdirSync(path.dirname(versionDir), { recursive: true, mode: 0o700 });
    fs.rmSync(versionDir, { recursive: true, force: true });
    fs.cpSync(extractDir, versionDir, { recursive: true });
    fs.writeFileSync(
      readyMarker,
      JSON.stringify({ version: meta.version, sha256: actualHash, installedAt: new Date().toISOString() }) + "\n",
      { mode: 0o600 },
    );

    if (!fs.existsSync(path.join(versionDir, "node_modules")) && env.SILAN_SKIP_RUNTIME_NPM_CI !== "1") {
      execFileSync("npm", ["ci", "--omit=dev"], { cwd: versionDir, stdio: "inherit" });
    }

    return { runtimeDir: versionDir, cliEntry, version: meta.version, source: "downloaded" };
  } finally {
    fs.rmSync(tmpStage, { recursive: true, force: true });
  }
}

export async function runLauncherCli(argv, options = {}) {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const meta = readLauncherPackageMeta();

  if (argv[0] === "--launcher-version") {
    stdout.write(`${meta.name}@${meta.version}\n`);
    return 0;
  }

  if (argv[0] === "--launcher-info") {
    const info = {
      package: meta.name,
      version: meta.version,
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      runtimeCacheDir: resolveRuntimeBaseDir(env),
      releaseBaseUrl: resolveReleaseBaseUrl(meta.version, env),
    };
    stdout.write(`${JSON.stringify(info, null, 2)}\n`);
    return 0;
  }

  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 24) {
    stderr.write(
      `Error: ${meta.name}@${meta.version} requires Node.js >= 24.0.0 (detected ${process.version}).\n`,
    );
    return 1;
  }

  const resolved = await ensureVerifiedRuntime({ env, fetchFn: options.fetchFn, meta });
  const forwarded = [...argv];
  if (
    forwarded[0] === "daemon" &&
    forwarded[1] === "start" &&
    !forwarded.includes("--web-dist")
  ) {
    const bundledWebDist = path.join(resolved.runtimeDir, "apps", "web", "dist");
    if (fs.existsSync(path.join(bundledWebDist, "index.html"))) {
      forwarded.push("--web-dist", bundledWebDist);
    }
  }

  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [resolved.cliEntry, ...forwarded], {
      cwd: process.cwd(),
      env,
      stdio: "inherit",
    });
    const forwardSig = (sig) => {
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };
    process.on("SIGINT", forwardSig);
    process.on("SIGTERM", forwardSig);
    child.once("exit", (code, signal) => {
      process.off("SIGINT", forwardSig);
      process.off("SIGTERM", forwardSig);
      resolve(code ?? (signal ? 1 : 0));
    });
    child.once("error", (err) => {
      process.off("SIGINT", forwardSig);
      process.off("SIGTERM", forwardSig);
      stderr.write(`Error launching Silan runtime: ${err.message}\n`);
      resolve(1);
    });
  });
}
