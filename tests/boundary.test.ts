import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseSync } from "oxc-parser";
import { isForbiddenWorkspacePackage } from "../scripts/design-system/schema.ts";

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

function isNodeBuiltin(spec: string): boolean {
  if (spec.startsWith("node:")) return true;
  const root = spec.split("/")[0] ?? spec;
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(root);
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (st.isFile() && (full.endsWith(".ts") || full.endsWith(".tsx"))) out.push(full);
  }
  return out;
}

function collectSourceFiles(): string[] {
  const pkgFiles = walkTsFiles(path.join(ROOT, "packages")).filter((f) => f.includes(`${path.sep}src${path.sep}`));
  const appFiles = walkTsFiles(path.join(ROOT, "apps")).filter((f) => f.includes(`${path.sep}src${path.sep}`));
  return [...pkgFiles, ...appFiles];
}

type AstNode = Record<string, unknown>;

interface ModuleDependency {
  readonly spec: string;
  readonly kind: "static-import" | "re-export" | "dynamic-import" | "require" | "ts-import-type";
  readonly hasStaticJsonWithAttribute: boolean;
}

function isAstNode(value: unknown): value is AstNode {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unwrapTsExpr(node: unknown): AstNode | null {
  let cur: unknown = node;
  while (isAstNode(cur)) {
    const t = cur.type;
    if (
      t === "TSAsExpression" ||
      t === "TSSatisfiesExpression" ||
      t === "ParenthesizedExpression" ||
      t === "TSNonNullExpression" ||
      t === "TSTypeAssertion"
    ) {
      cur = cur.expression;
      continue;
    }
    return cur;
  }
  return null;
}

function extractStaticString(node: unknown): string | null {
  const unwrapped = unwrapTsExpr(node);
  if (!unwrapped) return null;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") return unwrapped.value;
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0 &&
    Array.isArray(unwrapped.quasis) &&
    unwrapped.quasis.length === 1 &&
    isAstNode(unwrapped.quasis[0]) &&
    isAstNode(unwrapped.quasis[0].value) &&
    typeof unwrapped.quasis[0].value.cooked === "string"
  ) {
    return unwrapped.quasis[0].value.cooked;
  }
  return null;
}

function hasExactStaticJsonWithClause(node: AstNode, src: string): boolean {
  if (node.type !== "ImportDeclaration") return false;
  if (node.importKind !== "value") return false;
  if (!Array.isArray(node.specifiers) || node.specifiers.length === 0) return false;
  if (!Array.isArray(node.attributes) || node.attributes.length !== 1) return false;
  const attr = node.attributes[0];
  if (!isAstNode(attr) || attr.type !== "ImportAttribute") return false;
  const key = attr.key;
  const keyName =
    isAstNode(key) && key.type === "Identifier" && typeof key.name === "string"
      ? key.name
      : isAstNode(key) && key.type === "Literal" && typeof key.value === "string"
        ? key.value
        : null;
  if (keyName !== "type") return false;
  const val = attr.value;
  if (!isAstNode(val) || val.type !== "Literal" || val.value !== "json") return false;
  const source = node.source;
  if (!isAstNode(source) || typeof source.end !== "number" || typeof attr.start !== "number") return false;
  const clauseIntro = stripCommentsAndStringLiterals(src.slice(source.end, attr.start)).trim();
  return /^with\s*\{$/.test(clauseIntro);
}

function extractModuleDependencies(
  filePath: string,
  src: string,
): { deps: ModuleDependency[]; parseErrors: string[] } {
  const lang = filePath.toLowerCase().endsWith(".tsx") ? "tsx" : "ts";
  const parsed = parseSync(filePath, src, { lang, astType: "ts", sourceType: "module" });
  if (parsed.errors.length > 0) {
    return { deps: [], parseErrors: parsed.errors.map((e) => e.message) };
  }

  const deps: ModuleDependency[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!isAstNode(node)) return;

    switch (node.type) {
      case "ImportDeclaration": {
        const spec = extractStaticString(node.source);
        if (spec) {
          deps.push({
            spec,
            kind: "static-import",
            hasStaticJsonWithAttribute: hasExactStaticJsonWithClause(node, src),
          });
        }
        return;
      }
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration": {
        const spec = extractStaticString(node.source);
        if (spec) deps.push({ spec, kind: "re-export", hasStaticJsonWithAttribute: false });
        break;
      }
      case "ImportExpression": {
        const spec = extractStaticString(node.source);
        if (spec) deps.push({ spec, kind: "dynamic-import", hasStaticJsonWithAttribute: false });
        break;
      }
      case "CallExpression": {
        const callee = unwrapTsExpr(node.callee);
        const isRequireCall =
          callee !== null &&
          ((callee.type === "Identifier" && callee.name === "require") ||
            (callee.type === "MemberExpression" &&
              callee.computed === false &&
              isAstNode(callee.property) &&
              callee.property.type === "Identifier" &&
              callee.property.name === "require"));
        if (isRequireCall && Array.isArray(node.arguments) && node.arguments.length > 0) {
          const spec = extractStaticString(node.arguments[0]);
          if (spec) deps.push({ spec, kind: "require", hasStaticJsonWithAttribute: false });
        }
        break;
      }
      case "TSImportEqualsDeclaration": {
        if (isAstNode(node.moduleReference) && node.moduleReference.type === "TSExternalModuleReference") {
          const spec = extractStaticString(node.moduleReference.expression);
          if (spec) deps.push({ spec, kind: "require", hasStaticJsonWithAttribute: false });
        }
        break;
      }
      case "TSImportType": {
        const spec = extractStaticString(node.source);
        if (spec) deps.push({ spec, kind: "ts-import-type", hasStaticJsonWithAttribute: false });
        break;
      }
    }

    for (const [k, v] of Object.entries(node)) {
      if (k === "type" || k === "start" || k === "end" || v === null || typeof v !== "object") continue;
      visit(v);
    }
  };

  visit(parsed.program);
  return { deps, parseErrors: [] };
}

