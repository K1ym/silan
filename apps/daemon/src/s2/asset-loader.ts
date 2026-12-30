import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computePolicyHash,
  computePromptBundleHash,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  mergeS2HarnessPolicy,
} from "../../../../packages/cognition/src/index.ts";
import {
  S2_HARD_KERNEL_CEILINGS,
  S2_PROMPT_TEMPLATE_SLOTS,
  S2_PROMPT_TEMPLATE_SLOT_KEYS,
  S2PromptBundleSchema,
  S2PromptManifestSchema,
  S2SoftHarnessPolicySchema,
  type S2PromptBundle,
  type S2PromptTemplateSlotKey,
  type S2SoftHarnessPolicy,
} from "../../../../packages/contracts/src/index.ts";
import { assertStaticPrefixCacheSafe } from "../../../../packages/ports/src/model/index.ts";
import {
  getPatternOnlySecretScanner,
  scrubSecretPatterns,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import {
  assertNoSymlinkPathWithinRoot,
  readOptionalSafeAsset,
  readSafeAssetUtf8,
} from "./space-instructions.ts";

export { readSafeAssetUtf8 };

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_S2_ASSETS_DIR = path.resolve(MODULE_DIR, "../../../../config/s2");
const WATCH_DEBOUNCE_MS = 150;
const POLICY_SNAPSHOTS_DIR_NAME = ".harness-policy-snapshots";
const MAX_POLICY_SNAPSHOTS = 16;
const POLICY_SNAPSHOT_ID_RX = /^polsnap_[0-9]{13,16}_[0-9]{4}_[a-f0-9]{8}$/;

export interface S2PolicySnapshotMeta {
  readonly snapshotId: string;
  readonly policyHash: string;
  readonly savedAtMs: number;
  readonly byteLength: number;
  readonly source: "override" | "default" | "fallback";
}

export interface S2PolicyRollbackOutcome extends S2AssetReloadOutcome {
  readonly rolledBackToSnapshotId?: string;
  readonly previousPolicyHash?: string;
}

interface StoredPolicySnapshotPayload {
  readonly snapshotId: string;
  readonly policyHash: string;
  readonly savedAtMs: number;
  readonly source: "override" | "default" | "fallback";
  readonly policy: S2SoftHarnessPolicy;
}

export interface S2AssetSnapshot {
  readonly versionSeq: number;
  readonly loadedAtMs: number;
  readonly promptBundleHash: string;
  readonly policyHash: string;
  readonly prompts: S2PromptBundle;
  readonly policy: S2SoftHarnessPolicy;
  readonly slotSources: Readonly<Record<string, "default" | "override" | "fallback">>;
  readonly lastReloadError: string | null;
}

export interface S2AssetReloadOutcome {
  readonly ok: boolean;
  readonly reloaded: boolean;
  readonly versionSeq: number;
  readonly promptBundleHash: string;
  readonly policyHash: string;
  readonly error?: string;
}

export interface S2AssetRegistry {
  getSnapshot(): S2AssetSnapshot;
  reloadNow(): Promise<S2AssetReloadOutcome>;
  writeAndReloadPolicy(policy: S2SoftHarnessPolicy): Promise<S2AssetReloadOutcome>;
  listPolicySnapshots(): S2PolicySnapshotMeta[];
  rollbackPolicySnapshot(snapshotId?: string): Promise<S2PolicyRollbackOutcome>;
  close(): void;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function validatePolicyAndScopedOverrides(raw: unknown): S2SoftHarnessPolicy {
  const parsed = S2SoftHarnessPolicySchema.parse(raw);
  const scoped = parsed.scopedOverrides;
  if (scoped) {
    for (const [scopeName, map] of [
      ["bySpaceId", scoped.bySpaceId],
      ["byBotId", scoped.byBotId],
      ["byPlaybookId", scoped.byPlaybookId],
    ] as const) {
      if (!map) continue;
      for (const [id, ov] of Object.entries(map)) {
        try {
          mergeS2HarnessPolicy(parsed, ov);
        } catch (err) {
          throw new Error(
            `InvalidScopedPolicyOverride(${scopeName}.${id}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }
  return parsed;
}

function assertPromptBundleSafe(
  bundle: S2PromptBundle,
  scanners: readonly PreSendSecretScanner[],
): void {
  // 1. Cache safety gate on all static system prefixes (`systemPreamble`, `toolPrompts`, and cache-safe templates).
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

  // 2. Secret scan gate across every text slot in the prompt bundle (zero plaintext echoed in errors).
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
    for (const scanner of scanners) {
      const res = scanner.scan(item.text);
      if (!res.clean) {
        const kinds = [...new Set(res.findings.map((f) => f.kind))].join(",");
        throw new Error(`PromptAssetSecretBlocked: slot '${item.slot}' matched secret pattern (${kinds})`);
      }
    }
  }
}

/** Parses JSON asset files without echoing V8's raw 20-char source snippet (`RT2-W1-B2`). */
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

function loadLayeredAssetsFromDisk(params: {
  defaultAssetsDir: string;
  dataDir: string;
  scanners: readonly PreSendSecretScanner[];
}): {
  prompts: S2PromptBundle;
  policy: S2SoftHarnessPolicy;
  slotSources: Record<string, "default" | "override" | "fallback">;
} {
  const slotSources: Record<string, "default" | "override" | "fallback"> = {};
  const maxPolicyBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPolicyFileBytes;
  const maxFileBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPromptFileBytes;
  const maxBundleBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPromptBundleBytes;

  // 1. Load harness-policy.json (default -> dataDir override)
  let policy: S2SoftHarnessPolicy = DEFAULT_S2_SOFT_HARNESS_POLICY;
  slotSources.policy = "fallback";
  const defPolicy = readOptionalSafeAsset(params.defaultAssetsDir, "harness-policy.json", maxPolicyBytes);
  if (defPolicy.found) {
    policy = validatePolicyAndScopedOverrides(parseAssetJson(defPolicy.text, "default:harness-policy.json"));
    slotSources.policy = "default";
  }
  const ovPolicy = readOptionalSafeAsset(params.dataDir, "harness-policy.json", maxPolicyBytes);
  if (ovPolicy.found) {
    policy = validatePolicyAndScopedOverrides(parseAssetJson(ovPolicy.text, "harness-policy.json"));
    slotSources.policy = "override";
  }

  // 2. Load prompt bundle (default config/s2/prompts -> dataDir/prompts override)
  // Guard `<dataDir>/prompts` against intermediate directory symlink escape relative to `dataDir`.
  const ovPromptsCheck = assertNoSymlinkPathWithinRoot(params.dataDir, "prompts");
  const defPromptsDir = path.join(params.defaultAssetsDir, "prompts");
  const ovPromptsDir = ovPromptsCheck.fullPath;
  let totalBundleBytes = 0;

  const readSlot = (
    slot: string,
    relFile: string,
  ): { text: string; source: "default" | "override" } | null => {
    if (ovPromptsCheck.exists) {
      const ov = readOptionalSafeAsset(ovPromptsDir, relFile, maxFileBytes);
      if (ov.found) {
        totalBundleBytes += ov.byteLength;
        if (totalBundleBytes > maxBundleBytes) {
          throw new Error(`PromptBundleSizeExceeded: total bytes > ${maxBundleBytes}`);
        }
        slotSources[slot] = "override";
        return { text: ov.text, source: "override" };
      }
    }
    const def = readOptionalSafeAsset(defPromptsDir, relFile, maxFileBytes);
    if (def.found) {
      totalBundleBytes += def.byteLength;
      if (totalBundleBytes > maxBundleBytes) {
        throw new Error(`PromptBundleSizeExceeded: total bytes > ${maxBundleBytes}`);
      }
      slotSources[slot] = "default";
      return { text: def.text, source: "default" };
    }
    return null;
  };

  const manifestRaw = readSlot("manifest", "manifest.json");
  if (!manifestRaw) slotSources.manifest = "fallback";
  const manifest = S2PromptManifestSchema.parse(
    manifestRaw ? parseAssetJson(manifestRaw.text, "prompts/manifest.json") : { schemaVersion: 1 },
  );

  const preambleSlot = readSlot("systemPreamble", manifest.systemPreambleFile);
  if (!preambleSlot) slotSources.systemPreamble = "fallback";
  const systemPreamble = preambleSlot ? preambleSlot.text.trim() : DEFAULT_S2_PROMPT_BUNDLE.systemPreamble;

  const toolsSlot = readSlot("toolPrompts", manifest.toolsFile);
  if (!toolsSlot) slotSources.toolPrompts = "fallback";
  const toolPrompts = toolsSlot
    ? (parseAssetJson(toolsSlot.text, `prompts/${manifest.toolsFile}`) as Record<string, unknown>)
    : DEFAULT_S2_PROMPT_BUNDLE.toolPrompts;

  const compactionSystemSlot = readSlot("compaction.system", manifest.compactionSystemFile);
  if (!compactionSystemSlot) slotSources["compaction.system"] = "fallback";
  const compactionSlot = readSlot("compaction.initial", manifest.compactionFile);
  if (!compactionSlot) slotSources["compaction.initial"] = "fallback";
  const compactionUpdateSlot = readSlot("compaction.update", manifest.compactionUpdateFile);
  if (!compactionUpdateSlot) slotSources["compaction.update"] = "fallback";

  const templates: Partial<Record<S2PromptTemplateSlotKey, string>> = {};
  for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
    const relFile = manifest.templates[key] ?? S2_PROMPT_TEMPLATE_SLOTS[key].defaultFile;
    const slot = readSlot(`templates.${key}`, relFile);
    if (slot) {
      templates[key] = slot.text.trim();
    } else if (DEFAULT_S2_PROMPT_BUNDLE.templates[key] !== undefined) {
      templates[key] = DEFAULT_S2_PROMPT_BUNDLE.templates[key];
      slotSources[`templates.${key}`] = "fallback";
    }
  }

  const bundle = S2PromptBundleSchema.parse({
    schemaVersion: 1,
    systemPreamble,
    toolPrompts,
    compaction: {
      systemPrompt: compactionSystemSlot
        ? compactionSystemSlot.text.trim()
        : DEFAULT_S2_PROMPT_BUNDLE.compaction.systemPrompt,
      initialPrompt: compactionSlot ? compactionSlot.text.trim() : DEFAULT_S2_PROMPT_BUNDLE.compaction.initialPrompt,
      updatePrompt: compactionUpdateSlot
        ? compactionUpdateSlot.text.trim()
        : DEFAULT_S2_PROMPT_BUNDLE.compaction.updatePrompt,
    },
    templates,
  });

  assertPromptBundleSafe(bundle, params.scanners);
  return { prompts: bundle, policy, slotSources };
}

export function createS2AssetRegistry(params: {
  dataDir: string;
  defaultAssetsDir?: string;
  scanner?: PreSendSecretScanner;
  redactor?: OutputRedactor;
  onAuditReload?: (entry: {
    ok: boolean;
    versionSeq: number;
    promptBundleHash: string;
    policyHash: string;
    error?: string | null;
  }) => void;
  watch?: boolean;
  nowMs?: () => number;
}): S2AssetRegistry {
  const defaultAssetsDir = params.defaultAssetsDir ?? DEFAULT_REPO_S2_ASSETS_DIR;
  const now = params.nowMs ?? (() => Date.now());
  const scanners: PreSendSecretScanner[] = params.scanner
    ? [getPatternOnlySecretScanner(), params.scanner]
    : [getPatternOnlySecretScanner()];

  // RT-W1-B2 / QA-W1-B1: Scrub BOTH registered Vault secrets AND static secret patterns from error diagnostics.
  const sanitizeAssetError = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    const afterRedactor = params.redactor && params.redactor.size() > 0 ? params.redactor.redactText(raw) : raw;
    const afterVaultScan = params.scanner ? scrubSecretPatterns(afterRedactor, params.scanner) : afterRedactor;
    return scrubSecretPatterns(afterVaultScan).slice(0, 1000);
  };

  let activeSnapshot: S2AssetSnapshot;
  try {
    const initial = loadLayeredAssetsFromDisk({ defaultAssetsDir, dataDir: params.dataDir, scanners });
    activeSnapshot = deepFreeze({
      versionSeq: 1,
      loadedAtMs: now(),
      promptBundleHash: computePromptBundleHash(initial.prompts),
      policyHash: computePolicyHash(initial.policy),
      prompts: initial.prompts,
      policy: initial.policy,
      slotSources: initial.slotSources,
      lastReloadError: null,
    });
  } catch (err) {
    const safeErr = sanitizeAssetError(err);
    const fallbackSlotSources: Record<string, "default" | "override" | "fallback"> = {
      policy: "fallback",
      manifest: "fallback",
      systemPreamble: "fallback",
      toolPrompts: "fallback",
      "compaction.system": "fallback",
      "compaction.initial": "fallback",
      "compaction.update": "fallback",
    };
    for (const key of S2_PROMPT_TEMPLATE_SLOT_KEYS) {
      if (DEFAULT_S2_PROMPT_BUNDLE.templates[key] !== undefined) {
        fallbackSlotSources[`templates.${key}`] = "fallback";
      }
    }
    activeSnapshot = deepFreeze({
      versionSeq: 1,
      loadedAtMs: now(),
      promptBundleHash: computePromptBundleHash(DEFAULT_S2_PROMPT_BUNDLE),
      policyHash: computePolicyHash(DEFAULT_S2_SOFT_HARNESS_POLICY),
      prompts: DEFAULT_S2_PROMPT_BUNDLE,
      policy: DEFAULT_S2_SOFT_HARNESS_POLICY,
      slotSources: fallbackSlotSources,
      lastReloadError: safeErr,
    });
  }

  let mutexTail: Promise<unknown> = Promise.resolve();
  const runSerialized = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const next = mutexTail.then(fn, fn);
    mutexTail = next.catch(() => {});
    return next;
  };

  const emitAudit = (entry: {
    ok: boolean;
    versionSeq: number;
    promptBundleHash: string;
    policyHash: string;
    error?: string | null;
  }) => {
    try {
      params.onAuditReload?.(entry);
    } catch {
      /* audit callback never blocks reload */
    }
  };

  const doReloadLocked = (): S2AssetReloadOutcome => {
    try {
      const loaded = loadLayeredAssetsFromDisk({ defaultAssetsDir, dataDir: params.dataDir, scanners });
      const nextPromptHash = computePromptBundleHash(loaded.prompts);
      const nextPolicyHash = computePolicyHash(loaded.policy);
      const changed =
        nextPromptHash !== activeSnapshot.promptBundleHash ||
        nextPolicyHash !== activeSnapshot.policyHash ||
        activeSnapshot.lastReloadError !== null;
      activeSnapshot = deepFreeze({
        versionSeq: changed ? activeSnapshot.versionSeq + 1 : activeSnapshot.versionSeq,
        loadedAtMs: now(),
        promptBundleHash: nextPromptHash,
        policyHash: nextPolicyHash,
        prompts: loaded.prompts,
        policy: loaded.policy,
        slotSources: loaded.slotSources,
        lastReloadError: null,
      });
      if (changed) {
        emitAudit({
          ok: true,
          versionSeq: activeSnapshot.versionSeq,
          promptBundleHash: activeSnapshot.promptBundleHash,
          policyHash: activeSnapshot.policyHash,
        });
      }
      return {
        ok: true,
        reloaded: changed,
        versionSeq: activeSnapshot.versionSeq,
        promptBundleHash: activeSnapshot.promptBundleHash,
        policyHash: activeSnapshot.policyHash,
      };
    } catch (err) {
      const safeErr = sanitizeAssetError(err);
      activeSnapshot = deepFreeze({
        ...activeSnapshot,
        lastReloadError: safeErr,
      });
      emitAudit({
        ok: false,
        versionSeq: activeSnapshot.versionSeq,
        promptBundleHash: activeSnapshot.promptBundleHash,
        policyHash: activeSnapshot.policyHash,
        error: safeErr,
      });
      return {
        ok: false,
        reloaded: false,
        versionSeq: activeSnapshot.versionSeq,
        promptBundleHash: activeSnapshot.promptBundleHash,
        policyHash: activeSnapshot.policyHash,
        error: safeErr,
      };
    }
  };

  const watcherByDir = new Map<string, fs.FSWatcher>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const evictWatcher = (dirPath: string) => {
    const existing = watcherByDir.get(dirPath);
    if (!existing) return;
    watcherByDir.delete(dirPath);
    try { existing.close(); } catch { /* ignore */ }
  };

  const tryWatchDir = (dirPath: string, filterFn?: (filename: string | null) => boolean) => {
    if (closed) return;
    if (watcherByDir.has(dirPath)) {
      // RT-W1-NB2: Evict stale watcher if directory was removed/recreated.
      try {
        const st = fs.lstatSync(dirPath);
        if (!st.isDirectory() || st.isSymbolicLink()) evictWatcher(dirPath);
        else return;
      } catch {
        evictWatcher(dirPath);
        return;
      }
    }
    try {
      const st = fs.lstatSync(dirPath);
      if (!st.isDirectory() || st.isSymbolicLink()) return;
      const w = fs.watch(dirPath, { persistent: false }, (_eventType, filename) => {
        const name = typeof filename === "string" ? filename : null;
        if (filterFn && !filterFn(name)) return;
        scheduleDebouncedReload();
      });
      w.on("error", () => evictWatcher(dirPath));
      w.on("close", () => watcherByDir.delete(dirPath));
      watcherByDir.set(dirPath, w);
    } catch {
      /* optional watch directory */
    }
  };

  const attachPromptSubdirWatchers = () => {
    const promptsDir = path.join(params.dataDir, "prompts");
    const templatesDir = path.join(promptsDir, "templates");
    for (const dir of [promptsDir, templatesDir]) {
      if (watcherByDir.has(dir)) evictWatcher(dir);
      tryWatchDir(dir);
    }
  };

  const scheduleDebouncedReload = () => {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (closed) return;
      void runSerialized(() => {
        if (closed) return;
        doReloadLocked();
        attachPromptSubdirWatchers();
      });
    }, WATCH_DEBOUNCE_MS);
    debounceTimer.unref?.();
  };

  if (params.watch !== false) {
    tryWatchDir(
      params.dataDir,
      (name) => !name || name === "harness-policy.json" || name === "prompts",
    );
    attachPromptSubdirWatchers();
  }

  let snapshotSeq = 0;

  const atomicWriteFile0600 = (dirPath: string, fileName: string, serialized: string): void => {
    const targetPath = path.join(dirPath, fileName);
    const tmpPath = path.join(dirPath, `.${fileName}.${crypto.randomBytes(6).toString("hex")}.tmp`);
    const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try {
      fs.writeFileSync(fd, serialized, "utf8");
      fs.fsyncSync(fd);
    } catch (err) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw err;
    }
    fs.closeSync(fd);
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw err;
    }
  };

  const ensurePolicySnapshotsDirSafe = (createIfMissing: boolean): string | null => {
    const check = assertNoSymlinkPathWithinRoot(params.dataDir, POLICY_SNAPSHOTS_DIR_NAME);
    if (!check.exists) {
      if (!createIfMissing) return null;
      fs.mkdirSync(check.fullPath, { recursive: false, mode: 0o700 });
      if (process.platform !== "win32") {
        try { fs.chmodSync(check.fullPath, 0o700); } catch { /* ignore */ }
      }
      return assertNoSymlinkPathWithinRoot(params.dataDir, POLICY_SNAPSHOTS_DIR_NAME).fullPath;
    }
    const st = fs.lstatSync(check.fullPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`AssetSymlinkDenied: ${POLICY_SNAPSHOTS_DIR_NAME} must be a regular directory`);
    }
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      fs.chmodSync(check.fullPath, 0o700);
    }
    return check.fullPath;
  };

  const readStoredPolicySnapshotsLocked = (): Array<{ meta: S2PolicySnapshotMeta; policy: S2SoftHarnessPolicy }> => {
    const dir = ensurePolicySnapshotsDirSafe(false);
    if (!dir) return [];
    const maxSnapBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPolicyFileBytes + 4096;
    const names = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".json") && POLICY_SNAPSHOT_ID_RX.test(n.slice(0, -5)))
      .sort()
      .reverse();
    const out: Array<{ meta: S2PolicySnapshotMeta; policy: S2SoftHarnessPolicy }> = [];
    for (const fileName of names) {
      const check = assertNoSymlinkPathWithinRoot(dir, fileName);
      if (!check.exists) continue;
      try {
        const read = readSafeAssetUtf8(check.fullPath, maxSnapBytes);
        const raw = parseAssetJson(read.text, `policy-snapshot:${fileName}`) as Partial<StoredPolicySnapshotPayload>;
        const snapshotId = fileName.slice(0, -5);
        const policy = validatePolicyAndScopedOverrides(raw.policy);
        const policyHash = computePolicyHash(policy);
        const source = raw.source === "override" || raw.source === "default" || raw.source === "fallback" ? raw.source : "override";
        const savedAtMs = typeof raw.savedAtMs === "number" && Number.isFinite(raw.savedAtMs) ? raw.savedAtMs : 0;
        out.push({
          meta: { snapshotId, policyHash, savedAtMs, byteLength: read.byteLength, source },
          policy,
        });
      } catch {
        // Ignore corrupted/non-regular snapshot file cleanly
      }
    }
    return out;
  };

  const savePriorPolicySnapshotLocked = (): S2PolicySnapshotMeta => {
    const dir = ensurePolicySnapshotsDirSafe(true)!;
    const maxPolicyBytes = S2_HARD_KERNEL_CEILINGS.absoluteMaxPolicyFileBytes;
    let priorPolicy: S2SoftHarnessPolicy = activeSnapshot.policy;
    let priorSource: "override" | "default" | "fallback" = activeSnapshot.slotSources.policy ?? "fallback";
    const diskOverride = readOptionalSafeAsset(params.dataDir, "harness-policy.json", maxPolicyBytes);
    if (diskOverride.found) {
      try {
        priorPolicy = validatePolicyAndScopedOverrides(parseAssetJson(diskOverride.text, "harness-policy.json"));
        priorSource = "override";
      } catch {
        priorPolicy = activeSnapshot.policy;
      }
    }
    const savedAtMs = now();
    const seq = ++snapshotSeq;
    const policyHash = computePolicyHash(priorPolicy);
    const snapshotId = `polsnap_${String(Math.max(0, Math.floor(savedAtMs))).padStart(13, "0")}_${String(seq % 10000).padStart(4, "0")}_${policyHash.slice(0, 8)}`;
    const payload: StoredPolicySnapshotPayload = {
      snapshotId,
      policyHash,
      savedAtMs,
      source: priorSource,
      policy: priorPolicy,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    atomicWriteFile0600(dir, `${snapshotId}.json`, serialized);

    // Prune oldest snapshots strictly beyond MAX_POLICY_SNAPSHOTS (16).
    const allFiles = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".json") && POLICY_SNAPSHOT_ID_RX.test(n.slice(0, -5)))
      .sort()
      .reverse();
    for (const stale of allFiles.slice(MAX_POLICY_SNAPSHOTS)) {
      try {
        const staleCheck = assertNoSymlinkPathWithinRoot(dir, stale);
        if (staleCheck.exists) fs.unlinkSync(staleCheck.fullPath);
      } catch {
        /* ignore prune error */
      }
    }
    return {
      snapshotId,
      policyHash,
      savedAtMs,
      byteLength: Buffer.byteLength(serialized, "utf8"),
      source: priorSource,
    };
  };

  return {
    getSnapshot: () => activeSnapshot,
    reloadNow: () =>
      runSerialized(() => {
        const outcome = doReloadLocked();
        if (params.watch !== false) attachPromptSubdirWatchers();
        return outcome;
      }),
    writeAndReloadPolicy: (rawPolicy: S2SoftHarnessPolicy) =>
      runSerialized(() => {
        const validated = validatePolicyAndScopedOverrides(rawPolicy);
        const serialized = `${JSON.stringify(validated, null, 2)}\n`;
        if (Buffer.byteLength(serialized, "utf8") > S2_HARD_KERNEL_CEILINGS.absoluteMaxPolicyFileBytes) {
          throw new Error("AssetSizeLimitExceeded: harness-policy.json exceeds ceiling");
        }
        assertNoSymlinkPathWithinRoot(params.dataDir, "harness-policy.json");
        savePriorPolicySnapshotLocked();
        atomicWriteFile0600(params.dataDir, "harness-policy.json", serialized);
        return doReloadLocked();
      }),
    listPolicySnapshots: () => readStoredPolicySnapshotsLocked().map((entry) => entry.meta),
    rollbackPolicySnapshot: (snapshotId?: string) =>
      runSerialized((): S2PolicyRollbackOutcome => {
        if (snapshotId !== undefined && !POLICY_SNAPSHOT_ID_RX.test(snapshotId)) {
          return {
            ok: false,
            reloaded: false,
            versionSeq: activeSnapshot.versionSeq,
            promptBundleHash: activeSnapshot.promptBundleHash,
            policyHash: activeSnapshot.policyHash,
            error: "InvalidPolicySnapshotId: snapshotId must match safe snapshot identifier format",
          };
        }
        const snapshots = readStoredPolicySnapshotsLocked();
        if (snapshots.length === 0) {
          return {
            ok: false,
            reloaded: false,
            versionSeq: activeSnapshot.versionSeq,
            promptBundleHash: activeSnapshot.promptBundleHash,
            policyHash: activeSnapshot.policyHash,
            error: "PolicySnapshotUnavailable: no prior policy snapshots found",
          };
        }
        const target =
          snapshotId !== undefined
            ? snapshots.find((s) => s.meta.snapshotId === snapshotId)
            : (snapshots.find((s) => s.meta.policyHash !== activeSnapshot.policyHash) ?? snapshots[0]);
        if (!target) {
          return {
            ok: false,
            reloaded: false,
            versionSeq: activeSnapshot.versionSeq,
            promptBundleHash: activeSnapshot.promptBundleHash,
            policyHash: activeSnapshot.policyHash,
            error: `PolicySnapshotNotFound: '${snapshotId}'`,
          };
        }
        const previousPolicyHash = activeSnapshot.policyHash;
        const serialized = `${JSON.stringify(target.policy, null, 2)}\n`;
        if (Buffer.byteLength(serialized, "utf8") > S2_HARD_KERNEL_CEILINGS.absoluteMaxPolicyFileBytes) {
          throw new Error("AssetSizeLimitExceeded: policy snapshot exceeds ceiling");
        }
        assertNoSymlinkPathWithinRoot(params.dataDir, "harness-policy.json");
        savePriorPolicySnapshotLocked();
        atomicWriteFile0600(params.dataDir, "harness-policy.json", serialized);
        const reloaded = doReloadLocked();
        return {
          ...reloaded,
          rolledBackToSnapshotId: target.meta.snapshotId,
          previousPolicyHash,
        };
      }),
    close() {
      closed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      for (const dir of [...watcherByDir.keys()]) {
        evictWatcher(dir);
      }
    },
  };
}
