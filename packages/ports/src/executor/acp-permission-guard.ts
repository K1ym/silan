import fs from "node:fs";
import path from "node:path";
import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import { getS2ToolDescriptor } from "../../../cognition/src/index.ts";
import type { BotCapPreset } from "../../../contracts/src/index.ts";
import type { Right } from "../../../kernel/src/index.ts";
import { OutboundLeakFirewall } from "../../../secrets/src/index.ts";

const PATTERN_ONLY_FIREWALL = new OutboundLeakFirewall();
const PATH_KEY_SNAKE_RX =
  /(?:^|[_-])(?:path|paths|file|files|file[_-]?path|file[_-]?paths|file[_-]?name|file[_-]?names|target|dest|destination|src|source|dir|dirs|directory|directories|cwd|folder|folders)$/i;
const PATH_KEY_CAMEL_RX =
  /(?:^file(?:Path|Paths|Name|Names)$|[a-z0-9](?:Path|Paths|File|Files|FilePath|FilePaths|Filepath|Filepaths|FileName|FileNames|Filename|Filenames|Target|Dest|Destination|Src|Source|Dir|Dirs|Directory|Directories|Cwd|Folder|Folders)$)/;

function isPathKey(key: string): boolean {
  return PATH_KEY_SNAKE_RX.test(key) || PATH_KEY_CAMEL_RX.test(key);
}