function extractModuleSpecifiers(src: string, filePath = "module.tsx"): string[] {
  const { deps, parseErrors } = extractModuleDependencies(filePath, src);
  assert.deepStrictEqual(parseErrors, [], `Failed to parse module specifiers in ${filePath}`);
  return deps.map((d) => d.spec);
}

/**
 * Narrow per-layer allowlist of version-controlled pure JSON config assets permitted via
 * canonical static `import ... with { type: "json" }` (never broad `config/**`, never Ring-0/1).
 */
const ALLOWED_STATIC_JSON_CONFIG_IMPORTS: Readonly<Record<string, ReadonlySet<string>>> = {
  "packages/cognition": new Set([
    "config/s2/tool-catalog.json",
    "config/s2/prompt-fragments.json",
  ]),
  "apps/daemon": new Set([
    "config/turn-tools.json",
  ]),
};

function validateControlledPureJsonConfigImport(params: {
  relFile: string;
  absFile: string;
  sourceLayer: string;
  dep: ModuleDependency;
  resolvedAbs: string;
  rootDir: string;
}): string | null {
  const { relFile, absFile, sourceLayer, dep, resolvedAbs, rootDir } = params;
  const relTarget = path.relative(rootDir, resolvedAbs).split(path.sep).join("/");
  const canonicalRelSpec = path.relative(path.dirname(absFile), resolvedAbs).split(path.sep).join("/");

  if (relTarget.startsWith("..") || path.isAbsolute(relTarget)) {
    return `${relFile} (${sourceLayer}) used relative import escaping repo root: '${dep.spec}'`;
  }

  const allowedAssets = ALLOWED_STATIC_JSON_CONFIG_IMPORTS[sourceLayer];
  if (!allowedAssets || !allowedAssets.has(relTarget)) {
    return `${relFile} (${sourceLayer}) used relative import resolving outside packages/apps: '${dep.spec}'`;
  }

  if (!dep.spec.endsWith(".json") || dep.spec !== canonicalRelSpec) {
    return `${relFile} (${sourceLayer}) used non-canonical config asset path '${dep.spec}' (expected '${canonicalRelSpec}')`;
  }

  if (dep.kind !== "static-import" || !dep.hasStaticJsonWithAttribute) {
    return `${relFile} (${sourceLayer}) must import config asset '${relTarget}' via static import with { type: "json" } (found ${dep.kind})`;
  }

  let st: fs.Stats;
  try {
    st = fs.lstatSync(resolvedAbs);
  } catch {
    return `${relFile} (${sourceLayer}) referenced missing config JSON asset '${relTarget}'`;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return `${relFile} (${sourceLayer}) referenced non-regular or symlinked config JSON asset '${relTarget}'`;
  }

  const realRoot = fs.realpathSync(rootDir);
  const realTarget = fs.realpathSync(resolvedAbs);
  const expectedRealTarget = path.join(realRoot, ...relTarget.split("/"));
  if (realTarget !== expectedRealTarget) {
    return `${relFile} (${sourceLayer}) config JSON asset '${relTarget}' resolved through a symlink outside controlled path`;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(resolvedAbs, "utf8"));
  } catch {
    return `${relFile} (${sourceLayer}) referenced invalid non-pure JSON asset '${relTarget}'`;
  }
  if (parsedJson === null || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return `${relFile} (${sourceLayer}) config JSON asset '${relTarget}' must be a JSON object`;
  }

  return null;
}

const LAYER_RANK: Readonly<Record<string, number>> = {
  "packages/kernel": 0,
  "packages/vm": 1,
  "packages/contracts": 2,
  "packages/secrets": 3,
  "packages/memory": 4,
  "packages/notes": 5,
  "packages/cognition": 6,
  "packages/ports": 7,
  "packages/sandbox": 7,
  "packages/ui": 8,
  "apps/daemon": 8,
  "apps/cli": 9,
  "apps/web": 9,
  "apps/ui-docs": 9,
  "apps/desktop": 9,
};

