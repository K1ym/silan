import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { isFrontendTestSpecifier } from "./fs-guard.ts";
import {
  CANONICAL_APP_ALLOWED_EXTERNAL_PACKAGES,
  LAYER_RANK,
  MANIFEST_REL_PATH,
  type LayerName,
  type UiPackageLayer,
  findUiVendorPortScope,
  isAllowedAppExternalPackage,
  isAllowedUiLibraryPackage,
  isForbiddenWorkspacePackage,
  isPlainObject,
  isUiPackageLayer,
  toPosix,
} from "./schema.ts";

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

const TEST_ALLOWED_NODE_BUILTINS = new Set([
  "node:test",
  "node:assert",
  "node:assert/strict",
  "assert",
  "assert/strict",
]);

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

export type SourceScope =
  | { kind: "ui"; layer: UiPackageLayer; isTest: boolean }
  | { kind: "ui-lib"; isTest: boolean }
  | { kind: "ui-root"; isTest: boolean }
  | { kind: "ui-test"; isTest: true }
  | { kind: "application"; isTest: boolean }
  | { kind: "studio"; isTest: boolean };

export type ResolvedImportTarget =
  | { kind: "ui-layer"; layer: UiPackageLayer; isPublicBarrel: boolean; isTokenCss: boolean; isExample: boolean; targetRel: string }
  | { kind: "ui-lib"; targetRel: string }
  | { kind: "ui-root" }
  | { kind: "retained-asset"; targetRel: string }
  | { kind: "application"; targetRel: string }
  | { kind: "studio"; targetRel: string }
  | { kind: "contracts"; targetRel: string }
  | { kind: "manifest" }
  | { kind: "invalid-ui-specifier"; specifier: string }
  | { kind: "unresolved-alias"; specifier: string }
  | { kind: "workspace-other"; packageDir: string; targetRel: string }
  | { kind: "outside"; targetRel: string }
  | { kind: "external"; specifier: string };

export interface TsconfigPathRule {
  pattern: string;
  hasWildcard: boolean;
  prefix: string;
  suffix: string;
  targets: Array<{ baseDir: string; hasWildcard: boolean; prefix: string; suffix: string }>;
}

const isNodeBuiltin = (spec: string): boolean => {
  if (spec.startsWith("node:")) return true;
  const root = spec.split("/")[0] ?? spec;
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(root);
};

const matchesPackage = (spec: string, pkgName: string): boolean =>
  spec === pkgName || spec.startsWith(`${pkgName}/`);

// Strips `?query` and trailing `#hash` while preserving leading `#` for Node subpath imports (`#foo`)
function stripQueryAndTrailingHash(spec: string): string {
  const q = spec.indexOf("?");
  const h = spec.indexOf("#", 1);
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
  return cut === -1 ? spec : spec.slice(0, cut);
}

export function detectSourceScope(relPath: string, isTest: boolean = false): SourceScope | null {
  if (relPath === "packages/ui/src/index.ts" || (relPath.startsWith("packages/ui/src/") && !relPath.slice("packages/ui/src/".length).includes("/"))) {
    return { kind: "ui-root", isTest };
  }
  if (relPath.startsWith("packages/ui/src/")) {
    const layer = relPath.slice("packages/ui/src/".length).split("/")[0];
    if (layer === "lib") return { kind: "ui-lib", isTest };
    if (layer && isUiPackageLayer(layer)) return { kind: "ui", layer, isTest };
    return null;
  }
  if (relPath.startsWith("packages/ui/tests/")) return { kind: "ui-test", isTest: true };
  if (relPath.startsWith("apps/web/src/") || relPath.startsWith("apps/web/tests/")) {
    return { kind: "application", isTest: isTest || relPath.startsWith("apps/web/tests/") };
  }
  if (relPath.startsWith("apps/ui-docs/src/") || relPath.startsWith("apps/ui-docs/tests/")) {
    return { kind: "studio", isTest: isTest || relPath.startsWith("apps/ui-docs/tests/") };
  }
  return null;
}

function stripJsoncCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let inStr = false;
  let escape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function getPackageRootForFile(relPath: string): string {
  const parts = relPath.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return "";
}

