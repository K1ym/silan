/**
 * Self-contained structural subset of Vite's `Plugin` contract so root `tsc`
 * typechecking succeeds without requiring `vite` in the workspace root `node_modules`,
 * while staying structurally assignable to Vite's `PluginOption` in `apps/web/vite.config.ts`.
 */
export interface VitePluginLike {
  readonly name: string;
  readonly enforce?: "pre" | "post";
  transform(code: string, id: string): { readonly code: string; readonly map: null } | null;
}

export interface CjkFontTransformOptions {
  /** Local system CJK serif families prepended before `url(...)` so macOS / Noto-Linux download 0 KB. */
  readonly localFamilies?: readonly string[];
  /** Inclusive `[min, max]` variable font-weight clamp matching Silan's 400–700 typography policy. */
  readonly weightRange?: readonly [number, number];
  /** CSS `font-display` descriptor enforced on every retained `@font-face` block. */
  readonly fontDisplay?: "auto" | "block" | "swap" | "fallback" | "optional";
  /** Strip SMP `U+1F000–U+1FFFF` emoji/enclosed-symbol tokens so native Color Emoji is never hijacked. */
  readonly stripEmojiRanges?: boolean;
}

export interface SilanCjkFontsPluginOptions extends CjkFontTransformOptions {
  /** Module id matcher identifying the target CJK font CSS file. */
  readonly targetMatcher?: RegExp;
}

export const DEFAULT_CJK_LOCAL_FAMILIES: readonly string[] = [
  "Songti SC",
  "STSong",
  "Noto Serif CJK SC",
  "Source Han Serif SC",
];

export const DEFAULT_CJK_WEIGHT_RANGE: readonly [number, number] = [400, 700];

export const DEFAULT_CJK_TARGET_MATCHER =
  /@fontsource-variable\/noto-serif-sc\/wght\.css(?:$|\?)/;

const SMP_EMOJI_MIN = 0x1f000;
const SMP_EMOJI_MAX = 0x1ffff;

function isSmpEmojiRangeToken(token: string): boolean {
  const match = /^U\+([0-9A-F?]+)(?:-([0-9A-F]+))?$/i.exec(token.trim());
  if (!match?.[1]) return false;
  const start = Number.parseInt(match[1].replace(/\?/g, "0"), 16);
  const end = match[2]
    ? Number.parseInt(match[2], 16)
    : Number.parseInt(match[1].replace(/\?/g, "F"), 16);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start <= SMP_EMOJI_MAX && end >= SMP_EMOJI_MIN;
}

function clampWeightValue(rawValue: string, minWeight: number, maxWeight: number): string {
  const clamp = (n: number): number => Math.max(minWeight, Math.min(maxWeight, n));
  const rangeMatch = /^\s*(\d+)\s+(\d+)\s*$/.exec(rawValue);
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const lo = clamp(Number.parseInt(rangeMatch[1], 10));
    const hi = Math.max(lo, clamp(Number.parseInt(rangeMatch[2], 10)));
    return `${lo} ${hi}`;
  }
  const singleMatch = /^\s*(\d+)\s*$/.exec(rawValue);
  if (singleMatch?.[1]) {
    return String(clamp(Number.parseInt(singleMatch[1], 10)));
  }
  return `${minWeight} ${maxWeight}`;
}

function buildLocalSrcPrefix(localFamilies: readonly string[]): string {
  return localFamilies
    .map((family) => family.trim())
    .filter((family) => family.length > 0)
    .map((family) => `local("${family.replace(/["\\]/g, "\\$&")}")`)
    .join(", ");
}

function transformFontFaceBody(
  body: string,
  localPrefix: string,
  minWeight: number,
  maxWeight: number,
  fontDisplay: string,
  stripEmojiRanges: boolean,
): string | null {
  const declarations: Array<{ readonly prop: string; readonly value: string }> = [];
  let hasWeight = false;
  let hasDisplay = false;

  for (const segment of body.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;
    const prop = trimmed.slice(0, colonIdx).trim();
    const lowerProp = prop.toLowerCase();
    let value = trimmed.slice(colonIdx + 1).trim();

    if (lowerProp === "unicode-range" && stripEmojiRanges) {
      const kept = value
        .split(",")
        .map((tok) => tok.trim())
        .filter((tok) => tok.length > 0 && !isSmpEmojiRangeToken(tok));
      if (kept.length === 0) {
        return null;
      }
      value = kept.join(", ");
    } else if (lowerProp === "src" && localPrefix.length > 0 && !/\blocal\s*\(/i.test(value)) {
      const urlIdx = value.search(/\burl\s*\(/i);
      value =
        urlIdx >= 0
          ? `${value.slice(0, urlIdx)}${localPrefix}, ${value.slice(urlIdx)}`
          : `${localPrefix}, ${value}`;
    } else if (lowerProp === "font-weight") {
      hasWeight = true;
      value = clampWeightValue(value, minWeight, maxWeight);
    } else if (lowerProp === "font-display") {
      hasDisplay = true;
      value = fontDisplay;
    }

    declarations.push({ prop, value });
  }

  if (!hasDisplay) {
    declarations.push({ prop: "font-display", value: fontDisplay });
  }
  if (!hasWeight) {
    declarations.push({ prop: "font-weight", value: `${minWeight} ${maxWeight}` });
  }

  return declarations.map((d) => `  ${d.prop}: ${d.value};`).join("\n");
}

/**
 * Transforms `@fontsource-variable/noto-serif-sc/wght.css` into a local-first,
 * emoji-safe, 400–700 weight-clamped CJK editorial serif fallback stylesheet.
 */
export function transformCjkFontCss(
  css: string,
  options: CjkFontTransformOptions = {},
): string {
  const localFamilies = options.localFamilies ?? DEFAULT_CJK_LOCAL_FAMILIES;
  const [minWeight, maxWeight] = options.weightRange ?? DEFAULT_CJK_WEIGHT_RANGE;
  const fontDisplay = options.fontDisplay ?? "swap";
  const stripEmojiRanges = options.stripEmojiRanges ?? true;
  const localPrefix = buildLocalSrcPrefix(localFamilies);

  const transformed = css.replace(/@font-face\s*\{([^}]*)\}/gi, (_match, body: string) => {
    const nextBody = transformFontFaceBody(
      body,
      localPrefix,
      minWeight,
      maxWeight,
      fontDisplay,
      stripEmojiRanges,
    );
    if (nextBody === null) return "";
    return `@font-face {\n${nextBody}\n}`;
  });

  const normalized = transformed.replace(/\n{3,}/g, "\n\n").trim();
  return normalized.length > 0 ? `${normalized}\n` : "";
}

export function silanCjkFontsPlugin(options: SilanCjkFontsPluginOptions = {}): VitePluginLike {
  const matcher = options.targetMatcher ?? DEFAULT_CJK_TARGET_MATCHER;
  return {
    name: "silan-cjk-fonts",
    enforce: "pre",
    transform(code: string, id: string) {
      const normalizedId = id.replace(/\\/g, "/");
      if (!matcher.test(normalizedId)) return null;
      return {
        code: transformCjkFontCss(code, options),
        map: null,
      };
    },
  };
}
