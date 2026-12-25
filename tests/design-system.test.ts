import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MANIFEST_REL_PATH = "docs/design/ui-manifest.json";
const IGNORED_NAMES = new Set(["node_modules", "dist", "coverage", ".silan", ".DS_Store"]);
const REQUIRED_TOP_LEVEL_KEYS = ["schemaVersion", "layers", "assets", "components"] as const;

const CANONICAL_LAYER_DEPS = {
  foundation: [],
  brand: ["foundation"],
  primitives: ["foundation"],
  components: ["foundation", "brand", "primitives"],
  ai: ["foundation", "brand", "primitives", "components"],
  patterns: ["foundation", "brand", "primitives", "components", "ai"],
  application: ["foundation", "brand", "components", "ai", "patterns"],
} as const satisfies Record<string, readonly string[]>;

type LayerName = keyof typeof CANONICAL_LAYER_DEPS;

const CANONICAL_LAYERS = Object.keys(CANONICAL_LAYER_DEPS) as LayerName[];
const LAYER_RANK: Readonly<Record<LayerName, number>> = {
  foundation: 0,
  brand: 1,
  primitives: 1,
  components: 2,
  ai: 3,
  patterns: 4,
  application: 5,
};

const RETAINED_LOGO_DIRS = ["packages/ui/logo", "apps/web/public"] as const;
const LOGO_EXTENSIONS = new Set([".svg", ".ico", ".png"]);
const LOGO_BIN_MAGIC: Readonly<Record<string, string>> = {
  ".ico": "00000100",
  ".png": "89504e470d0a1a0a",
};
const STANDALONE_SVG_FORBIDDEN_RX = /<script|\bimport\s+["']|from\s+["']react|var\(--/i;

// v1 is fail-closed over whole frontend roots: apart from registered logo assets and ignored
// build/install outputs, ANY file (regardless of directory or extension) counts as an implementation.
const V1_GUARDED_FRONTEND_ROOTS = ["packages/ui", "apps/web", "apps/ui-docs"] as const;
const CANONICAL_ASSETS = [
  "packages/ui/logo/silan-logo-cobalt.svg",
  "packages/ui/logo/silan-logo-quarter-glass.svg",
  "packages/ui/logo/silan-logo-mono.svg",
  "apps/web/public/favicon.svg",
  "apps/web/public/favicon.ico",
  "apps/web/public/apple-touch-icon.png",
] as const;
const BANNED_BRAND_RX = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");
const UPGRADE_GUIDANCE =
  "Do not treat v1 as TS import-checked; upgrade docs/design/ui-manifest.json and tests/design-system.test.ts with real export, example, and layer-dependency verification before entering component implementation.";

interface UiManifestV1 {
  schemaVersion: 1;
  layers: Record<LayerName, string[]>;
  assets: string[];
  components: [];
}

interface ValidationResult {
  errors: string[];
  manifest: UiManifestV1 | null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isIgnoredEntry = (name: string): boolean =>
  IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.");

const isCanonicalLayer = (name: string): name is LayerName =>
  Object.hasOwn(CANONICAL_LAYER_DEPS, name);

function isSafeRepoRelativePosixPath(rel: string): boolean {
  if (rel.length === 0 || rel !== rel.trim() || rel.includes("\0") || rel.includes("\\")) return false;
  if (path.posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".." && !isIgnoredEntry(seg));
}

function scanBannedBrandTerms(rawJson: string, parsed: unknown, errors: string[]): void {
  const matchedOnLines = new Set<string>();
  rawJson.split("\n").forEach((line, idx) => {
    const hits = line.match(BANNED_BRAND_RX);
    if (!hits) return;
    const unique = [...new Set(hits)];
    unique.forEach((term) => matchedOnLines.add(term));
    errors.push(`${MANIFEST_REL_PATH}:${idx + 1} contains banned legacy brand term(s) [${unique.join(", ")}]`);
  });
  if (parsed === undefined) return;
  const decodedHits = JSON.stringify(parsed).match(BANNED_BRAND_RX);
  const escapedOnly = decodedHits ? [...new Set(decodedHits)].filter((t) => !matchedOnLines.has(t)) : [];
  if (escapedOnly.length > 0) {
    errors.push(`${MANIFEST_REL_PATH} contains escaped banned legacy brand term(s) [${escapedOnly.join(", ")}]`);
  }
}

function validateLayers(rawLayers: unknown, errors: string[]): void {
  if (!isPlainObject(rawLayers)) {
    errors.push("manifest.layers must be a plain object mapping the 7 canonical layers to allowed dependency arrays");
    return;
  }
  for (const layer of CANONICAL_LAYERS) {
    if (!Object.hasOwn(rawLayers, layer)) errors.push(`Missing required layer '${layer}' in manifest.layers`);
  }
  for (const key of Object.keys(rawLayers)) {
    if (!isCanonicalLayer(key)) errors.push(`Unknown layer '${key}' in manifest.layers`);
  }

  const graph = new Map<string, string[]>();
  for (const [layer, rawDeps] of Object.entries(rawLayers)) {
    if (!Array.isArray(rawDeps)) {
      errors.push(`manifest.layers.${layer} must be an array of layer names`);
      continue;
    }
    const seen = new Set<string>();
    const validDeps: string[] = [];
    for (const dep of rawDeps) {
      if (typeof dep !== "string") {
        errors.push(`manifest.layers.${layer} contains non-string dependency`);
        continue;
      }
      if (seen.has(dep)) {
        errors.push(`Duplicate dependency '${dep}' in manifest.layers.${layer}`);
        continue;
      }
      seen.add(dep);
      if (!isCanonicalLayer(dep)) {
        errors.push(`Unknown target layer '${dep}' in manifest.layers.${layer}`);
        continue;
      }
      if (dep === layer) {
        errors.push(`Self-dependency is forbidden in manifest.layers.${layer}`);
        continue;
      }
      validDeps.push(dep);
      if (!isCanonicalLayer(layer)) continue;
      const allowed: readonly string[] = CANONICAL_LAYER_DEPS[layer];
      if (!allowed.includes(dep)) {
        if (layer === "application" && dep === "primitives") {
          errors.push("Forbidden bypass dependency: 'application' must consume public exports and cannot depend directly on 'primitives'");
        } else if (LAYER_RANK[dep] > LAYER_RANK[layer]) {
          errors.push(`Reverse dependency forbidden: '${layer}' (rank ${LAYER_RANK[layer]}) cannot depend on higher layer '${dep}' (rank ${LAYER_RANK[dep]})`);
        } else {
          errors.push(`Forbidden cross-layer dependency: '${layer}' cannot depend on '${dep}'`);
        }
      }
    }
    graph.set(layer, validDeps);
    if (isCanonicalLayer(layer)) {
      for (const expectedDep of CANONICAL_LAYER_DEPS[layer]) {
        if (!seen.has(expectedDep)) errors.push(`Missing canonical dependency '${expectedDep}' in manifest.layers.${layer}`);
      }
    }
  }

  const visitState = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();
  const dfs = (node: string): void => {
    visitState.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const state = visitState.get(next);
      if (state === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].join(" -> ");
        if (!reportedCycles.has(cycle)) {
          reportedCycles.add(cycle);
          errors.push(`Cycle detected in manifest.layers: ${cycle}`);
        }
      } else if (state === undefined && graph.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    visitState.set(node, 2);
  };
  for (const node of graph.keys()) {
    if (visitState.get(node) === undefined) dfs(node);
  }
}

function walkRetainedLogoDir(rootDir: string, dirRel: string, found: string[], errors: string[]): void {
  const dirAbs = path.join(rootDir, dirRel);
  let dirStat: fs.Stats;
  try {
    dirStat = fs.lstatSync(dirAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    errors.push(`Retained logo directory must be a real directory (not a symlink): ${dirRel}`);
    return;
  }
  const walk = (absDir: string): void => {
    for (const name of fs.readdirSync(absDir).sort()) {
      if (isIgnoredEntry(name)) continue;
      const full = path.join(absDir, name);
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) errors.push(`Unexpected symlink in retained logo directory: ${rel}`);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) found.push(rel);
    }
  };
  walk(dirAbs);
}

function validateLogoFileIntegrity(absPath: string, rel: string, errors: string[]): void {
  const ext = path.posix.extname(rel).toLowerCase();
  if (ext === ".svg") {
    const svg = fs.readFileSync(absPath, "utf8");
    if (!svg.includes("<svg") || !svg.includes("</svg>")) errors.push(`Malformed SVG logo asset: ${rel}`);
    else if (STANDALONE_SVG_FORBIDDEN_RX.test(svg)) errors.push(`Retained SVG logo must remain standalone zero-dep asset: ${rel}`);
    return;
  }
  const expectedHex = LOGO_BIN_MAGIC[ext];
  if (expectedHex) {
    const head = fs.readFileSync(absPath).subarray(0, expectedHex.length / 2).toString("hex");
    if (head !== expectedHex) errors.push(`Invalid ${ext.slice(1).toUpperCase()} binary signature for logo asset: ${rel}`);
  }
}

function validateAssets(rawAssets: unknown, rootDir: string, realRoot: string, errors: string[]): void {
  if (!Array.isArray(rawAssets)) {
    errors.push("manifest.assets must be an array of repository-relative logo file paths");
    return;
  }
  if (rawAssets.length === 0) errors.push("manifest.assets must register the retained logo assets and cannot be empty");

  const declaredAssets = new Set<string>();
  for (const item of rawAssets) {
    if (typeof item !== "string") {
      errors.push("manifest.assets contains a non-string entry");
      continue;
    }
    if (!isSafeRepoRelativePosixPath(item)) {
      errors.push(`Invalid or escaping asset path in manifest.assets: '${item}'`);
      continue;
    }
    if (declaredAssets.has(item)) {
      errors.push(`Duplicate asset entry in manifest.assets: '${item}'`);
      continue;
    }
    declaredAssets.add(item);

    const ext = path.posix.extname(item).toLowerCase();
    if (!RETAINED_LOGO_DIRS.some((dir) => item.startsWith(`${dir}/`)) || !LOGO_EXTENSIONS.has(ext)) {
      errors.push(`Asset '${item}' is not a valid retained logo file (must reside under ${RETAINED_LOGO_DIRS.join(" or ")} with .svg/.ico/.png extension)`);
      continue;
    }
    const abs = path.resolve(rootDir, item);
    const checkRel = path.relative(rootDir, abs);
    if (checkRel === "" || checkRel === ".." || checkRel.startsWith(`..${path.sep}`) || path.isAbsolute(checkRel)) {
      errors.push(`Asset path escapes repository root: '${item}'`);
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        errors.push(`Declared logo asset does not exist: '${item}'`);
        continue;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      errors.push(`Declared logo asset must not be a symlink: '${item}'`);
      continue;
    }
    if (!st.isFile() || st.size === 0) {
      errors.push(`Declared logo asset must be a non-empty regular file: '${item}'`);
      continue;
    }
    const realAbs = fs.realpathSync(abs);
    const expectedRealAbs = path.join(realRoot, ...item.split("/"));
    if (!realAbs.startsWith(`${realRoot}${path.sep}`) || realAbs !== expectedRealAbs) {
      errors.push(`Declared logo asset resolves through a symlink or outside repository root: '${item}'`);
      continue;
    }
    validateLogoFileIntegrity(abs, item, errors);
  }

  const actualLogos: string[] = [];
  for (const dirRel of RETAINED_LOGO_DIRS) walkRetainedLogoDir(rootDir, dirRel, actualLogos, errors);
  if (actualLogos.length === 0) errors.push(`No retained logo files found under ${RETAINED_LOGO_DIRS.join(", ")}`);
  for (const actual of actualLogos) {
    if (!declaredAssets.has(actual)) errors.push(`Retained logo file on disk is unregistered in manifest.assets: '${actual}'`);
  }
}

function allowedLogoAssets(rawAssets: unknown): Set<string> {
  if (!Array.isArray(rawAssets)) return new Set();
  return new Set(
    rawAssets.filter(
      (item): item is string =>
        typeof item === "string" &&
        isSafeRepoRelativePosixPath(item) &&
        RETAINED_LOGO_DIRS.some((dir) => item.startsWith(`${dir}/`)) &&
        LOGO_EXTENSIONS.has(path.posix.extname(item).toLowerCase()),
    ),
  );
}

function validateV1SourceAbsence(rootDir: string, allowedFiles: ReadonlySet<string>, errors: string[]): void {
  for (const srcRel of V1_GUARDED_FRONTEND_ROOTS) {
    const srcAbs = path.join(rootDir, srcRel);
    let rootStat: fs.Stats;
    try {
      rootStat = fs.lstatSync(srcAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      errors.push(`v1 Logo-only stage forbids unguarded runtime/source entry at ${srcRel}. ${UPGRADE_GUIDANCE}`);
      continue;
    }
    const foundImpls: string[] = [];
    const walk = (absDir: string): void => {
      for (const name of fs.readdirSync(absDir).sort()) {
        if (isIgnoredEntry(name)) continue;
        const full = path.join(absDir, name);
        const rel = path.relative(rootDir, full).split(path.sep).join("/");
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) foundImpls.push(`${rel} (symlink)`);
        else if (st.isDirectory()) walk(full); // Empty directories do not count as runtime implementation.
        else if (!allowedFiles.has(rel)) foundImpls.push(rel); // Any non-logo file, whatever its extension.
      }
    };
    walk(srcAbs);
    if (foundImpls.length > 0) {
      errors.push(`v1 Logo-only stage forbids unguarded TS/TSX or runtime source implementation (any non-logo file) under ${srcRel} (found: ${foundImpls.join(", ")}). ${UPGRADE_GUIDANCE}`);
    }
  }
}

function validateDesignSystem(rootDir: string): ValidationResult {
  const errors: string[] = [];
  const realRoot = fs.realpathSync(rootDir);
  const manifestAbs = path.join(rootDir, MANIFEST_REL_PATH);

  let manifestStat: fs.Stats;
  try {
    manifestStat = fs.lstatSync(manifestAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { errors: [`Missing design system manifest: ${MANIFEST_REL_PATH}`], manifest: null };
    }
    throw err;
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return { errors: [`Design system manifest must be a regular non-symlink file: ${MANIFEST_REL_PATH}`], manifest: null };
  }
  const realManifestAbs = fs.realpathSync(manifestAbs);
  const expectedRealManifestAbs = path.join(realRoot, ...MANIFEST_REL_PATH.split("/"));
  if (!realManifestAbs.startsWith(`${realRoot}${path.sep}`) || realManifestAbs !== expectedRealManifestAbs) {
    return { errors: [`Design system manifest escapes repository root or traverses a symlink: ${MANIFEST_REL_PATH}`], manifest: null };
  }

  const rawJson = fs.readFileSync(manifestAbs, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    scanBannedBrandTerms(rawJson, undefined, errors);
    errors.push(`Invalid JSON in ${MANIFEST_REL_PATH}: ${(err as Error).message}`);
    return { errors, manifest: null };
  }

  scanBannedBrandTerms(rawJson, parsed, errors);
  if (!isPlainObject(parsed)) {
    errors.push(`${MANIFEST_REL_PATH} root must be a JSON object`);
    validateV1SourceAbsence(rootDir, new Set(), errors);
    return { errors, manifest: null };
  }

  const allowedKeys = new Set<string>(REQUIRED_TOP_LEVEL_KEYS);
  for (const key of REQUIRED_TOP_LEVEL_KEYS) {
    if (!Object.hasOwn(parsed, key)) errors.push(`Missing required top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) errors.push(`Unknown top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  if (parsed.schemaVersion !== 1) {
    errors.push(`manifest.schemaVersion must be 1 (got ${JSON.stringify(parsed.schemaVersion)})`);
  }

  validateLayers(parsed.layers, errors);
  validateAssets(parsed.assets, rootDir, realRoot, errors);

  if (!Array.isArray(parsed.components)) {
    errors.push("manifest.components must be an array");
  } else if (parsed.components.length > 0) {
    errors.push(
      `v1 Logo-only stage requires manifest.components to be empty (found ${parsed.components.length}). Do not fabricate component declarations. ${UPGRADE_GUIDANCE}`,
    );
  }

  validateV1SourceAbsence(rootDir, allowedLogoAssets(parsed.assets), errors);
  return { errors, manifest: errors.length === 0 ? (parsed as unknown as UiManifestV1) : null };
}

function createFixtureFromRepo(t: TestContext): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-design-system-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const manifestDest = path.join(tmpRoot, MANIFEST_REL_PATH);
  fs.mkdirSync(path.dirname(manifestDest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, MANIFEST_REL_PATH), manifestDest);
  const manifest = JSON.parse(fs.readFileSync(manifestDest, "utf8")) as { assets: string[] };
  for (const rel of manifest.assets) {
    const dest = path.join(tmpRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
  return tmpRoot;
}

function mutateManifest(rootDir: string, fn: (manifest: Record<string, unknown>) => void): void {
  const dest = path.join(rootDir, MANIFEST_REL_PATH);
  const manifest = JSON.parse(fs.readFileSync(dest, "utf8")) as Record<string, unknown>;
  fn(manifest);
  fs.writeFileSync(dest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function assertFixtureFails(t: TestContext, label: string, mutate: (dir: string) => void, expected: RegExp): void {
  const tmpRoot = createFixtureFromRepo(t);
  mutate(tmpRoot);
  const result = validateDesignSystem(tmpRoot);
  assert.ok(
    result.errors.some((err) => expected.test(err)),
    `Case '${label}' expected error matching ${expected}, got: ${JSON.stringify(result.errors)}`,
  );
}

test("DESIGN-SYSTEM-V1: Repository manifest, 7-layer contract, 6 real retained logos, empty components, brand hygiene, and Logo-only source guard pass", () => {
  const result = validateDesignSystem(ROOT);
  assert.deepStrictEqual(result.errors, [], `Design system v1 gate failed:\n${result.errors.join("\n")}`);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.schemaVersion, 1);
  assert.deepStrictEqual(Object.keys(result.manifest.layers), CANONICAL_LAYERS);
  assert.deepStrictEqual([...result.manifest.assets].sort(), [...CANONICAL_ASSETS].sort());
  assert.deepStrictEqual(result.manifest.components, []);
});

test("DESIGN-SYSTEM-V1: Empty future source directories under packages/ui/src, apps/web/src, and apps/ui-docs/src are allowed", (t) => {
  const tmpRoot = createFixtureFromRepo(t);
  for (const layer of ["foundation", "brand", "primitives", "components", "ai", "patterns"]) {
    fs.mkdirSync(path.join(tmpRoot, "packages/ui/src", layer), { recursive: true });
  }
  fs.mkdirSync(path.join(tmpRoot, "apps/web/src"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "apps/ui-docs/src"), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, "packages/ui/src/.DS_Store"), "", "utf8");
  assert.deepStrictEqual(validateDesignSystem(tmpRoot).errors, []);
});

test("DESIGN-SYSTEM-V1 (negative): Rejects malformed manifest, schema drift, unknown/missing layers, reverse deps, cycles, and application->primitives bypass", (t) => {
  assertFixtureFails(t, "malformed JSON", (d) => fs.writeFileSync(path.join(d, MANIFEST_REL_PATH), "{ broken", "utf8"), /Invalid JSON/);
  assertFixtureFails(t, "wrong schemaVersion", (d) => mutateManifest(d, (m) => { m.schemaVersion = 2; }), /schemaVersion must be 1/);
  assertFixtureFails(t, "unknown top-level key", (d) => mutateManifest(d, (m) => { m.themePreset = "cobalt"; }), /Unknown top-level key 'themePreset'/);
  assertFixtureFails(t, "missing layer", (d) => mutateManifest(d, (m) => { delete (m.layers as Record<string, string[]>).patterns; }), /Missing required layer 'patterns'/);
  assertFixtureFails(t, "unknown layer", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).legacy = []; }), /Unknown layer 'legacy'/);
  assertFixtureFails(t, "reverse dep (foundation -> brand)", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).foundation = ["brand"]; }), /Reverse dependency forbidden: 'foundation'/);
  assertFixtureFails(t, "cycle detection", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).foundation = ["brand"]; }), /Cycle detected in manifest\.layers/);
  assertFixtureFails(t, "reverse dep (patterns -> application)", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).patterns.push("application"); }), /Reverse dependency forbidden: 'patterns'/);
  assertFixtureFails(t, "sibling cross-dep (brand -> primitives)", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).brand.push("primitives"); }), /Forbidden cross-layer dependency: 'brand' cannot depend on 'primitives'/);
  assertFixtureFails(t, "application -> primitives bypass", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).application.push("primitives"); }), /cannot depend directly on 'primitives'/);
  assertFixtureFails(t, "self-dependency", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).components.push("components"); }), /Self-dependency is forbidden/);
  assertFixtureFails(t, "dropped canonical edge", (d) => mutateManifest(d, (m) => { (m.layers as Record<string, string[]>).brand = []; }), /Missing canonical dependency 'foundation'/);
});

