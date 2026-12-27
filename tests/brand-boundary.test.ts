import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const IGNORED_NAMES = new Set(["node_modules", "dist", "coverage", ".silan", ".DS_Store"]);

const RETAINED_LOGO_SVGS = [
  "packages/ui/logo/silan-logo-cobalt.svg",
  "packages/ui/logo/silan-logo-quarter-glass.svg",
  "packages/ui/logo/silan-logo-mono.svg",
  "apps/web/public/favicon.svg",
] as const;

const RETAINED_LOGO_BINS: ReadonlyArray<readonly [string, string]> = [
  ["apps/web/public/favicon.ico", "00000100"],
  ["apps/web/public/apple-touch-icon.png", "89504e470d0a1a0a"],
];

const RETAINED_FRONTEND_FILES = new Set<string>([
  ...RETAINED_LOGO_SVGS,
  ...RETAINED_LOGO_BINS.map(([rel]) => rel),
]);

function isIgnoredEntry(name: string): boolean {
  return IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.");
}

function walkMatchingFiles(
  dir: string,
  exts: ReadonlySet<string> | null,
  opts: { allowMissingDir?: boolean; out?: string[] } = {},
): string[] {
  const out = opts.out ?? [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).sort();
  } catch (err) {
    if (opts.allowMissingDir && (err as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw err;
  }
  for (const name of entries) {
    if (isIgnoredEntry(name)) continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) {
      if (exts === null) out.push(full);
      continue;
    }
    if (st.isDirectory()) {
      walkMatchingFiles(full, exts, { allowMissingDir: false, out });
    } else if (st.isFile() && (exts === null || exts.has(path.extname(full)))) {
      out.push(full);
    }
  }
  return out;
}

test("BOUNDARY-5: Active design/product docs, retained logos, CLI, plans, S2 assets and any reappearing UI/prototype sources contain ZERO banned legacy brand terms (BRAND_GUIDELINES.md §5)", () => {
  const activeDirs: Record<string, string[]> = {
    "packages/ui/logo": [".svg"],
    "apps/web/public": [".svg"],
    "apps/cli/src": [".ts"],
    "docs/design": [".md"],
    "docs/product": [".md"],
    "config/s2": [".md", ".json"],
  };
  const retiredDirs: Record<string, string[]> = {
    "packages/ui/src": [".ts", ".tsx", ".css"],
    "apps/web/src": [".ts", ".tsx", ".css"],
    "apps/ui-docs/src": [".ts", ".tsx", ".css"],
    "docs/design/prototypes": [".html"],
    "docs/plans": [".md"],
    "docs/archive/plans": [".md"],
  };

  const targetSet = new Set<string>();
  for (const [dir, extensions] of Object.entries(activeDirs)) {
    const files = walkMatchingFiles(path.join(ROOT, dir), new Set(extensions));
    assert.ok(files.length > 0, `No active brand targets in ${dir}`);
    for (const file of files) targetSet.add(file);
  }
  // Retired frontend/prototype dirs may be absent on a clean checkout, but any reappearing source MUST be scanned (zero exemptions).
  for (const [dir, extensions] of Object.entries(retiredDirs)) {
    const files = walkMatchingFiles(path.join(ROOT, dir), new Set(extensions), { allowMissingDir: true });
    for (const file of files) targetSet.add(file);
  }

  for (const logoRel of RETAINED_LOGO_SVGS) {
    assert.ok(targetSet.has(path.join(ROOT, logoRel)), `Missing retained Silan logo target: ${logoRel}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "docs/brand/BRAND_GUIDELINES.md")), "Missing active brand doc: docs/brand/BRAND_GUIDELINES.md");
  for (const rel of ["docs/design/DESIGN_SYSTEM.md", "docs/product/JOURNEYS.md", "docs/product/NOW.md"]) {
    assert.ok(targetSet.has(path.join(ROOT, rel)), `Missing required active design/product doc: ${rel}`);
  }
  for (const name of ["PRODUCT_DIRECTION.md", "DEV_WORKFLOW.md", "RELEASE.md", "architecture/ARCHITECTURE.md", "architecture/ROADMAP.md"]) {
    targetSet.add(path.join(ROOT, "docs", name));
  }
  for (const rootDoc of ["PRODUCT.md", "DESIGN.md"]) {
    if (fs.existsSync(path.join(ROOT, rootDoc))) {
      targetSet.add(path.join(ROOT, rootDoc));
    }
  }

  const targets = [...targetSet].sort();
  assert.ok(targets.length >= 10, `Expected active brand/CLI/plan/logo files, found ${targets.length}`);

  const rx = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");
  const hits: string[] = [];

  for (const absPath of targets) {
    const rel = path.relative(ROOT, absPath).split(path.sep).join("/");
    const lines = fs.readFileSync(absPath, "utf8").split("\n");
    lines.forEach((line, idx) => {
      const matches = line.match(rx);
      if (matches) {
        hits.push(`${rel}:${idx + 1} matched [${[...new Set(matches)].join(", ")}]`);
      }
    });
  }

  assert.deepStrictEqual(
    hits,
    [],
    `Banned legacy brand terms detected (see docs/brand/BRAND_GUIDELINES.md §5):\n${hits.join("\n")}`,
  );
});

test("BOUNDARY-FRONTEND-RESET: Retained Silan logos stay standalone and any reappearing frontend files require package manifests", () => {
  for (const rel of RETAINED_LOGO_SVGS) {
    const abs = path.join(ROOT, rel);
    const st = fs.lstatSync(abs);
    assert.ok(!st.isSymbolicLink() && st.isFile(), `Invalid retained SVG logo: ${rel}`);
    const svg = fs.readFileSync(abs, "utf8");
    assert.ok(svg.includes("<svg") && svg.includes("</svg>"), `Malformed SVG logo: ${rel}`);
    assert.doesNotMatch(
      svg,
      /<script|\bimport\s+["']|from\s+["']react|var\(--/i,
      `Retained logo must stay standalone zero-dep SVG: ${rel}`,
    );
  }
  for (const [rel, magicHex] of RETAINED_LOGO_BINS) {
    const abs = path.join(ROOT, rel);
    const st = fs.lstatSync(abs);
    assert.ok(!st.isSymbolicLink() && st.isFile(), `Invalid retained binary logo: ${rel}`);
    const head = fs.readFileSync(abs).subarray(0, magicHex.length / 2).toString("hex");
    assert.equal(head, magicHex, `Unexpected binary header for ${rel}`);
  }

  for (const dir of ["packages/ui", "apps/web", "apps/ui-docs"] as const) {
    const files = walkMatchingFiles(path.join(ROOT, dir), null, { allowMissingDir: true })
      .map((abs) => path.relative(ROOT, abs).split(path.sep).join("/"))
      .filter((rel) => !RETAINED_FRONTEND_FILES.has(rel));
    if (files.length === 0) continue;
    assert.ok(
      fs.existsSync(path.join(ROOT, dir, "package.json")) && fs.existsSync(path.join(ROOT, dir, "package-lock.json")),
      `Unmanaged frontend files in ${dir} (${files.length}, e.g. ${files.slice(0, 3).join(", ")}) require both package.json and package-lock.json so CI checks them`,
    );
  }
});
