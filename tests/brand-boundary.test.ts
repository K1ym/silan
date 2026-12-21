import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// Canonical banned legacy terms from docs/brand/BRAND_GUIDELINES.md §5
const BANNED_BRAND_TERMS: ReadonlyArray<string> = [
  "活笔记",
  "活对象",
  "活剧本",
  "活文件夹",
  "待拍板",
  "拍板",
  "实名溯源",
  "隐私掌控",
  "分身委派",
  "剧本",
  "擦除",
  "旁注提醒",
  "多 AI 中继",
  "做完了",
  "没做成",
  "张总",
  "陈总",
  "渠道返点",
  "被欠着",
  "我欠别人",
  "别人欠我",
];

// Historical pre-v0.4 prototype archived for reference only
const ARCHIVED_PROTOTYPE_EXCLUSIONS = new Set(["docs/design/prototypes/silan-os-v2.html"]);

function walkMatchingFiles(dir: string, exts: ReadonlySet<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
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

test("BOUNDARY-5: Active UI, CLI, plans & v0.4 prototypes contain ZERO banned legacy brand terms (BRAND_GUIDELINES.md §5)", () => {
  const targets = [
    ...walkMatchingFiles(path.join(ROOT, "packages", "ui", "src"), new Set([".ts", ".tsx", ".css"])),
    ...walkMatchingFiles(path.join(ROOT, "apps", "web", "src"), new Set([".ts", ".tsx", ".css"])),
    ...walkMatchingFiles(path.join(ROOT, "apps", "ui-docs", "src"), new Set([".ts", ".tsx", ".css"])),
    ...walkMatchingFiles(path.join(ROOT, "apps", "cli", "src"), new Set([".ts"])),
    ...walkMatchingFiles(path.join(ROOT, "docs", "plans"), new Set([".md"])),
    ...walkMatchingFiles(path.join(ROOT, "docs", "design", "prototypes"), new Set([".html"])),
    ...walkMatchingFiles(path.join(ROOT, "config", "s2"), new Set([".md", ".json"])),
  ].filter((absPath) => {
    const rel = path.relative(ROOT, absPath).split(path.sep).join("/");
    return !ARCHIVED_PROTOTYPE_EXCLUSIONS.has(rel);
  });

  assert.ok(targets.length >= 10, `Expected active UI/CLI/plan/prototype files, found ${targets.length}`);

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