test("DESIGN-SYSTEM-V1 (negative): Rejects asset path escapes, ignored dirs, symlinks, non-logo/corrupt/missing assets, and unregistered logos", (t) => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ds-outside-"));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const outsideSvg = path.join(outsideDir, "escape.svg");
  fs.writeFileSync(outsideSvg, "<svg></svg>\n", "utf8");

  assertFixtureFails(t, "parent traversal", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("../escape.svg"); }), /Invalid or escaping asset path/);
  assertFixtureFails(t, "nested traversal", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/../../../etc/passwd"); }), /Invalid or escaping asset path/);
  assertFixtureFails(t, "absolute path", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push(outsideSvg); }), /Invalid or escaping asset path/);
  assertFixtureFails(t, "ignored dir segment", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/dist/fake.svg"); }), /Invalid or escaping asset path/);
  assertFixtureFails(t, "non-logo repo file", (d) => {
    fs.writeFileSync(path.join(d, "README.md"), "# Silan\n", "utf8");
    mutateManifest(d, (m) => { (m.assets as string[]).push("README.md"); });
  }, /not a valid retained logo file/);
  assertFixtureFails(t, "nonexistent logo", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/silan-logo-ghost.svg"); }), /Declared logo asset does not exist/);
  assertFixtureFails(t, "symlink logo escape", (d) => {
    fs.symlinkSync(outsideSvg, path.join(d, "packages/ui/logo/silan-logo-link.svg"));
    mutateManifest(d, (m) => { (m.assets as string[]).push("packages/ui/logo/silan-logo-link.svg"); });
  }, /must not be a symlink/);
  assertFixtureFails(t, "corrupt ICO header", (d) => fs.writeFileSync(path.join(d, "apps/web/public/favicon.ico"), "not-a-real-ico", "utf8"), /Invalid ICO binary signature/);
  assertFixtureFails(t, "omitted retained logo", (d) => mutateManifest(d, (m) => { m.assets = (m.assets as string[]).slice(0, -1); }), /unregistered in manifest\.assets/);
});

