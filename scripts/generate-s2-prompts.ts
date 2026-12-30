import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  S2_HARD_KERNEL_CEILINGS,
  S2_PROMPT_TEMPLATE_SLOTS,
  S2_PROMPT_TEMPLATE_SLOT_KEYS,
  S2PromptBundleSchema,
  S2PromptManifestSchema,
  type S2PromptBundle,
  type S2PromptTemplateSlotKey,
} from "../packages/contracts/src/index.ts";
import { assertStaticPrefixCacheSafe } from "../packages/ports/src/model/turn-routing.ts";
import { getPatternOnlySecretScanner } from "../packages/secrets/src/index.ts";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_VERSIONED_PROMPTS_DIR = path.resolve(REPO_ROOT, "config/s2/prompts");
export const DEFAULT_GENERATED_OUTPUT_PATH = path.resolve(
  REPO_ROOT,
  "packages/cognition/src/s2-default-prompts.generated.ts",
);

function readSafeRegularUtf8(filePath: string, maxBytes: number): { text: string; byteLength: number } {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(filePath, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") throw new Error(`AssetSymlinkDenied: ${path.basename(filePath)}`);
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`AssetNotRegularFile: ${path.basename(filePath)}`);
    if (st.nlink > 1) throw new Error(`AssetHardlinkDenied: ${path.basename(filePath)}`);
    if (st.size > maxBytes) {
      throw new Error(`AssetSizeLimitExceeded: ${path.basename(filePath)} (${st.size} > ${maxBytes})`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(Math.min(65_536, Math.max(1024, maxBytes + 1)));
    while (true) {
      const read = fs.readSync(fd, scratch, 0, scratch.byteLength, null);
      if (read <= 0) break;
      total += read;
      if (total > maxBytes) {
        throw new Error(`AssetSizeLimitExceeded: ${path.basename(filePath)} grew past ${maxBytes}`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, read)));
    }
    const buf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
    return { text: buf.toString("utf8"), byteLength: total };
  } finally {
    fs.closeSync(fd);
  }
}

function assertNoSymlinkPathWithinRoot(
  rootDir: string,
  relPath: string,
): { exists: boolean; fullPath: string } {
  const resolvedRoot = path.resolve(rootDir);
  const full = path.resolve(resolvedRoot, relPath);
  if (full !== resolvedRoot && !full.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`AssetPathEscapeDenied: ${relPath}`);
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { exists: false, fullPath: full };
    throw err;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`AssetSymlinkDenied: ${path.basename(resolvedRoot)}`);
  }
  const relSegments = path.relative(resolvedRoot, full).split(path.sep).filter(Boolean);
  let cur = resolvedRoot;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = path.join(cur, relSegments[i]!);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { exists: false, fullPath: full };
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`AssetSymlinkDenied: ${relSegments[i]}`);
    }
    if (i < relSegments.length - 1 && !st.isDirectory()) {
      return { exists: false, fullPath: full };
    }
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const realFull = fs.realpathSync(full);
  if (realFull !== realRoot && !realFull.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error(`AssetSymlinkDenied: ${path.basename(full)} escaped root`);
  }
  return { exists: true, fullPath: realFull };
}

function parseAssetJson(rawText: string, slotName: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "";
    const lineCol = /line\s+(\d+)\s+column\s+(\d+)/i.exec(rawMsg);
    const pos = /position\s+(\d+)/i.exec(rawMsg);
    const loc = lineCol ? ` at line ${lineCol[1]} column ${lineCol[2]}` : pos ? ` at position ${pos[1]}` : "";
    throw new Error(`InvalidJsonAsset(${slotName}): malformed JSON${loc}`);
  }
}

