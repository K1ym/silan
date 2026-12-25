import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8");
const contents = (name: string) => read(name).replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, "");
const entryPoints = [
  "AGENTS.md", "README.md", "README.zh-CN.md",
  "docs/PRODUCT_DIRECTION.md", "docs/DEV_WORKFLOW.md",
  "docs/brand/BRAND_GUIDELINES.md", "docs/design/DESIGN_SYSTEM.md",
  "docs/product/JOURNEYS.md", "docs/product/NOW.md",
  "docs/architecture/ROADMAP.md", "docs/architecture/ARCHITECTURE.md",
  "docs/plans/agentic-os.md", "docs/plans/authorization-journey.md",
  "docs/archive/README.md", "docs/research/execution-recovery.md",
  "docs/research/memory-v2-personal-wiki-research.md",
  "docs/research/v055-craft-canvas-surface-oss-research.md",
];

function hasTarget(name: string, fragment: string): boolean {
  if (!fs.existsSync(path.join(root, name))) return false;
  if (!fragment) return true;
  const lines = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (lines) {
    const start = Number(lines[1]), end = Number(lines[2] ?? start);
    return start >= 1 && start <= end && end <= read(name).trimEnd().split("\n").length;
  }
  const body = contents(name);
  if (body.includes(`id="${fragment}"`)) return true;
  for (const [, heading] of body.matchAll(/^#{1,6} (.+)$/gm)) {
    const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-");
    if (slug === fragment) return true;
  }
  return false;
}

test("Documentation entry points, local Markdown links and archive index resolve", () => {
  const docs = new Set(entryPoints);
  if (fs.existsSync(path.join(root, "apps/web/README.md"))) docs.add("apps/web/README.md");
  for (const dir of ["architecture", "archive", "brand", "design", "plans", "product"]) {
    for (const file of fs.readdirSync(path.join(root, "docs", dir), { recursive: true, encoding: "utf8" })) {
      if (file.endsWith(".md")) docs.add(path.posix.join("docs", dir, file));
    }
  }
  const broken: string[] = [];
  const index = contents("docs/archive/README.md");
  let count = 0;
  for (const name of docs) {
    if (name.startsWith("docs/archive/") && name !== "docs/archive/README.md") {
      assert.ok(index.includes(`](${name.slice("docs/archive/".length)})`), `Unindexed archive: ${name}`);
    }
    // Inline Markdown links only. Historical commands and external URLs are not live references.
    for (const [, href] of contents(name).replace(/`[^`\n]*`/g, "code").matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z]+:|\/\/)/i.test(href)) continue;
      const [location, fragment = ""] = decodeURIComponent(href).split("#");
      const target = location ? path.posix.join(path.posix.dirname(name), location) : name;
      count++;
      if (target.startsWith("../") || !hasTarget(target, fragment)) broken.push(`${name} → ${href}`);
    }
  }
  console.log(`${docs.size} documents, ${count} local references`);
  assert.deepEqual(broken, []);
});

test("Feature map keeps numbered rows, states and evidence intact", () => {
  const map = read("docs/architecture/FEATURE_MAP.md");
  const ids = new Set<string>();
  for (const line of map.split("\n").filter(line => line.startsWith("| `F-"))) {
    const cells = line.split("|").slice(1, -1).map(cell => cell.trim());
    const [id, , , , , , state, evidence] = cells;
    assert.equal(cells.length, 8, id);
    assert.match(id, /^`F-\d{2}\.\d{2}`$/);
    assert.ok(!ids.has(id), `Duplicate: ${id}`);
    ids.add(id);
    assert.match(state, /^`\[[x~ ⏸]\]`/u, id);
    assert.ok(evidence && evidence !== "—", `Missing evidence or acceptance condition: ${id}`);
  }
  const domains = [...map.matchAll(/^\| \*\*`(F-\d{2})`[^|]*\| (\d+) \|/gm)];
  assert.equal(domains.length, 9, "Reconcile feature domains with the overview");
  for (const [, domain, total] of domains) {
    const count = [...ids].filter(id => id.startsWith("`" + domain + ".")).length;
    assert.equal(count, Number(total), domain);
  }
  assert.equal(ids.size, 63, "Reconcile feature additions or removals with the overview");
  assert.ok(map.includes(`| **合计** | **${ids.size}** |`));
});
