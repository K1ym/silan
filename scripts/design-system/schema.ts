import fs from "node:fs";
import path from "node:path";
import { BANNED_BRAND_TERMS } from "../brand-terms.ts";

export const MANIFEST_REL_PATH = "docs/design/ui-manifest.json";
export const GENERATOR_REL_PATH = "scripts/generate-ui-manifest.ts";

export const CANONICAL_LAYER_DEPS = {
  foundation: [],
  brand: ["foundation"],
  primitives: ["foundation"],
  components: ["foundation", "brand", "primitives"],
  ai: ["foundation", "brand", "primitives", "components"],
  patterns: ["foundation", "brand", "primitives", "components", "ai"],
  application: ["foundation", "brand", "components", "ai", "patterns"],
} as const satisfies Record<string, readonly string[]>;

export type LayerName = keyof typeof CANONICAL_LAYER_DEPS;
export type UiPackageLayer = Exclude<LayerName, "application">;

export const CANONICAL_LAYERS = Object.keys(CANONICAL_LAYER_DEPS) as LayerName[];
export const UI_PACKAGE_LAYERS = [
  "foundation",
  "brand",
  "primitives",
  "components",
  "ai",
  "patterns",
] as const satisfies readonly UiPackageLayer[];
export const PUBLIC_COMPONENT_LAYERS = [
  "brand",
  "components",
  "ai",
  "patterns",
] as const satisfies readonly UiPackageLayer[];
export const COMPONENT_OWNING_LAYERS = [
  "brand",
  "primitives",
  "components",
  "ai",
  "patterns",
] as const satisfies readonly UiPackageLayer[];

export const LAYER_RANK: Readonly<Record<LayerName, number>> = {
  foundation: 0,
  brand: 1,
  primitives: 1,
  components: 2,
  ai: 3,
  patterns: 4,
  application: 5,
};

export const CANONICAL_ASSETS = [
  "packages/ui/logo/silan-logo-cobalt.svg",
  "packages/ui/logo/silan-logo-quarter-glass.svg",
  "packages/ui/logo/silan-logo-mono.svg",
  "apps/web/public/favicon.svg",
  "apps/web/public/favicon.ico",
  "apps/web/public/apple-touch-icon.png",
] as const;

export const CANONICAL_PRIMITIVES_ADAPTER_PACKAGES = [
  "@base-ui/react",
  "lucide-react",
  "motion",
] as const;

// Approved MIT / Apache-2.0 UI packages permitted inside packages/ui/src/{primitives,components,ai,patterns,lib}/**
export const CANONICAL_UI_LIBRARY_PACKAGES = [
  "@base-ui/react",
  "@base-ui/utils",
  "@daypicker/react",
  "@diceui/",
  "@dnd-kit/",
  "@floating-ui/dom",
  "@floating-ui/react-dom",
  "@streamdown/cjk",
  "@streamdown/code",
  "@tanstack/react-table",
  "@tanstack/react-virtual",
  "@tiptap/",
  "@xyflow/react",
  "boopface",
  "class-variance-authority",
  "clsx",
  "date-fns",
  "diff",
  "konsta",
  "lucide-react",
  "motion",
  "react-day-picker",
  "react-resizable-panels",
  "shiki",
  "streamdown",
  "tailwind-merge",
  "tailwindcss",
  "tw-animate-css",
  "use-stick-to-bottom",
] as const;

export function isAllowedUiLibraryPackage(spec: string): boolean {
  if (spec === "react" || spec.startsWith("react/") || spec === "react-dom" || spec.startsWith("react-dom/")) {
    return true;
  }
  return CANONICAL_UI_LIBRARY_PACKAGES.some((pkg) =>
    pkg.endsWith("/") ? spec.startsWith(pkg) : spec === pkg || spec.startsWith(`${pkg}/`),
  );
}

// External packages permitted directly inside apps/web/src/** (all UI, icon, canvas, editor,
// diff, calendar, motion, and markdown vendors MUST live behind swappable ports in packages/ui).
export const CANONICAL_APP_ALLOWED_EXTERNAL_PACKAGES = [
  "react",
  "react-dom",
  "zod",
  "@fontsource-variable/",
] as const;

export function isAllowedAppExternalPackage(spec: string): boolean {
  return CANONICAL_APP_ALLOWED_EXTERNAL_PACKAGES.some((pkg) =>
    pkg.endsWith("/") ? spec.startsWith(pkg) : spec === pkg || spec.startsWith(`${pkg}/`),
  );
}