function canonicalizeWithDeepestAncestor(absPath: string): string | null {
  try {
    // Use lstatSync directly (NEVER gate behind fs.existsSync, which follows symlinks and misses dangling symlinks!).
    const st = fs.lstatSync(absPath);
    if (st.isSymbolicLink()) return null;
    return fs.realpathSync(absPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  const tail: string[] = [];
  let cur = absPath;
  while (true) {
    const parent = path.dirname(cur);
    tail.unshift(path.basename(cur));
    if (parent === cur) return null;
    cur = parent;
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
      const realAncestor = fs.realpathSync(cur);
      return path.join(realAncestor, ...tail);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      return null;
    }
  }
}

function isPathInsideMounts(rawPath: string, sessionCwd: string, mounts: readonly string[]): boolean {
  if (mounts.length === 0 || !rawPath.trim()) return false;
  const abs = path.resolve(sessionCwd, rawPath);
  const candidate = canonicalizeWithDeepestAncestor(abs);
  if (!candidate) return false;
  return mounts.some((m) => {
    try {
      const st = fs.lstatSync(m);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
      const root = fs.realpathSync(m);
      return candidate === root || candidate.startsWith(`${root}${path.sep}`);
    } catch {
      return false;
    }
  });
}

function collectRawInputPaths(raw: unknown): { paths: string[]; hasFileUri: boolean; limitOrParseFailed: boolean } {
  const paths: string[] = [];
  let hasFileUri = false;
  let limitOrParseFailed = false;
  const walk = (val: unknown, keyHint: boolean, depth: number) => {
    if (val === null || val === undefined || limitOrParseFailed) return;
    if (depth > 6) {
      limitOrParseFailed = true;
      return;
    }
    if (typeof val === "string") {
      const s = val.trim();
      if (!s) return;
      if (/file:\/\//i.test(s)) {
        hasFileUri = true;
        return;
      }
      if (/^[\[{]/.test(s)) {
        try {
          const parsed = JSON.parse(s) as unknown;
          if (parsed !== null && typeof parsed === "object") {
            walk(parsed, keyHint, depth + 1);
            return;
          }
        } catch {
          if (depth === 0) {
            limitOrParseFailed = true;
            return;
          }
        }
      }
      if (keyHint) {
        if (paths.length >= 64) {
          limitOrParseFailed = true;
          return;
        }
        paths.push(s);
        return;
      }
      if (
        !/^https?:\/\//i.test(s) &&
        (s.startsWith("/") || s.startsWith("~/") || s.startsWith("../") || s.startsWith("./") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s))
      ) {
        if (paths.length >= 64) {
          limitOrParseFailed = true;
          return;
        }
        paths.push(s);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        walk(item, keyHint, depth + 1);
        if (limitOrParseFailed) return;
      }
      return;
    }
    if (typeof val === "object") {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        walk(v, keyHint || isPathKey(k), depth + 1);
        if (limitOrParseFailed) return;
      }
    }
  };
  walk(raw, false, 0);
  return { paths, hasFileUri, limitOrParseFailed };
}

function resolveAuthorizedSilanMcpToolName(
  toolCall: ToolCallUpdate,
  silanMcpToolNames: ReadonlySet<string>,
): string | null {
  if (silanMcpToolNames.size === 0 || toolCall.kind === "execute") return null;
  const rawName = typeof toolCall.name === "string" ? toolCall.name.trim() : "";
  if (!rawName) return null;
  if (silanMcpToolNames.has(rawName)) return rawName;
  const stripped = rawName.replace(/^(?:mcp__silan__|mcp_silan_|mcp:silan:|silan__|silan[/:])/, "");
  if (stripped !== rawName && silanMcpToolNames.has(stripped)) return stripped;
  return null;
}

/**
 * Evaluates an ACP `ToolCallUpdate` permission request against `capCeiling`, `mountedFolders`,
 * `toolCall.rawInput` (canonical paths + `OutboundLeakFirewall`), authorized Silan MCP bridge tools,
 * and explicit isolation for native host mutations (`C1-H3`).
 */
export function checkAcpPermissionAgainstCapCeiling(
  toolCall: ToolCallUpdate,
  cap: BotCapPreset,
  mountedFolders: readonly string[],
  sessionCwd?: string,
  opts?: {
    leakFirewall?: OutboundLeakFirewall;
    isolatedExecution?: boolean;
    silanMcpToolNames?: ReadonlySet<string>;
    spaceId?: string | null;
  },
): { allowed: boolean; requiresStaging: boolean; reason?: string } {
  const kind = toolCall.kind ?? "other";
  const baseCwd = sessionCwd ?? mountedFolders[0] ?? "";
  const locs = (toolCall.locations ?? []).filter((l) => typeof l.path === "string" && l.path.trim().length > 0);
  if (toolCall.rawInput !== undefined) {
    let serializedRaw = "";
    try {
      serializedRaw = typeof toolCall.rawInput === "string" ? toolCall.rawInput : JSON.stringify(toolCall.rawInput);
    } catch {
      return { allowed: false, requiresStaging: false, reason: "InvalidRawInput" };
    }
    if (serializedRaw) {
      const verdict = (opts?.leakFirewall ?? PATTERN_ONLY_FIREWALL).inspect(serializedRaw);
      if (verdict.action !== "allow") {
        return { allowed: false, requiresStaging: false, reason: "RawInputSecretLeakBlocked" };
      }
    }
  }

  // Authorized Silan MCP bridge tools are mediated by `ephemeral-mcp-bridge` + Ring-0/1.5 (`PathGuard`, Zod, 2PC, revocation).
  // Match strictly by exact authorized bridge tool name with zero host `locations`, never by keyword heuristics.
  if (opts?.silanMcpToolNames && locs.length === 0) {
    const silanTool = resolveAuthorizedSilanMcpToolName(toolCall, opts.silanMcpToolNames);
    if (silanTool) {
      const desc = getS2ToolDescriptor(silanTool, { enableExplicitDirectoryGrants: false });
      if (!desc) return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:SilanMcpTool" };
      if (desc.requiresSpace && opts.spaceId === null) {
        return { allowed: false, requiresStaging: false, reason: "SpaceRequiredForEffectClass" };
      }
      if (!(cap.allowedRights as readonly Right[]).includes(desc.requiredRight)) {
        return { allowed: false, requiresStaging: false, reason: `CapCeilingDenied:${desc.requiredRight}` };
      }
      if (desc.requiresFileWrite && !cap.allowFileWrite) {
        return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:allowFileWrite" };
      }
      return { allowed: true, requiresStaging: false };
    }
  }

  for (const loc of locs) {
    if (!baseCwd || !isPathInsideMounts(loc.path, baseCwd, mountedFolders)) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
  }
  if (toolCall.rawInput !== undefined) {
    const rawPaths = collectRawInputPaths(toolCall.rawInput);
    if (rawPaths.hasFileUri || rawPaths.limitOrParseFailed) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedRawInputPathDenied" };
    }
    for (const p of rawPaths.paths) {
      if (!baseCwd || !isPathInsideMounts(p, baseCwd, mountedFolders)) {
        return { allowed: false, requiresStaging: false, reason: "UnmountedRawInputPathDenied" };
      }
    }
  }

  if (kind === "think") return { allowed: true, requiresStaging: false };

  if (kind === "read" || kind === "search") {
    if (mountedFolders.length === 0 || locs.length === 0) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
    if (!cap.allowedRights.includes("ReadPlain")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:ReadPlain" };
    }
    return { allowed: true, requiresStaging: false };
  }

  if (kind === "edit" || kind === "delete" || kind === "move") {
    if (opts?.isolatedExecution !== true) {
      return { allowed: false, requiresStaging: false, reason: `NativeHostMutationDenied:${kind}` };
    }
    if (!cap.allowFileWrite || !cap.allowedRights.includes("Commit")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:allowFileWrite" };
    }
    if (mountedFolders.length === 0 || locs.length === 0) {
      return { allowed: false, requiresStaging: false, reason: "UnmountedPathDenied" };
    }
    return { allowed: true, requiresStaging: true };
  }

  if (kind === "fetch") {
    if (!cap.allowExternalEgress || !cap.allowedRights.includes("Export")) {
      return { allowed: false, requiresStaging: false, reason: "CapCeilingDenied:allowExternalEgress" };
    }
    return { allowed: true, requiresStaging: true };
  }

  if (opts?.isolatedExecution !== true) {
    return { allowed: false, requiresStaging: false, reason: `NativeHostMutationDenied:${kind}` };
  }
  if (!cap.allowExternalEgress || !cap.allowFileWrite || !cap.allowedRights.includes("Export")) {
    return { allowed: false, requiresStaging: false, reason: `CapCeilingDenied:${kind}` };
  }
  return { allowed: true, requiresStaging: true };
}