function resolveBareWorkspaceLayer(spec: string): string | null {
  if (spec === "@silan/ui" || spec.startsWith("@silan/ui/")) return "packages/ui";
  if (spec === "@silan/contracts" || spec.startsWith("@silan/contracts/")) return "packages/contracts";
  return null;
}

function detectLayer(absPath: string, rootDir = ROOT): string | null {
  const rel = path.relative(rootDir, absPath).split(path.sep).join("/");
  const parts = rel.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return null;
}

// Single self-audit threshold at 1,000 LOC: silent below 1,000; above 1,000 requires a conscious
// cohesion check—either split by domain or document a 1-line reason in COHESIVE_FILE_ALLOWLIST
// (Global Elegance > arbitrary line-packing `-ext`/`-v03` splits).
const REVIEWED_LOC_THRESHOLD = 1000;
const COHESIVE_FILE_ALLOWLIST: Readonly<Record<string, string>> = {
  "packages/cognition/src/seams-evolution-store.ts":
    "Cohesive transactional SEAMS evolution, cross-target supersession, memory-retraction rollback, telemetry/aging governance, and 0-byte Forget store",
  "packages/cognition/src/seams-scope-probe.ts":
    "Cohesive pure Ring-1.5 SEAMS atomic target validation, scope probing, paired policy clamping, cross-model reuse-scope matching, and 3-task replay gate evaluator",
  "apps/daemon/src/services/seams-paired-replay-runner.ts":
    "Cohesive zero-side-effect 3-task draft-level paired replay harness, multi-kind template/knob/tool injection, and serialized Ring-0 shadow tap runner",
  "apps/daemon/src/routes/seams.ts":
    "Cohesive sovereign HTTP route surface for SEAMS probing, autonomous drafting, 3-task paired replay, cross-model verification, aging governance, and zero-SQL guards",
  "apps/daemon/src/runtime/executor-turn-bridge.ts":
    "Cohesive standalone turn-to-ExecutorPort bridge, capability-attenuated tool projection, cross-model failover tool/config rebuild, and S2 trajectory persistence",
  "apps/daemon/src/routes/runtime.ts":
    "Cohesive end-to-end Space runtime turn orchestration, RunBasis commit guard, SSE/detached settlement, and turn telemetry pipeline",
  "apps/daemon/src/s2/resume-runner.ts":
    "Cohesive 2PC S2 fiber approval/revocation continuation, RunBasis verification, live delta reconstruction, and resumed turn telemetry settlement",
  "packages/notes/src/revisions.ts":
    "Single cohesive Note Revisions storage engine: schema, atomic snapshot & taint provenance, LIS diff, mount-gated timeline/restore, and 0-byte Forget/Bot scrubbing",
  "apps/daemon/src/runtime/collaboration-queue.ts":
    "Single cohesive async subtask admission, cooldown, recovery, and live detached-policy drain scheduler",
};

test(`BOUNDARY-1: Source files above ${REVIEWED_LOC_THRESHOLD} LOC require explicit cohesion self-audit`, () => {
  const files = collectSourceFiles();
  assert.ok(files.length >= 12, `Expected full Wave 1 source files, found ${files.length}`);
  const offenders: string[] = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    const lineCount = fs.readFileSync(f, "utf8").split("\n").length;
    if (lineCount > REVIEWED_LOC_THRESHOLD && !COHESIVE_FILE_ALLOWLIST[rel]) {
      offenders.push(
        `${rel}: ${lineCount} lines (> ${REVIEWED_LOC_THRESHOLD}; split cleanly by domain OR justify in COHESIVE_FILE_ALLOWLIST)`,
      );
    }
  }
  assert.deepStrictEqual(offenders, [], `Unreviewed oversized source files:\n${offenders.join("\n")}`);
});

const isForbiddenPackage = isForbiddenWorkspacePackage;

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "else",
  "do",
  "yield",
  "await",
  "new",
]);

/**
 * Strips JS/TS comments and string/template static text (preserving line numbers and keeping
 * `${ ... }` template interpolation expressions as live code) for static global-identifier checks.
 */
