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
]);
const FORBIDDEN_PACKAGE_PREFIXES = [
  "@t3tools/",
  "@blocknote/",
  "@anthropic-ai/claude-agent-sdk/",
  "arctic/",
  "ical.js/",
  "trufflehog/",
  "vaul/",
] as const;

function isForbiddenPackage(spec: string): boolean {
  if (FORBIDDEN_PACKAGE_EXACT.has(spec)) return true;
  return FORBIDDEN_PACKAGE_PREFIXES.some((prefix) => spec.startsWith(prefix));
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
  }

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