// R2-B3 & R2-m3: Supports array `extends`, exact non-wildcard matching (`hasWildcard`), and all fallback targets
export function loadTsconfigPathRules(
  rootDir: string,
  pkgRootRel: string,
  cache: Map<string, TsconfigPathRule[]>,
): TsconfigPathRule[] {
  if (cache.has(pkgRootRel)) return cache.get(pkgRootRel)!;
  const rules: TsconfigPathRule[] = [];
  const candidateFiles = pkgRootRel
    ? [path.join(rootDir, pkgRootRel, "tsconfig.app.json"), path.join(rootDir, pkgRootRel, "tsconfig.json")]
    : [path.join(rootDir, "tsconfig.json")];

  const seenPatterns = new Set<string>();
  const readConfig = (cfgPath: string, depth: number): void => {
    if (depth > 5 || !fs.existsSync(cfgPath)) return;
    try {
      const parsed = JSON.parse(stripJsoncCommentsAndTrailingCommas(fs.readFileSync(cfgPath, "utf8")));
      if (!isPlainObject(parsed)) return;
      const cfgDir = path.dirname(cfgPath);
      const co = isPlainObject(parsed.compilerOptions) ? parsed.compilerOptions : null;
      const baseDir = co && typeof co.baseUrl === "string" ? path.resolve(cfgDir, co.baseUrl) : cfgDir;
      if (co && isPlainObject(co.paths)) {
        for (const [pattern, rawTargets] of Object.entries(co.paths)) {
          if (seenPatterns.has(pattern) || !Array.isArray(rawTargets)) continue;
          seenPatterns.add(pattern);
          const starIdx = pattern.indexOf("*");
          const hasWildcard = starIdx !== -1;
          const prefix = hasWildcard ? pattern.slice(0, starIdx) : pattern;
          const suffix = hasWildcard ? pattern.slice(starIdx + 1) : "";
          const targets: TsconfigPathRule["targets"] = [];
          for (const t of rawTargets) {
            if (typeof t !== "string") continue;
            const tStar = t.indexOf("*");
            targets.push({
              baseDir,
              hasWildcard: tStar !== -1,
              prefix: tStar === -1 ? t : t.slice(0, tStar),
              suffix: tStar === -1 ? "" : t.slice(tStar + 1),
            });
          }
          if (targets.length > 0) rules.push({ pattern, hasWildcard, prefix, suffix, targets });
        }
      }
      const extendsList =
        typeof parsed.extends === "string"
          ? [parsed.extends]
          : Array.isArray(parsed.extends)
            ? parsed.extends.filter((e): e is string => typeof e === "string")
            : [];
      for (const ext of [...extendsList].reverse()) {
        if (ext.startsWith(".")) {
          const nextPath = path.resolve(cfgDir, ext.endsWith(".json") ? ext : `${ext}.json`);
          readConfig(nextPath, depth + 1);
        }
      }
    } catch {
      // Ignore malformed optional tsconfig files
    }
  };

  for (const cand of candidateFiles) readConfig(cand, 0);
  rules.sort((a, b) => {
    if (a.hasWildcard !== b.hasWildcard) return a.hasWildcard ? 1 : -1;
    return b.prefix.length + b.suffix.length - (a.prefix.length + a.suffix.length);
  });
  cache.set(pkgRootRel, rules);
  return rules;
}

function classifyWorkspacePath(relTarget: string, declaredAssets: ReadonlySet<string>): ResolvedImportTarget {
  const clean = relTarget.replace(/\/+$/, "");
  if (declaredAssets.has(clean)) return { kind: "retained-asset", targetRel: clean };
  if (clean === MANIFEST_REL_PATH) return { kind: "manifest" };
  if (clean === "packages/ui/src" || clean === "packages/ui/src/index.ts" || clean === "packages/ui/src/index") {
    return { kind: "ui-root" };
  }
  if (clean.startsWith("packages/ui/src/")) {
    const rest = clean.slice("packages/ui/src/".length);
    const segs = rest.split("/");
    const layer = segs[0] ?? "";
    if (layer === "lib") {
      return { kind: "ui-lib", targetRel: clean };
    }
    if (isUiPackageLayer(layer)) {
      const sub = segs.slice(1).join("/");
      const isPublicBarrel = sub === "" || sub === "index" || sub === "index.ts" || sub === "index.tsx";
      const isTokenCss =
        layer === "foundation" &&
        (sub === "tokens.css" ||
          sub === "tailwind-theme.css" ||
          sub === "fonts.css" ||
          sub.endsWith("/tokens.css") ||
          sub.endsWith("/tailwind-theme.css") ||
          sub.endsWith("/fonts.css"));
      const isExample = clean.endsWith(".examples.tsx") || clean.endsWith(".examples");
      return { kind: "ui-layer", layer, isPublicBarrel, isTokenCss, isExample, targetRel: clean };
    }
    return { kind: "workspace-other", packageDir: "packages/ui", targetRel: clean };
  }
  if (clean === "apps/web" || clean.startsWith("apps/web/")) return { kind: "application", targetRel: clean };
  if (clean === "apps/ui-docs" || clean.startsWith("apps/ui-docs/")) return { kind: "studio", targetRel: clean };
  if (clean === "packages/contracts" || clean.startsWith("packages/contracts/")) return { kind: "contracts", targetRel: clean };
  const parts = clean.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return { kind: "workspace-other", packageDir: `${parts[0]}/${parts[1]}`, targetRel: clean };
  }
  return { kind: "outside", targetRel: clean };
}