function stripCommentsAndStringLiterals(src: string): string {
  const out: string[] = [];
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let i = 0;
  let prevSigToken = "";
  let prevSigChar = "";

  const canStartRegex = (): boolean => {
    if (!prevSigChar && !prevSigToken) return true;
    if (prevSigChar !== "" && "([{:;,=!?&|+-*%^~<>".includes(prevSigChar)) return true;
    return REGEX_PRECEDING_KEYWORDS.has(prevSigToken);
  };

  const pushSpace = (ch: string) => {
    out.push(ch === "\n" ? "\n" : " ");
  };

  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";

    // Line comment
    if (ch === "/" && next === "/") {
      out.push(" ", " ");
      i += 2;
      while (i < src.length && src[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < src.length) {
        if (src[i] === "*" && src[i + 1] === "/") {
          out.push(" ", " ");
          i += 2;
          break;
        }
        pushSpace(src[i]!);
        i++;
      }
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      out.push(" ");
      i++;
      let inClass = false;
      while (i < src.length) {
        const rc = src[i]!;
        if (rc === "\\") {
          pushSpace(rc);
          if (i + 1 < src.length) pushSpace(src[i + 1]!);
          i += 2;
          continue;
        }
        if (rc === "[") inClass = true;
        else if (rc === "]") inClass = false;
        else if (rc === "/" && !inClass) {
          out.push(" ");
          i++;
          while (i < src.length && /[a-z]/i.test(src[i]!)) {
            out.push(" ");
            i++;
          }
          break;
        } else if (rc === "\n") {
          out.push("\n");
          i++;
          break;
        }
        pushSpace(rc);
        i++;
      }
      prevSigChar = "/";
      prevSigToken = "";
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(" ");
      i++;
      while (i < src.length) {
        const sc = src[i]!;
        if (sc === "\\") {
          pushSpace(sc);
          if (i + 1 < src.length) pushSpace(src[i + 1]!);
          i += 2;
          continue;
        }
        pushSpace(sc);
        i++;
        if (sc === quote) break;
      }
      prevSigChar = quote;
      prevSigToken = "";
      continue;
    }

    // Template literal start or continuation after `${ ... }`
    const resumeTemplate =
      ch === "}" &&
      templateBraceDepths.length > 0 &&
      braceDepth === templateBraceDepths[templateBraceDepths.length - 1];
    if (ch === "`" || resumeTemplate) {
      if (resumeTemplate) {
        templateBraceDepths.pop();
        braceDepth--;
        out.push("}");
      } else {
        out.push(" ");
      }
      i++;
      while (i < src.length) {
        const tc = src[i]!;
        if (tc === "\\") {
          pushSpace(tc);
          if (i + 1 < src.length) pushSpace(src[i + 1]!);
          i += 2;
          continue;
        }
        if (tc === "$" && src[i + 1] === "{") {
          out.push(" ", "{");
          i += 2;
          braceDepth++;
          templateBraceDepths.push(braceDepth);
          prevSigChar = "{";
          prevSigToken = "";
          break;
        }
        pushSpace(tc);
        i++;
        if (tc === "`") {
          prevSigChar = "`";
          prevSigToken = "";
          break;
        }
      }
      continue;
    }

    // Postfix/prefix `++` and `--` can never legally precede a regex literal (following `/` is division).
    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out.push(ch, next);
      prevSigToken = `${ch}${next}`;
      prevSigChar = "";
      i += 2;
      continue;
    }

    if (ch === "{") braceDepth++;
    else if (ch === "}" && braceDepth > 0) braceDepth--;

    if (/[A-Za-z0-9_$]/.test(ch)) {
      const start = i;
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i]!)) {
        out.push(src[i]!);
        i++;
      }
      const ident = src.slice(start, i);
      prevSigToken = ident;
      prevSigChar = ident[ident.length - 1] ?? "";
      continue;
    }

    out.push(ch);
    if (!/\s/.test(ch)) {
      prevSigChar = ch;
      prevSigToken = "";
    }
    i++;
  }

  return out.join("");
}

const FORBIDDEN_CONTRACTS_NODE_GLOBALS_RX = /\b(?:Buffer|process|global|require|__dirname|__filename)\b/g;

function findForbiddenContractsNodeGlobals(src: string, relFile: string): string[] {
  const stripped = stripCommentsAndStringLiterals(src);
  const hits: string[] = [];
  stripped.split("\n").forEach((line, idx) => {
    const matches = line.match(FORBIDDEN_CONTRACTS_NODE_GLOBALS_RX);
    if (matches) {
      hits.push(`${relFile}:${idx + 1} referenced forbidden Node global(s): ${[...new Set(matches)].join(", ")}`);
    }
  });
  return hits;
}

test("BOUNDARY-2: Ring-0 (packages/kernel/src) contains ZERO business-domain vocabulary and workspace has ZERO legacy/prohibited deps", () => {
  const kernelFiles = walkTsFiles(path.join(ROOT, "packages", "kernel", "src"));
  assert.ok(kernelFiles.length > 0);
  const forbiddenTerms = [
    /\bnote\b/i,
    /\binvoice\b/i,
    /\bemail\b/i,
    /\bbank\b/i,
    /\bchat\b/i,
    /\bslack\b/i,
    /\bmeeting\b/i,
    /\bcalendar\b/i,
    /\bt3tools\b/i,
    /\bsilanold\b/i,
  ];
  const hits: string[] = [];
  for (const f of kernelFiles) {
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.forEach((line, idx) => {
      for (const rx of forbiddenTerms) {
        if (rx.test(line)) {
          hits.push(`${path.relative(ROOT, f)}:${idx + 1} matched ${rx}`);
        }
      }
    });
  }
  assert.deepStrictEqual(hits, [], `Ring-0 polluted with business/legacy vocabulary:\n${hits.join("\n")}`);

  const pkgManifests = [
    path.join(ROOT, "package.json"),
    path.join(ROOT, "packages", "contracts", "package.json"),
    path.join(ROOT, "packages", "ui", "package.json"),
    path.join(ROOT, "apps", "web", "package.json"),
    path.join(ROOT, "apps", "ui-docs", "package.json"),
  ];
  for (const pkgPath of pkgManifests) {
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const deps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ];
    const relPkg = path.relative(ROOT, pkgPath);
    for (const dep of deps) {
      assert.equal(isForbiddenPackage(dep), false, `Forbidden/excluded dependency in ${relPkg} per TECH_STACK.md §3.2: ${dep}`);
    }
  }

  // Negative self-test: newly mechanized G1 excluded packages must fail closed.
  for (const forbidden of [
    "tldraw",
    "tldraw/editor",
    "@tldraw/editor",
    "@tldraw/tldraw",
    "yjs",
    "yjs/dist",
    "expr-eval",
    "filtrex",
    "mathjs",
    "elkjs",
    "react-grid-layout",
    "@blocksuite/store",
    "sqlite-vec",
    "@anthropic-ai/claude-agent-sdk",
    "@openai/codex-sdk",
    "@openai/codex",
    "@blocknote/core",
  ]) {
    assert.equal(isForbiddenPackage(forbidden), true, `BOUNDARY-2 must reject forbidden package '${forbidden}'`);
  }
  assert.equal(isForbiddenPackage("zod"), false);
  assert.equal(isForbiddenPackage("@silan/contracts"), false);
});

