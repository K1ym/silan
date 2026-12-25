import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, type ParseResult, type Program } from "oxc-parser";
import postcss, { type AtRule, type Declaration, type Root } from "postcss";
import { BANNED_BRAND_TERMS } from "./brand-terms.ts";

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

export interface UiCssPolicy {
  tokenSourceAllowlist: string[];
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

const REQUIRED_TOP_LEVEL_KEYS = [
  "schemaVersion",
  "generator",
  "layers",
  "primitivesAdapterPackages",
  "cssPolicy",
  "assets",
  "tokens",
  "components",
] as const;

const IGNORED_NAMES = new Set(["node_modules", "dist", "coverage", ".silan", ".DS_Store"]);
const RETAINED_LOGO_DIRS = ["packages/ui/logo", "apps/web/public"] as const;
const LOGO_EXTENSIONS = new Set([".svg", ".ico", ".png"]);
const LOGO_BIN_MAGIC: Readonly<Record<string, string>> = {
  ".ico": "00000100",
  ".png": "89504e470d0a1a0a",
};
const STANDALONE_SVG_FORBIDDEN_RX = /<script|\bimport\s+["']|from\s+["']react|var\(--/i;
const BANNED_BRAND_RX = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");

const ALLOWED_SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".css"]);
const PARSABLE_SCRIPT_EXTENSIONS = new Set([".ts", ".tsx"]);
const UI_PACKAGE_ROOT_ALLOWED_FILES = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "vitest.config.ts",
  "README.md",
]);
const APP_ROOT_ALLOWED_FILES = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "vitest.config.ts",
  "index.html",
  "README.md",
]);

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

const FORBIDDEN_WORKSPACE_PACKAGES = new Set([
  "@anthropic-ai/claude-agent-sdk",
  "arctic",
  "ical.js",
  "trufflehog",
  "vaul",
  "yjs",
]);
const FORBIDDEN_WORKSPACE_PREFIXES = [
  "@t3tools/",
  "@blocknote/",
  "@blocksuite/",
  "@anthropic-ai/claude-agent-sdk/",
  "arctic/",
  "ical.js/",
  "trufflehog/",
  "vaul/",
  "yjs/",
] as const;

const FORBIDDEN_UI_AND_STUDIO_PACKAGES = new Set([
  "zustand",
  "@tanstack/react-query",
  "hono",
  "ws",
  "undici",
  "partysocket",
  "eventsource-parser",
]);
const FORBIDDEN_UI_AND_STUDIO_PATH_FRAGMENTS = [
  "silanClient",
  "apps/daemon",
  "apps/web",
  "@/api/",
  "@/stores/",
  "@/hooks/",
] as const;

const FORBIDDEN_BACKEND_RINGS = new Set([
  "apps/daemon",
  "apps/cli",
  "apps/desktop",
  "packages/kernel",
  "packages/vm",
  "packages/secrets",
  "packages/memory",
  "packages/notes",
  "packages/cognition",
  "packages/ports",
  "packages/sandbox",
]);

const FORBIDDEN_IO_GLOBALS = new Set([
  "fetch",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
]);

const COLOR_ONLY_PROPS = new Set([
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-block-color",
  "border-block-start-color",
  "border-block-end-color",
  "border-inline-color",
  "border-inline-start-color",
  "border-inline-end-color",
  "outline-color",
  "fill",
  "stroke",
  "caret-color",
  "accent-color",
  "text-decoration-color",
  "column-rule-color",
  "flood-color",
  "lighting-color",
  "stop-color",
]);

const BORDER_RADIUS_PROPS = new Set([
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-start-start-radius",
  "border-start-end-radius",
  "border-end-start-radius",
  "border-end-end-radius",
]);

const ALLOWED_COLOR_KEYWORDS = new Set([
  "transparent",
  "currentcolor",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "none",
  "auto",
  "context-fill",
  "context-stroke",
]);

const GLOBAL_CSS_KEYWORDS = new Set([
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
]);

const JSX_COLOR_STYLE_PROPS = new Set([
  "color",
  "background",
  "backgroundColor",
  "borderColor",
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "outlineColor",
  "fill",
  "stroke",
  "caretColor",
  "accentColor",
  "textDecorationColor",
]);

const JSX_BORDER_RADIUS_PROPS = new Set([
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "borderStartStartRadius",
  "borderStartEndRadius",
  "borderEndStartRadius",
  "borderEndEndRadius",
]);

const COMMON_NAMED_COLORS = new Set([
  "black", "white", "red", "green", "blue", "yellow", "orange", "purple", "pink",
  "gray", "grey", "cyan", "magenta", "brown", "navy", "teal", "indigo", "violet",
  "silver", "gold", "maroon", "olive", "lime", "aqua", "fuchsia", "coral", "crimson",
  "tomato", "salmon", "rebeccapurple", "aliceblue", "antiquewhite", "beige", "bisque",
  "chocolate", "cornflowerblue", "darkblue", "darkgray", "darkgrey", "darkgreen",
  "darkred", "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick",
  "forestgreen", "gainsboro", "ghostwhite", "goldenrod", "greenyellow", "hotpink",
  "indianred", "ivory", "khaki", "lavender", "lightblue", "lightgray", "lightgrey",
  "lightgreen", "lightpink", "lightsalmon", "lightseagreen", "lightskyblue", "lightslategray",
  "lightsteelblue", "linen", "mediumblue", "midnightblue", "mintcream", "mistyrose",
  "moccasin", "oldlace", "olivedrab", "orangered", "orchid", "palegreen", "paleturquoise",
  "papayawhip", "peachpuff", "peru", "plum", "powderblue", "rosybrown", "royalblue",
  "saddlebrown", "sandybrown", "seagreen", "seashell", "sienna", "skyblue", "slateblue",
  "slategray", "slategrey", "snow", "springgreen", "steelblue", "tan", "thistle",
  "turquoise", "wheat", "whitesmoke", "yellowgreen",
]);

const SHORTHAND_COLOR_PROPS = new Set([
  "background",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-block",
  "border-block-start",
  "border-block-end",
  "border-inline",
  "border-inline-start",
  "border-inline-end",
  "outline",
  "box-shadow",
  "text-shadow",
  "text-decoration",
  "column-rule",
]);

const COLOR_MIX_KEYWORDS = new Set([
  "in", "srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020",
  "lab", "oklab", "xyz", "xyz-d50", "xyz-d65", "hsl", "hwb", "lch", "oklch",
  "shorter", "longer", "increasing", "decreasing", "hue",
]);

const RAW_COLOR_RX =
  /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-fA-F])|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\s*\(/i;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isIgnoredEntry = (name: string): boolean =>
  IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.");

const isCanonicalLayer = (name: string): name is LayerName =>
  Object.hasOwn(CANONICAL_LAYER_DEPS, name);

const isUiPackageLayer = (name: string): name is UiPackageLayer =>
  (UI_PACKAGE_LAYERS as readonly string[]).includes(name);

const isComponentOwningLayer = (name: string): name is UiPackageLayer =>
  (COMPONENT_OWNING_LAYERS as readonly string[]).includes(name);

const isNodeBuiltin = (spec: string): boolean => {
  if (spec.startsWith("node:")) return true;
  const root = spec.split("/")[0] ?? spec;
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(root);
};

const matchesPackage = (spec: string, pkgName: string): boolean =>
  spec === pkgName || spec.startsWith(`${pkgName}/`);

const isForbiddenWorkspacePackage = (spec: string): boolean =>
  FORBIDDEN_WORKSPACE_PACKAGES.has(spec) ||
  FORBIDDEN_WORKSPACE_PREFIXES.some((prefix) => spec.startsWith(prefix));

const isPascalCaseComponentName = (name: string): boolean =>
  /^[A-Z][A-Za-z0-9]*$/.test(name) && /[a-z]/.test(name);

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function isSafeRepoRelativePosixPath(rel: string): boolean {
  if (rel.length === 0 || rel !== rel.trim() || rel.includes("\0") || rel.includes("\\")) return false;
  if (path.posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".." && !isIgnoredEntry(seg));
}

function getLineNumber(src: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, src.length);
  for (let i = 0; i < limit; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function parseScriptFile(absPath: string, relPath: string, errors: string[]): { src: string; parsed: ParseResult } | null {
  const src = fs.readFileSync(absPath, "utf8");
  const ext = path.extname(absPath).toLowerCase();
  const lang = ext === ".tsx" ? "tsx" : "ts";
  const parsed = parseSync(relPath, src, { lang, astType: "ts", sourceType: "module" });
  if (parsed.errors.length > 0) {
    for (const err of parsed.errors) {
      errors.push(`Syntax error in ${relPath}: ${err.message}`);
    }
    return null;
  }
  return { src, parsed };
}

function cloneCanonicalLayers(): Record<LayerName, LayerName[]> {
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

function cloneCanonicalCssPolicy(): UiCssPolicy {
  return {
    tokenSourceAllowlist: [...CANONICAL_CSS_POLICY.tokenSourceAllowlist],
    forbidRawColors: CANONICAL_CSS_POLICY.forbidRawColors,
    forbidRawBorderRadius: CANONICAL_CSS_POLICY.forbidRawBorderRadius,
    allowedRawBorderRadiusValues: [...CANONICAL_CSS_POLICY.allowedRawBorderRadiusValues],
    forbidBackdropBlur: CANONICAL_CSS_POLICY.forbidBackdropBlur,
    forbidFilterBlur: CANONICAL_CSS_POLICY.forbidFilterBlur,
    forbidViewportHeightUnits: [...CANONICAL_CSS_POLICY.forbidViewportHeightUnits],
    forbiddenFontWeights: [...CANONICAL_CSS_POLICY.forbiddenFontWeights],
  };
}

// ── File-system discovery and strict structural guard ──

interface FrontendFileInventory {
  uiSourceFiles: string[];      // repo-relative posix paths under packages/ui/src/**
  webSourceFiles: string[];     // repo-relative posix paths under apps/web/src/**
  studioSourceFiles: string[];  // repo-relative posix paths under apps/ui-docs/src/**
  cssFiles: string[];           // all .css files across the 3 src trees
  scriptFiles: string[];        // all .ts/.tsx files across the 3 src trees
  exampleFiles: string[];       // all *.examples.tsx files under packages/ui/src and apps/ui-docs/src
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
      const rel = toPosix(path.relative(rootDir, full));
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) errors.push(`Unexpected symlink in retained logo directory: ${rel}`);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) found.push(rel);
    }
  };
  walk(dirAbs);
}