export function resolveImportTargets(
  rootDir: string,
  fromRel: string,
  spec: string,
  declaredAssets: ReadonlySet<string>,
  tsconfigCache: Map<string, TsconfigPathRule[]>,
): ResolvedImportTarget[] {
  // B3 & R3-m1: Strict `@silan/ui` / `@silan/ui/` check (reject .., ., empty segments, query/hash spoofing)
  if (spec === "@silan/ui") return [{ kind: "ui-root" }];
  if (/^@silan\/ui[?#]/.test(spec)) return [{ kind: "invalid-ui-specifier", specifier: spec }];
  if (spec.startsWith("@silan/ui/")) {
    const sub = spec.slice("@silan/ui/".length);
    if (
      sub.length === 0 ||
      sub.includes("?") ||
      sub.includes("#") ||
      sub.includes("\\") ||
      sub.split("/").some((seg) => seg === "" || seg === "." || seg === "..") ||
      path.posix.normalize(sub) !== sub
    ) {
      return [{ kind: "invalid-ui-specifier", specifier: spec }];
    }
    if (declaredAssets.has(`packages/ui/${sub}`)) {
      return [{ kind: "retained-asset", targetRel: `packages/ui/${sub}` }];
    }
    const segs = sub.split("/");
    const layer = segs[0] ?? "";
    if (isUiPackageLayer(layer)) {
      const tail = segs.slice(1).join("/");
      const isPublicBarrel = tail === "" || tail === "index" || tail === "index.ts" || tail === "index.tsx";
      const isTokenCss =
        layer === "foundation" && (tail === "tokens.css" || tail === "tailwind-theme.css" || tail === "fonts.css");
      const isExample = sub.endsWith(".examples.tsx") || sub.endsWith(".examples");
      return [{ kind: "ui-layer", layer, isPublicBarrel, isTokenCss, isExample, targetRel: `packages/ui/src/${sub}` }];
    }
    return [{ kind: "invalid-ui-specifier", specifier: spec }];
  }

  const strippedSpec = stripQueryAndTrailingHash(spec);
  if (strippedSpec === "@silan/contracts" || strippedSpec.startsWith("@silan/contracts/")) {
    return [{ kind: "contracts", targetRel: strippedSpec }];
  }

  if (spec.startsWith(".")) {
    const resolvedAbs = path.resolve(path.dirname(path.join(rootDir, fromRel)), strippedSpec);
    const rel = toPosix(path.relative(rootDir, resolvedAbs));
    if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
      return [{ kind: "outside", targetRel: rel }];
    }
    return [classifyWorkspacePath(rel, declaredAssets)];
  }

  // R2-B3 & R2-m3: Resolve ALL fallback targets of matched tsconfig `paths` rule
  const pkgRoot = getPackageRootForFile(fromRel);
  const pathRules = loadTsconfigPathRules(rootDir, pkgRoot, tsconfigCache);
  for (const rule of pathRules) {
    const matches = rule.hasWildcard
      ? strippedSpec.startsWith(rule.prefix) &&
        strippedSpec.endsWith(rule.suffix) &&
        strippedSpec.length >= rule.prefix.length + rule.suffix.length
      : strippedSpec === rule.pattern;
    if (!matches) continue;

    const matched = rule.hasWildcard
      ? strippedSpec.slice(rule.prefix.length, strippedSpec.length - rule.suffix.length)
      : "";
    return rule.targets.map((t) => {
      const targetStr = t.hasWildcard ? `${t.prefix}${matched}${t.suffix}` : t.prefix;
      const resolvedAbs = path.resolve(t.baseDir, targetStr);
      const rel = toPosix(path.relative(rootDir, resolvedAbs));
      if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
        return { kind: "outside", targetRel: rel } satisfies ResolvedImportTarget;
      }
      return classifyWorkspacePath(rel, declaredAssets);
    });
  }

  // R2-B3: Unresolved `@/`, `~/`, and `#*` subpath imports fail closed
  if (strippedSpec.startsWith("@/") || strippedSpec.startsWith("~/") || strippedSpec.startsWith("#")) {
    return [{ kind: "unresolved-alias", specifier: spec }];
  }

  return [{ kind: "external", specifier: strippedSpec }];
}

