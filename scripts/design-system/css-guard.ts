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

const RESERVED_DESIGN_TOKEN_PREFIXES = ["--color-", "--radius-", "--weight-"] as const;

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

// B2 & m2: strict border-radius check; calc/max/min/clamp must contain at least one var(--radius-*)
export function validateBorderRadiusValue(
  rawValue: string,
  allowedRawValues: ReadonlySet<string>,
): string | null {
  const clean = stripCssComments(rawValue);
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (GLOBAL_CSS_KEYWORDS.has(lower)) return null;

  const varMatches = [...clean.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^)]+)?\)/g)];
  for (const m of varMatches) {
    const varName = m[1]!;
    if (!varName.startsWith("--radius-") && !varName.startsWith("--space-")) {
      return `border-radius must reference var(--radius-*) (found var(${varName}))`;
    }
  }
  const hasMathFn = /\b(?:calc|max|min|clamp)\s*\(/i.test(clean);
  const hasRadiusVar = varMatches.some((m) => m[1]!.startsWith("--radius-"));
  const hasSpaceVar = varMatches.some((m) => m[1]!.startsWith("--space-"));

  if (hasSpaceVar && !hasMathFn) {
    return `border-radius may only use var(--space-*) inside concentric calc()/max()/min()/clamp() with var(--radius-*)`;
  }
  if (hasMathFn && !hasRadiusVar) {
    return `border-radius math expression '${clean}' must include at least one var(--radius-*) token`;
  }

  const scrubbed = clean
    .replace(/var\(\s*--(?:radius|space)-[A-Za-z0-9_-]+\s*\)/g, " ")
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

// B2: Strictly fail-closed font-weight validation (blocks calc(100+200), var(--weight-x, 300), var(--fw), etc.)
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

// B2: Color validation (fixes var() check before paren-stripping, 148 W3C named colors, custom-prop color scan)
export function validateColorDeclaration(prop: string, rawValue: string, isNonTokenCustomProp: boolean = false): string | null {
  const clean = stripCssStringsAndUrls(stripCssComments(rawValue));
  if (RAW_COLOR_RX.test(clean)) {
    const match = clean.match(RAW_COLOR_RX)?.[0] ?? clean;
    return `hardcoded color '${match}' in '${prop}' is forbidden (use semantic var(--color-*))`;
  }

  // Inspect var(...) references BEFORE stripping parentheses (fixes dead-code bug on `color: var(--hack)`)
  const varMatches = [...clean.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,([^)]+))?\)/g)];
  for (const m of varMatches) {
    const varName = m[1]!;
    const fallback = m[2]?.trim();
    if (COLOR_ONLY_PROPS.has(prop) && !varName.startsWith("--color-")) {
      return `color property '${prop}' must reference var(--color-*) (found var(${varName}))`;
    }
    if (fallback) {
      const fbErr = validateColorDeclaration(prop, fallback, isNonTokenCustomProp);
      if (fbErr) return fbErr;
    }
  }

  if (COLOR_ONLY_PROPS.has(prop)) {
    const withoutColorVars = clean
      .replace(/var\(\s*--color-[A-Za-z0-9_-]+\s*(?:,[^)]+)?\)/g, " ")
      .replace(/\bcolor-mix\s*\(/gi, " ")
      .replace(/[()]/g, " ")
      .trim();

    const inColorMix = /\bcolor-mix\s*\(/i.test(clean);
    for (const token of withoutColorVars.split(/[\s,/]+/)) {
      const t = token.toLowerCase();
      if (!t || ALLOWED_COLOR_KEYWORDS.has(t)) continue;
      if (inColorMix && (COLOR_MIX_KEYWORDS.has(t) || /^\d+(?:\.\d+)?%$/.test(t))) continue;
      if (/^[a-z]+$/.test(t)) {
        return `hardcoded named color '${token}' in '${prop}' is forbidden (use semantic var(--color-*))`;
      }
    }
  } else if (SHORTHAND_COLOR_PROPS.has(prop) || isNonTokenCustomProp) {
    const withoutVars = clean.replace(/var\(\s*--[A-Za-z0-9_-]+\s*(?:,[^)]+)?\)/g, " ");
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
  const allowedRadiusSet = new Set(policy.allowedRawBorderRadiusValues.map((v) => v.toLowerCase()));
  const vhRegex = buildViewportHeightRegex(policy.forbidViewportHeightUnits);
  const forbiddenWeights = new Set(policy.forbiddenFontWeights);

  const localCustomProps = new Set<string>();
  ast.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) localCustomProps.add(decl.prop);
  });

  // B2: CSS @import supporting quoted strings, url("..."), and unquoted url(...)
  ast.walkAtRules("import", (atRule: AtRule) => {
    const line = atRule.source?.start?.line ?? 1;
    const m = CSS_IMPORT_TARGET_RX.exec(atRule.params.trim());
    const target = m?.[1] ?? m?.[2] ?? m?.[3] ?? null;
    if (target) {
      checkCssImport(target, line);
    } else {
      errors.push(`${relPath}:${line} malformed or unparseable @import '${atRule.params}'`);
    }
  });

  ast.walkDecls((decl: Declaration) => {
    const prop = decl.prop.toLowerCase();
    const cleanVal = stripCssComments(decl.value);
    const line = decl.source?.start?.line ?? 1;
    const isCustomProp = prop.startsWith("--");

    // 1. Viewport height units (vh / dvh / svh / lvh) — forbidden EVERYWHERE
    const noStrings = stripCssStringsAndUrls(cleanVal);
    if (policy.forbidViewportHeightUnits.length > 0 && vhRegex.test(noStrings)) {
      const hit = noStrings.match(vhRegex)?.[0] ?? cleanVal;
      errors.push(
        `${relPath}:${line} forbids viewport height unit '${hit}' in '${decl.prop}' (use height: 100% + flex/grid instead of ${policy.forbidViewportHeightUnits.join("/")})`,
      );
    }

    // 2. backdrop-filter: blur(...) / var() & filter: blur(...) — forbidden EVERYWHERE
    if (policy.forbidBackdropBlur && (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter")) {
      if (/\bblur\s*\(/i.test(cleanVal) || /\bvar\s*\(/i.test(cleanVal)) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (no fake CSS Liquid Glass blur or indirect var())`);
      }
    }
    if (policy.forbidFilterBlur && (prop === "filter" || prop === "-webkit-filter")) {
      if (/\bblur\s*\(/i.test(cleanVal)) {
        errors.push(`${relPath}:${line} forbids '${decl.prop}: ${cleanVal}' (no blur motion or frosted filter)`);
      }
    }
    if ((policy.forbidBackdropBlur || policy.forbidFilterBlur) && isCustomProp && /\bblur\s*\(/i.test(cleanVal)) {
      errors.push(`${relPath}:${line} forbids blur(...) inside custom property '${decl.prop}: ${cleanVal}'`);
    }

    // 3. Out-of-range or unsupported font-weight
    if (prop === "font-weight" || prop.startsWith("--weight-")) {
      const fwErr = validateFontWeightValue(cleanVal, forbiddenWeights);
      if (fwErr) errors.push(`${relPath}:${line} ${fwErr}`);
    } else if (prop === "font") {
      for (const tok of cleanVal.split(/\s+/).slice(0, 3)) {
        if (/^\d{3}$/.test(tok)) {
          const fwErr = validateFontWeightValue(tok, forbiddenWeights);
          if (fwErr) errors.push(`${relPath}:${line} ${fwErr} (in 'font' shorthand)`);
        }
      }
    }

    // Custom properties inside foundation/tokens.css are the sole token definition source
    if (isTokenSource && isCustomProp) return;

    // B2: Forbid declaring design tokens (--color-*, --radius-*, --weight-*) outside tokenSourceAllowlist
    if (!isTokenSource && isCustomProp) {
      if (RESERVED_DESIGN_TOKEN_PREFIXES.some((prefix) => prop.startsWith(prefix))) {
        errors.push(
          `${relPath}:${line} cannot declare reserved design token '${decl.prop}' outside ${policy.tokenSourceAllowlist.join(", ")}`,
        );
      }
    }

    // 4. Hardcoded raw colors (including non-token custom properties!)
    if (policy.forbidRawColors) {
      const colorErr = validateColorDeclaration(prop, cleanVal, isCustomProp && !isTokenSource);
      if (colorErr) errors.push(`${relPath}:${line} ${colorErr}`);
    }

    // 5. Hardcoded border-radius
    if (policy.forbidRawBorderRadius && BORDER_RADIUS_PROPS.has(prop)) {
      const radiusErr = validateBorderRadiusValue(cleanVal, allowedRadiusSet);
      if (radiusErr) errors.push(`${relPath}:${line} ${radiusErr}`);
    }

    // 6. Undeclared ghost CSS variables (when foundation/tokens.css exists)
    if (!isTokenSource && declaredFoundationTokens.size > 0) {
      for (const m of cleanVal.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        const ref = m[1]!;
        if (!declaredFoundationTokens.has(ref) && !localCustomProps.has(ref)) {
          errors.push(
            `${relPath}:${line} references undeclared CSS token '${ref}' (not found in ${policy.tokenSourceAllowlist.join(", ")})`,
          );
        }
      }
    }
  });
}

// B2: Hardened JSX inline style guard (unwraps TS casts/parens, inspects conditionals/logicals & local const style bindings)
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

  // Collect same-file `const` bindings so `const s = { color: "#2563EB" }; <div style={s} />` is caught
  const constBindings = new Map<string, AstNode>();
  walkAst(parsed.program, null, null, (node) => {
    if (node.type === "VariableDeclaration" && node.kind === "const" && Array.isArray(node.declarations)) {
      for (const d of node.declarations) {
        if (!isPlainObject(d) || !isPlainObject(d.id) || d.id.type !== "Identifier" || typeof d.id.name !== "string") continue;
        const init = unwrapTsExpr(d.init);
        if (init) constBindings.set(d.id.name, init);
      }
    }
  });

  const camelToKebab = (name: string): string => name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

  const checkStylePropValue = (keyName: string, valNode: unknown, fallbackLine: number): void => {
    const unwrapped = unwrapTsExpr(valNode);
    if (!unwrapped) return;

    if (unwrapped.type === "ConditionalExpression") {
      checkStylePropValue(keyName, unwrapped.consequent, fallbackLine);
      checkStylePropValue(keyName, unwrapped.alternate, fallbackLine);
      return;
    }
    if (unwrapped.type === "LogicalExpression") {
      checkStylePropValue(keyName, unwrapped.left, fallbackLine);
      checkStylePropValue(keyName, unwrapped.right, fallbackLine);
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
        (/\bblur\s*\(/i.test(strVal) || /\bvar\s*\(/i.test(strVal))
      ) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...) or indirect var()`);
      }
      if (policy.forbidFilterBlur && (keyName === "filter" || keyName === "WebkitFilter") && /\bblur\s*\(/i.test(strVal)) {
        errors.push(`${relPath}:${line} JSX inline style '${keyName}' forbids blur(...)`);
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
      const bound = constBindings.get(expr.name);
      if (bound) {
        const nextVisited = new Set(visitedBindings);
        nextVisited.add(expr.name);
        inspectStyleExpr(bound, nextVisited);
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
        checkStylePropValue(keyName, prop.value, line);
      }
    }
  };

  walkAst(parsed.program, null, null, (node) => {
    if (node.type !== "JSXAttribute") return;
    if (!isPlainObject(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
    if (!isPlainObject(node.value) || node.value.type !== "JSXExpressionContainer") return;
    inspectStyleExpr(node.value.expression, new Set<string>());
  });
}
