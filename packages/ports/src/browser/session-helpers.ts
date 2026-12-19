import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import type { DomWitnessField } from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import { zeroBuffer, type CredentialVault, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import { PathGuard } from "../fs/index.ts";
import { BLOCKED_NON_WEB_PORTS, SsrfBlockedError } from "../net/index.ts";
import { resolveActiveTargetLocator, type TargetLocatorSpec } from "./dom-witness.ts";

export interface ValidatedUploadFile {
  canonicalPath: string;
  mountRelativePath: string;
  sha256: string;
  byteLength: number;
}

const MAX_UPLOAD_HASH_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_SCAN_BYTES = 2 * 1024 * 1024;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/**
 * Validates every upload path strictly via `PathGuard` against `space.mountedFolders` (blocking zero-folder Spaces,
 * `..`, symlinks, `.git`, `secretsDir`, `preimageDir`, and `dataDir`), reads via `O_NOFOLLOW` to compute SHA-256,
 * and runs `PreSendSecretScanner` on text-like files.
 */
export function validateAndHashUploadFiles(params: {
  rawPaths?: readonly string[] | null;
  mountedFolders: readonly string[];
  dataDir: string;
  secretsDir: string;
  preimageDir: string;
  scanner?: PreSendSecretScanner;
}): ValidatedUploadFile[] {
  const { rawPaths, mountedFolders, dataDir, secretsDir, preimageDir, scanner } = params;
  if (!rawPaths || rawPaths.length === 0) {
    throw new BrowserPortError("MissingUploadPaths", "file_upload requires at least one file path", 400);
  }
  if (mountedFolders.length === 0) {
    throw new BrowserPortError("NoMountedFolders", "file_upload blocked: space has no mounted folders configured", 403);
  }
  let guard: PathGuard;
  try {
    guard = new PathGuard({ mountedFolders, secretsDir, preimageDir, kernelDir: dataDir });
  } catch (err) {
    throw new BrowserPortError("PathGuardDenied", err instanceof Error ? err.message : "Invalid mounted folder configuration", 403);
  }
  const results: ValidatedUploadFile[] = [];
  for (const raw of rawPaths) {
    let resolved;
    try {
      resolved = guard.resolveAndValidate(raw);
    } catch (err) {
      throw new BrowserPortError("PathGuardDenied", err instanceof Error ? err.message : "Upload path blocked by PathGuard", 403);
    }
    if (!resolved.exists || !resolved.existingStat) {
      throw new BrowserPortError("UploadFileNotFound", "Upload file does not exist", 404);
    }
    let fd: number;
    try {
      fd = fs.openSync(resolved.canonicalTarget, fs.constants.O_RDONLY | O_NOFOLLOW);
    } catch (err) {
      throw new BrowserPortError("PathGuardDenied", err instanceof Error ? err.message : "Refused to open upload target", 403);
    }
    let bytes: Buffer;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) {
        throw new BrowserPortError("PathGuardDenied", "Upload target must be a regular file", 403);
      }
      if (st.size > MAX_UPLOAD_HASH_BYTES) {
        throw new BrowserPortError("UploadFileTooLarge", `Upload file exceeds ${MAX_UPLOAD_HASH_BYTES} byte limit`, 400);
      }
      bytes = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const probeLen = Math.min(bytes.byteLength, 8192);
    const looksTextLike = bytes.subarray(0, probeLen).indexOf(0) === -1;
    if (scanner && looksTextLike && bytes.byteLength <= MAX_TEXT_SCAN_BYTES) {
      const scan = scanner.scan(bytes.toString("utf8"));
      if (!scan.clean) {
        throw new BrowserPortError("OutboundSecretBlocked", "Upload file contains a detected secret", 403);
      }
    }
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const mountRelativePath = path.relative(resolved.mount.canonical, resolved.canonicalTarget).split(path.sep).join("/");
    results.push({
      canonicalPath: resolved.canonicalTarget,
      mountRelativePath: mountRelativePath || path.basename(resolved.canonicalTarget),
      sha256,
      byteLength: bytes.byteLength,
    });
  }
  return results;
}