// R2-M3: Validate Vite `import.meta.glob(...)` static pattern strings against 7-layer & test boundaries
export function validateGlobPatternEdge(
  rootDir: string,
  fromRel: string,
  scope: SourceScope,
  rawPattern: string,
  line: number,
  layerMatrix: Readonly<Record<LayerName, readonly LayerName[]>>,
  primitivesAdapterPackages: readonly string[],
  declaredAssets: ReadonlySet<string>,
  tsconfigCache: Map<string, TsconfigPathRule[]>,
  errors: string[],
): void {
  const pat = rawPattern.startsWith("!") ? rawPattern.slice(1) : rawPattern;
  if (!pat.startsWith(".")) {
    errors.push(`${fromRel}:${line} import.meta.glob('${rawPattern}') must use a relative path inside allowed boundaries`);
    return;
  }
  const globIdx = pat.search(/[*?[{]/);
  // R3-M2: Reject `..` traversal after wildcard segments (e.g. `./*/../../../packages/ui/src/primitives/*.tsx`)
  if (globIdx !== -1 && /(?:^|\/)\.\.(?:\/|$)/.test(pat.slice(globIdx))) {
    errors.push(`${fromRel}:${line} import.meta.glob('${rawPattern}') forbids '..' traversal after wildcard segment`);
    return;
  }
  const staticPrefix = globIdx === -1 ? pat : pat.slice(0, globIdx).replace(/\/+$/, "") || ".";
  const resolvedBaseAbs = path.resolve(path.dirname(path.join(rootDir, fromRel)), staticPrefix);
  const baseRel = toPosix(path.relative(rootDir, resolvedBaseAbs));

  if (baseRel === "" || baseRel === ".." || baseRel.startsWith("../") || path.isAbsolute(baseRel)) {
    errors.push(`${fromRel}:${line} import.meta.glob('${rawPattern}') resolves outside repository root`);
    return;
  }
  // R3-M2: Non-test source cannot glob package roots (covering tests/) or test paths (including brace expansion)
  if (
    !scope.isTest &&
    (isFrontendTestSpecifier(baseRel) ||
      /(?:^|[\/,{])tests(?:[\/,}]|$)|\.test\./.test(pat) ||
      (globIdx !== -1 && (baseRel === "apps/web" || baseRel === "apps/ui-docs" || baseRel === "packages/ui")))
  ) {
    errors.push(`${fromRel}:${line} non-test source cannot import.meta.glob package root or test files ('${rawPattern}')`);
    return;
  }
  const targetsExamplesOnly = pat.endsWith(".examples.tsx");

  // Glob rooted at `packages/ui/src` spans ALL layers (including `primitives` & internal files)
  if (baseRel === "packages/ui/src" || baseRel === "packages/ui") {
    if (scope.kind === "studio" && targetsExamplesOnly) return;
    errors.push(
      `${fromRel}:${line} import.meta.glob('${rawPattern}') spans protected packages/ui internals/primitives (only Studio may glob '*.examples.tsx')`,
    );
    return;
  }

  // Delegate concrete representative target to validateImportEdge
  const syntheticSuffix = targetsExamplesOnly ? "/Example.examples.tsx" : "/__glob__.ts";
  const syntheticSpec = globIdx === -1 ? pat : `${staticPrefix}${syntheticSuffix}`;
  validateImportEdge(
    rootDir,
    fromRel,
    scope,
    syntheticSpec,
    line,
    layerMatrix,
    primitivesAdapterPackages,
    declaredAssets,
    tsconfigCache,
    errors,
  );
}

export function validateImportEdge(
  rootDir: string,
  fromRel: string,
  scope: SourceScope,
  spec: string,
  line: number,
  layerMatrix: Readonly<Record<LayerName, readonly LayerName[]>>,
  primitivesAdapterPackages: readonly string[],
  declaredAssets: ReadonlySet<string>,
  tsconfigCache: Map<string, TsconfigPathRule[]>,
  errors: string[],
): void {
  const isExampleFile = fromRel.endsWith(".examples.tsx");
  // R2-B3 & R3-m1: Strip `?query` / trailing `#hash` on bare non-@silan/ui specifiers BEFORE package matching
  const bareSpec = /^@silan\/ui(?:\/|[?#])/.test(spec) || spec.startsWith(".") ? spec : stripQueryAndTrailingHash(spec);

  if (isForbiddenWorkspacePackage(bareSpec)) {
    errors.push(`${fromRel}:${line} imported forbidden/excluded package '${spec}'`);
    return;
  }

  if (isNodeBuiltin(bareSpec)) {
    if (!(scope.isTest && TEST_ALLOWED_NODE_BUILTINS.has(bareSpec))) {
      errors.push(`${fromRel}:${line} must remain browser-pure (forbidden Node builtin '${spec}')`);
      return;
    }
    return;
  }

  const UI_ADAPTER_ALLOWED_LAYERS = new Set<UiPackageLayer>(["primitives", "components", "ai", "patterns"]);
  const matchedAdapter = primitivesAdapterPackages.find((pkg) => matchesPackage(bareSpec, pkg));
  if (matchedAdapter) {
    const allowedInUi =
      (scope.kind === "ui" && UI_ADAPTER_ALLOWED_LAYERS.has(scope.layer)) ||
      scope.kind === "ui-lib" ||
      scope.kind === "ui-test";
    if (!allowedInUi) {
      errors.push(
        `${fromRel}:${line} directly imported primitives adapter package '${spec}' (only packages/ui/src/{primitives,components,ai,patterns,lib}/** may import '${matchedAdapter}'; consume via public exports instead)`,
      );
      return;
    }
  }

  if (
    scope.kind === "ui" ||
    scope.kind === "ui-lib" ||
    scope.kind === "ui-root" ||
    scope.kind === "ui-test" ||
    scope.kind === "studio" ||
    isExampleFile
  ) {
    if (
      [...FORBIDDEN_UI_AND_STUDIO_PACKAGES].some((pkg) => matchesPackage(bareSpec, pkg)) ||
      FORBIDDEN_UI_AND_STUDIO_PATH_FRAGMENTS.some((frag) => bareSpec.includes(frag))
    ) {
      errors.push(`${fromRel}:${line} imported forbidden app/state/daemon dependency '${spec}'`);
      return;
    }
  }

  const targets = resolveImportTargets(rootDir, fromRel, spec, declaredAssets, tsconfigCache);
  for (const target of targets) {
    validateResolvedTarget(fromRel, scope, spec, target, line, layerMatrix, errors);
  }
}

function validateResolvedTarget(
  fromRel: string,
  scope: SourceScope,
  spec: string,
  target: ResolvedImportTarget,
  line: number,
  layerMatrix: Readonly<Record<LayerName, readonly LayerName[]>>,
  errors: string[],
): void {
  if (target.kind === "invalid-ui-specifier") {
    errors.push(`${fromRel}:${line} uses invalid or path-traversing '@silan/ui/' specifier '${target.specifier}'`);
    return;
  }
  if (target.kind === "unresolved-alias") {
    errors.push(`${fromRel}:${line} uses unresolved path alias '${target.specifier}' (fail-closed; declare in package tsconfig.json paths or use public exports)`);
    return;
  }
  if (target.kind === "outside") {
    errors.push(`${fromRel}:${line} resolved import outside repository/workspace via '${spec}'`);
    return;
  }

  // R2-B2: Non-test runtime code may NEVER import test files
  if (
    !scope.isTest &&
    (target.kind === "ui-layer" || target.kind === "application" || target.kind === "studio" || target.kind === "workspace-other") &&
    isFrontendTestSpecifier(target.targetRel)
  ) {
    errors.push(`${fromRel}:${line} non-test runtime source cannot import test file '${target.targetRel}' via '${spec}'`);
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

  if (target.kind === "retained-asset") {
    const allowedLogoConsumer =
      (scope.kind === "ui" && scope.layer === "brand") ||
      scope.kind === "ui-test" ||
      scope.kind === "application" ||
      scope.kind === "studio";
    if (!allowedLogoConsumer) {
      errors.push(
        `${fromRel}:${line} cannot import retained logo asset '${target.targetRel}' directly (only brand, application, or Studio may import registered logos)`,
      );
    }
    return;
  }

  if (scope.kind === "ui" || scope.kind === "ui-lib" || scope.kind === "ui-root" || scope.kind === "ui-test") {
    if (target.kind === "external" && !scope.isTest) {
      if (!isAllowedUiLibraryPackage(target.specifier)) {
        errors.push(
          `${fromRel}:${line} (packages/ui) imported unapproved external package '${spec}' (register MIT/Apache-2.0 UI packages in CANONICAL_UI_LIBRARY_PACKAGES first)`,
        );
        return;
      }
      const vendorPort = findUiVendorPortScope(target.specifier);
      if (vendorPort) {
        const inAllowedPort = vendorPort.allowedPrefixes.some((prefix) =>
          prefix.endsWith("/") ? fromRel.startsWith(prefix) : fromRel === prefix,
        );
        if (!inAllowedPort) {
          errors.push(
            `${fromRel}:${line} (packages/ui single-port vendor isolation) cannot import '${spec}' outside designated '${vendorPort.vendorKey}' adapter scope [${vendorPort.allowedPrefixes.join(", ")}] (wrap or consume via internal port instead)`,
          );
          return;
        }
      }
    }
    // R3-B1: Internal packages/ui layers & root barrel cannot import root barrel `@silan/ui` / `../index.ts`
    if ((scope.kind === "ui" || scope.kind === "ui-lib" || scope.kind === "ui-root") && target.kind === "ui-root") {
      errors.push(
        `${fromRel}:${line} (packages/ui internal layer) cannot import root barrel '@silan/ui' via '${spec}' (would bypass 7-layer unidirectional DAG)`,
      );
      return;
    }
    if (target.kind === "application") {
      errors.push(`${fromRel}:${line} (packages/ui) cannot import application layer '${target.targetRel}' via '${spec}'`);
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
    if (target.kind === "ui-lib") {
      if (scope.kind === "ui-root") {
        errors.push(`${fromRel}:${line} root barrel '@silan/ui' cannot re-export internal helper '${target.targetRel}'`);
      } else if (scope.kind === "ui" && scope.layer === "foundation") {
        errors.push(`${fromRel}:${line} foundation layer cannot import helper '${target.targetRel}'`);
      }
      return;
    }
    if (scope.kind === "ui-lib" && target.kind === "ui-layer") {
      if (target.layer !== "foundation") {
        errors.push(`${fromRel}:${line} (packages/ui/src/lib) cannot import layer '${target.layer}' via '${spec}'`);
      }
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
          errors.push(`${fromRel}:${line} forbidden cross-layer dependency: '${scope.layer}' cannot import '${target.layer}' via '${spec}'`);
        }
      }
    }
    return;
  }

  if (scope.kind === "application") {
    if (target.kind === "external" && !scope.isTest && !isAllowedAppExternalPackage(target.specifier)) {
      errors.push(
        `${fromRel}:${line} (application vendor isolation) apps/web cannot import third-party package '${spec}' directly (allowed: ${CANONICAL_APP_ALLOWED_EXTERNAL_PACKAGES.join(", ")}) — wrap UI/icon/canvas/editor/animation vendors behind a swappable port inside packages/ui and consume via '@silan/ui'`,
      );
      return;
    }
    if (target.kind === "studio") {
      errors.push(`${fromRel}:${line} (application) cannot import Studio 'apps/ui-docs' via '${spec}'`);
      return;
    }
    if (target.kind === "ui-lib") {
      errors.push(`${fromRel}:${line} (application) cannot import internal packages/ui helper '${target.targetRel}' via '${spec}'`);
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

  if (scope.kind === "studio") {
    if (target.kind === "application") {
      errors.push(`${fromRel}:${line} (apps/ui-docs Studio) cannot import application shell 'apps/web' via '${spec}'`);
      return;
    }
    if (target.kind === "ui-lib") {
      errors.push(`${fromRel}:${line} (apps/ui-docs Studio) cannot import internal packages/ui helper '${target.targetRel}' via '${spec}'`);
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