function assertVersionedPromptBundleSafe(bundle: S2PromptBundle): void {
  assertStaticPrefixCacheSafe(bundle.systemPreamble);
  for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
    if (S2_PROMPT_TEMPLATE_SLOTS[key].cacheSafePrefix) {
      const tpl = bundle.templates[key];
      if (tpl) assertStaticPrefixCacheSafe(tpl);
    }
  }
  for (const entry of Object.values(bundle.toolPrompts)) {
    assertStaticPrefixCacheSafe(entry.snippet);
    if (entry.description) assertStaticPrefixCacheSafe(entry.description);
    for (const g of entry.guidelines) assertStaticPrefixCacheSafe(g);
  }

  const scanner = getPatternOnlySecretScanner();
  const allTexts: Array<{ slot: string; text: string }> = [
    { slot: "systemPreamble", text: bundle.systemPreamble },
    { slot: "compaction.systemPrompt", text: bundle.compaction.systemPrompt },
    { slot: "compaction.initialPrompt", text: bundle.compaction.initialPrompt },
    { slot: "compaction.updatePrompt", text: bundle.compaction.updatePrompt },
  ];
  for (const [toolName, entry] of Object.entries(bundle.toolPrompts)) {
    allTexts.push({ slot: `toolPrompts.${toolName}.snippet`, text: entry.snippet });
    if (entry.description) allTexts.push({ slot: `toolPrompts.${toolName}.description`, text: entry.description });
    for (const g of entry.guidelines) allTexts.push({ slot: `toolPrompts.${toolName}.guidelines`, text: g });
  }
  for (const [k, v] of Object.entries(bundle.templates)) {
    if (v) allTexts.push({ slot: `templates.${k}`, text: v });
  }
  for (const item of allTexts) {
    const res = scanner.scan(item.text);
    if (!res.clean) {
      const kinds = [...new Set(res.findings.map((f) => f.kind))].join(",");
      throw new Error(`PromptAssetSecretBlocked: slot '${item.slot}' matched secret pattern (${kinds})`);
    }
  }
}

/**
 * Loads and validates a complete S2 prompt bundle strictly from version-controlled
 * repository prompt assets (never from any user dataDir or environment override).
 */
export function loadVersionedS2PromptBundle(promptsDir: string = DEFAULT_VERSIONED_PROMPTS_DIR): S2PromptBundle {
  const maxFileBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPromptFileBytes;
  const maxBundleBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPromptBundleBytes;
  let totalBundleBytes = 0;

  const readOptional = (relFile: string): string | null => {
    const check = assertNoSymlinkPathWithinRoot(promptsDir, relFile);
    if (!check.exists) return null;
    let res: { text: string; byteLength: number };
    try {
      res = readSafeRegularUtf8(check.fullPath, maxFileBytes);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw err;
    }
    totalBundleBytes += res.byteLength;
    if (totalBundleBytes > maxBundleBytes) {
      throw new Error(`PromptBundleSizeExceeded: total bytes > ${maxBundleBytes}`);
    }
    return res.text;
  };

  const readRequired = (slot: string, relFile: string): string => {
    const text = readOptional(relFile);
    if (text === null) {
      throw new Error(`MissingPromptAsset(${slot}): '${relFile}' not found under versioned prompts dir`);
    }
    return text;
  };

  const manifestText = readRequired("manifest", "manifest.json");
  const manifest = S2PromptManifestSchema.parse(parseAssetJson(manifestText, "prompts/manifest.json"));

  const systemPreamble = readRequired("systemPreamble", manifest.systemPreambleFile).trim();
  const toolsText = readRequired("toolPrompts", manifest.toolsFile);
  const toolPrompts = parseAssetJson(toolsText, `prompts/${manifest.toolsFile}`);
  const compactionSystem = readRequired("compaction.system", manifest.compactionSystemFile).trim();
  const compactionInitial = readRequired("compaction.initial", manifest.compactionFile).trim();
  const compactionUpdate = readRequired("compaction.update", manifest.compactionUpdateFile).trim();

  const templates: Partial<Record<S2PromptTemplateSlotKey, string>> = {};
  for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
    const declaredFile = manifest.templates[key];
    if (declaredFile !== undefined) {
      templates[key] = readRequired(`templates.${key}`, declaredFile).trim();
    } else {
      const raw = readOptional(S2_PROMPT_TEMPLATE_SLOTS[key].defaultFile);
      if (raw !== null) {
        templates[key] = raw.trim();
      }
    }
  }

  const bundle = S2PromptBundleSchema.parse({
    schemaVersion: 1,
    systemPreamble,
    toolPrompts,
    compaction: {
      systemPrompt: compactionSystem,
      initialPrompt: compactionInitial,
      updatePrompt: compactionUpdate,
    },
    templates,
  });

  assertVersionedPromptBundleSafe(bundle);
  return bundle;
}

