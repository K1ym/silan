import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CJK_LOCAL_FAMILIES,
  silanCjkFontsPlugin,
  transformCjkFontCss,
} from "../scripts/vite-cjk-fonts.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const NOTO_SERIF_SC_CSS_PATH = path.join(
  ROOT,
  "apps/web/node_modules/@fontsource-variable/noto-serif-sc/wght.css",
);

test("transformCjkFontCss transforms real @fontsource-variable/noto-serif-sc/wght.css cleanly", () => {
  const rawCss = fs.readFileSync(NOTO_SERIF_SC_CSS_PATH, "utf8");
  const rawBlocks = rawCss.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  assert.ok(rawBlocks.length > 100, `Expected >100 @font-face subsets in Noto Serif SC, got ${rawBlocks.length}`);
  assert.match(rawCss, /font-weight:\s*200 900;/);
  assert.match(rawCss, /U\+1F100-1F10C/);
  assert.match(rawCss, /U\+1F21A/);

  const transformed = transformCjkFontCss(rawCss);
  const outBlocks = transformed.match(/@font-face\s*\{[^}]*\}/g) ?? [];

  // The emoji-only subset (noto-serif-sc-chinese-simplified-wght-normal-116.woff2) must be dropped completely
  assert.equal(outBlocks.length, rawBlocks.length - 1, "Expected exactly 1 emoji-only @font-face block to be dropped");
  assert.doesNotMatch(transformed, /wght-normal-116\.woff2/);

  // Every retained @font-face block must prepend local() families, clamp weight to 400 700, and enforce swap
  for (const block of outBlocks) {
    assert.match(
      block,
      /src:\s*local\("Songti SC"\),\s*local\("STSong"\),\s*local\("Noto Serif CJK SC"\),\s*local\("Source Han Serif SC"\),\s*url\(/,
      `Missing local-first src prefix in block:\n${block}`,
    );
    assert.match(block, /font-weight:\s*400 700;/);
    assert.match(block, /font-display:\s*swap;/);
  }

  assert.doesNotMatch(transformed, /font-weight:\s*200 900/);
  assert.doesNotMatch(
    transformed,
    /U\+1F[0-9A-F]{3}/i,
    "ZERO SMP U+1F000-1FFFF emoji ranges may remain in transformed Noto Serif SC CSS",
  );
  // BMP Latin Pinyin U+1F8-1F9 (Ǹ/ǹ) is preserved
  assert.match(transformed, /U\+1F8-1F9/);

  // Idempotent when applied twice
  assert.equal(transformCjkFontCss(transformed), transformed);
});

test("transformCjkFontCss supports parameterized options and silanCjkFontsPlugin targets only Noto Serif SC", () => {
  const sample = `@font-face {
  font-family: 'Noto Serif SC Variable';
  font-weight: 100 900;
  src: url(./a.woff2) format('woff2-variations');
  unicode-range: U+4E00, U+1F100-1F10C;
}
@font-face {
  font-family: 'Noto Serif SC Variable';
  font-weight: 300;
  src: url(./emoji-only.woff2) format('woff2-variations');
  unicode-range: U+1F240-1F248;
}`;

  const custom = transformCjkFontCss(sample, {
    localFamilies: ["PingFang SC"],
    weightRange: [400, 600],
    fontDisplay: "optional",
    stripEmojiRanges: true,
  });

  assert.match(custom, /src:\s*local\("PingFang SC"\),\s*url\(\.\/a\.woff2\)/);
  assert.match(custom, /font-weight:\s*400 600;/);
  assert.match(custom, /font-display:\s*optional;/);
  assert.doesNotMatch(custom, /emoji-only\.woff2/);
  assert.doesNotMatch(custom, /U\+1F[0-9A-F]{3}/i);

  const keepEmoji = transformCjkFontCss(sample, { stripEmojiRanges: false });
  assert.match(keepEmoji, /emoji-only\.woff2/);
  assert.match(keepEmoji, /U\+1F240-1F248/);
  assert.equal(DEFAULT_CJK_LOCAL_FAMILIES[0], "Songti SC");

  const plugin = silanCjkFontsPlugin();
  assert.equal(plugin.enforce, "pre");
  const transformFn = typeof plugin.transform === "function" ? plugin.transform : undefined;
  assert.ok(transformFn);
  assert.equal(transformFn.call({} as never, sample, "/repo/apps/web/src/styles.css"), null);

  const hit = transformFn.call(
    {} as never,
    sample,
    "/repo/apps/web/node_modules/@fontsource-variable/noto-serif-sc/wght.css?used",
  );
  assert.ok(hit && typeof hit === "object" && "code" in hit && typeof hit.code === "string");
  assert.match(hit.code, /local\("Songti SC"\)/);
  assert.doesNotMatch(hit.code, /U\+1F[0-9A-F]{3}/i);
});
