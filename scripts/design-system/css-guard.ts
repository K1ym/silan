import fs from "node:fs";
import path from "node:path";
import postcss, { type AtRule, type Declaration, type Root } from "postcss";
import {
  type AstNode,
  type ParsedFileCacheEntry,
  extractStaticStringLiteral,
  getLineNumber,
  getPropertyKeyName,
  unwrapTsExpr,
  walkAst,
} from "./ast-guard.ts";
import { type UiCssPolicy, isPlainObject } from "./schema.ts";

// Complete 148 standard W3C CSS Color Module Level 4 named colors
export const W3C_NAMED_COLORS: ReadonlySet<string> = new Set([
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black",
  "blanchedalmond", "blue", "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse", "chocolate",
  "coral", "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue", "darkcyan", "darkgoldenrod",
  "darkgray", "darkgreen", "darkgrey", "darkkhaki", "darkmagenta", "darkolivegreen", "darkorange", "darkorchid",
  "darkred", "darksalmon", "darkseagreen", "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet",
  "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite", "forestgreen",
  "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod", "gray", "green", "greenyellow",
  "grey", "honeydew", "hotpink", "indianred", "indigo", "ivory", "khaki", "lavender",
  "lavenderblush", "lawngreen", "lemonchiffon", "lightblue", "lightcoral", "lightcyan", "lightgoldenrodyellow", "lightgray",
  "lightgreen", "lightgrey", "lightpink", "lightsalmon", "lightseagreen", "lightskyblue", "lightslategray", "lightslategrey",
  "lightsteelblue", "lightyellow", "lime", "limegreen", "linen", "magenta", "maroon", "mediumaquamarine",
  "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise", "mediumvioletred",
  "midnightblue", "mintcream", "mistyrose", "moccasin", "navajowhite", "navy", "oldlace", "olive",
  "olivedrab", "orange", "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise", "palevioletred",
  "papayawhip", "peachpuff", "peru", "pink", "plum", "powderblue", "purple", "rebeccapurple",
  "red", "rosybrown", "royalblue", "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell",
  "sienna", "silver", "skyblue", "slateblue", "slategray", "slategrey", "snow", "springgreen",
  "steelblue", "tan", "teal", "thistle", "tomato", "turquoise", "violet", "wheat",
  "white", "whitesmoke", "yellow", "yellowgreen",
]);

const COLOR_ONLY_PROPS = new Set([
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-block-color",
  "border-block-start-color",
  "border-block-end-color",
  "border-inline-color",
  "border-inline-start-color",
  "border-inline-end-color",
  "outline-color",
  "fill",
  "stroke",
  "caret-color",
  "accent-color",
  "text-decoration-color",
  "text-emphasis-color",
  "column-rule-color",
  "scrollbar-color",
  "flood-color",
  "lighting-color",
  "stop-color",
]);

const SHORTHAND_COLOR_PROPS = new Set([
  "background",
  "background-image",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-block",
  "border-block-start",
  "border-block-end",
  "border-inline",
  "border-inline-start",
  "border-inline-end",
  "border-image",
  "border-image-source",
  "outline",
  "box-shadow",
  "text-shadow",
  "text-decoration",
  "text-emphasis",
  "column-rule",
  "filter",
  "-webkit-filter",
]);

const BORDER_RADIUS_PROPS = new Set([
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-start-start-radius",
  "border-start-end-radius",
  "border-end-start-radius",
  "border-end-end-radius",
]);

const RESERVED_DESIGN_TOKEN_PREFIXES = [
  "--color-",
  "--radius-",
  "--weight-",
  "--blur-glass-",
  "--glass-filter-",
] as const;

const ALLOWED_COLOR_KEYWORDS = new Set([
  "transparent",
  "currentcolor",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "none",
  "auto",
  "context-fill",
  "context-stroke",
]);

const GLOBAL_CSS_KEYWORDS = new Set([
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
]);

const COLOR_MIX_KEYWORDS = new Set([
  "in", "srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020",
  "lab", "oklab", "xyz", "xyz-d50", "xyz-d65", "hsl", "hwb", "lch", "oklch",
  "shorter", "longer", "increasing", "decreasing", "hue",
]);

const JSX_BORDER_RADIUS_PROPS = new Set([
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "borderStartStartRadius",
  "borderStartEndRadius",
  "borderEndStartRadius",
  "borderEndEndRadius",
]);