/** Renders the deterministic, zero-FS pure-data TS snapshot module for Ring-1.5. */
export function renderS2DefaultPromptsModule(bundle: S2PromptBundle): string {
  const serialized = JSON.stringify(bundle, null, 2)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return [
    "// AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.",
    "// Source of truth: config/s2/prompts/manifest.json and referenced versioned prompt assets.",
    "// Regenerate via: node scripts/generate-s2-prompts.ts",
    "// Verify sync via: node scripts/generate-s2-prompts.ts --check",
    "",
    'import type { S2PromptBundle } from "../../contracts/src/index.ts";',
    "",
    `export const GENERATED_DEFAULT_S2_PROMPT_BUNDLE: S2PromptBundle = ${serialized};`,
    "",
  ].join("\n");
}

export interface SyncS2DefaultPromptsResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly bundle: S2PromptBundle;
  readonly outputPath: string;
  readonly content: string;
}

export function syncS2DefaultPromptsSnapshot(options?: {
  promptsDir?: string;
  outputPath?: string;
  check?: boolean;
}): SyncS2DefaultPromptsResult {
  const promptsDir = options?.promptsDir ?? DEFAULT_VERSIONED_PROMPTS_DIR;
  const outputPath = options?.outputPath ?? DEFAULT_GENERATED_OUTPUT_PATH;
  const check = options?.check === true;

  const bundle = loadVersionedS2PromptBundle(promptsDir);
  const expected = renderS2DefaultPromptsModule(bundle);

  let existing: string | null = null;
  if (fs.existsSync(outputPath)) {
    existing = fs.readFileSync(outputPath, "utf8");
  }

  if (check) {
    return {
      ok: existing === expected,
      changed: existing !== expected,
      bundle,
      outputPath,
      content: expected,
    };
  }

  const changed = existing !== expected;
  if (changed) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, expected, "utf8");
  }
  return {
    ok: true,
    changed,
    bundle,
    outputPath,
    content: expected,
  };
}

function runCli(argv: string[]): number {
  let checkOnly = false;
  for (const arg of argv) {
    if (arg === "--check") {
      checkOnly = true;
    } else {
      console.error(`Unknown argument '${arg}'. Usage: node scripts/generate-s2-prompts.ts [--check]`);
      return 1;
    }
  }

  try {
    const res = syncS2DefaultPromptsSnapshot({ check: checkOnly });
    const toolCount = Object.keys(res.bundle.toolPrompts).length;
    const templateKeys = Object.keys(res.bundle.templates);
    const relOut = path.relative(REPO_ROOT, res.outputPath).split(path.sep).join("/");
    if (checkOnly) {
      if (!res.ok) {
        console.error(
          `S2 default prompts snapshot check FAILED: ${relOut} is out of sync with config/s2/prompts/. Run 'node scripts/generate-s2-prompts.ts' to regenerate.`,
        );
        return 1;
      }
      console.log(
        `S2 default prompts snapshot check PASSED (${relOut}: tools=${toolCount}, templates=[${templateKeys.join(", ")}])`,
      );
      return 0;
    }
    console.log(
      `${res.changed ? "Generated" : "Up-to-date"} ${relOut} (tools=${toolCount}, templates=[${templateKeys.join(", ")}])`,
    );
    return 0;
  } catch (err) {
    console.error(`S2 default prompts generation failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = runCli(process.argv.slice(2));
}