function checkBoundary3File(absFile: string, src: string, rootDir = ROOT): string[] {
  const sourceLayer = detectLayer(absFile, rootDir);
  if (!sourceLayer || !(sourceLayer in LAYER_RANK)) return [];
  const sourceRank = LAYER_RANK[sourceLayer];
  const relFile = path.relative(rootDir, absFile).split(path.sep).join("/");
  const violations: string[] = [];

  const { deps, parseErrors } = extractModuleDependencies(absFile, src);
  if (parseErrors.length > 0) {
    violations.push(`${relFile} (${sourceLayer}) failed AST import parse: ${parseErrors[0]}`);
    return violations;
  }

  for (const dep of deps) {
    const { spec } = dep;
    if (isForbiddenPackage(spec)) {
      violations.push(`${relFile} imported forbidden/excluded package '${spec}'`);
      continue;
    }

    const bareLayer = resolveBareWorkspaceLayer(spec);
    if (spec.startsWith(".") || bareLayer) {
      const resolvedAbs = bareLayer ? null : path.resolve(path.dirname(absFile), spec);
      const targetLayer = bareLayer ?? detectLayer(resolvedAbs!, rootDir);
      if (!targetLayer) {
        const configErr = validateControlledPureJsonConfigImport({
          relFile,
          absFile,
          sourceLayer,
          dep,
          resolvedAbs: resolvedAbs!,
          rootDir,
        });
        if (configErr) violations.push(configErr);
        continue;
      }
      if (!(targetLayer in LAYER_RANK)) {
        violations.push(`${relFile} imported unknown layer '${targetLayer}' via '${spec}'`);
        continue;
      }
      const targetRank = LAYER_RANK[targetLayer];
      if (targetLayer !== sourceLayer && targetRank >= sourceRank) {
        violations.push(
          `${relFile} (${sourceLayer}, rank ${sourceRank}) violated one-way DAG by importing ${targetLayer} (rank ${targetRank}) via '${spec}'`,
        );
      }
      if (sourceLayer === "packages/vm" && targetLayer !== "packages/vm" && targetLayer !== "packages/kernel") {
        violations.push(`${relFile} (packages/vm) may only depend on packages/kernel, found '${spec}'`);
      }
      if (sourceLayer === "packages/contracts" && targetLayer !== "packages/contracts") {
        violations.push(`${relFile} (packages/contracts) must remain standalone (no internal ring import '${spec}')`);
      }
      if (sourceLayer === "packages/ui" && targetLayer !== "packages/ui") {
        violations.push(`${relFile} (packages/ui) must remain pure standalone UI (no internal package/app import '${spec}')`);
      }
      if (sourceLayer === "apps/ui-docs" && targetLayer !== "apps/ui-docs" && targetLayer !== "packages/ui" && targetLayer !== "packages/contracts") {
        violations.push(`${relFile} (apps/ui-docs) may only depend on packages/ui or packages/contracts, found '${spec}'`);
      }
      continue;
    }

    // Bare specifiers (node:* built-ins or external npm packages)
    if (sourceLayer === "packages/kernel" || sourceLayer === "packages/vm") {
      if (!spec.startsWith("node:")) {
        violations.push(`${relFile} (${sourceLayer}) has forbidden external npm dependency '${spec}'`);
      }
    }

    if (sourceLayer === "packages/contracts") {
      if (spec !== "zod" && !spec.startsWith("zod/")) {
        violations.push(`${relFile} (packages/contracts) may only import 'zod', found '${spec}'`);
      }
    }

    if (sourceLayer === "packages/cognition" || sourceLayer === "packages/memory") {
      if (/^node:(fs|http|https|net|dgram|child_process)(\/|$)/.test(spec)) {
        violations.push(`${relFile} (${sourceLayer}) bypassed Ring-0 E with direct import '${spec}'`);
      }
    }

    if (sourceLayer === "apps/web" || sourceLayer === "packages/ui" || sourceLayer === "apps/ui-docs") {
      if (isNodeBuiltin(spec)) {
        violations.push(`${relFile} (${sourceLayer}) must remain browser-pure Ring-2 (found Node builtin '${spec}')`);
      }
    }
  }

  if (sourceLayer === "packages/contracts") {
    violations.push(...findForbiddenContractsNodeGlobals(src, relFile));
  }

  return violations;
}