// Single-port vendor isolation lock inside packages/ui/src/**: every swappable third-party UI
// vendor is confined strictly to its designated adapter directory (or file), so replacing any
// vendor later is mechanically guaranteed to touch only its declared adapter boundary.
export const CANONICAL_UI_VENDOR_PORT_SCOPES: Readonly<Record<string, readonly string[]>> = {
  "@base-ui/react": ["packages/ui/src/primitives/"],
  "lucide-react": ["packages/ui/src/components/Icon/", "packages/ui/src/primitives/"],
  "@xyflow/react": ["packages/ui/src/patterns/InfiniteCanvas/engines/xyflow/"],
  "@tiptap/": ["packages/ui/src/patterns/PaperBlockEditor/"],
  "boopface": ["packages/ui/src/ai/BotAvatar/"],
  "diff": ["packages/ui/src/components/DiffView/"],
  "streamdown": ["packages/ui/src/ai/SilanDock/", "packages/ui/src/ai/ReasoningTrace/"],
  "@streamdown/": ["packages/ui/src/ai/SilanDock/", "packages/ui/src/ai/ReasoningTrace/"],
  "react-day-picker": ["packages/ui/src/components/Calendar/"],
  "@tanstack/react-table": ["packages/ui/src/patterns/PaperBlockEditor/"],
  "konsta": [
    "packages/ui/src/foundation/tailwind-theme.css",
    "packages/ui/src/components/MobileGlassButton/",
    "packages/ui/src/components/MobileGlassDock/",
    "packages/ui/src/components/MobileInsetList/",
    "packages/ui/src/ai/SilanDock/",
  ],
};

export function findUiVendorPortScope(
  spec: string,
): { vendorKey: string; allowedPrefixes: readonly string[] } | null {
  for (const [vendorKey, allowedPrefixes] of Object.entries(CANONICAL_UI_VENDOR_PORT_SCOPES)) {
    const matched = vendorKey.endsWith("/")
      ? spec.startsWith(vendorKey)
      : spec === vendorKey || spec.startsWith(`${vendorKey}/`);
    if (matched) return { vendorKey, allowedPrefixes };
  }
  return null;
}

// Canonical excluded/forbidden workspace packages per TECH_STACK.md §3.2 & Frontend Plan A (shared single source of truth).
export const FORBIDDEN_WORKSPACE_PACKAGE_EXACT: ReadonlySet<string> = new Set([
  "@anthropic-ai/claude-agent-sdk",
  "@openai/codex-sdk",
  "@openai/codex",
  "arctic",
  "ical.js",
  "trufflehog",
  "vaul",
  "tldraw",
  "yjs",
  "expr-eval",
  "filtrex",
  "mathjs",
  "elkjs",
  "react-grid-layout",
  "sqlite-vec",
  "ai-elements",
  "animate-ui",
  "tambo",
]);

export const FORBIDDEN_WORKSPACE_PACKAGE_PREFIXES = [
  "@radix-ui/",
  "@ai-elements/",
  "@animate-ui/",
  "@kibo-ui/",
  "@tambo-ai/",
  "@t3tools/",
  "@blocknote/",
  "@blocksuite/",
  "@tldraw/",
  "@anthropic-ai/claude-agent-sdk/",
  "arctic/",
  "ical.js/",
  "trufflehog/",
  "vaul/",
  "tldraw/",
  "yjs/",
  "expr-eval/",
  "filtrex/",
  "mathjs/",
  "elkjs/",
  "react-grid-layout/",
  "sqlite-vec/",
  "ai-elements/",
  "animate-ui/",
  "tambo/",
] as const;

export function isForbiddenWorkspacePackage(spec: string): boolean {
  if (FORBIDDEN_WORKSPACE_PACKAGE_EXACT.has(spec)) return true;
  return FORBIDDEN_WORKSPACE_PACKAGE_PREFIXES.some((prefix) => spec.startsWith(prefix));
}

export interface UiCssPolicy {
  tokenSourceAllowlist: string[];
  themeMappingAllowlist: string[];
  allowedExternalVarPrefixes: string[];
  forbidRawColors: boolean;
  forbidRawBorderRadius: boolean;
  allowedRawBorderRadiusValues: string[];
  forbidBackdropBlur: boolean;
  forbidFilterBlur: boolean;
  forbidViewportHeightUnits: string[];
  forbiddenFontWeights: number[];
}

export const CANONICAL_CSS_POLICY: UiCssPolicy = {
  tokenSourceAllowlist: ["packages/ui/src/foundation/tokens.css"],
  themeMappingAllowlist: ["packages/ui/src/foundation/tailwind-theme.css"],
  allowedExternalVarPrefixes: [
    "--tw-",
    "--spacing",
    "--font-",
    "--shiki-",
    "--sonner-",
    "--xy-",
    "--rdp-",
    "--tiptap-",
    "--shadow-",
  ],
  forbidRawColors: true,
  forbidRawBorderRadius: true,
  allowedRawBorderRadiusValues: ["0", "0px", "50%", "9999px"],
  forbidBackdropBlur: true,
  forbidFilterBlur: true,
  forbidViewportHeightUnits: ["vh", "dvh", "svh", "lvh"],
  forbiddenFontWeights: [100, 200, 300, 800, 900],
};