function discoverRetainedAssets(rootDir: string, errors: string[]): string[] {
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
  for (const extra of [...foundSet].sort()) {
    ordered.push(extra);
  }
  return ordered;
}

function scanFrontendRoots(
  rootDir: string,
  allowedLogoFiles: ReadonlySet<string>,
  errors: string[],
): FrontendFileInventory {
  const inventory: FrontendFileInventory = {
    uiSourceFiles: [],
    webSourceFiles: [],
    studioSourceFiles: [],
    cssFiles: [],
    scriptFiles: [],
    exampleFiles: [],
  };

  const recordSourceFile = (rel: string, bucket: string[]): void => {
    const ext = path.posix.extname(rel).toLowerCase();
    if (!ALLOWED_SOURCE_EXTENSIONS.has(ext)) {
      errors.push(`Unauthorized file extension '${ext || "(none)"}' in frontend source tree: '${rel}' (allowed: .ts, .tsx, .css)`);
      return;
    }
    bucket.push(rel);
    if (ext === ".css") inventory.cssFiles.push(rel);
    else if (PARSABLE_SCRIPT_EXTENSIONS.has(ext)) inventory.scriptFiles.push(rel);
    if (rel.endsWith(".examples.tsx")) inventory.exampleFiles.push(rel);
  };

  const walkTree = (
    rootRel: "packages/ui" | "apps/web" | "apps/ui-docs",
    absDir: string,
  ): void => {
    for (const name of fs.readdirSync(absDir).sort()) {
      if (isIgnoredEntry(name)) continue;
      const full = path.join(absDir, name);
      const rel = toPosix(path.relative(rootDir, full));
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        errors.push(`Unauthorized symlink in frontend root '${rootRel}': '${rel}'`);
        continue;
      }
      if (st.isDirectory()) {
        // Validate top-level subdirectories under each frontend root
        const subRel = rel.slice(rootRel.length + 1);
        const segs = subRel.split("/");
        if (rootRel === "packages/ui") {
          if (segs.length === 1 && segs[0] !== "logo" && segs[0] !== "src") {
            errors.push(`Unauthorized directory under packages/ui: '${rel}' (only 'logo/' and 'src/<layer>/' are allowed)`);
            continue;
          }
          if (segs[0] === "src" && segs.length === 2 && !isUiPackageLayer(segs[1]!)) {
            errors.push(
              `Unauthorized layer directory '${segs[1]}' under packages/ui/src: '${rel}' (allowed layers: ${UI_PACKAGE_LAYERS.join(", ")})`,
            );
            continue;
          }
        } else if (rootRel === "apps/web") {
          if (segs.length === 1 && segs[0] !== "public" && segs[0] !== "src") {
            errors.push(`Unauthorized directory under apps/web: '${rel}' (only 'public/' and 'src/' are allowed)`);
            continue;
          }
        } else if (rootRel === "apps/ui-docs") {
          if (segs.length === 1 && segs[0] !== "src") {
            errors.push(`Unauthorized directory under apps/ui-docs: '${rel}' (only 'src/' is allowed)`);
            continue;
          }
        }
        walkTree(rootRel, full);
        continue;
      }
      if (!st.isFile()) {
        errors.push(`Unauthorized non-regular entry in frontend root '${rootRel}': '${rel}'`);
        continue;
      }

      const subRel = rel.slice(rootRel.length + 1);
      const segs = subRel.split("/");
      if (rootRel === "packages/ui") {
        if (segs.length === 1) {
          if (!UI_PACKAGE_ROOT_ALLOWED_FILES.has(segs[0]!)) {
            errors.push(`Unauthorized file at packages/ui root: '${rel}'`);
          }
        } else if (segs[0] === "logo") {
          if (!allowedLogoFiles.has(rel)) {
            errors.push(`Unauthorized non-registered file under packages/ui/logo: '${rel}'`);
          }
        } else if (segs[0] === "src") {
          if (segs.length === 2) {
            if (segs[1] !== "index.ts") {
              errors.push(`Unauthorized file directly under packages/ui/src: '${rel}' (place source under a canonical layer directory or index.ts)`);
            } else {
              recordSourceFile(rel, inventory.uiSourceFiles);
            }
          } else if (!isUiPackageLayer(segs[1]!)) {
            errors.push(`Unauthorized layer path under packages/ui/src: '${rel}'`);
          } else {
            recordSourceFile(rel, inventory.uiSourceFiles);
          }
        } else {
          errors.push(`Unauthorized file under packages/ui: '${rel}'`);
        }
      } else if (rootRel === "apps/web") {
        if (segs.length === 1) {
          if (!APP_ROOT_ALLOWED_FILES.has(segs[0]!)) {
            errors.push(`Unauthorized file at apps/web root: '${rel}'`);
          }
        } else if (segs[0] === "public") {
          if (!allowedLogoFiles.has(rel)) {
            errors.push(`Unauthorized non-registered file under apps/web/public: '${rel}'`);
          }
        } else if (segs[0] === "src") {
          recordSourceFile(rel, inventory.webSourceFiles);
        } else {
          errors.push(`Unauthorized file under apps/web: '${rel}'`);
        }
      } else if (rootRel === "apps/ui-docs") {
        if (segs.length === 1) {
          if (!APP_ROOT_ALLOWED_FILES.has(segs[0]!)) {
            errors.push(`Unauthorized file at apps/ui-docs root: '${rel}'`);
          }
        } else if (segs[0] === "src") {
          recordSourceFile(rel, inventory.studioSourceFiles);
        } else {
          errors.push(`Unauthorized file under apps/ui-docs: '${rel}'`);
        }
      }
    }
  };

  for (const rootRel of ["packages/ui", "apps/web", "apps/ui-docs"] as const) {
    const abs = path.join(rootDir, rootRel);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      errors.push(`Frontend root must be a real directory (not a symlink/file): '${rootRel}'`);
      continue;
    }
    walkTree(rootRel, abs);
  }

  inventory.uiSourceFiles.sort();
  inventory.webSourceFiles.sort();
  inventory.studioSourceFiles.sort();
  inventory.cssFiles.sort();
  inventory.scriptFiles.sort();
  inventory.exampleFiles.sort();
  return inventory;
}

// ── Export resolution & Props/Slots AST extraction (via oxc-parser) ──

interface ResolvedExport {
  exportName: string;
  sourceFile: string;      // repo-relative posix path of the file defining the export
  localExportName: string; // exported name in sourceFile
}

function resolveRelativeTsFile(rootDir: string, fromRel: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const fromAbsDir = path.dirname(path.join(rootDir, fromRel));
  const rawTarget = path.resolve(fromAbsDir, spec);
  const candidates: string[] = [];
  if (path.extname(rawTarget)) {
    candidates.push(rawTarget);
  } else {
    candidates.push(
      `${rawTarget}.tsx`,
      `${rawTarget}.ts`,
      path.join(rawTarget, "index.tsx"),
      path.join(rawTarget, "index.ts"),
    );
  }
  const realRoot = fs.realpathSync(rootDir);
  for (const cand of candidates) {
    try {
      const st = fs.lstatSync(cand);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const realCand = fs.realpathSync(cand);
      if (!realCand.startsWith(`${realRoot}${path.sep}`)) continue;
      return toPosix(path.relative(rootDir, cand));
    } catch {
      continue;
    }
  }
  return null;
}

interface ParsedFileCacheEntry {
  src: string;
  parsed: ParseResult;
}

function getParsedCached(
  rootDir: string,
  relPath: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): ParsedFileCacheEntry | null {
  if (cache.has(relPath)) return cache.get(relPath) ?? null;
  const abs = path.join(rootDir, relPath);
  if (!fs.existsSync(abs)) {
    cache.set(relPath, null);
    return null;
  }
  const res = parseScriptFile(abs, relPath, errors);
  cache.set(relPath, res);
  return res;
}

function collectRuntimeExports(
  rootDir: string,
  relPath: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
  visited: Set<string> = new Set(),
): Map<string, ResolvedExport> {
  const result = new Map<string, ResolvedExport>();
  if (visited.has(relPath)) return result;
  visited.add(relPath);

  const entry = getParsedCached(rootDir, relPath, cache, errors);
  if (!entry) return result;

  for (const exp of entry.parsed.module.staticExports) {
    for (const item of exp.entries) {
      if (item.isType) continue;
      const modReq = item.moduleRequest?.value ?? null;
      if (modReq === null) {
        if (item.exportName.kind === "Name" && item.exportName.name) {
          result.set(item.exportName.name, {
            exportName: item.exportName.name,
            sourceFile: relPath,
            localExportName: item.exportName.name,
          });
        }
        continue;
      }

      const targetRel = resolveRelativeTsFile(rootDir, relPath, modReq);
      if (!targetRel) {
        if (modReq.startsWith(".")) {
          errors.push(`Unresolved re-export target '${modReq}' in '${relPath}'`);
        }
        continue;
      }

      if (item.importName.kind === "AllButDefault") {
        const subExports = collectRuntimeExports(rootDir, targetRel, cache, errors, new Set(visited));
        for (const [subName, subResolved] of subExports) {
          result.set(subName, subResolved);
        }
      } else if (item.importName.kind === "Name" && item.importName.name && item.exportName.kind === "Name" && item.exportName.name) {
        const subExports = collectRuntimeExports(rootDir, targetRel, cache, errors, new Set(visited));
        const resolved = subExports.get(item.importName.name);
        if (!resolved) {
          errors.push(
            `Broken or type-only re-export '${item.importName.name}' from '${modReq}' in '${relPath}'`,
          );
          continue;
        }
        result.set(item.exportName.name, {
          exportName: item.exportName.name,
          sourceFile: resolved.sourceFile,
          localExportName: resolved.localExportName,
        });
      }
    }
  }

  return result;
}

