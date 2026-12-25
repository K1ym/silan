import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import {
  LAYER_RANK,
  MANIFEST_REL_PATH,
  type LayerName,
  type UiPackageLayer,
  isForbiddenWorkspacePackage,
  isPlainObject,
  isUiPackageLayer,
  toPosix,
} from "./schema.ts";

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

// Test-only Node builtins allowed in *.test.ts(x) and */tests/** (never in runtime browser code)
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
  | { kind: "ui-root"; isTest: boolean }
  | { kind: "ui-test"; isTest: true }
  | { kind: "application"; isTest: boolean }
  | { kind: "studio"; isTest: boolean };

export type ResolvedImportTarget =
  | { kind: "ui-layer"; layer: UiPackageLayer; isPublicBarrel: boolean; isTokenCss: boolean; isExample: boolean; targetRel: string }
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

interface TsconfigPathRule {
  prefix: string;
  suffix: string;
  targets: Array<{ baseDir: string; prefix: string; suffix: string }>;
}

const isNodeBuiltin = (spec: string): boolean => {
  if (spec.startsWith("node:")) return true;
  const root = spec.split("/")[0] ?? spec;
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(root);
};

const matchesPackage = (spec: string, pkgName: string): boolean =>
  spec === pkgName || spec.startsWith(`${pkgName}/`);

export function detectSourceScope(relPath: string, isTest: boolean = false): SourceScope | null {
  if (relPath === "packages/ui/src/index.ts") return { kind: "ui-root", isTest };
  if (relPath.startsWith("packages/ui/src/")) {
    const layer = relPath.slice("packages/ui/src/".length).split("/")[0];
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
  // Strip // and /* */ comments outside string literals, then trailing commas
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

export function loadTsconfigPathRules(
  rootDir: string,
  pkgRootRel: string,
  cache: Map<string, TsconfigPathRule[]>,
): TsconfigPathRule[] {
  if (cache.has(pkgRootRel)) return cache.get(pkgRootRel)!;
  const rules: TsconfigPathRule[] = [];
  const candidateFiles = pkgRootRel
    ? [
        path.join(rootDir, pkgRootRel, "tsconfig.app.json"),
        path.join(rootDir, pkgRootRel, "tsconfig.json"),
      ]
    : [path.join(rootDir, "tsconfig.json")];

  const seenPatterns = new Set<string>();
  const readConfig = (cfgPath: string, depth: number): void => {
    if (depth > 4 || !fs.existsSync(cfgPath)) return;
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
          const prefix = starIdx === -1 ? pattern : pattern.slice(0, starIdx);
          const suffix = starIdx === -1 ? "" : pattern.slice(starIdx + 1);
          const targets: TsconfigPathRule["targets"] = [];
          for (const t of rawTargets) {
            if (typeof t !== "string") continue;
            const tStar = t.indexOf("*");
            targets.push({
              baseDir,
              prefix: tStar === -1 ? t : t.slice(0, tStar),
              suffix: tStar === -1 ? "" : t.slice(tStar + 1),
            });
          }
          if (targets.length > 0) rules.push({ prefix, suffix, targets });
        }
      }
      if (typeof parsed.extends === "string" && parsed.extends.startsWith(".")) {
        const nextPath = path.resolve(cfgDir, parsed.extends.endsWith(".json") ? parsed.extends : `${parsed.extends}.json`);
        readConfig(nextPath, depth + 1);
      }
    } catch {
      // Ignore unparseable optional tsconfig files
    }
  };

  for (const cand of candidateFiles) readConfig(cand, 0);
  // Most-specific pattern first (matches TypeScript `paths` resolution semantics)
  rules.sort((a, b) => (b.prefix.length + b.suffix.length) - (a.prefix.length + a.suffix.length));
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

