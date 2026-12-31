#!/usr/bin/env node
/**
 * Stages built `apps/web/dist/` assets cleanly into `infra/web/dist/` for
 * Cloudflare Workers Static Assets deployment without mutating `apps/web/dist/`
 * or local daemon assumptions.
 */

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const INFRA_WEB_DIR = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(INFRA_WEB_DIR, "../..");

const EXCLUDED_TOP_LEVEL = new Set([".vite", ".DS_Store"]);
const FORBIDDEN_SECRET_FILES = /^\.env(?:\..+)?$|\.pem$|\.key$|\.pkcs8$/i;

/**
 * Strips comments and trailing commas from JSONC (used for `wrangler.jsonc`).
 * @param {string} raw
 * @returns {Record<string, unknown>}
 */
export function parseWranglerJsonc(raw) {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1] ?? "";

    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  const withoutTrailingCommas = out.replace(/,\s*([}\]])/gu, "$1");
  const parsed = JSON.parse(withoutTrailingCommas);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("InvalidWranglerConfig: root must be a JSON object");
  }
  return parsed;
}

/**
 * Validates required cache & security headers in `infra/web/_headers`.
 * @param {string} raw
 */
export function validateHeadersContent(raw) {
  if (!raw.includes("Cache-Control: no-cache")) {
    throw new Error("InvalidHeaders: missing 'Cache-Control: no-cache' rule for SPA routes");
  }
  if (!raw.includes("/assets/*")) {
    throw new Error("InvalidHeaders: missing '/assets/*' cache rule");
  }
  if (!raw.includes("immutable")) {
    throw new Error("InvalidHeaders: missing immutable cache directive for '/assets/*'");
  }
  for (const required of [
    "X-Content-Type-Options: nosniff",
    "Referrer-Policy: no-referrer",
    "X-Frame-Options: DENY",
  ]) {
    if (!raw.includes(required)) {
      throw new Error(`InvalidHeaders: missing required security header '${required}'`);
    }
  }
}

/**
 * @param {string} srcDir
 * @param {string} destDir
 * @param {string} [relPrefix]
 * @returns {string[]}
 */
function copyTreeClean(srcDir, destDir, relPrefix = "") {
  const copied = [];
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of entries) {
    if (relPrefix === "" && EXCLUDED_TOP_LEVEL.has(entry.name)) continue;
    if (entry.name === ".DS_Store") continue;
    if (FORBIDDEN_SECRET_FILES.test(entry.name)) {
      throw new Error(
        `ForbiddenSecretAsset: refusing to stage sensitive file '${path.posix.join(relPrefix, entry.name)}'`,
      );
    }

    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

    if (entry.isSymbolicLink()) {
      throw new Error(`UnsafeSymlinkAsset: refusing to stage symlink '${relPath}'`);
    }
    if (entry.isDirectory()) {
      copied.push(...copyTreeClean(srcPath, destPath, relPath));
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      copied.push(relPath);
    }
  }
  return copied;
}

/**
 * @param {{ sourceDir?: string; outDir?: string; headersFile?: string; env?: "preview" | "production" }} [options]
 */
export function stageHostedWebAssets(options = {}) {
  const sourceDir = path.resolve(options.sourceDir ?? path.join(REPO_ROOT, "apps/web/dist"));
  const outDir = path.resolve(options.outDir ?? path.join(INFRA_WEB_DIR, "dist"));
  const headersFile = path.resolve(options.headersFile ?? path.join(INFRA_WEB_DIR, "_headers"));
  const targetEnv = options.env ?? "production";

  if (targetEnv !== "preview" && targetEnv !== "production") {
    throw new Error(`InvalidTargetEnv: expected 'preview' or 'production', got '${targetEnv}'`);
  }
  if (sourceDir === outDir) {
    throw new Error("UnsafeStageTarget: outDir must differ from sourceDir to preserve local apps/web/dist");
  }
  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error(`MissingWebDist: built web directory not found at '${sourceDir}'`);
  }
  const indexHtmlPath = path.join(sourceDir, "index.html");
  if (!fs.existsSync(indexHtmlPath) || !fs.statSync(indexHtmlPath).isFile()) {
    throw new Error(`MissingIndexHtml: expected '${indexHtmlPath}' (run 'npm --prefix apps/web run build' first)`);
  }
  const assetsDir = path.join(sourceDir, "assets");
  if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) {
    throw new Error(`MissingAssetsDir: expected fingerprinted assets directory at '${assetsDir}'`);
  }
  if (!fs.existsSync(headersFile) || !fs.statSync(headersFile).isFile()) {
    throw new Error(`MissingHeadersFile: expected '${headersFile}'`);
  }

  const headersRaw = fs.readFileSync(headersFile, "utf8");
  validateHeadersContent(headersRaw);

  fs.rmSync(outDir, { recursive: true, force: true });
  const stagedFiles = copyTreeClean(sourceDir, outDir);
  fs.writeFileSync(path.join(outDir, "_headers"), headersRaw, "utf8");

  const indexBuf = fs.readFileSync(path.join(outDir, "index.html"));
  const indexSha256 = crypto.createHash("sha256").update(indexBuf).digest("hex");
  const immutableAssetCount = stagedFiles.filter((f) => f.startsWith("assets/")).length;
  if (immutableAssetCount === 0) {
    throw new Error("EmptyAssetsDir: expected at least one built file under assets/");
  }

  return {
    ok: true,
    environment: targetEnv,
    sourceDir,
    outDir,
    stagedFileCount: stagedFiles.length,
    immutableAssetCount,
    headersStaged: true,
    indexSha256,
  };
}

/**
 * @param {string[]} argv
 */
function parseCliArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, "apps/web/dist");
  let outDir = path.join(INFRA_WEB_DIR, "dist");
  /** @type {"preview" | "production"} */
  let env = "production";
  let runBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--source-dir" && argv[i + 1]) {
      sourceDir = argv[++i];
    } else if (arg === "--out-dir" && argv[i + 1]) {
      outDir = argv[++i];
    } else if (arg === "--env" && argv[i + 1]) {
      const val = argv[++i];
      if (val !== "preview" && val !== "production") {
        throw new Error(`Invalid --env '${val}' (expected 'preview' or 'production')`);
      }
      env = val;
    } else if (arg === "--build") {
      runBuild = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node infra/web/scripts/prepare-assets.mjs [--build] [--env preview|production] [--source-dir <dir>] [--out-dir <dir>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { sourceDir, outDir, env, runBuild };
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.runBuild) {
    execFileSync("npm", ["--prefix", "apps/web", "run", "build"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: { ...process.env },
    });
  }
  const summary = stageHostedWebAssets({
    sourceDir: args.sourceDir,
    outDir: args.outDir,
    env: args.env,
  });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