type AstNode = Record<string, unknown>;

function normalizeTypeSlice(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function getPropertyKeyName(keyNode: unknown): string | null {
  if (!isPlainObject(keyNode)) return null;
  if (keyNode.type === "Identifier" && typeof keyNode.name === "string") return keyNode.name;
  if (keyNode.type === "Literal" && typeof keyNode.value === "string") return keyNode.value;
  return null;
}

function extractPropsFromTypeLiteral(typeNode: AstNode, src: string): UiComponentProp[] {
  const members = Array.isArray(typeNode.members)
    ? typeNode.members
    : Array.isArray(typeNode.body)
      ? typeNode.body
      : [];
  const props: UiComponentProp[] = [];
  for (const m of members) {
    if (!isPlainObject(m) || m.type !== "TSPropertySignature") continue;
    const propName = getPropertyKeyName(m.key);
    if (!propName) continue;
    let typeText = "unknown";
    if (isPlainObject(m.typeAnnotation) && isPlainObject(m.typeAnnotation.typeAnnotation)) {
      const ta = m.typeAnnotation.typeAnnotation;
      if (typeof ta.start === "number" && typeof ta.end === "number") {
        typeText = normalizeTypeSlice(src.slice(ta.start, ta.end));
      }
    }
    props.push({
      name: propName,
      type: typeText,
      required: !Boolean(m.optional),
    });
  }
  return props.sort((a, b) => a.name.localeCompare(b.name));
}

function collectNamedTypeDefs(program: Program): Map<string, AstNode> {
  const defs = new Map<string, AstNode>();
  const register = (stmt: unknown): void => {
    if (!isPlainObject(stmt)) return;
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
      register(stmt.declaration);
      return;
    }
    if (stmt.type === "TSInterfaceDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.body)) {
      defs.set(stmt.id.name, stmt.body);
    } else if (stmt.type === "TSTypeAliasDeclaration" && isPlainObject(stmt.id) && typeof stmt.id.name === "string" && isPlainObject(stmt.typeAnnotation)) {
      defs.set(stmt.id.name, stmt.typeAnnotation);
    }
  };
  for (const stmt of program.body) register(stmt);
  return defs;
}

function resolvePropsTypeNode(typeNode: unknown, typeDefs: Map<string, AstNode>, src: string, seen: Set<string> = new Set()): UiComponentProp[] {
  if (!isPlainObject(typeNode)) return [];
  if (typeNode.type === "TSTypeLiteral" || typeNode.type === "TSInterfaceBody") {
    return extractPropsFromTypeLiteral(typeNode, src);
  }
  if (typeNode.type === "TSTypeReference" && isPlainObject(typeNode.typeName) && typeNode.typeName.type === "Identifier" && typeof typeNode.typeName.name === "string") {
    const name = typeNode.typeName.name;
    if (seen.has(name)) return [];
    seen.add(name);
    const def = typeDefs.get(name);
    if (def) return resolvePropsTypeNode(def, typeDefs, src, seen);
  }
  if (typeNode.type === "TSIntersectionType" && Array.isArray(typeNode.types)) {
    const merged = new Map<string, UiComponentProp>();
    for (const part of typeNode.types) {
      for (const p of resolvePropsTypeNode(part, typeDefs, src, new Set(seen))) {
        merged.set(p.name, p);
      }
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  return [];
}

function extractPropsAndSlots(entry: ParsedFileCacheEntry, exportName: string): { props: UiComponentProp[]; slots: string[] } {
  const { src, parsed } = entry;
  const program = parsed.program;
  const typeDefs = collectNamedTypeDefs(program);

  const findParamTypeFromFn = (fn: AstNode): unknown => {
    const params = Array.isArray(fn.params) ? fn.params : [];
    const first = params[0];
    if (!isPlainObject(first)) return null;
    if (isPlainObject(first.typeAnnotation) && isPlainObject(first.typeAnnotation.typeAnnotation)) {
      return first.typeAnnotation.typeAnnotation;
    }
    return null;
  };

  let propsTypeNode: unknown = null;
  for (const stmt of program.body as unknown[]) {
    if (!isPlainObject(stmt)) continue;
    const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!isPlainObject(decl)) continue;
    if (decl.type === "FunctionDeclaration" && isPlainObject(decl.id) && decl.id.name === exportName) {
      propsTypeNode = findParamTypeFromFn(decl);
      break;
    }
    if (decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
      for (const d of decl.declarations) {
        if (!isPlainObject(d) || !isPlainObject(d.id) || d.id.name !== exportName) continue;
        // Check `export const Button: FC<ButtonProps> = ...`
        if (isPlainObject(d.id.typeAnnotation) && isPlainObject(d.id.typeAnnotation.typeAnnotation)) {
          const ta = d.id.typeAnnotation.typeAnnotation;
          if (ta.type === "TSTypeReference" && isPlainObject(ta.typeArguments) && Array.isArray(ta.typeArguments.params) && ta.typeArguments.params[0]) {
            propsTypeNode = ta.typeArguments.params[0];
            break;
          }
        }
        if (isPlainObject(d.init) && (d.init.type === "ArrowFunctionExpression" || d.init.type === "FunctionExpression")) {
          propsTypeNode = findParamTypeFromFn(d.init);
          break;
        }
      }
      if (propsTypeNode) break;
    }
  }

  // Fallback to `<ExportName>Props` convention if exported interface exists
  if (!propsTypeNode && typeDefs.has(`${exportName}Props`)) {
    propsTypeNode = typeDefs.get(`${exportName}Props`);
  }

  const props = resolvePropsTypeNode(propsTypeNode, typeDefs, src);
  const slots = props
    .filter(
      (p) =>
        p.name === "children" ||
        p.name === "render" ||
        /Slot$/i.test(p.name) ||
        /\b(?:ReactNode|ReactElement|JSX\.Element)\b/.test(p.type),
    )
    .map((p) => p.name)
    .sort();

  return { props, slots };
}

function findExampleFilesForComponent(
  rootDir: string,
  layer: UiPackageLayer,
  name: string,
  entryRel: string,
): string[] {
  const entryDir = path.posix.dirname(entryRel);
  const entryBase = path.posix.basename(entryRel, path.posix.extname(entryRel));
  const candidates = new Set<string>([
    `${entryDir}/${name}.examples.tsx`,
    `${entryDir}/${entryBase}.examples.tsx`,
    `packages/ui/src/${layer}/examples/${name}.examples.tsx`,
    `apps/ui-docs/src/examples/${layer}/${name}.examples.tsx`,
    `apps/ui-docs/src/examples/${name}.examples.tsx`,
  ]);
  const realRoot = fs.realpathSync(rootDir);
  const found: string[] = [];
  for (const rel of [...candidates].sort()) {
    const abs = path.join(rootDir, rel);
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const realAbs = fs.realpathSync(abs);
      if (!realAbs.startsWith(`${realRoot}${path.sep}`)) continue;
      found.push(rel);
    } catch {
      continue;
    }
  }
  return found;
}

function extractExamplesFromFiles(
  rootDir: string,
  exampleRelFiles: string[],
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): UiComponentExample[] {
  const examples: UiComponentExample[] = [];
  for (const rel of exampleRelFiles) {
    const exportsMap = collectRuntimeExports(rootDir, rel, cache, errors);
    const names = [...exportsMap.keys()].sort();
    for (const exportName of names) {
      examples.push({
        name: exportName,
        file: rel,
        exportName,
      });
    }
  }
  return examples;
}

// ── AST walkers for dynamic imports, require(), I/O globals, and JSX inline styles ──

function walkAst(node: unknown, parent: AstNode | null, parentKey: string | null, visit: (n: AstNode, p: AstNode | null, key: string | null) => boolean | void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, parent, parentKey, visit);
    return;
  }
  const rec = node as AstNode;
  if (typeof rec.type !== "string") return;
  const descend = visit(rec, parent, parentKey);
  if (descend === false) return;
  for (const [k, v] of Object.entries(rec)) {
    if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
    if (v && typeof v === "object") {
      walkAst(v, rec, k, visit);
    }
  }
}