export function resolveImportTarget(
  rootDir: string,
  fromRel: string,
  spec: string,
  declaredAssets: ReadonlySet<string>,
  tsconfigCache: Map<string, TsconfigPathRule[]>,
): ResolvedImportTarget {
  // B3: Strictly validate `@silan/ui/` specifiers (reject .., ., empty segments, query/hash spoofing)
  if (spec === "@silan/ui") return { kind: "ui-root" };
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
      return { kind: "invalid-ui-specifier", specifier: spec };
    }
    if (declaredAssets.has(`packages/ui/${sub}`)) {
      return { kind: "retained-asset", targetRel: `packages/ui/${sub}` };
    }
    const segs = sub.split("/");
    const layer = segs[0] ?? "";
    if (isUiPackageLayer(layer)) {
      const tail = segs.slice(1).join("/");
      const isPublicBarrel = tail === "" || tail === "index" || tail === "index.ts" || tail === "index.tsx";
      const isTokenCss = layer === "foundation" && tail === "tokens.css";
      const isExample = sub.endsWith(".examples.tsx") || sub.endsWith(".examples");
      return { kind: "ui-layer", layer, isPublicBarrel, isTokenCss, isExample, targetRel: `packages/ui/src/${sub}` };
    }
    return { kind: "invalid-ui-specifier", specifier: spec };
  }

  if (spec === "@silan/contracts" || spec.startsWith("@silan/contracts/")) {
    return { kind: "contracts", targetRel: spec };
  }

  // Relative specifiers (strip Vite query suffixes like `?url` or `?raw` only when targeting retained assets)
  if (spec.startsWith(".")) {
    const queryIdx = spec.search(/[?#]/);
    const cleanSpec = queryIdx === -1 ? spec : spec.slice(0, queryIdx);
    const resolvedAbs = path.resolve(path.dirname(path.join(rootDir, fromRel)), cleanSpec);
    const rel = toPosix(path.relative(rootDir, resolvedAbs));
    if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
      return { kind: "outside", targetRel: rel };
    }
    return classifyWorkspacePath(rel, declaredAssets);
  }

  // M1: Resolve package tsconfig.json `paths` aliases; fail-closed on unknown `@/` or `~/` aliases
  const pkgRoot = getPackageRootForFile(fromRel);
  const pathRules = loadTsconfigPathRules(rootDir, pkgRoot, tsconfigCache);
  for (const rule of pathRules) {
    if (spec.startsWith(rule.prefix) && spec.endsWith(rule.suffix) && spec.length >= rule.prefix.length + rule.suffix.length) {
      const matched = spec.slice(rule.prefix.length, spec.length - rule.suffix.length);
      const firstTarget = rule.targets[0]!;
      const resolvedAbs = path.resolve(firstTarget.baseDir, `${firstTarget.prefix}${matched}${firstTarget.suffix}`);
      const rel = toPosix(path.relative(rootDir, resolvedAbs));
      if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
        return { kind: "outside", targetRel: rel };
      }
      return classifyWorkspacePath(rel, declaredAssets);
    }
  }
  if (spec.startsWith("@/") || spec.startsWith("~/")) {
    return { kind: "unresolved-alias", specifier: spec };
  }

  return { kind: "external", specifier: spec };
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

  // Globally forbidden packages per TECH_STACK.md §3.2 (M3)
  if (isForbiddenWorkspacePackage(spec)) {
    errors.push(`${fromRel}:${line} imported forbidden/excluded package '${spec}'`);
    return;
  }

  // Node builtins forbidden in browser-pure frontend code; test files only allow node:test & node:assert
  if (isNodeBuiltin(spec)) {
    if (!(scope.isTest && TEST_ALLOWED_NODE_BUILTINS.has(spec))) {
      errors.push(`${fromRel}:${line} must remain browser-pure (forbidden Node builtin '${spec}')`);
      return;
    }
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
  if (scope.kind === "ui" || scope.kind === "ui-root" || scope.kind === "ui-test" || scope.kind === "studio" || isExampleFile) {
    if (
      [...FORBIDDEN_UI_AND_STUDIO_PACKAGES].some((pkg) => matchesPackage(spec, pkg)) ||
      FORBIDDEN_UI_AND_STUDIO_PATH_FRAGMENTS.some((frag) => spec.includes(frag))
    ) {
      errors.push(`${fromRel}:${line} imported forbidden app/state/daemon dependency '${spec}'`);
      return;
    }
  }

  const target = resolveImportTarget(rootDir, fromRel, spec, declaredAssets, tsconfigCache);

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
  if (target.kind === "workspace-other") {
    if (FORBIDDEN_BACKEND_RINGS.has(target.packageDir)) {
      errors.push(`${fromRel}:${line} imported forbidden backend/kernel ring '${target.packageDir}' via '${spec}'`);
    } else {
      errors.push(`${fromRel}:${line} imported unauthorized workspace target '${target.targetRel}' via '${spec}'`);
    }
    return;
  }

  // B3: Retained Logo assets may be imported by brand, application, studio, and ui tests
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

  // Enforce packages/ui purity (6 layers + root barrel + ui tests)
  if (scope.kind === "ui" || scope.kind === "ui-root" || scope.kind === "ui-test") {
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

  // Enforce application (apps/web/src & apps/web/tests) boundaries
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

  // Enforce Studio (apps/ui-docs/src & apps/ui-docs/tests) boundaries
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
