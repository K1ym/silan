import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import test from "node:test";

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

function extractModuleSpecifiers(src: string): string[] {
  const specs: string[] = [];
  // 1. Side-effect imports only (cannot swallow a following named import)
  const sideEffectRx = /(?:^|[;\n])\s*import\s+["']([^"']+)["']/gm;
  for (const m of src.matchAll(sideEffectRx)) {
    if (m[1]) specs.push(m[1]);
  }
  // 2. Named / default / namespace / re-export `from` statements (statement-bounded)
  const fromRx = /(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^"'`;\n]|(?:\n(?!\s*(?:import|export)\b)))*?\bfrom\s+["']([^"']+)["']/gm;
  for (const m of src.matchAll(fromRx)) {
    if (m[1]) specs.push(m[1]);
  }
  // 3. Dynamic import() / require()
  const dynamicRx = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of src.matchAll(dynamicRx)) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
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

function detectLayer(absPath: string): string | null {
  const rel = path.relative(ROOT, absPath).split(path.sep).join("/");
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
  // Example: "packages/contracts/src/foo.ts": "Single cohesive declarative schema catalog",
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

const FORBIDDEN_PACKAGE_EXACT = new Set([
  "@anthropic-ai/claude-agent-sdk",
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
]);
const FORBIDDEN_PACKAGE_PREFIXES = [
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
] as const;

function isForbiddenPackage(spec: string): boolean {
  if (FORBIDDEN_PACKAGE_EXACT.has(spec)) return true;
  return FORBIDDEN_PACKAGE_PREFIXES.some((prefix) => spec.startsWith(prefix));
}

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
    "@blocknote/core",
  ]) {
    assert.equal(isForbiddenPackage(forbidden), true, `BOUNDARY-2 must reject forbidden package '${forbidden}'`);
  }
  assert.equal(isForbiddenPackage("zod"), false);
  assert.equal(isForbiddenPackage("@silan/contracts"), false);
});

test("BOUNDARY-3: Strict one-way DAG (kernel -> vm -> contracts -> secrets -> memory -> notes -> cognition -> ports -> apps/daemon) & Ring-0/1 zero npm deps", () => {
  const files = collectSourceFiles();
  const violations: string[] = [];

  for (const f of files) {
    const sourceLayer = detectLayer(f);
    if (!sourceLayer || !(sourceLayer in LAYER_RANK)) continue;
    const sourceRank = LAYER_RANK[sourceLayer];
    const relFile = path.relative(ROOT, f);
    const src = fs.readFileSync(f, "utf8");
    const specs = extractModuleSpecifiers(src);

    for (const spec of specs) {
      if (isForbiddenPackage(spec)) {
        violations.push(`${relFile} imported forbidden/excluded package '${spec}'`);
        continue;
      }

      const bareLayer = resolveBareWorkspaceLayer(spec);
      if (spec.startsWith(".") || bareLayer) {
        const targetLayer = bareLayer ?? detectLayer(path.resolve(path.dirname(f), spec));
        if (!targetLayer) {
          violations.push(
            `${relFile} (${sourceLayer}) used relative import resolving outside packages/apps: '${spec}'`,
          );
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
    const specs = extractModuleSpecifiers(src);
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