export function buildUploadWitnessFields(files: readonly ValidatedUploadFile[]): DomWitnessField[] {
  return files.map((f, idx) => ({
    key: `upload:${idx}:${f.mountRelativePath}`.slice(0, 160),
    value: `path=${sha256Hex(f.canonicalPath)}|sha256=${f.sha256}`,
    sensitiveMasked: false,
  }));
}

export const MANAGED_BROWSER_PORT_ID = "managed-browser-port";
export const BROWSER_EXTERNAL_SINK_ID = "browser_external_action";
export const BLOCKED_BROWSER_SCHEMES = new Set(["file:", "chrome:", "chrome-extension:", "javascript:", "data:", "ftp:"]);

export const sha256Hex = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

export class BrowserPortError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "BrowserPortError";
    this.code = code;
    this.status = status;
  }
}

export function resolveChromiumExecutablePath(explicit?: string): string | undefined {
  for (const c of [explicit, process.env.SILAN_CHROME_BIN]) {
    if (c && c.trim() && fs.existsSync(c)) return c;
  }
  const cacheRoot = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const d of dirs) {
      for (const sub of [
        path.join(cacheRoot, d, "chrome-linux-arm64", "chrome"),
        path.join(cacheRoot, d, "chrome-linux", "chrome"),
        path.join(cacheRoot, d, "chrome-linux64", "chrome"),
      ]) {
        if (fs.existsSync(sub)) return sub;
      }
    }
  }
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch { /* ignore */ }
  return undefined;
}

export function assertAllowedNavigationScheme(rawUrl: string): URL {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw new BrowserPortError("InvalidUrl", "Malformed URL", 400); }
  if (BLOCKED_BROWSER_SCHEMES.has(u.protocol) || (u.protocol !== "http:" && u.protocol !== "https:")) {
    throw new SsrfBlockedError("disallowed_scheme", `blocked navigation scheme ${u.protocol}`);
  }
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (BLOCKED_NON_WEB_PORTS.has(port)) {
    throw new SsrfBlockedError("blocked_port", `port ${port} is blocked`);
  }
  return u;
}

export function mintBrowserEffectCap(kernel: Microkernel, spaceId: string, compartmentId: string, ttlMs = 300_000): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_brw_${crypto.randomUUID().slice(0, 12)}`,
    issuer: MANAGED_BROWSER_PORT_ID,
    subject: spaceId,
    compartment: compartmentId,
    allowedActions: [{ right: "Export", target: BROWSER_EXTERNAL_SINK_ID, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + ttlMs,
    kekExpiresBootMs: bootNow + ttlMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export async function performBrowserDomMutation(params: {
  page: Page;
  vault: CredentialVault;
  spaceId: string;
  action: string;
  targetSpec: TargetLocatorSpec;
  text?: string;
  secretRef?: string;
  key?: string;
  values?: string[];
  paths?: string[];
  submit?: boolean;
}): Promise<void> {
  const { page, vault, spaceId, action, targetSpec } = params;
  const locator = await resolveActiveTargetLocator(page, targetSpec);
  if (action === "click") {
    await locator.click({ timeout: 5_000 });
  } else if (action === "fill" || action === "type") {
    if (params.secretRef) {
      const resolved = await vault.resolveSecretValue({ name: params.secretRef, callerSpaceId: spaceId, allowGlobal: false });
      const buf = Buffer.from(resolved.value, "utf8");
      try {
        if (action === "fill") await locator.fill(buf.toString("utf8"));
        else await locator.pressSequentially(buf.toString("utf8"));
      } finally {
        zeroBuffer(buf);
      }
    } else {
      const txt = params.text ?? "";
      if (action === "fill") await locator.fill(txt);
      else await locator.pressSequentially(txt);
    }
    if (params.submit) await locator.press("Enter");
  } else if (action === "select_option") {
    await locator.selectOption(params.values ?? []);
  } else if (action === "hover") {
    await locator.hover();
  } else if (action === "press_key") {
    const hasExplicitTarget = Boolean(targetSpec.selector || targetSpec.elementLabel || targetSpec.ref);
    if (hasExplicitTarget) {
      await locator.press(params.key ?? "Enter");
    } else {
      await page.keyboard.press(params.key ?? "Enter");
    }
  } else if (action === "file_upload") {
    await locator.setInputFiles(params.paths ?? []);
  }
}