export interface UiComponentProp {
  name: string;
  type: string;
  required: boolean;
}

export interface UiComponentExample {
  name: string;
  file: string;
  exportName: string;
}

export interface UiComponentEntry {
  id: string;
  name: string;
  layer: UiPackageLayer;
  entry: string;
  barrel: string;
  exportName: string;
  props: UiComponentProp[];
  slots: string[];
  examples: UiComponentExample[];
}

export interface UiManifestV2 {
  schemaVersion: 2;
  generator: string;
  layers: Record<LayerName, LayerName[]>;
  primitivesAdapterPackages: string[];
  cssPolicy: UiCssPolicy;
  assets: string[];
  tokens: string[];
  components: UiComponentEntry[];
}

export interface ManifestGenerationResult {
  manifest: UiManifestV2;
  errors: string[];
}

export interface DesignSystemValidationResult {
  errors: string[];
  manifest: UiManifestV2 | null;
  generatedManifest: UiManifestV2 | null;
}

export const REQUIRED_TOP_LEVEL_KEYS = [
  "schemaVersion",
  "generator",
  "layers",
  "primitivesAdapterPackages",
  "cssPolicy",
  "assets",
  "tokens",
  "components",
] as const;

export const IGNORED_NAMES = new Set(["node_modules", "dist", "coverage", ".silan", ".DS_Store"]);
export const RETAINED_LOGO_DIRS = ["packages/ui/logo", "apps/web/public"] as const;
export const LOGO_EXTENSIONS = new Set([".svg", ".ico", ".png"]);
const LOGO_BIN_MAGIC: Readonly<Record<string, string>> = {
  ".ico": "00000100",
  ".png": "89504e470d0a1a0a",
};
const STANDALONE_SVG_FORBIDDEN_RX = /<script|\bimport\s+["']|from\s+["']react|var\(--/i;
const BANNED_BRAND_RX = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isIgnoredEntry = (name: string): boolean =>
  IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.");

export const isCanonicalLayer = (name: string): name is LayerName =>
  Object.hasOwn(CANONICAL_LAYER_DEPS, name);

export const isUiPackageLayer = (name: string): name is UiPackageLayer =>
  (UI_PACKAGE_LAYERS as readonly string[]).includes(name);

export const isPublicComponentLayer = (name: string): name is UiPackageLayer =>
  (PUBLIC_COMPONENT_LAYERS as readonly string[]).includes(name);

export const isComponentOwningLayer = (name: string): name is UiPackageLayer =>
  (COMPONENT_OWNING_LAYERS as readonly string[]).includes(name);

export const isPascalCaseComponentName = (name: string): boolean =>
  /^[A-Z][A-Za-z0-9]*$/.test(name) && /[a-z]/.test(name);

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

export function isSafeRepoRelativePosixPath(rel: string): boolean {
  if (rel.length === 0 || rel !== rel.trim() || rel.includes("\0") || rel.includes("\\")) return false;
  if (path.posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".." && !isIgnoredEntry(seg));
}

export function cloneCanonicalLayers(): Record<LayerName, LayerName[]> {
  return {
    foundation: [...CANONICAL_LAYER_DEPS.foundation],
    brand: [...CANONICAL_LAYER_DEPS.brand],
    primitives: [...CANONICAL_LAYER_DEPS.primitives],
    components: [...CANONICAL_LAYER_DEPS.components],
    ai: [...CANONICAL_LAYER_DEPS.ai],
    patterns: [...CANONICAL_LAYER_DEPS.patterns],
    application: [...CANONICAL_LAYER_DEPS.application],
  };
}

export function cloneCanonicalCssPolicy(): UiCssPolicy {
  return {
    tokenSourceAllowlist: [...CANONICAL_CSS_POLICY.tokenSourceAllowlist],
    themeMappingAllowlist: [...CANONICAL_CSS_POLICY.themeMappingAllowlist],
    allowedExternalVarPrefixes: [...CANONICAL_CSS_POLICY.allowedExternalVarPrefixes],
    forbidRawColors: CANONICAL_CSS_POLICY.forbidRawColors,
    forbidRawBorderRadius: CANONICAL_CSS_POLICY.forbidRawBorderRadius,
    allowedRawBorderRadiusValues: [...CANONICAL_CSS_POLICY.allowedRawBorderRadiusValues],
    forbidBackdropBlur: CANONICAL_CSS_POLICY.forbidBackdropBlur,
    forbidFilterBlur: CANONICAL_CSS_POLICY.forbidFilterBlur,
    forbidViewportHeightUnits: [...CANONICAL_CSS_POLICY.forbidViewportHeightUnits],
    forbiddenFontWeights: [...CANONICAL_CSS_POLICY.forbiddenFontWeights],
  };
}

export function scanBannedBrandTermsInText(relPath: string, raw: string, parsed: unknown, errors: string[]): void {
  const matchedOnLines = new Set<string>();
  raw.split("\n").forEach((line, idx) => {
    const hits = line.match(BANNED_BRAND_RX);
    if (!hits) return;
    const unique = [...new Set(hits)];
    unique.forEach((term) => matchedOnLines.add(term));
    errors.push(`${relPath}:${idx + 1} contains banned legacy brand term(s) [${unique.join(", ")}]`);
  });
  if (parsed === undefined) return;
  const decodedHits = JSON.stringify(parsed).match(BANNED_BRAND_RX);
  const escapedOnly = decodedHits ? [...new Set(decodedHits)].filter((t) => !matchedOnLines.has(t)) : [];
  if (escapedOnly.length > 0) {
    errors.push(`${relPath} contains escaped banned legacy brand term(s) [${escapedOnly.join(", ")}]`);
  }
}

export function validateLayers(rawLayers: unknown, errors: string[]): Record<LayerName, LayerName[]> | null {
  if (!isPlainObject(rawLayers)) {
    errors.push("manifest.layers must be a plain object mapping the 7 canonical layers to allowed dependency arrays");
    return null;
  }
  const before = errors.length;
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

  return errors.length === before ? (rawLayers as Record<LayerName, LayerName[]>) : null;
}

export function walkRetainedLogoDir(rootDir: string, dirRel: string, found: string[], errors: string[]): void {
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
      const rel = toPosix(path.relative(rootDir, full));
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) errors.push(`Unexpected symlink in retained logo directory: ${rel}`);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) found.push(rel);
    }
  };
  walk(dirAbs);
}

