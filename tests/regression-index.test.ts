import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BANNED_BRAND_TERMS } from "../scripts/brand-terms.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const INDEX_REL = "docs/architecture/REGRESSION_INDEX.md";
const INDEX_ABS = path.join(ROOT, INDEX_REL);

interface ValidationResult {
  readonly ok: boolean;
  readonly rowCount: number;
  readonly linkedTests: string[];
  readonly errors: string[];
}

function validateRegressionIndexMarkdown(
  markdown: string,
  indexDir: string,
  opts?: { readTestFile?: (absPath: string) => string | null },
): ValidationResult {
  const errors: string[] = [];
  const linkedTests: string[] = [];
  const seenIds = new Set<string>();
  const readFile =
    opts?.readTestFile ??
    ((absPath: string) => (fs.existsSync(absPath) && fs.statSync(absPath).isFile() ? fs.readFileSync(absPath, "utf8") : null));

  const bannedRx = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");
  markdown.split("\n").forEach((line, idx) => {
    const matches = line.match(bannedRx);
    if (matches) {
      errors.push(`Line ${idx + 1} contains banned legacy brand term(s): ${[...new Set(matches)].join(", ")}`);
    }
  });

  const rows = markdown
    .split("\n")
    .filter((line) => line.trimStart().startsWith("| `REG-"));

  if (rows.length < 9) {
    errors.push(`Expected at least 9 indexed regression entries, found ${rows.length}`);
  }

  for (const row of rows) {
    const cells = row
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 4) {
      errors.push(`Malformed row (expected 4 columns, got ${cells.length}): ${row}`);
      continue;
    }
    const [idCell, titleCell, rootCauseCell, testsCell] = cells;
    const idMatch = /^`(REG-\d{3})`$/.exec(idCell);
    if (!idMatch) {
      errors.push(`Invalid regression ID format: ${idCell}`);
      continue;
    }
    const regId = idMatch[1]!;
    if (seenIds.has(regId)) {
      errors.push(`Duplicate regression ID: ${regId}`);
    }
    seenIds.add(regId);

    if (!titleCell || titleCell.length < 3) {
      errors.push(`${regId}: missing incident title`);
    }
    if (!rootCauseCell || rootCauseCell.length < 8) {
      errors.push(`${regId}: missing 1-line root cause summary`);
    }

    const links = [...testsCell.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
    if (links.length === 0) {
      errors.push(`${regId}: must link at least one concrete regression test file`);
      continue;
    }

    for (const href of links) {
      if (/^(?:[a-z]+:|\/\/)/i.test(href)) {
        errors.push(`${regId}: test link must be a relative workspace path, got '${href}'`);
        continue;
      }
      const [relTarget] = decodeURIComponent(href).split("#");
      const absTarget = path.resolve(indexDir, relTarget!);
      const normalizedRel = path.relative(ROOT, absTarget).split(path.sep).join("/");
      if (!normalizedRel.startsWith("tests/") || !normalizedRel.endsWith(".test.ts")) {
        errors.push(`${regId}: linked file must reside under tests/*.test.ts, got '${normalizedRel}'`);
        continue;
      }
      const testSource = readFile(absTarget);
      if (testSource === null) {
        errors.push(`${regId}: linked test file does not exist: ${normalizedRel}`);
        continue;
      }
      if (testSource.trim().length === 0) {
        errors.push(`${regId}: linked test file is empty: ${normalizedRel}`);
        continue;
      }
      const hasTestDecl = /\btest\s*\(/.test(testSource);
      const hasAssertion = /\bassert\.[a-zA-Z]+\s*\(/.test(testSource);
      if (!hasTestDecl || !hasAssertion) {
        errors.push(`${regId}: linked test file lacks real test()/assert.* checks: ${normalizedRel}`);
        continue;
      }
      linkedTests.push(normalizedRel);
    }
  }

  return {
    ok: errors.length === 0,
    rowCount: rows.length,
    linkedTests: [...new Set(linkedTests)].sort(),
    errors,
  };
}

test("REGRESSION-INDEX-1: docs/architecture/REGRESSION_INDEX.md has valid rows, real assertion-bearing tests, and zero banned brand terms", () => {
  assert.ok(fs.existsSync(INDEX_ABS), `Missing ${INDEX_REL}`);
  const markdown = fs.readFileSync(INDEX_ABS, "utf8");
  const result = validateRegressionIndexMarkdown(markdown, path.dirname(INDEX_ABS));
  assert.deepStrictEqual(result.errors, [], `Regression index validation failed:\n${result.errors.join("\n")}`);
  assert.ok(result.rowCount >= 9, `Expected >= 9 indexed incidents, got ${result.rowCount}`);
  assert.ok(
    result.linkedTests.includes("tests/b3-taint-kek-shred-governance.test.ts"),
    "Index must link tests/b3-taint-kek-shred-governance.test.ts",
  );
  assert.ok(
    result.linkedTests.includes("tests/memory-secret-governance.test.ts"),
    "Index must link tests/memory-secret-governance.test.ts",
  );
  assert.ok(
    result.linkedTests.includes("tests/g1-contracts-freeze.test.ts"),
    "Index must link tests/g1-contracts-freeze.test.ts",
  );
});

test("REGRESSION-INDEX-2: validator fails closed on missing tests, assertion-less tests, and banned brand terms", () => {
  const indexDir = path.dirname(INDEX_ABS);
  const badMissing = `| \`REG-901\` | Missing test | Root cause summary here | [ghost.test.ts](../../tests/nonexistent-ghost-901.test.ts) |`;
  const rMissing = validateRegressionIndexMarkdown(badMissing, indexDir);
  assert.equal(rMissing.ok, false);
  assert.ok(rMissing.errors.some((e) => e.includes("does not exist")));

  const badNoAssert = `| \`REG-902\` | Empty assert | Root cause summary here | [stub.test.ts](../../tests/stub.test.ts) |`;
  const rNoAssert = validateRegressionIndexMarkdown(badNoAssert, indexDir, {
    readTestFile: () => `// no test or assert here`,
  });
  assert.equal(rNoAssert.ok, false);
  assert.ok(rNoAssert.errors.some((e) => e.includes("lacks real test()/assert.*")));

  const bannedTerm = BANNED_BRAND_TERMS[0]!;
  const badBrand = `| \`REG-903\` | ${bannedTerm} 回归 | Root cause summary here | [boundary.test.ts](../../tests/boundary.test.ts) |`;
  const rBrand = validateRegressionIndexMarkdown(badBrand, indexDir);
  assert.equal(rBrand.ok, false);
  assert.ok(rBrand.errors.some((e) => e.includes("banned legacy brand term")));
});
