import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// Historical pre-v0.4 prototype archived for reference only
const ARCHIVED_PROTOTYPE_EXCLUSIONS = new Set(["docs/design/prototypes/silan-os-v2.html"]);

function walkMatchingFiles(dir: string, exts: ReadonlySet<string>, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) {
      walkMatchingFiles(full, exts, out);
    } else if (st.isFile() && exts.has(path.extname(full))) {
      out.push(full);
    }
  }
  return out;
}

test("BOUNDARY-5: Active UI, CLI, contracts, plans, prototypes and S2 assets contain ZERO banned legacy brand terms (BRAND_GUIDELINES.md §5)", () => {
  const activeDirs: Record<string, string[]> = {
    "packages/ui/src": [".ts", ".tsx", ".css"],
    "apps/web/src": [".ts", ".tsx", ".css"],
    "apps/ui-docs/src": [".ts", ".tsx", ".css"],
    "apps/cli/src": [".ts"],
    "docs/plans": [".md"],
    "docs/archive/plans": [".md"],
    "docs/product": [".md"],
    "docs/design/prototypes": [".html"],
    "config/s2": [".md", ".json"],
  };
  const targets = Object.entries(activeDirs).flatMap(([dir, extensions]) => {
    const files = walkMatchingFiles(path.join(ROOT, dir), new Set(extensions)).filter((file) => {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      return !ARCHIVED_PROTOTYPE_EXCLUSIONS.has(rel);
    });
    assert.ok(files.length > 0, `No active brand targets in ${dir}`);
    return files;
  });
  assert.ok(targets.length >= 10, `Expected active UI/CLI/plan/prototype files, found ${targets.length}`);

  for (const name of ["JOURNEYS.md", "NOW.md"]) {
    assert.ok(targets.includes(path.join(ROOT, "docs/product", name)), `Missing product contract: ${name}`);
  }
  for (const name of ["PRODUCT_DIRECTION.md", "DEV_WORKFLOW.md", "architecture/ARCHITECTURE.md", "architecture/ROADMAP.md"]) {
    targets.push(path.join(ROOT, "docs", name));
  }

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