test("BOUNDARY-3: Strict one-way DAG (kernel -> vm -> contracts -> secrets -> memory -> notes -> cognition -> ports -> apps/daemon) & Ring-0/1 zero npm deps", () => {
  const files = collectSourceFiles();
  const violations: string[] = [];

  for (const f of files) {
    violations.push(...checkBoundary3File(f, fs.readFileSync(f, "utf8")));
  }

  // Discriminative positive & negative checks for controlled static pure-JSON config imports
  const cognitionFile = path.join(ROOT, "packages", "cognition", "src", "s2-aci.ts");
  const daemonFile = path.join(ROOT, "apps", "daemon", "src", "runtime", "tools.ts");
  const kernelFile = path.join(ROOT, "packages", "kernel", "src", "index.ts");
  const vmFile = path.join(ROOT, "packages", "vm", "src", "index.ts");
  const portsFile = path.join(ROOT, "packages", "ports", "src", "model", "model-catalog.ts");

  for (const [probeFile, snippet] of [
    [cognitionFile, `import a from "../../../config/s2/tool-catalog.json" with { type: "json" };`],
    [cognitionFile, `import b from "../../../config/s2/prompt-fragments.json" with { type: "json" };`],
    [daemonFile, `import c from "../../../../config/turn-tools.json" with { type: "json" };`],
  ] as const) {
    assert.deepStrictEqual(
      checkBoundary3File(probeFile, snippet),
      [],
      `BOUNDARY-3 must allow controlled static JSON config import: ${snippet}`,
    );
  }

  const forbiddenConfigCases: ReadonlyArray<readonly [string, string, string]> = [
    ["unlisted config/s2/harness-policy.json", daemonFile, `import x from "../../../../config/s2/harness-policy.json" with { type: "json" };`],
    ["unlisted config/models/model-catalog.json", portsFile, `import x from "../../../../config/models/model-catalog.json" with { type: "json" };`],
    ["cross-layer cognition -> daemon turn-tools.json", cognitionFile, `import x from "../../../config/turn-tools.json" with { type: "json" };`],
    ["cross-layer daemon -> cognition tool-catalog.json", daemonFile, `import x from "../../../../config/s2/tool-catalog.json" with { type: "json" };`],
    ["Ring-0 kernel -> config JSON", kernelFile, `import x from "../../../config/s2/tool-catalog.json" with { type: "json" };`],
    ["Ring-1 vm -> config JSON", vmFile, `import x from "../../../config/turn-tools.json" with { type: "json" };`],
    ["missing with { type: 'json' }", daemonFile, `import x from "../../../../config/turn-tools.json";`],
    ["deprecated assert { type: 'json' }", daemonFile, `import x from "../../../../config/turn-tools.json" assert { type: "json" };`],
    ["comment-spoofed assert clause", daemonFile, `import x from "../../../../config/turn-tools.json" /* with */ assert { type: "json" };`],
    ["extra import attribute", daemonFile, `import x from "../../../../config/turn-tools.json" with { type: "json", mode: "raw" };`],
    ["side-effect config JSON import", daemonFile, `import "../../../../config/turn-tools.json" with { type: "json" };`],
    ["type-only config JSON import", daemonFile, `import type x from "../../../../config/turn-tools.json" with { type: "json" };`],
    ["re-export config JSON", daemonFile, `export { default } from "../../../../config/turn-tools.json" with { type: "json" };`],
    ["dynamic import() with json attribute", daemonFile, `export const load = () => import("../../../../config/turn-tools.json", { with: { type: "json" } });`],
    ["require() config JSON", daemonFile, `const x = require("../../../../config/turn-tools.json");`],
    ["TS import = require() config JSON", daemonFile, `import x = require("../../../../config/turn-tools.json");`],
    ["wrong relative path depth", cognitionFile, `import x from "../../config/s2/tool-catalog.json" with { type: "json" };`],
    ["non-canonical config traversal", daemonFile, `import x from "../../../../config/s2/../turn-tools.json" with { type: "json" };`],
    ["query-suffixed json specifier", daemonFile, `import x from "../../../../config/turn-tools.json?raw" with { type: "json" };`],
    ["preserved cognition -> node:fs ban", cognitionFile, `import fs from "node:fs";`],
    ["preserved upward DAG violation", cognitionFile, `import { x } from "../../ports/src/index.ts";`],
    ["preserved Ring-0 external npm ban", kernelFile, `import { z } from "zod";`],
  ];
  for (const [label, probeFile, snippet] of forbiddenConfigCases) {
    assert.ok(
      checkBoundary3File(probeFile, snippet).length > 0,
      `BOUNDARY-3 must reject ${label}: ${snippet}`,
    );
  }

  // Temp-root fixture checks: malformed non-pure JSON and symlinked config files must fail closed.
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-boundary3-json-"));
  try {
    const tmpDaemonFile = path.join(tmpRoot, "apps", "daemon", "src", "runtime", "tools.ts");
    const tmpCfgDir = path.join(tmpRoot, "config");
    fs.mkdirSync(path.dirname(tmpDaemonFile), { recursive: true });
    fs.mkdirSync(tmpCfgDir, { recursive: true });
    const tmpTarget = path.join(tmpCfgDir, "turn-tools.json");
    const snippet = `import x from "../../../../config/turn-tools.json" with { type: "json" };`;

    fs.writeFileSync(tmpTarget, `// comment makes this non-pure JSON\n{"schemaVersion": 1}\n`, "utf8");
    assert.ok(
      checkBoundary3File(tmpDaemonFile, snippet, tmpRoot).length > 0,
      "BOUNDARY-3 must reject malformed / non-pure JSON config file",
    );

    const externalTarget = path.join(tmpRoot, "outside.json");
    fs.writeFileSync(externalTarget, `{"schemaVersion": 1}`, "utf8");
    fs.rmSync(tmpTarget);
    fs.symlinkSync(externalTarget, tmpTarget);
    assert.ok(
      checkBoundary3File(tmpDaemonFile, snippet, tmpRoot).length > 0,
      "BOUNDARY-3 must reject symlinked config JSON asset",
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // Negative & positive self-tests for packages/contracts browser-safety Node-global check
  for (const badSnippet of [
    `export const n = (s: string) => Buffer.byteLength(s, "utf8");`,
    `export const env = process.env;`,
    `export const g = global;`,
    `export const m = require("node:fs");`,
    `export const d = __dirname;`,
    `export const f = __filename;`,
    "export const t = `${Buffer.byteLength('abc')}`;",
    `const rx = /["'\`]/; export const b = Buffer.from("x");`,
    `export const inc = (a: number, b: number) => { const q = a++ / b; return Buffer.from(String(q)); };`,
    `export const dec = (a: number, b: number) => { const q = a-- / b; return process.env; };`,
  ]) {
    assert.ok(
      findForbiddenContractsNodeGlobals(badSnippet, "probe.ts").length > 0,
      `BOUNDARY-3 must reject Node global in snippet: ${badSnippet}`,
    );
  }
  const safeSnippet = [
    `// Buffer process global require __dirname __filename`,
    `/* Buffer.byteLength process.env global */`,
    `export const ALLOWLIST = ["Buffer", "process", "global", "require", "__dirname", "__filename"] as const;`,
    `export const TPL = \`plain Buffer process text\`;`,
    `export const DIV = (a: number, b: number) => a / b + ("Buffer".length);`,
  ].join("\n");
  assert.deepStrictEqual(
    findForbiddenContractsNodeGlobals(safeSnippet, "safe.ts"),
    [],
    "BOUNDARY-3 must allow Node-global words inside comments and string literals",
  );

  assert.deepStrictEqual(violations, [], `Architecture boundary violations detected:\n${violations.join("\n")}`);
});

test("BOUNDARY-4: Core contracts (packages/contracts/src) stay domain-neutral (no hardcoded build-tool shell commands)", () => {
  const contractFiles = walkTsFiles(path.join(ROOT, "packages", "contracts", "src"));
  assert.ok(contractFiles.length > 0);
  const hardcodedBuildCmds = [
    /["'`]\s*npx\s+tsc\b/i,
    /["'`]\s*npm\s+(?:test|run\s)/i,
    /["'`]\s*cargo\s+test\b/i,
    /["'`]\s*pytest\b/i,
    /["'`]\s*go\s+test\b/i,
    /["'`]\s*(?:mvn|gradle)\s+test\b/i,
  ];
  const hits: string[] = [];
  for (const f of contractFiles) {
    const stripped = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/\/\/[^\n]*/g, "");
    const lines = stripped.split("\n");
    lines.forEach((line, idx) => {
      for (const rx of hardcodedBuildCmds) {
        if (rx.test(line)) {
          hits.push(`${path.relative(ROOT, f)}:${idx + 1} matched ${rx}`);
        }
      }
    });
  }
  assert.deepStrictEqual(
    hits,
    [],
    `Core contracts must stay domain-neutral (no hardcoded build-tool commands):\n${hits.join("\n")}`,
  );
});

const FORBIDDEN_UI_KIT_PACKAGES = [
  "zustand",
  "@tanstack/react-query",
  "hono",
  "ws",
] as const;

const FORBIDDEN_UI_KIT_PATH_FRAGMENTS = [
  "silanClient",
  "apps/web",
  "@/api/",
  "@/stores/",
  "@/hooks/",
] as const;

function checkUiKitSpecifier(spec: string, fromFile: string): string | null {
  const rel = path.relative(ROOT, fromFile);
  if (isNodeBuiltin(spec)) {
    return `${rel} imported Node builtin '${spec}'`;
  }
  if (
    FORBIDDEN_UI_KIT_PACKAGES.some((bad) => spec === bad || spec.startsWith(`${bad}/`)) ||
    FORBIDDEN_UI_KIT_PATH_FRAGMENTS.some((frag) => spec.includes(frag))
  ) {
    return `${rel} imported forbidden app/state/backend dependency '${spec}'`;
  }
  if (spec.startsWith(".")) {
    const targetLayer = detectLayer(path.resolve(path.dirname(fromFile), spec));
    if (targetLayer !== "packages/ui") {
      return `${rel} escaped packages/ui boundary via '${spec}' (resolved layer: ${targetLayer ?? "outside"})`;
    }
  }
  return null;
}

test("BOUNDARY-UI: packages/ui/src remains 100% pure Props-Only UI (0 apps/web, zustand, react-query, silanClient, Node builtins, or backend rings)", () => {
  const uiDir = path.join(ROOT, "packages", "ui", "src");
  const uiFiles = walkTsFiles(uiDir);
  const violations: string[] = [];

  for (const f of uiFiles) {
    const src = fs.readFileSync(f, "utf8");
    const specs = extractModuleSpecifiers(src, f);
    for (const spec of specs) {
      const err = checkUiKitSpecifier(spec, f);
      if (err) violations.push(err);
    }
  }

  // Negative extractor & anti-regression checks: verify forbidden imports fail closed
  const probeFile = path.join(uiDir, "index.ts");
  for (const badSpec of [
    "zustand",
    "zustand/react",
    "@tanstack/react-query",
    "node:fs",
    "fs",
    "@/api/silanClient",
    "../../../apps/web/src/App.tsx",
    "../../kernel/src/index.ts",
    "../../contracts/src/index.ts",
  ]) {
    assert.ok(
      checkUiKitSpecifier(badSpec, probeFile) !== null,
      `BOUNDARY-UI must reject forbidden specifier '${badSpec}'`,
    );
  }
  assert.equal(checkUiKitSpecifier("./primitives/Button.tsx", probeFile), null);
  assert.equal(checkUiKitSpecifier("@phosphor-icons/react/dist/csr/ArrowsClockwise", probeFile), null);

  const extracted = extractModuleSpecifiers(`import "@silan/ui/ai";\nimport { ok } from "./ok.ts";\nimport "fs";\nimport { b } from "./b.ts";`);
  assert.ok(extracted.includes("@silan/ui/ai"), "extractModuleSpecifiers must capture side-effect @silan/ui/ai");
  assert.ok(extracted.includes("fs"), "extractModuleSpecifiers must capture unprefixed Node builtin fs");
  assert.deepStrictEqual(violations, [], `Pure @silan/ui boundary violations:\n${violations.join("\n")}`);
});

test("BOUNDARY-ROUTE-NO-SQL: HTTP routes (apps/daemon/src/routes/**) execute ZERO raw SQL and never touch raw DB handles", () => {
  const routesDir = path.join(ROOT, "apps", "daemon", "src", "routes");
  const routeFiles = walkTsFiles(routesDir);
  assert.ok(routeFiles.length >= 20, `Expected daemon route files under ${routesDir}, found ${routeFiles.length}`);

  const forbiddenSqlPatterns: ReadonlyArray<{ label: string; rx: RegExp }> = [
    { label: ".prepare(", rx: /\.prepare\s*\(/ },
    { label: ".exec(", rx: /\.exec\s*\(/ },
    { label: "node:sqlite", rx: /["']node:sqlite["']/ },
    { label: "DatabaseSync", rx: /\bDatabaseSync\b/ },
    { label: ".getDatabase(", rx: /\.getDatabase\s*\(/ },
    { label: "bracket DB access", rx: /\[\s*["'`](?:getDatabase|prepare|exec)["'`]\s*\]/ },
  ];
  const forbiddenRawDepsRx =
    /\b(?:DaemonRouterDeps|DaemonDeps|StorageCoreDeps|MemoryWikiDeps|NotesDeps|ConnectorsDeps|DaemonStore|MemoryProjectionStore|NoteStore|CommitmentStore|ImePairingService)\b/;
  const hits: string[] = [];

  for (const f of routeFiles) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    const stripped = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/\/\/[^\n]*/g, "");
    const lines = stripped.split("\n");
    lines.forEach((line, idx) => {
      for (const { label, rx } of forbiddenSqlPatterns) {
        if (rx.test(line)) {
          hits.push(`${rel}:${idx + 1} forbidden raw SQL / DB handle pattern '${label}'`);
        }
      }
      if (rel !== "apps/daemon/src/routes/index.ts" && forbiddenRawDepsRx.test(line)) {
        hits.push(`${rel}:${idx + 1} ordinary route imported raw-DB deps slice (${line.trim()})`);
      }
    });
  }

  assert.deepStrictEqual(
    hits,
    [],
    `Route layer SQL / raw-DB boundary violations detected:\n${hits.join("\n")}`,
  );
});