const RAW_COLOR_RX =
  /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-fA-F])|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\s*\(/i;

const CSS_IMPORT_TARGET_RX = /^(?:url\(\s*(?:["']([^"']+)["']|([^)\s"']+))\s*\)|["']([^"']+)["'])/i;

function stripCssComments(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, " ").trim();
}

function stripCssStringsAndUrls(value: string): string {
  return value
    .replace(/url\s*\([^)]*\)/gi, "url()")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

function buildViewportHeightRegex(units: readonly string[]): RegExp {
  const escaped = units.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![A-Za-z0-9_-])(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:${escaped})(?![A-Za-z0-9_-])`, "i");
}

// R2-M1: Balanced-parenthesis CSS var(...) parser (supports nested `var(--color-a, var(--color-b))` with zero false positives)
interface CssVarCall {
  start: number;
  end: number;
  varName: string;
  fallback: string | null;
}

function extractTopLevelCssVarCalls(input: string): CssVarCall[] {
  const calls: CssVarCall[] = [];
  const rx = /\bvar\s*\(/gi;
  let idx = 0;
  while (idx < input.length) {
    rx.lastIndex = idx;
    const m = rx.exec(input);
    if (!m) break;
    const start = m.index;
    const bodyStart = m.index + m[0].length;
    let depth = 1;
    let commaPos = -1;
    let i = bodyStart;
    while (i < input.length && depth > 0) {
      const ch = input[i]!;
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 1 && commaPos === -1) commaPos = i;
      i++;
    }
    if (depth !== 0) break;
    const end = i;
    const bodyEnd = end - 1;
    const varName = (commaPos === -1 ? input.slice(bodyStart, bodyEnd) : input.slice(bodyStart, commaPos)).trim();
    const fallback = commaPos === -1 ? null : input.slice(commaPos + 1, bodyEnd).trim();
    calls.push({ start, end, varName, fallback });
    idx = end;
  }
  return calls;
}

function stripSpans(input: string, spans: readonly { start: number; end: number }[]): string {
  if (spans.length === 0) return input;
  let out = "";
  let cursor = 0;
  for (const s of spans) {
    out += `${input.slice(cursor, s.start)} `;
    cursor = s.end;
  }
  out += input.slice(cursor);
  return out;
}

// B2, m2 & R2-M1: Strict border-radius check with balanced nested var(--radius-a, var(--radius-b)) support
export function validateBorderRadiusValue(
  rawValue: string,
  allowedRawValues: ReadonlySet<string>,
): string | null {
  const clean = stripCssComments(rawValue);
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (GLOBAL_CSS_KEYWORDS.has(lower)) return null;

  const varCalls = extractTopLevelCssVarCalls(clean);
  const validVarSpans: Array<{ start: number; end: number }> = [];
  let hasRadiusVar = false;
  let hasSpaceVar = false;

  for (const vc of varCalls) {
    if (!vc.varName.startsWith("--radius-") && !vc.varName.startsWith("--space-")) {
      return `border-radius must reference var(--radius-*) (found var(${vc.varName}))`;
    }
    if (vc.varName.startsWith("--radius-")) hasRadiusVar = true;
    if (vc.varName.startsWith("--space-")) hasSpaceVar = true;
    if (vc.fallback !== null) {
      const fbErr = validateBorderRadiusValue(vc.fallback, allowedRawValues);
      if (fbErr) return fbErr;
    }
    validVarSpans.push({ start: vc.start, end: vc.end });
  }

  const withoutVars = stripSpans(clean, validVarSpans);
  const hasMathFn = /\b(?:calc|max|min|clamp)\s*\(/i.test(withoutVars);

  if (hasSpaceVar && !hasMathFn) {
    return `border-radius may only use var(--space-*) inside concentric calc()/max()/min()/clamp() with var(--radius-*)`;
  }
  if (hasMathFn && !hasRadiusVar) {
    return `border-radius math expression '${clean}' must include at least one var(--radius-*) token`;
  }

  const scrubbed = withoutVars
    .replace(/\b(?:calc|max|min|clamp)\s*\(/gi, " ")
    .replace(/[(),+\-*/]/g, " ")
    .trim();

  if (scrubbed.length === 0) return null;

  for (const token of scrubbed.split(/\s+/)) {
    const t = token.toLowerCase();
    if (!t || GLOBAL_CSS_KEYWORDS.has(t)) continue;
    if (allowedRawValues.has(t)) continue;
    return `hardcoded border-radius value '${token}' is forbidden (use var(--radius-*), concentric calc, or allowed values: ${[...allowedRawValues].join(", ")})`;
  }
  return null;
}

export function validateFoundationGlassFilterTokenValue(rawValue: string): string | null {
  const clean = stripCssComments(rawValue).trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === "none" || GLOBAL_CSS_KEYWORDS.has(lower)) return null;

  const fnRx = /([a-z-]+)\s*\((?:[^()]*|\([^()]*\))*\)/gi;
  let cursor = 0;
  let sawBlur = false;
  for (const m of clean.matchAll(fnRx)) {
    const start = m.index ?? 0;
    if (clean.slice(cursor, start).trim() !== "") {
      return "invalid token syntax in --glass-filter-*";
    }
    cursor = start + m[0].length;
    const fnName = m[1]!.toLowerCase();
    const inner = m[0].slice(m[0].indexOf("(") + 1, -1).trim();
    if (fnName === "blur") {
      if (!/^(?:\d+(?:\.\d+)?px|var\(\s*--blur-glass-[a-z0-9-]+\s*\))$/i.test(inner)) {
        return "invalid blur() radius in --glass-filter-*";
      }
      sawBlur = true;
    } else if (fnName === "saturate" || fnName === "brightness") {
      if (!/^(?:\d+(?:\.\d+)?%?|\.\d+%?|var\(\s*--(?:saturate|brightness)-glass-[a-z0-9-]+\s*\))$/i.test(inner)) {
        return `invalid ${fnName}() argument in --glass-filter-*`;
      }
    } else {
      return `unsupported function '${fnName}' in --glass-filter-*`;
    }
  }
  if (clean.slice(cursor).trim() !== "" || !sawBlur) {
    return "semantic --glass-filter-* token must specify blur(<px>) (with optional saturate/brightness) or none";
  }
  return null;
}

export function validateBackdropFilterValue(rawValue: string): string | null {
  const clean = stripCssComments(rawValue).trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === "none" || GLOBAL_CSS_KEYWORDS.has(lower)) return null;
  if (/^var\(\s*--glass-filter-[a-z0-9-]+\s*\)$/i.test(clean)) return null;

  const fnRx = /([a-z-]+)\s*\((?:[^()]*|\([^()]*\))*\)/gi;
  let cursor = 0;
  let sawBlurToken = false;
  for (const m of clean.matchAll(fnRx)) {
    const start = m.index ?? 0;
    if (clean.slice(cursor, start).trim() !== "") {
      return "no raw CSS Liquid Glass blur or indirect var(); use var(--glass-filter-*) or blur(var(--blur-glass-*))";
    }
    cursor = start + m[0].length;
    const fnName = m[1]!.toLowerCase();
    const inner = m[0].slice(m[0].indexOf("(") + 1, -1).trim();
    if (fnName === "blur") {
      if (!/^var\(\s*--blur-glass-[a-z0-9-]+\s*\)$/i.test(inner)) {
        return "no raw CSS Liquid Glass blur or fallback px; use var(--glass-filter-*) or fallback-free blur(var(--blur-glass-*))";
      }
      sawBlurToken = true;
    } else if (fnName === "saturate" || fnName === "brightness") {
      if (!/^(?:\d+(?:\.\d+)?%?|\.\d+%?|var\(\s*--(?:saturate|brightness)-glass-[a-z0-9-]+\s*\))$/i.test(inner)) {
        return `invalid ${fnName}() argument in backdrop-filter`;
      }
    } else {
      return `unsupported backdrop-filter function '${fnName}' (only var(--glass-filter-*), blur(var(--blur-glass-*)), saturate(), and brightness() are permitted)`;
    }
  }
  if (clean.slice(cursor).trim() !== "" || !sawBlurToken) {
    return "no fake CSS Liquid Glass blur or indirect var(); use var(--glass-filter-*), blur(var(--blur-glass-*)), or none";
  }
  return null;
}

export function validateFontWeightValue(rawValue: string, forbiddenWeights: ReadonlySet<number>): string | null {
  const clean = stripCssComments(rawValue).toLowerCase();
  if (!clean || GLOBAL_CSS_KEYWORDS.has(clean)) return null;
  if (clean === "normal" || clean === "bold") return null;
  if (/^var\(\s*--weight-[a-z0-9_-]+\s*\)$/.test(clean)) return null;

  const numericMatch = /^(\d+(?:\.\d+)?)$/.exec(clean);
  if (numericMatch) {
    const weight = Number(numericMatch[1]);
    if (forbiddenWeights.has(weight) || weight < 400 || weight > 700) {
      return `out-of-range font-weight '${clean}' is forbidden (allowed: 400, 500, 600, 700 or var(--weight-*); forbidden: ${[...forbiddenWeights].join(", ")})`;
    }
    return null;
  }

  return `unsupported or non-standard font-weight '${clean}' is forbidden (use 400/500/600/700, normal/bold, or fallback-free var(--weight-*))`;
}

// B2 & R2-M1: Balanced var() color validation (zero false positive on `var(--color-a, var(--color-b))`)
export function validateColorDeclaration(
  prop: string,
  rawValue: string,
  isNonTokenCustomProp: boolean = false,
  allowedExternalVarPrefixes: readonly string[] = [],
  allowedColorVars: ReadonlySet<string> = new Set(),
): string | null {
  const clean = stripCssStringsAndUrls(stripCssComments(rawValue));
  if (RAW_COLOR_RX.test(clean)) {
    const match = clean.match(RAW_COLOR_RX)?.[0] ?? clean;
    return `hardcoded color '${match}' in '${prop}' is forbidden (use semantic var(--color-*))`;
  }

  const varCalls = extractTopLevelCssVarCalls(clean);
  for (const vc of varCalls) {
    if (
      COLOR_ONLY_PROPS.has(prop) &&
      !vc.varName.startsWith("--color-") &&
      !allowedColorVars.has(vc.varName) &&
      !allowedExternalVarPrefixes.some((p) => vc.varName === p || vc.varName.startsWith(p))
    ) {
      return `color property '${prop}' must reference var(--color-*) (found var(${vc.varName}))`;
    }
    if (vc.fallback !== null) {
      const fbErr = validateColorDeclaration(prop, vc.fallback, isNonTokenCustomProp, allowedExternalVarPrefixes, allowedColorVars);
      if (fbErr) return fbErr;
    }
  }

  const withoutVars = stripSpans(clean, varCalls);

  if (COLOR_ONLY_PROPS.has(prop)) {
    const inColorMix = /\bcolor-mix\s*\(/i.test(withoutVars);
    const scrubbed = withoutVars.replace(/\bcolor-mix\s*\(/gi, " ").replace(/[()]/g, " ").trim();
    for (const token of scrubbed.split(/[\s,/]+/)) {
      const t = token.toLowerCase();
      if (!t || ALLOWED_COLOR_KEYWORDS.has(t)) continue;
      if (inColorMix && (COLOR_MIX_KEYWORDS.has(t) || /^\d+(?:\.\d+)?%$/.test(t))) continue;
      if (/^[a-z]+$/.test(t)) {
        return `hardcoded named color '${token}' in '${prop}' is forbidden (use semantic var(--color-*))`;
      }
    }
  } else if (SHORTHAND_COLOR_PROPS.has(prop) || isNonTokenCustomProp) {
    for (const m of withoutVars.matchAll(/(?<![A-Za-z0-9_-])([A-Za-z]+)(?![A-Za-z0-9_(-])/g)) {
      const token = m[1]!;
      if (W3C_NAMED_COLORS.has(token.toLowerCase())) {
        return `hardcoded named color '${token}' in '${prop}' is forbidden (use semantic var(--color-*))`;
      }
    }
  }
  return null;
}

export function extractFoundationTokens(rootDir: string, tokenAllowlist: readonly string[], errors: string[]): string[] {
  const tokens = new Set<string>();
  for (const rel of tokenAllowlist) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    const css = fs.readFileSync(abs, "utf8");
    let ast: Root;
    try {
      ast = postcss.parse(css, { from: rel });
    } catch (err) {
      errors.push(`CSS syntax error in '${rel}': ${(err as Error).message}`);
      continue;
    }
    ast.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) tokens.add(decl.prop);
    });
  }
  return [...tokens].sort();
}

export function validateCssFile(
  rootDir: string,
  relPath: string,
  policy: UiCssPolicy,
  declaredFoundationTokens: ReadonlySet<string>,
  checkCssImport: (spec: string, line: number) => void,
  errors: string[],
  themeMappingTokens: ReadonlySet<string> = new Set(),
): void {
  const abs = path.join(rootDir, relPath);
  const css = fs.readFileSync(abs, "utf8");
  let ast: Root;
  try {
    ast = postcss.parse(css, { from: relPath });
  } catch (err) {
    errors.push(`CSS syntax error in '${relPath}': ${(err as Error).message}`);
    return;
  }

  const isTokenSource = policy.tokenSourceAllowlist.includes(relPath);
  const isThemeMapping = policy.themeMappingAllowlist.includes(relPath);
  const allowedRadiusSet = new Set(policy.allowedRawBorderRadiusValues.map((v) => v.toLowerCase()));
  const vhRegex = buildViewportHeightRegex(policy.forbidViewportHeightUnits);
  const forbiddenWeights = new Set(policy.forbiddenFontWeights);
  const externalVarPrefixes = policy.allowedExternalVarPrefixes;
  const isAllowedExternalVar = (varName: string): boolean =>
    externalVarPrefixes.some((prefix) => varName === prefix || varName.startsWith(prefix));

  const localCustomProps = new Set<string>();
  ast.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) localCustomProps.add(decl.prop);
  });

  // R2-M1: Case-insensitive @IMPORT + strip comments before parsing quoted or unquoted url(...)
  ast.walkAtRules(/^import$/i, (atRule: AtRule) => {
    const line = atRule.source?.start?.line ?? 1;
    const cleanParams = stripCssComments(atRule.params);
    const m = CSS_IMPORT_TARGET_RX.exec(cleanParams);
    const target = m?.[1] ?? m?.[2] ?? m?.[3] ?? null;
    if (target) checkCssImport(target, line);
    else errors.push(`${relPath}:${line} malformed or unparseable @import '${atRule.params}'`);
  });

  // R2-M1: @property guard (forbids declaring reserved tokens & hardcoded initial-value colors outside tokens.css)
  ast.walkAtRules(/^property$/i, (atRule: AtRule) => {
    const line = atRule.source?.start?.line ?? 1;
    const propName = stripCssComments(atRule.params).toLowerCase();
    if (!isTokenSource && RESERVED_DESIGN_TOKEN_PREFIXES.some((prefix) => propName.startsWith(prefix))) {
      errors.push(`${relPath}:${line} cannot declare reserved @property '${propName}' outside ${policy.tokenSourceAllowlist.join(", ")}`);
    }
    atRule.walkDecls(/^initial-value$/i, (d) => {
      if (!isTokenSource && policy.forbidRawColors) {
        const dLine = d.source?.start?.line ?? line;
        const err = validateColorDeclaration(propName || "initial-value", stripCssComments(d.value), true);
        if (err) errors.push(`${relPath}:${dLine} @property initial-value ${err}`);
      }
    });
  });

  ast.walkDecls((decl: Declaration) => {
    const prop = decl.prop.toLowerCase();
    const cleanVal = stripCssComments(decl.value);
    const line = decl.source?.start?.line ?? 1;
    const isCustomProp = prop.startsWith("--");
    const inPropertyAtRule =
      decl.parent?.type === "atrule" && (decl.parent as AtRule).name.toLowerCase() === "property";

    const noStrings = stripCssStringsAndUrls(cleanVal);
    if (policy.forbidViewportHeightUnits.length > 0 && vhRegex.test(noStrings)) {
      const hit = noStrings.match(vhRegex)?.[0] ?? cleanVal;
      errors.push(
        `${relPath}:${line} forbids viewport height unit '${hit}' in '${decl.prop}' (use height: 100% + flex/grid instead of ${policy.forbidViewportHeightUnits.join("/")})`,
      );
    }

    if (policy.forbidBackdropBlur && (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter")) {
      const bfErr = validateBackdropFilterValue(cleanVal);
      if (bfErr) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (${bfErr})`);
      }
    }
    if (policy.forbidFilterBlur && (prop === "filter" || prop === "-webkit-filter")) {
      if (/\bblur\s*\(/i.test(cleanVal)) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (no blur motion or frosted filter)`);
      }
    }
    if ((policy.forbidBackdropBlur || policy.forbidFilterBlur) && isCustomProp && /\bblur\s*\(/i.test(cleanVal)) {
      if (isTokenSource && /^--glass-filter-[a-z0-9-]+$/i.test(prop)) {
        const gfErr = validateFoundationGlassFilterTokenValue(cleanVal);
        if (gfErr) {
          errors.push(`${relPath}:${line} invalid '${decl.prop}: ${cleanVal}' (${gfErr})`);
        }
      } else {
        errors.push(`${relPath}:${line} forbids blur(...) inside custom property '${decl.prop}: ${cleanVal}'`);
      }
    }

    const inFontFaceAtRule =
      decl.parent?.type === "atrule" && (decl.parent as AtRule).name.toLowerCase() === "font-face";

    if (prop === "font-weight" || prop.startsWith("--weight-")) {
      if (inFontFaceAtRule && /^\d{3}\s+\d{3}$/.test(cleanVal)) {
        const [lo, hi] = cleanVal.split(/\s+/).map(Number);
        const loErr = validateFontWeightValue(String(lo), forbiddenWeights);
        const hiErr = validateFontWeightValue(String(hi), forbiddenWeights);
        if (loErr) errors.push(`${relPath}:${line} ${loErr}`);
        if (hiErr) errors.push(`${relPath}:${line} ${hiErr}`);
      } else {
        const fwErr = validateFontWeightValue(cleanVal, forbiddenWeights);
        if (fwErr) errors.push(`${relPath}:${line} ${fwErr}`);
      }
    } else if (prop === "font") {
      for (const tok of cleanVal.split(/\s+/).slice(0, 3)) {
        if (/^\d{3}$/.test(tok)) {
          const fwErr = validateFontWeightValue(tok, forbiddenWeights);
          if (fwErr) errors.push(`${relPath}:${line} ${fwErr} (in 'font' shorthand)`);
        }
      }
    }

    if (isTokenSource && isCustomProp) return;
    if (inPropertyAtRule && prop === "initial-value") return; // Already checked in @property walker

    if (!isTokenSource && !isThemeMapping && isCustomProp && RESERVED_DESIGN_TOKEN_PREFIXES.some((prefix) => prop.startsWith(prefix))) {
      errors.push(
        `${relPath}:${line} cannot declare reserved design token '${decl.prop}' outside ${policy.tokenSourceAllowlist.join(", ")}`,
      );
    }

    if (policy.forbidRawColors) {
      const colorErr = validateColorDeclaration(
        prop,
        cleanVal,
        isCustomProp && !isTokenSource,
        externalVarPrefixes,
        themeMappingTokens,
      );
      if (colorErr) errors.push(`${relPath}:${line} ${colorErr}`);
    }

    if (policy.forbidRawBorderRadius && BORDER_RADIUS_PROPS.has(prop)) {
      const radiusErr = validateBorderRadiusValue(cleanVal, allowedRadiusSet);
      if (radiusErr) errors.push(`${relPath}:${line} ${radiusErr}`);
    }

    if (!isTokenSource && declaredFoundationTokens.size > 0) {
      for (const m of cleanVal.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/gi)) {
        const ref = m[1]!;
        if (
          !declaredFoundationTokens.has(ref) &&
          !themeMappingTokens.has(ref) &&
          !localCustomProps.has(ref) &&
          !isAllowedExternalVar(ref)
        ) {
          errors.push(
            `${relPath}:${line} references undeclared CSS token '${ref}' (not found in ${policy.tokenSourceAllowlist.join(", ")})`,
          );
        }
      }
    }
  });
}

// B2 & R2-M2: Hardened JSX inline style guard (const/let/var multi-candidate bindings, identifier prop values, JSXSpreadAttribute, --* reserved tokens)
export function validateJsxInlineStyles(
  entry: ParsedFileCacheEntry,
  relPath: string,
  policy: UiCssPolicy,
  errors: string[],
): void {
  const { src, parsed } = entry;
  const allowedRadiusSet = new Set(policy.allowedRawBorderRadiusValues.map((v) => v.toLowerCase()));
  const vhRegex = buildViewportHeightRegex(policy.forbidViewportHeightUnits);
  const forbiddenWeights = new Set(policy.forbiddenFontWeights);

  // R2-M2: Collect ALL candidate expressions for const/let/var & assignments (never overwrite same-named bindings!)
  const localBindings = new Map<string, AstNode[]>();
  const addBinding = (name: string, expr: AstNode | null): void => {
    if (!expr) return;
    const list = localBindings.get(name) ?? [];
    list.push(expr);
    localBindings.set(name, list);
  };
  walkAst(parsed.program, null, null, (node) => {
    if (node.type === "VariableDeclaration" && Array.isArray(node.declarations)) {
      for (const d of node.declarations) {
        if (!isPlainObject(d) || !isPlainObject(d.id) || d.id.type !== "Identifier" || typeof d.id.name !== "string") continue;
        addBinding(d.id.name, unwrapTsExpr(d.init));
      }
    } else if (node.type === "AssignmentExpression" && isPlainObject(node.left) && node.left.type === "Identifier" && typeof node.left.name === "string") {
      addBinding(node.left.name, unwrapTsExpr(node.right));
    }
  });

  const camelToKebab = (name: string): string => name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

  const checkStylePropValue = (keyName: string, valNode: unknown, fallbackLine: number, visitedVals: Set<string> = new Set()): void => {
    const unwrapped = unwrapTsExpr(valNode);
    if (!unwrapped) return;

    if (unwrapped.type === "ConditionalExpression") {
      checkStylePropValue(keyName, unwrapped.consequent, fallbackLine, new Set(visitedVals));
      checkStylePropValue(keyName, unwrapped.alternate, fallbackLine, new Set(visitedVals));
      return;
    }
    if (unwrapped.type === "LogicalExpression") {
      checkStylePropValue(keyName, unwrapped.left, fallbackLine, new Set(visitedVals));
      checkStylePropValue(keyName, unwrapped.right, fallbackLine, new Set(visitedVals));
      return;
    }
    if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
      if (visitedVals.has(unwrapped.name)) return;
      const cands = localBindings.get(unwrapped.name);
      if (cands) {
        const next = new Set(visitedVals);
        next.add(unwrapped.name);
        for (const c of cands) checkStylePropValue(keyName, c, fallbackLine, new Set(next));
      }
      return;
    }

    const line = typeof unwrapped.start === "number" ? getLineNumber(src, unwrapped.start) : fallbackLine;
    const strVal = extractStaticStringLiteral(unwrapped);
    const numVal = unwrapped.type === "Literal" && typeof unwrapped.value === "number" ? unwrapped.value : null;

    if (strVal !== null) {
      if (policy.forbidViewportHeightUnits.length > 0 && vhRegex.test(strVal)) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids viewport height unit in '${strVal}'`);
      }
      if (
        policy.forbidBackdropBlur &&
        (keyName === "backdropFilter" || keyName === "WebkitBackdropFilter") &&
        validateBackdropFilterValue(strVal) !== null
      ) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...) or indirect var()`);
      }
      if (policy.forbidFilterBlur && (keyName === "filter" || keyName === "WebkitFilter") && /\bblur\s*\(/i.test(strVal)) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...)`);
      }
      if ((policy.forbidBackdropBlur || policy.forbidFilterBlur) && keyName.startsWith("--") && /\bblur\s*\(/i.test(strVal)) {
        errors.push(`${relPath}:${line} JSX inline style custom property '${keyName}' forbids blur(...)`);
      }
      if (policy.forbidRawColors) {
        const cssProp = keyName.startsWith("--") ? keyName.toLowerCase() : camelToKebab(keyName);
        const isCustom = cssProp.startsWith("--");
        if (COLOR_ONLY_PROPS.has(cssProp) || SHORTHAND_COLOR_PROPS.has(cssProp) || isCustom || RAW_COLOR_RX.test(strVal)) {
          const err = validateColorDeclaration(cssProp, strVal, isCustom);
          if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
        }
      }
      if (policy.forbidRawBorderRadius && JSX_BORDER_RADIUS_PROPS.has(keyName)) {
        const err = validateBorderRadiusValue(strVal, allowedRadiusSet);
        if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
      }
      if (keyName === "fontWeight") {
        const err = validateFontWeightValue(strVal, forbiddenWeights);
        if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
      }
      return;
    }

    if (numVal !== null) {
      if (policy.forbidRawBorderRadius && JSX_BORDER_RADIUS_PROPS.has(keyName) && numVal !== 0 && numVal !== 9999) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}: ${numVal}' forbids hardcoded numeric border-radius (use var(--radius-*))`);
      }
      if (keyName === "fontWeight") {
        const err = validateFontWeightValue(String(numVal), forbiddenWeights);
        if (err) errors.push(`${relPath}:${line} JSX inline style ${err}`);
      }
    }
  };

  const inspectStyleExpr = (exprNode: unknown, visitedBindings: Set<string>): void => {
    const expr = unwrapTsExpr(exprNode);
    if (!expr) return;
    if (expr.type === "ConditionalExpression") {
      inspectStyleExpr(expr.consequent, new Set(visitedBindings));
      inspectStyleExpr(expr.alternate, new Set(visitedBindings));
      return;
    }
    if (expr.type === "LogicalExpression") {
      inspectStyleExpr(expr.left, new Set(visitedBindings));
      inspectStyleExpr(expr.right, new Set(visitedBindings));
      return;
    }
    if (expr.type === "Identifier" && typeof expr.name === "string") {
      if (visitedBindings.has(expr.name)) return;
      const cands = localBindings.get(expr.name);
      if (cands) {
        const nextVisited = new Set(visitedBindings);
        nextVisited.add(expr.name);
        for (const bound of cands) inspectStyleExpr(bound, new Set(nextVisited));
      }
      return;
    }
    if (expr.type === "ObjectExpression" && Array.isArray(expr.properties)) {
      for (const prop of expr.properties) {
        if (!isPlainObject(prop)) continue;
        if (prop.type === "SpreadElement") {
          inspectStyleExpr(prop.argument, new Set(visitedBindings));
          continue;
        }
        if (prop.type !== "Property") continue;
        const keyName = getPropertyKeyName(prop.key);
        if (!keyName) continue;
        const line = typeof prop.start === "number" ? getLineNumber(src, prop.start) : 1;
        // R2-M2: Block reserved design tokens (--color-*, --radius-*, --weight-*) in JSX inline style too
        const lowerKey = keyName.toLowerCase();
        if (RESERVED_DESIGN_TOKEN_PREFIXES.some((prefix) => lowerKey.startsWith(prefix))) {
          errors.push(
            `${relPath}:${line} JSX inline style cannot declare reserved design token '${keyName}' outside ${policy.tokenSourceAllowlist.join(", ")}`,
          );
        }
        checkStylePropValue(keyName, prop.value, line);
      }
    }
  };

  const inspectPropsSpreadExpr = (exprNode: unknown, visitedBindings: Set<string>): void => {
    const expr = unwrapTsExpr(exprNode);
    if (!expr) return;
    if (expr.type === "ConditionalExpression") {
      inspectPropsSpreadExpr(expr.consequent, new Set(visitedBindings));
      inspectPropsSpreadExpr(expr.alternate, new Set(visitedBindings));
      return;
    }
    if (expr.type === "LogicalExpression") {
      inspectPropsSpreadExpr(expr.left, new Set(visitedBindings));
      inspectPropsSpreadExpr(expr.right, new Set(visitedBindings));
      return;
    }
    if (expr.type === "Identifier" && typeof expr.name === "string") {
      if (visitedBindings.has(expr.name)) return;
      const cands = localBindings.get(expr.name);
      if (cands) {
        const nextVisited = new Set(visitedBindings);
        nextVisited.add(expr.name);
        for (const bound of cands) inspectPropsSpreadExpr(bound, new Set(nextVisited));
      }
      return;
    }
    if (expr.type === "ObjectExpression" && Array.isArray(expr.properties)) {
      for (const prop of expr.properties) {
        if (!isPlainObject(prop)) continue;
        if (prop.type === "SpreadElement") {
          inspectPropsSpreadExpr(prop.argument, new Set(visitedBindings));
          continue;
        }
        if (prop.type === "Property" && getPropertyKeyName(prop.key) === "style") {
          inspectStyleExpr(prop.value, new Set<string>());
        }
      }
    }
  };

  walkAst(parsed.program, null, null, (node) => {
    if (node.type === "JSXAttribute") {
      if (!isPlainObject(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
      if (!isPlainObject(node.value) || node.value.type !== "JSXExpressionContainer") return;
      inspectStyleExpr(node.value.expression, new Set<string>());
      return;
    }
    if (node.type === "JSXSpreadAttribute") {
      inspectPropsSpreadExpr(node.argument, new Set<string>());
    }
  });
}