export function discoverRetainedAssets(rootDir: string, errors: string[]): string[] {
  const found: string[] = [];
  for (const dirRel of RETAINED_LOGO_DIRS) {
    walkRetainedLogoDir(rootDir, dirRel, found, errors);
  }
  const foundSet = new Set(found);
  const ordered: string[] = [];
  for (const canonical of CANONICAL_ASSETS) {
    if (foundSet.has(canonical)) {
      ordered.push(canonical);
      foundSet.delete(canonical);
    }
  }
  for (const extra of [...foundSet].sort()) ordered.push(extra);
  return ordered;
}

export function validateLogoFileIntegrity(absPath: string, rel: string, errors: string[]): void {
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

export function validateAssets(rawAssets: unknown, rootDir: string, realRoot: string, errors: string[]): Set<string> {
  const declaredAssets = new Set<string>();
  if (!Array.isArray(rawAssets)) {
    errors.push("manifest.assets must be an array of repository-relative logo file paths");
    return declaredAssets;
  }
  if (rawAssets.length === 0) errors.push("manifest.assets must register the retained logo assets and cannot be empty");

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
  return declaredAssets;
}

export function validateCssPolicyField(rawPolicy: unknown, errors: string[]): UiCssPolicy {
  if (!isPlainObject(rawPolicy)) {
    errors.push("manifest.cssPolicy must be an object matching canonical Gate v2 CSS policy");
    return cloneCanonicalCssPolicy();
  }
  if (JSON.stringify(rawPolicy) !== JSON.stringify(CANONICAL_CSS_POLICY)) {
    errors.push(
      `manifest.cssPolicy drifted from canonical Gate v2 policy (do not weaken or hand-edit cssPolicy; regenerate via '${GENERATOR_REL_PATH}')`,
    );
  }
  return cloneCanonicalCssPolicy();
}

export function validatePrimitivesAdapterPackagesField(rawPackages: unknown, errors: string[]): string[] {
  if (!Array.isArray(rawPackages) || !rawPackages.every((p) => typeof p === "string")) {
    errors.push("manifest.primitivesAdapterPackages must be an array of package names");
    return [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES];
  }
  if (JSON.stringify(rawPackages) !== JSON.stringify([...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES])) {
    errors.push(
      `manifest.primitivesAdapterPackages must match canonical list ${JSON.stringify(CANONICAL_PRIMITIVES_ADAPTER_PACKAGES)}`,
    );
  }
  return [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES];
}