function extractStaticStringLiteral(node: unknown): string | null {
  if (!isPlainObject(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (
    node.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    isPlainObject(node.quasis[0]) &&
    isPlainObject(node.quasis[0].value) &&
    typeof node.quasis[0].value.cooked === "string"
  ) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

interface ExtractedSpecifier {
  specifier: string;
  line: number;
  kind: "static-import" | "re-export" | "dynamic-import" | "require";
}

function extractAllSpecifiers(entry: ParsedFileCacheEntry, relPath: string, forbidDynamicNonLiteral: boolean, errors: string[]): ExtractedSpecifier[] {
  const { src, parsed } = entry;
  const out: ExtractedSpecifier[] = [];

  for (const imp of parsed.module.staticImports) {
    out.push({
      specifier: imp.moduleRequest.value,
      line: getLineNumber(src, imp.start),
      kind: "static-import",
    });
  }

  const seenReExportStarts = new Set<number>();
  for (const exp of parsed.module.staticExports) {
    for (const item of exp.entries) {
      if (item.moduleRequest) {
        const key = item.moduleRequest.start;
        if (!seenReExportStarts.has(key)) {
          seenReExportStarts.add(key);
          out.push({
            specifier: item.moduleRequest.value,
            line: getLineNumber(src, exp.start),
            kind: "re-export",
          });
        }
      }
    }
  }

  walkAst(parsed.program, null, null, (node) => {
    if (node.type === "ImportExpression") {
      const lit = extractStaticStringLiteral(node.source);
      const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;
      if (lit !== null) {
        out.push({ specifier: lit, line, kind: "dynamic-import" });
      } else if (forbidDynamicNonLiteral) {
        errors.push(`${relPath}:${line} uses non-literal dynamic import(), which cannot be statically verified against layer boundaries`);
      }
      return;
    }
    if (
      node.type === "CallExpression" &&
      isPlainObject(node.callee) &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require" &&
      Array.isArray(node.arguments) &&
      node.arguments.length >= 1
    ) {
      const lit = extractStaticStringLiteral(node.arguments[0]);
      const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;
      if (lit !== null) {
        out.push({ specifier: lit, line, kind: "require" });
      } else if (forbidDynamicNonLiteral) {
        errors.push(`${relPath}:${line} uses non-literal require(), which cannot be statically verified against layer boundaries`);
      }
    }
  });

  return out;
}

function isTypeAstNode(type: string): boolean {
  return (
    type.startsWith("TS") &&
    type !== "TSAsExpression" &&
    type !== "TSSatisfiesExpression" &&
    type !== "TSNonNullExpression" &&
    type !== "TSTypeAssertion"
  );
}

function isBindingPosition(parent: AstNode | null, parentKey: string | null): boolean {
  if (!parent || !parentKey) return false;
  switch (parent.type) {
    case "VariableDeclarator":
      return parentKey === "id";
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return parentKey === "id" || parentKey === "params";
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "CatchClause":
      return true;
    case "Property":
      return parentKey === "key" && !Boolean(parent.computed) && !Boolean(parent.shorthand);
    case "MethodDefinition":
    case "PropertyDefinition":
      return parentKey === "key" && !Boolean(parent.computed);
    case "MemberExpression":
      return parentKey === "property" && !Boolean(parent.computed);
    case "JSXAttribute":
    case "JSXOpeningElement":
    case "JSXClosingElement":
      return true;
    default:
      return false;
  }
}

function scanForbiddenRuntimeIo(entry: ParsedFileCacheEntry, relPath: string, contextLabel: string, errors: string[]): void {
  const { src, parsed } = entry;
  walkAst(parsed.program, null, null, (node, parent, parentKey) => {
    const type = String(node.type);
    if (isTypeAstNode(type)) return false;

    const line = typeof node.start === "number" ? getLineNumber(src, node.start) : 1;

    if (type === "MemberExpression" && isPlainObject(node.object)) {
      const objName = node.object.type === "Identifier" && typeof node.object.name === "string" ? node.object.name : null;
      const propName = Boolean(node.computed)
        ? extractStaticStringLiteral(node.property)
        : isPlainObject(node.property) && node.property.type === "Identifier" && typeof node.property.name === "string"
          ? node.property.name
          : null;

      if (objName && (objName === "window" || objName === "globalThis" || objName === "self") && propName && FORBIDDEN_IO_GLOBALS.has(propName)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids runtime network/storage I/O '${objName}.${propName}'`);
        return false;
      }
      if (objName === "document" && propName === "cookie") {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids storage I/O 'document.cookie'`);
        return false;
      }
      if (objName === "navigator" && propName === "sendBeacon") {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids network I/O 'navigator.sendBeacon'`);
        return false;
      }
    }

    if (type === "VariableDeclarator" && isPlainObject(node.id) && node.id.type === "ObjectPattern" && isPlainObject(node.init)) {
      const initName = node.init.type === "Identifier" && typeof node.init.name === "string" ? node.init.name : null;
      if (initName && (initName === "window" || initName === "globalThis" || initName === "self") && Array.isArray(node.id.properties)) {
        for (const prop of node.id.properties) {
          if (!isPlainObject(prop) || prop.type !== "Property") continue;
          const keyName = getPropertyKeyName(prop.key);
          if (keyName && FORBIDDEN_IO_GLOBALS.has(keyName)) {
            errors.push(`${relPath}:${line} (${contextLabel}) forbids destructuring network/storage I/O '${initName}.${keyName}'`);
          }
        }
      }
    }

    if (type === "Identifier" && typeof node.name === "string" && FORBIDDEN_IO_GLOBALS.has(node.name)) {
      if (!isBindingPosition(parent, parentKey)) {
        errors.push(`${relPath}:${line} (${contextLabel}) forbids runtime network/storage I/O '${node.name}'`);
      }
    }
  });
}

// ── CSS AST Validation (via postcss) & JSX inline style guard ──

function stripCssComments(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, " ").trim();
}

function stripCssStringsAndUrls(value: string): string {
  return value
    .replace(/url\s*\([^)]*\)/gi, "url()")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

function buildViewportHeightRegex(units: readonly string[]): RegExp {
  const escaped = units.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![A-Za-z0-9_-])(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:${escaped})(?![A-Za-z0-9_-])`, "i");
}

function validateBorderRadiusValue(
  rawValue: string,
  allowedRawValues: ReadonlySet<string>,
): string | null {
  const clean = stripCssComments(rawValue);
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (GLOBAL_CSS_KEYWORDS.has(lower)) return null;

  // Replace allowed var(--radius-*) and var(--space-*) inside concentric calc/max/min/clamp expressions.
  // First reject any var(--*) that is NOT --radius-* or --space-* (space only allowed inside math functions).
  const varMatches = [...clean.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^)]+)?\)/g)];
  for (const m of varMatches) {
    const varName = m[1]!;
    if (!varName.startsWith("--radius-") && !varName.startsWith("--space-")) {
      return `border-radius must reference var(--radius-*) (found var(${varName}))`;
    }
  }
  if (varMatches.some((m) => m[1]!.startsWith("--space-")) && !/\b(?:calc|max|min|clamp)\s*\(/i.test(clean)) {
    return `border-radius may only use var(--space-*) inside concentric calc()/max()/min()/clamp() with var(--radius-*)`;
  }

  // Strip valid var(--radius-*) / var(--space-*) calls and math function names/operators to inspect remaining literals
  const scrubbed = clean
    .replace(/var\(\s*--(?:radius|space)-[A-Za-z0-9_-]+\s*\)/g, " ")
    .replace(/\b(?:calc|max|min|clamp)\s*\(/gi, " ")
    .replace(/[(),+\-*/]/g, " ")
    .trim();

  if (scrubbed.length === 0) return null;

  for (const token of scrubbed.split(/\s+/)) {
    const t = token.toLowerCase();
    if (!t || GLOBAL_CSS_KEYWORDS.has(t)) continue;
    if (allowedRawValues.has(t)) continue;
    return `hardcoded border-radius value '${token}' is forbidden (use var(--radius-*), concentric calc, or allowed values: ${[...allowedRawValues].join(", ")})`;
  }
  return null;
}

function validateFontWeightValue(rawValue: string, forbiddenWeights: ReadonlySet<number>): string | null {
  const clean = stripCssComments(rawValue).toLowerCase();
  if (!clean || GLOBAL_CSS_KEYWORDS.has(clean)) return null;
  if (/^var\(\s*--weight-[A-Za-z0-9_-]+\s*\)$/.test(clean)) return null;
  if (clean === "normal" || clean === "bold") return null;

  const numericMatch = /^(\d+(?:\.\d+)?)$/.exec(clean);
  if (numericMatch) {
    const weight = Number(numericMatch[1]);
    if (forbiddenWeights.has(weight) || weight < 400 || weight > 700) {
      return `out-of-range font-weight '${clean}' is forbidden (allowed: 400, 500, 600, 700 or var(--weight-*); forbidden: ${[...forbiddenWeights].join(", ")})`;
    }
    return null;
  }
  if (clean === "lighter" || clean === "bolder") {
    return `relative font-weight keyword '${clean}' is forbidden (use 400/500/600/700 or var(--weight-*))`;
  }
  return null;
}

function validateColorDeclaration(prop: string, rawValue: string): string | null {
  const clean = stripCssStringsAndUrls(stripCssComments(rawValue));
  if (RAW_COLOR_RX.test(clean)) {
    const match = clean.match(RAW_COLOR_RX)?.[0] ?? clean;
    return `hardcoded color '${match}' in '${prop}' is forbidden (use semantic var(--color-*))`;
  }

  if (COLOR_ONLY_PROPS.has(prop)) {
    // Strip valid var(--color-*) and color-mix syntax shell while retaining inner tokens for inspection
    const withoutColorVars = clean
      .replace(/var\(\s*--color-[A-Za-z0-9_-]+\s*\)/g, " ")
      .replace(/\bcolor-mix\s*\(/gi, " ")
      .replace(/[()]/g, " ")
      .trim();

    // Reject non-color CSS variables on color-only properties
    const otherVar = withoutColorVars.match(/var\(\s*(--[A-Za-z0-9_-]+)/);
    if (otherVar) {
      return `color property '${prop}' must reference var(--color-*) (found var(${otherVar[1]}))`;
    }

    const inColorMix = /\bcolor-mix\s*\(/i.test(clean);
    for (const token of withoutColorVars.split(/[\s,/]+/)) {
      const t = token.toLowerCase();
      if (!t || ALLOWED_COLOR_KEYWORDS.has(t)) continue;
      if (inColorMix && (COLOR_MIX_KEYWORDS.has(t) || /^\d+(?:\.\d+)?%$/.test(t))) continue;
      if (/^[a-z]+$/.test(t)) {
        return `hardcoded named color '${token}' in '${prop}' is forbidden (use semantic var(--color-*))`;
      }
    }
  } else if (SHORTHAND_COLOR_PROPS.has(prop)) {
    const withoutVars = clean.replace(/var\(\s*--[A-Za-z0-9_-]+\s*\)/g, " ");
    for (const token of withoutVars.split(/[\s,/()]+/)) {
      const t = token.toLowerCase();
      if (COMMON_NAMED_COLORS.has(t)) {
        return `hardcoded named color '${token}' in '${prop}' is forbidden (use semantic var(--color-*))`;
      }
    }
  }
  return null;
}

function extractFoundationTokens(rootDir: string, tokenAllowlist: readonly string[], errors: string[]): string[] {
  const tokens = new Set<string>();
  for (const rel of tokenAllowlist) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    const css = fs.readFileSync(abs, "utf8");
    let ast: Root;
    try {
      ast = postcss.parse(css, { from: rel });
    } catch (err) {
      errors.push(`CSS syntax error in '${rel}': ${(err as Error).message}`);
      continue;
    }
    ast.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) {
        tokens.add(decl.prop);
      }
    });
  }
  return [...tokens].sort();
}

function validateCssFile(
  rootDir: string,
  relPath: string,
  policy: UiCssPolicy,
  declaredFoundationTokens: ReadonlySet<string>,
  checkCssImport: (spec: string, line: number) => void,
  errors: string[],
): void {
  const abs = path.join(rootDir, relPath);
  const css = fs.readFileSync(abs, "utf8");
  let ast: Root;
  try {
    ast = postcss.parse(css, { from: relPath });
  } catch (err) {
    errors.push(`CSS syntax error in '${relPath}': ${(err as Error).message}`);
    return;
  }

  const isTokenSource = policy.tokenSourceAllowlist.includes(relPath);
  const allowedRadiusSet = new Set(policy.allowedRawBorderRadiusValues.map((v) => v.toLowerCase()));
  const vhRegex = buildViewportHeightRegex(policy.forbidViewportHeightUnits);
  const forbiddenWeights = new Set(policy.forbiddenFontWeights);

  // Collect custom properties defined locally in this file so component-local private vars are not flagged as ghosts
  const localCustomProps = new Set<string>();
  ast.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) localCustomProps.add(decl.prop);
  });

  // Check CSS @import rules against the 7-layer graph
  ast.walkAtRules("import", (atRule: AtRule) => {
    const line = atRule.source?.start?.line ?? 1;
    const m = /(?:url\(\s*)?["']([^"']+)["']/.exec(atRule.params);
    if (m?.[1]) {
      checkCssImport(m[1], line);
    }
  });

  ast.walkDecls((decl: Declaration) => {
    const prop = decl.prop.toLowerCase();
    const rawVal = decl.value;
    const cleanVal = stripCssComments(rawVal);
    const line = decl.source?.start?.line ?? 1;
    const isCustomProp = prop.startsWith("--");

    // 1. Viewport height units (vh / dvh / svh / lvh) — forbidden EVERYWHERE including tokens.css
    const noStrings = stripCssStringsAndUrls(cleanVal);
    if (policy.forbidViewportHeightUnits.length > 0 && vhRegex.test(noStrings)) {
      const hit = noStrings.match(vhRegex)?.[0] ?? cleanVal;
      errors.push(
        `${relPath}:${line} forbids viewport height unit '${hit}' in '${decl.prop}' (use height: 100% + flex/grid instead of ${policy.forbidViewportHeightUnits.join("/")})`,
      );
    }

    // 2. backdrop-filter: blur(...) & filter: blur(...) — forbidden EVERYWHERE (including var() indirection)
    if (policy.forbidBackdropBlur && (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter")) {
      if (/\bblur\s*\(/i.test(cleanVal) || /\bvar\s*\(/i.test(cleanVal)) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (no fake CSS Liquid Glass blur or indirect var())`);
      }
    }
    if (policy.forbidFilterBlur && (prop === "filter" || prop === "-webkit-filter")) {
      if (/\bblur\s*\(/i.test(cleanVal)) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (no blur motion or frosted filter)`);
      }
    }
    if ((policy.forbidBackdropBlur || policy.forbidFilterBlur) && isCustomProp && /\bblur\s*\(/i.test(cleanVal)) {
      errors.push(`${relPath}:${line} forbids blur(...) inside custom property '${decl.prop}: ${cleanVal}'`);
    }

    // 3. Out-of-range font-weight (100/200/300/800/900)
    if (prop === "font-weight" || prop.startsWith("--weight-")) {
      const fwErr = validateFontWeightValue(cleanVal, forbiddenWeights);
      if (fwErr) errors.push(`${relPath}:${line} ${fwErr}`);
    } else if (prop === "font") {
      // Check leading weight in shorthand like `font: 300 15px/24px sans-serif`
      const tokens = cleanVal.split(/\s+/);
      for (const tok of tokens.slice(0, 3)) {
        if (/^\d{3}$/.test(tok)) {
          const fwErr = validateFontWeightValue(tok, forbiddenWeights);
          if (fwErr) errors.push(`${relPath}:${line} ${fwErr} (in 'font' shorthand)`);
        }
      }
    }

    // Custom property declarations in foundation/tokens.css are the single token source of truth
    if (isTokenSource && isCustomProp) return;

    // 4. Hardcoded raw colors
    if (policy.forbidRawColors) {
      const colorErr = validateColorDeclaration(prop, cleanVal);
      if (colorErr) errors.push(`${relPath}:${line} ${colorErr}`);
    }

    // 5. Hardcoded border-radius
    if (policy.forbidRawBorderRadius && BORDER_RADIUS_PROPS.has(prop)) {
      const radiusErr = validateBorderRadiusValue(cleanVal, allowedRadiusSet);
      if (radiusErr) errors.push(`${relPath}:${line} ${radiusErr}`);
    }

    // 6. Undeclared ghost CSS variables (when foundation/tokens.css exists)
    if (!isTokenSource && declaredFoundationTokens.size > 0) {
      for (const m of cleanVal.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        const ref = m[1]!;
        if (!declaredFoundationTokens.has(ref) && !localCustomProps.has(ref)) {
          errors.push(
            `${relPath}:${line} references undeclared CSS token '${ref}' (not found in ${policy.tokenSourceAllowlist.join(", ")})`,
          );
        }
      }
    }
  });
}

function validateJsxInlineStyles(entry: ParsedFileCacheEntry, relPath: string, policy: UiCssPolicy, errors: string[]): void {
  const { src, parsed } = entry;
  const allowedRadiusSet = new Set(policy.allowedRawBorderRadiusValues.map((v) => v.toLowerCase()));
  const vhRegex = buildViewportHeightRegex(policy.forbidViewportHeightUnits);
  const forbiddenWeights = new Set(policy.forbiddenFontWeights);

  walkAst(parsed.program, null, null, (node) => {
    if (node.type !== "JSXAttribute") return;
    if (!isPlainObject(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
    if (!isPlainObject(node.value) || node.value.type !== "JSXExpressionContainer") return;
    const expr = node.value.expression;
    if (!isPlainObject(expr) || expr.type !== "ObjectExpression" || !Array.isArray(expr.properties)) return;

    for (const prop of expr.properties) {
      if (!isPlainObject(prop) || prop.type !== "Property") continue;
      const keyName = getPropertyKeyName(prop.key);
      if (!keyName) continue;
      const line = typeof prop.start === "number" ? getLineNumber(src, prop.start) : 1;
      const valNode = prop.value;
      const strVal = extractStaticStringLiteral(valNode);
      const numVal = isPlainObject(valNode) && valNode.type === "Literal" && typeof valNode.value === "number" ? valNode.value : null;

      if (strVal !== null) {
        if (policy.forbidViewportHeightUnits.length > 0 && vhRegex.test(strVal)) {
          errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids viewport height unit in '${strVal}'`);
        }
        if (policy.forbidBackdropBlur && (keyName === "backdropFilter" || keyName === "WebkitBackdropFilter") && /\bblur\s*\(/i.test(strVal)) {
          errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...)`);
        }
        if (policy.forbidFilterBlur && (keyName === "filter" || keyName === "WebkitFilter") && /\bblur\s*\(/i.test(strVal)) {
          errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...)`);
        }
        if (policy.forbidRawColors && (JSX_COLOR_STYLE_PROPS.has(keyName) || RAW_COLOR_RX.test(strVal))) {
          const cssPropName = keyName.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          const err = validateColorDeclaration(cssPropName, strVal);
          if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
        }
        if (policy.forbidRawBorderRadius && JSX_BORDER_RADIUS_PROPS.has(keyName)) {
          const err = validateBorderRadiusValue(strVal, allowedRadiusSet);
          if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
        }
        if (keyName === "fontWeight") {
          const err = validateFontWeightValue(strVal, forbiddenWeights);
          if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
        }
      }

      if (numVal !== null) {
        if (policy.forbidRawBorderRadius && JSX_BORDER_RADIUS_PROPS.has(keyName) && numVal !== 0 && numVal !== 9999) {
          errors.push(`${relPath}:${line} JSX inline style '${keyName}: ${numVal}' forbids hardcoded numeric border-radius (use var(--radius-*))`);
        }
        if (keyName === "fontWeight") {
          const err = validateFontWeightValue(String(numVal), forbiddenWeights);
          if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
        }
      }
    }
  });
}

// ── Seven-layer static import graph resolution & boundary checks ──

type SourceScope =
  | { kind: "ui"; layer: UiPackageLayer }
  | { kind: "ui-root" }
  | { kind: "application" }
  | { kind: "studio" };

function detectSourceScope(relPath: string): SourceScope | null {
  if (relPath === "packages/ui/src/index.ts") return { kind: "ui-root" };
  if (relPath.startsWith("packages/ui/src/")) {
    const layer = relPath.slice("packages/ui/src/".length).split("/")[0];
    if (layer && isUiPackageLayer(layer)) return { kind: "ui", layer };
    return null;
  }
  if (relPath.startsWith("apps/web/src/")) return { kind: "application" };
  if (relPath.startsWith("apps/ui-docs/src/")) return { kind: "studio" };
  return null;
}

type ResolvedImportTarget =
  | { kind: "ui-layer"; layer: UiPackageLayer; isPublicBarrel: boolean; isTokenCss: boolean; isExample: boolean; targetRel: string }
  | { kind: "ui-root" }
  | { kind: "application"; targetRel: string }
  | { kind: "studio"; targetRel: string }
  | { kind: "contracts"; targetRel: string }
  | { kind: "manifest" }
  | { kind: "workspace-other"; packageDir: string; targetRel: string }
  | { kind: "outside"; targetRel: string }
  | { kind: "external"; specifier: string };

function classifyWorkspacePath(relTarget: string): ResolvedImportTarget {
  const clean = relTarget.replace(/\/+$/, "");
  if (clean === MANIFEST_REL_PATH) return { kind: "manifest" };
  if (clean === "packages/ui/src" || clean === "packages/ui/src/index.ts" || clean === "packages/ui/src/index") {
    return { kind: "ui-root" };
  }
  if (clean.startsWith("packages/ui/src/")) {
    const rest = clean.slice("packages/ui/src/".length);
    const segs = rest.split("/");
    const layer = segs[0] ?? "";
    if (isUiPackageLayer(layer)) {
      const sub = segs.slice(1).join("/");
      const isPublicBarrel = sub === "" || sub === "index" || sub === "index.ts" || sub === "index.tsx";
      const isTokenCss = layer === "foundation" && (sub === "tokens.css" || sub.endsWith("/tokens.css"));
      const isExample = clean.endsWith(".examples.tsx") || clean.endsWith(".examples");
      return { kind: "ui-layer", layer, isPublicBarrel, isTokenCss, isExample, targetRel: clean };
    }
    return { kind: "workspace-other", packageDir: "packages/ui", targetRel: clean };
  }
  if (clean === "apps/web" || clean.startsWith("apps/web/")) {
    return { kind: "application", targetRel: clean };
  }
  if (clean === "apps/ui-docs" || clean.startsWith("apps/ui-docs/")) {
    return { kind: "studio", targetRel: clean };
  }
  if (clean === "packages/contracts" || clean.startsWith("packages/contracts/")) {
    return { kind: "contracts", targetRel: clean };
  }
  const parts = clean.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return { kind: "workspace-other", packageDir: `${parts[0]}/${parts[1]}`, targetRel: clean };
  }
  return { kind: "outside", targetRel: clean };
}

function resolveImportTarget(rootDir: string, fromRel: string, spec: string): ResolvedImportTarget {
  // Bare workspace aliases
  if (spec === "@silan/ui") return { kind: "ui-root" };
  if (spec.startsWith("@silan/ui/")) {
    const sub = spec.slice("@silan/ui/".length);
    const segs = sub.split("/");
    const layer = segs[0] ?? "";
    if (isUiPackageLayer(layer)) {
      const tail = segs.slice(1).join("/");
      const isPublicBarrel = tail === "" || tail === "index" || tail === "index.ts" || tail === "index.tsx";
      const isTokenCss = layer === "foundation" && (tail === "tokens.css" || tail.endsWith("/tokens.css"));
      const isExample = sub.endsWith(".examples.tsx") || sub.endsWith(".examples");
      return { kind: "ui-layer", layer, isPublicBarrel, isTokenCss, isExample, targetRel: `packages/ui/src/${sub}` };
    }
    return { kind: "workspace-other", packageDir: "packages/ui", targetRel: `packages/ui/${sub}` };
  }
  if (spec === "@silan/contracts" || spec.startsWith("@silan/contracts/")) {
    return { kind: "contracts", targetRel: spec };
  }

  // Relative specifiers
  if (spec.startsWith(".")) {
    const resolvedAbs = path.resolve(path.dirname(path.join(rootDir, fromRel)), spec);
    const rel = toPosix(path.relative(rootDir, resolvedAbs));
    if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
      return { kind: "outside", targetRel: rel };
    }
    return classifyWorkspacePath(rel);
  }

  return { kind: "external", specifier: spec };
}

function validateImportEdge(
  rootDir: string,
  fromRel: string,
  scope: SourceScope,
  spec: string,
  line: number,
  layerMatrix: Readonly<Record<LayerName, readonly LayerName[]>>,
  primitivesAdapterPackages: readonly string[],
  errors: string[],
): void {
  const isExampleFile = fromRel.endsWith(".examples.tsx");

  // Globally forbidden packages per TECH_STACK.md §3.2
  if (isForbiddenWorkspacePackage(spec)) {
    errors.push(`${fromRel}:${line} imported forbidden/excluded package '${spec}'`);
    return;
  }

  // Node builtins forbidden across ALL browser-pure frontend roots
  if (isNodeBuiltin(spec)) {
    errors.push(`${fromRel}:${line} must remain browser-pure (forbidden Node builtin '${spec}')`);
    return;
  }

  // Primitives adapter packages (@base-ui/react, lucide-react, motion) are ONLY allowed inside packages/ui/src/primitives/**
  const matchedAdapter = primitivesAdapterPackages.find((pkg) => matchesPackage(spec, pkg));
  if (matchedAdapter) {
    if (scope.kind !== "ui" || scope.layer !== "primitives") {
      errors.push(
        `${fromRel}:${line} directly imported primitives adapter package '${spec}' (only packages/ui/src/primitives/** may import '${matchedAdapter}'; consume via public exports instead)`,
      );
      return;
    }
  }

  // App state / backend / transport packages & fragments forbidden in packages/ui, *.examples.tsx, and apps/ui-docs
  if (scope.kind === "ui" || scope.kind === "ui-root" || scope.kind === "studio" || isExampleFile) {
    if (
      [...FORBIDDEN_UI_AND_STUDIO_PACKAGES].some((pkg) => matchesPackage(spec, pkg)) ||
      FORBIDDEN_UI_AND_STUDIO_PATH_FRAGMENTS.some((frag) => spec.includes(frag))
    ) {
      errors.push(`${fromRel}:${line} imported forbidden app/state/daemon dependency '${spec}'`);
      return;
    }
  }

  const target = resolveImportTarget(rootDir, fromRel, spec);

  // Reject escapes outside repository or into forbidden backend rings
  if (target.kind === "outside") {
    errors.push(`${fromRel}:${line} resolved import outside repository/workspace via '${spec}'`);
    return;
  }
  if (target.kind === "workspace-other") {
    if (FORBIDDEN_BACKEND_RINGS.has(target.packageDir)) {
      errors.push(`${fromRel}:${line} imported forbidden backend/kernel ring '${target.packageDir}' via '${spec}'`);
    } else {
      errors.push(`${fromRel}:${line} imported unauthorized workspace target '${target.targetRel}' via '${spec}'`);
    }
    return;
  }

  // Enforce packages/ui purity (all 6 layers + root index)
  if (scope.kind === "ui" || scope.kind === "ui-root") {
    if (target.kind === "application") {
      errors.push(`${fromRel}:${line} (${scope.kind === "ui" ? scope.layer : "packages/ui"}) cannot import application layer '${target.targetRel}' via '${spec}'`);
      return;
    }
    if (target.kind === "studio") {
      errors.push(`${fromRel}:${line} (packages/ui) cannot import apps/ui-docs via '${spec}'`);
      return;
    }
    if (target.kind === "contracts") {
      errors.push(`${fromRel}:${line} (packages/ui) must remain standalone pure UI (cannot import packages/contracts via '${spec}')`);
      return;
    }
    if (target.kind === "manifest") {
      errors.push(`${fromRel}:${line} (packages/ui) cannot import docs/design/ui-manifest.json via '${spec}'`);
      return;
    }
    if (scope.kind === "ui-root" && target.kind === "ui-layer") {
      const appAllowed = layerMatrix.application ?? [];
      if (!appAllowed.includes(target.layer)) {
        errors.push(
          `${fromRel}:${line} root barrel '@silan/ui' cannot re-export layer '${target.layer}' via '${spec}' (would bypass application -> ${target.layer} restriction)`,
        );
      }
    }
    if (scope.kind === "ui" && target.kind === "ui-layer" && target.layer !== scope.layer) {
      const allowed = layerMatrix[scope.layer] ?? [];
      if (!allowed.includes(target.layer)) {
        if (LAYER_RANK[target.layer] > LAYER_RANK[scope.layer]) {
          errors.push(
            `${fromRel}:${line} reverse layer dependency forbidden: '${scope.layer}' (rank ${LAYER_RANK[scope.layer]}) cannot import higher layer '${target.layer}' (rank ${LAYER_RANK[target.layer]}) via '${spec}'`,
          );
        } else {
          errors.push(
            `${fromRel}:${line} forbidden cross-layer dependency: '${scope.layer}' cannot import '${target.layer}' via '${spec}'`,
          );
        }
      }
    }
    return;
  }

  // Enforce application (apps/web/src) boundaries
  if (scope.kind === "application") {
    if (target.kind === "studio") {
      errors.push(`${fromRel}:${line} (application) cannot import Studio 'apps/ui-docs' via '${spec}'`);
      return;
    }
    if (target.kind === "ui-layer") {
      const allowed = layerMatrix.application ?? [];
      if (!allowed.includes(target.layer)) {
        if (target.layer === "primitives") {
          errors.push(
            `${fromRel}:${line} forbidden bypass dependency: 'application' cannot import 'primitives' directly via '${spec}' (wrap in components/ai/patterns first)`,
          );
        } else {
          errors.push(`${fromRel}:${line} forbidden layer dependency: 'application' cannot import '${target.layer}' via '${spec}'`);
        }
        return;
      }
      if (!target.isPublicBarrel && !target.isTokenCss) {
        errors.push(
          `${fromRel}:${line} (application) must consume public layer exports (or foundation/tokens.css), not internal file '${target.targetRel}' via '${spec}'`,
        );
      }
    }
    return;
  }

  // Enforce Studio (apps/ui-docs/src) boundaries
  if (scope.kind === "studio") {
    if (target.kind === "application") {
      errors.push(`${fromRel}:${line} (apps/ui-docs Studio) cannot import application shell 'apps/web' via '${spec}'`);
      return;
    }
    if (target.kind === "ui-layer") {
      if (!target.isPublicBarrel && !target.isTokenCss && !target.isExample) {
        errors.push(
          `${fromRel}:${line} (apps/ui-docs Studio) must consume public layer exports, foundation/tokens.css, or *.examples.tsx — not internal file '${target.targetRel}' via '${spec}'`,
        );
      }
    }
  }
}

// ── Manifest schema, layers, assets, and brand-term validators ──

function scanBannedBrandTermsInText(relPath: string, raw: string, parsed: unknown, errors: string[]): void {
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

function validateLayers(rawLayers: unknown, errors: string[]): Record<LayerName, LayerName[]> | null {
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

function validateAssets(rawAssets: unknown, rootDir: string, realRoot: string, errors: string[]): Set<string> {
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

function validateCssPolicyField(rawPolicy: unknown, errors: string[]): UiCssPolicy {
  if (!isPlainObject(rawPolicy)) {
    errors.push("manifest.cssPolicy must be an object matching canonical Gate v2 CSS policy");
    return cloneCanonicalCssPolicy();
  }
  const expected = CANONICAL_CSS_POLICY;
  const serializedActual = JSON.stringify(rawPolicy);
  const serializedExpected = JSON.stringify(expected);
  if (serializedActual !== serializedExpected) {
    errors.push(
      `manifest.cssPolicy drifted from canonical Gate v2 policy (do not weaken or hand-edit cssPolicy; regenerate via '${GENERATOR_REL_PATH}')`,
    );
  }
  return cloneCanonicalCssPolicy();
}

function validatePrimitivesAdapterPackagesField(rawPackages: unknown, errors: string[]): string[] {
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

function validateDeclaredComponents(
  rawComponents: unknown,
  rootDir: string,
  realRoot: string,
  cache: Map<string, ParsedFileCacheEntry | null>,
  errors: string[],
): void {
  if (!Array.isArray(rawComponents)) {
    errors.push("manifest.components must be an array");
    return;
  }

  // Optional check against packages/ui/package.json exports when present
  let uiPkgExports: Record<string, unknown> | null = null;
  const uiPkgPath = path.join(rootDir, "packages/ui/package.json");
  if (fs.existsSync(uiPkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(uiPkgPath, "utf8")) as { exports?: unknown };
      if (isPlainObject(pkg.exports)) uiPkgExports = pkg.exports;
    } catch (err) {
      errors.push(`Invalid JSON in packages/ui/package.json: ${(err as Error).message}`);
    }
  }

  const seenIds = new Set<string>();
  for (const item of rawComponents) {
    if (!isPlainObject(item)) {
      errors.push("manifest.components contains a non-object entry");
      continue;
    }
    const { id, name, layer, entry, barrel, exportName, examples } = item;
    if (typeof id !== "string" || typeof name !== "string" || typeof exportName !== "string") {
      errors.push(`Invalid component entry in manifest.components (missing string id/name/exportName): ${JSON.stringify(item)}`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Duplicate component id '${id}' in manifest.components`);
      continue;
    }
    seenIds.add(id);

    if (typeof layer !== "string" || !isComponentOwningLayer(layer)) {
      errors.push(
        `Component '${id}' has invalid layer '${String(layer)}' (allowed component layers: ${COMPONENT_OWNING_LAYERS.join(", ")})`,
      );
      continue;
    }
    if (typeof entry !== "string" || !isSafeRepoRelativePosixPath(entry) || !entry.startsWith(`packages/ui/src/${layer}/`)) {
      errors.push(`Component '${id}' has invalid entry path '${String(entry)}' (must reside under packages/ui/src/${layer}/)`);
      continue;
    }
    if (
      typeof barrel !== "string" ||
      !isSafeRepoRelativePosixPath(barrel) ||
      (barrel !== `packages/ui/src/${layer}/index.ts` && barrel !== `packages/ui/src/${layer}/index.tsx`)
    ) {
      errors.push(`Component '${id}' has invalid barrel path '${String(barrel)}' (expected packages/ui/src/${layer}/index.ts)`);
      continue;
    }

    // Verify entry file exists and is non-symlink within repo root
    const entryAbs = path.join(rootDir, entry);
    let entryOk = false;
    try {
      const st = fs.lstatSync(entryAbs);
      if (st.isSymbolicLink() || !st.isFile()) {
        errors.push(`Component '${id}' entry must be a regular non-symlink file: '${entry}'`);
      } else if (!fs.realpathSync(entryAbs).startsWith(`${realRoot}${path.sep}`)) {
        errors.push(`Component '${id}' entry escapes repository root: '${entry}'`);
      } else {
        entryOk = true;
      }
    } catch {
      errors.push(`Component '${id}' entry file does not exist (fabricated declaration): '${entry}'`);
    }

    // Verify real non-type-only export exists in entry
    if (entryOk) {
      const entryExports = collectRuntimeExports(rootDir, entry, cache, errors);
      if (!entryExports.has(exportName)) {
        errors.push(`Component '${id}' does not have a real non-type-only export '${exportName}' in '${entry}'`);
      }
    }

    // Verify barrel exists and publicly re-exports exportName
    const barrelAbs = path.join(rootDir, barrel);
    if (!fs.existsSync(barrelAbs)) {
      errors.push(`Component '${id}' barrel file does not exist: '${barrel}'`);
    } else {
      const barrelExports = collectRuntimeExports(rootDir, barrel, cache, errors);
      const resolved = barrelExports.get(exportName);
      if (!resolved) {
        errors.push(`Component '${id}' is not publicly exported as '${exportName}' from layer barrel '${barrel}'`);
      } else if (resolved.sourceFile !== entry) {
        errors.push(
          `Component '${id}' barrel export '${exportName}' resolves to '${resolved.sourceFile}' instead of declared entry '${entry}'`,
        );
      }
    }

    // Verify packages/ui/package.json exports exposes ./<layer> when package.json is present
    if (uiPkgExports && !Object.hasOwn(uiPkgExports, `./${layer}`)) {
      errors.push(`packages/ui/package.json exports is missing public subpath './${layer}' required by component '${id}'`);
    }

    // Verify deterministic examples exist and actually export declared symbols
    if (!Array.isArray(examples) || examples.length === 0) {
      errors.push(`Component '${id}' must declare at least one deterministic example`);
      continue;
    }
    for (const ex of examples) {
      if (!isPlainObject(ex) || typeof ex.file !== "string" || typeof ex.exportName !== "string" || typeof ex.name !== "string") {
        errors.push(`Component '${id}' has malformed example entry: ${JSON.stringify(ex)}`);
        continue;
      }
      const inSameLayer = ex.file.startsWith(`packages/ui/src/${layer}/`) && ex.file.endsWith(".examples.tsx");
      const inStudio = ex.file.startsWith("apps/ui-docs/src/examples/") && ex.file.endsWith(".examples.tsx");
      if (!isSafeRepoRelativePosixPath(ex.file) || (!inSameLayer && !inStudio)) {
        errors.push(
          `Component '${id}' example '${ex.file}' must be a *.examples.tsx file in layer '${layer}' or under 'apps/ui-docs/src/examples/'`,
        );
        continue;
      }
      const exAbs = path.join(rootDir, ex.file);
      if (!fs.existsSync(exAbs) || fs.lstatSync(exAbs).isSymbolicLink()) {
        errors.push(`Component '${id}' deterministic example file does not exist: '${ex.file}'`);
        continue;
      }
      const exExports = collectRuntimeExports(rootDir, ex.file, cache, errors);
      if (!exExports.has(ex.exportName)) {
        errors.push(`Component '${id}' example file '${ex.file}' does not export '${ex.exportName}'`);
      }
    }
  }
}

// ── Deterministic Manifest Generator ──

export function generateUiManifest(rootDir: string): ManifestGenerationResult {
  const errors: string[] = [];
  const cache = new Map<string, ParsedFileCacheEntry | null>();

  const assets = discoverRetainedAssets(rootDir, errors);
  const tokens = extractFoundationTokens(rootDir, CANONICAL_CSS_POLICY.tokenSourceAllowlist, errors);
  const components: UiComponentEntry[] = [];

  for (const layer of UI_PACKAGE_LAYERS) {
    const layerDir = path.join(rootDir, "packages/ui/src", layer);
    if (!fs.existsSync(layerDir)) continue;
    const st = fs.lstatSync(layerDir);
    if (st.isSymbolicLink() || !st.isDirectory()) continue;

    // Detect if this layer has any TS/TSX files at all
    const layerScripts: string[] = [];
    const walkScripts = (dir: string): void => {
      for (const name of fs.readdirSync(dir).sort()) {
        if (isIgnoredEntry(name)) continue;
        const full = path.join(dir, name);
        const fst = fs.lstatSync(full);
        if (fst.isSymbolicLink()) continue;
        if (fst.isDirectory()) walkScripts(full);
        else if (fst.isFile() && PARSABLE_SCRIPT_EXTENSIONS.has(path.extname(full).toLowerCase())) {
          layerScripts.push(toPosix(path.relative(rootDir, full)));
        }
      }
    };
    walkScripts(layerDir);

    if (layer === "foundation" || layerScripts.length === 0) continue;

    const barrelRel = fs.existsSync(path.join(rootDir, `packages/ui/src/${layer}/index.ts`))
      ? `packages/ui/src/${layer}/index.ts`
      : fs.existsSync(path.join(rootDir, `packages/ui/src/${layer}/index.tsx`))
        ? `packages/ui/src/${layer}/index.tsx`
        : null;

    if (!barrelRel) {
      errors.push(`Layer '${layer}' contains source files but is missing public barrel 'packages/ui/src/${layer}/index.ts'`);
      continue;
    }

    const exported = collectRuntimeExports(rootDir, barrelRel, cache, errors);
    const isPublicComponentLayer = (PUBLIC_COMPONENT_LAYERS as readonly string[]).includes(layer);

    for (const exportName of [...exported.keys()].sort()) {
      if (!isPascalCaseComponentName(exportName)) continue;
      const resolved = exported.get(exportName)!;
      if (!resolved.sourceFile.startsWith(`packages/ui/src/${layer}/`)) {
        // Cross-layer re-export from barrel will be checked by import graph; skip registering under wrong owner
        continue;
      }
      const exampleFiles = findExampleFilesForComponent(rootDir, layer, exportName, resolved.sourceFile);
      const examples = extractExamplesFromFiles(rootDir, exampleFiles, cache, errors);

      // For primitives: thin internal wrappers without examples stay internal to packages/ui (application cannot import primitives anyway).
      // If a primitive DOES provide deterministic examples, register it in the manifest.
      if (layer === "primitives" && examples.length === 0) {
        continue;
      }

      if (isPublicComponentLayer && examples.length === 0) {
        errors.push(
          `Public component '${layer}/${exportName}' (exported from '${barrelRel}') is missing a deterministic *.examples.tsx file with at least one exported example`,
        );
      }

      const sourceParsed = getParsedCached(rootDir, resolved.sourceFile, cache, errors);
      const { props, slots } = sourceParsed
        ? extractPropsAndSlots(sourceParsed, resolved.localExportName)
        : { props: [], slots: [] };

      components.push({
        id: `${layer}/${exportName}`,
        name: exportName,
        layer,
        entry: resolved.sourceFile,
        barrel: barrelRel,
        exportName,
        props,
        slots,
        examples,
      });
    }
  }

  components.sort((a, b) => a.id.localeCompare(b.id));

  const manifest: UiManifestV2 = {
    schemaVersion: 2,
    generator: GENERATOR_REL_PATH,
    layers: cloneCanonicalLayers(),
    primitivesAdapterPackages: [...CANONICAL_PRIMITIVES_ADAPTER_PACKAGES],
    cssPolicy: cloneCanonicalCssPolicy(),
    assets,
    tokens,
    components,
  };

  return { manifest, errors };
}

// ── Complete Gate v2 Validator ──

export function validateDesignSystem(rootDir: string): DesignSystemValidationResult {
  const errors: string[] = [];
  const realRoot = fs.realpathSync(rootDir);
  const manifestAbs = path.join(rootDir, MANIFEST_REL_PATH);

  let manifestStat: fs.Stats;
  try {
    manifestStat = fs.lstatSync(manifestAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { errors: [`Missing design system manifest: ${MANIFEST_REL_PATH}`], manifest: null, generatedManifest: null };
    }
    throw err;
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return {
      errors: [`Design system manifest must be a regular non-symlink file: ${MANIFEST_REL_PATH}`],
      manifest: null,
      generatedManifest: null,
    };
  }
  const realManifestAbs = fs.realpathSync(manifestAbs);
  const expectedRealManifestAbs = path.join(realRoot, ...MANIFEST_REL_PATH.split("/"));
  if (!realManifestAbs.startsWith(`${realRoot}${path.sep}`) || realManifestAbs !== expectedRealManifestAbs) {
    return {
      errors: [`Design system manifest escapes repository root or traverses a symlink: ${MANIFEST_REL_PATH}`],
      manifest: null,
      generatedManifest: null,
    };
  }

  const rawJson = fs.readFileSync(manifestAbs, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    scanBannedBrandTermsInText(MANIFEST_REL_PATH, rawJson, undefined, errors);
    errors.push(`Invalid JSON in ${MANIFEST_REL_PATH}: ${(err as Error).message}`);
    return { errors, manifest: null, generatedManifest: null };
  }

  scanBannedBrandTermsInText(MANIFEST_REL_PATH, rawJson, parsed, errors);
  if (!isPlainObject(parsed)) {
    errors.push(`${MANIFEST_REL_PATH} root must be a JSON object`);
    return { errors, manifest: null, generatedManifest: null };
  }

  const allowedKeys = new Set<string>(REQUIRED_TOP_LEVEL_KEYS);
  for (const key of REQUIRED_TOP_LEVEL_KEYS) {
    if (!Object.hasOwn(parsed, key)) errors.push(`Missing required top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) errors.push(`Unknown top-level key '${key}' in ${MANIFEST_REL_PATH}`);
  }
  if (parsed.schemaVersion !== 2) {
    errors.push(`manifest.schemaVersion must be 2 (got ${JSON.stringify(parsed.schemaVersion)})`);
  }
  if (parsed.generator !== GENERATOR_REL_PATH) {
    errors.push(`manifest.generator must be '${GENERATOR_REL_PATH}' (got ${JSON.stringify(parsed.generator)})`);
  }

  const validLayers = validateLayers(parsed.layers, errors);
  const effectiveLayers = validLayers ?? cloneCanonicalLayers();
  const primitivesAdapterPackages = validatePrimitivesAdapterPackagesField(parsed.primitivesAdapterPackages, errors);
  const cssPolicy = validateCssPolicyField(parsed.cssPolicy, errors);
  const declaredAssets = validateAssets(parsed.assets, rootDir, realRoot, errors);

  if (!Array.isArray(parsed.tokens) || !parsed.tokens.every((t) => typeof t === "string" && t.startsWith("--"))) {
    errors.push("manifest.tokens must be an array of CSS custom property names starting with '--'");
  }

  // Structural & extension allowlist scan across packages/ui, apps/web, apps/ui-docs
  const inventory = scanFrontendRoots(rootDir, declaredAssets, errors);

  // Validate declared components forward (real files, real exports, real examples)
  const parseCache = new Map<string, ParsedFileCacheEntry | null>();
  validateDeclaredComponents(parsed.components, rootDir, realRoot, parseCache, errors);

  // Run deterministic generator and capture missing examples / barrel errors + drift check
  const generated = generateUiManifest(rootDir);
  for (const genErr of generated.errors) {
    if (!errors.includes(genErr)) errors.push(genErr);
  }

  // Extract declared foundation tokens for ghost-var checking
  const declaredFoundationTokens = new Set<string>(generated.manifest.tokens);

  // Validate ALL TS/TSX files across packages/ui/src, apps/web/src, apps/ui-docs/src
  for (const rel of inventory.scriptFiles) {
    const scope = detectSourceScope(rel);
    if (!scope) continue;
    const entry = getParsedCached(rootDir, rel, parseCache, errors);
    if (!entry) continue;

    // Brand hygiene on source code
    scanBannedBrandTermsInText(rel, entry.src, undefined, errors);

    const isExample = rel.endsWith(".examples.tsx");
    const forbidDynamicNonLiteral = scope.kind === "ui" || scope.kind === "ui-root" || scope.kind === "studio" || isExample;
    const specifiers = extractAllSpecifiers(entry, rel, forbidDynamicNonLiteral, errors);
    for (const s of specifiers) {
      validateImportEdge(
        rootDir,
        rel,
        scope,
        s.specifier,
        s.line,
        effectiveLayers,
        primitivesAdapterPackages,
        errors,
      );
    }

    // Zero runtime network/storage I/O inside *.examples.tsx, packages/ui, and apps/ui-docs
    if (isExample) {
      scanForbiddenRuntimeIo(entry, rel, "deterministic component example", errors);
    } else if (scope.kind === "ui" || scope.kind === "ui-root") {
      scanForbiddenRuntimeIo(entry, rel, "packages/ui pure UI layer", errors);
    } else if (scope.kind === "studio") {
      scanForbiddenRuntimeIo(entry, rel, "apps/ui-docs Studio", errors);
    }

    // JSX inline style anti-hardcoding drift guard
    if (rel.endsWith(".tsx")) {
      validateJsxInlineStyles(entry, rel, cssPolicy, errors);
    }
  }

  // Validate ALL CSS files across packages/ui/src, apps/web/src, apps/ui-docs/src
  for (const rel of inventory.cssFiles) {
    const scope = detectSourceScope(rel);
    const rawCss = fs.readFileSync(path.join(rootDir, rel), "utf8");
    scanBannedBrandTermsInText(rel, rawCss, undefined, errors);
    validateCssFile(
      rootDir,
      rel,
      cssPolicy,
      declaredFoundationTokens,
      (spec, line) => {
        if (scope) {
          validateImportEdge(rootDir, rel, scope, spec, line, effectiveLayers, primitivesAdapterPackages, errors);
        }
      },
      errors,
    );
  }

  // Zero-drift check between docs/design/ui-manifest.json and generated manifest
  const expectedJson = `${JSON.stringify(generated.manifest, null, 2)}\n`;
  const actualCanonicalJson = `${JSON.stringify(parsed, null, 2)}\n`;
  if (actualCanonicalJson !== expectedJson) {
    errors.push(
      `${MANIFEST_REL_PATH} is out of sync with generated manifest (run 'node ${GENERATOR_REL_PATH}' to regenerate without hand-editing)`,
    );
  }

  return {
    errors,
    manifest: errors.length === 0 ? (parsed as unknown as UiManifestV2) : null,
    generatedManifest: generated.manifest,
  };
}

// ── CLI entry point ──

function runCli(argv: string[]): number {
  const checkOnly = argv.includes("--check");
  const rootFlagIdx = argv.indexOf("--root");
  const rootDir =
    rootFlagIdx !== -1 && argv[rootFlagIdx + 1]
      ? path.resolve(argv[rootFlagIdx + 1]!)
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  if (checkOnly) {
    const result = validateDesignSystem(rootDir);
    if (result.errors.length > 0) {
      console.error(`Design System Gate v2 check FAILED (${result.errors.length} issue(s)):`);
      for (const err of result.errors) console.error(`  - ${err}`);
      return 1;
    }
    const m = result.manifest!;
    console.log(
      `Design System Gate v2 check PASSED (schemaVersion=${m.schemaVersion}, assets=${m.assets.length}, tokens=${m.tokens.length}, components=${m.components.length})`,
    );
    return 0;
  }

  const generated = generateUiManifest(rootDir);
  if (generated.errors.length > 0) {
    console.error(`Failed to generate ${MANIFEST_REL_PATH} (${generated.errors.length} issue(s)):`);
    for (const err of generated.errors) console.error(`  - ${err}`);
    return 1;
  }
  const dest = path.join(rootDir, MANIFEST_REL_PATH);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, `${JSON.stringify(generated.manifest, null, 2)}\n`, "utf8");
  console.log(
    `Generated ${MANIFEST_REL_PATH} (schemaVersion=${generated.manifest.schemaVersion}, assets=${generated.manifest.assets.length}, tokens=${generated.manifest.tokens.length}, components=${generated.manifest.components.length})`,
  );
  return 0;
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