test("DESIGN-SYSTEM-V1 (negative): Rejects fabricated components and unguarded runtime source implementations", (t) => {
  assertFixtureFails(
    t,
    "fabricated component declaration",
    (d) => mutateManifest(d, (m) => { m.components = [{ name: "ApprovalCard", layer: "ai", path: "packages/ui/src/ai/ApprovalCard.tsx" }]; }),
    /requires manifest\.components to be empty[\s\S]*upgrade docs\/design\/ui-manifest\.json and tests\/design-system\.test\.ts with real export, example, and layer-dependency verification/,
  );
  for (const [label, relPath, content] of [
    ["packages/ui/src TSX", "packages/ui/src/components/Button.tsx", "export const Button = () => null;\n"],
    ["apps/web/src TSX", "apps/web/src/App.tsx", "export function App() { return null; }\n"],
    ["apps/ui-docs/src TS", "apps/ui-docs/src/main.ts", "export {};\n"],
    ["packages/ui outside src", "packages/ui/components/Button.tsx", "export const Button = () => null;\n"],
    ["apps/web root HTML", "apps/web/index.html", "<!doctype html>\n"],
    ["apps/web package manifest", "apps/web/package.json", "{}\n"],
    ["unlisted framework extension", "packages/ui/src/components/Card.vue", "<template></template>\n"],
    ["unlisted doc extension", "apps/ui-docs/src/button.mdx", "# Button\n"],
    ["extensionless script", "packages/ui/src/nested/script", "#!/bin/sh\n"],
    ["non-logo file beside logos", "apps/web/public/extra.svg", "<svg></svg>\n"],
  ] as const) {
    assertFixtureFails(t, label, (d) => {
      const full = path.join(d, relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }, /v1 Logo-only stage forbids unguarded TS\/TSX or runtime source implementation[\s\S]*upgrade docs\/design\/ui-manifest\.json and tests\/design-system\.test\.ts with real export, example, and layer-dependency verification/);
  }
});

test("DESIGN-SYSTEM-V1 (negative): Rejects banned legacy brand terms in ui-manifest.json (raw and Unicode-escaped)", (t) => {
  const sampleTerm = BANNED_BRAND_TERMS[0];
  assert.ok(sampleTerm, "Expected canonical BANNED_BRAND_TERMS from scripts/brand-terms.ts");
  assertFixtureFails(t, "raw banned term", (d) => mutateManifest(d, (m) => { (m.assets as string[]).push(`packages/ui/logo/${sampleTerm}.svg`); }), /banned legacy brand term/);
  const escaped = [...sampleTerm].map((ch) => `\\u${ch.codePointAt(0)!.toString(16).padStart(4, "0")}`).join("");
  assertFixtureFails(t, "escaped banned term", (d) => {
    const manifestPath = path.join(d, MANIFEST_REL_PATH);
    fs.writeFileSync(manifestPath, fs.readFileSync(manifestPath, "utf8").replace('"components": []', `"components": ["${escaped}"]`), "utf8");
  }, /escaped banned legacy brand term/);
});
