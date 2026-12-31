import { SurfaceSpecV1Schema, type MarginNote, type SurfaceSpecV1 } from "@silan/contracts";
import { fetchJson } from "../transport/http.ts";

/**
 * Lightweight online, procedural SVG & tonal cover catalog for Notes Studio (`0` bytes of bundled base64 raster paintings).
 * New notes default to `"none"` (clean, coverless Notion-style page).
 */
export type PresetDocumentCoverId =
  | "none"
  | "tone-cobalt"
  | "tone-warm"
  | "tone-mist"
  | "tone-sage"
  | "storm-cobalt"
  | "collab-cobalt"
  | "memory-cobalt"
  | "hero-cobalt"
  | "sainte-adresse"
  | "vantage"
  | "ionian"
  | "chalk-cliffs"
  | "monk-cobalt"
  | "parasol-sky"
  | "parasol";

export type DocumentCoverId = PresetDocumentCoverId | `https://${string}` | `http://${string}` | (string & {});

export const DEFAULT_DOCUMENT_COVER_ID: DocumentCoverId = "none";

export interface DocumentCoverOption {
  readonly id: string;
  readonly label: string;
  readonly credit: string;
  readonly kind: "none" | "remote" | "tonal";
  readonly src: string | null;
  readonly tonalCssVar?: string;
  readonly previewGradient?: string;
}

export const REMOTE_COVER_BASE_URL = "https://silan.io/covers";

export const TONAL_COVER_OPTIONS: readonly DocumentCoverOption[] = [
  {
    id: "tone-cobalt",
    label: "天青微光",
    credit: "静谧色带",
    kind: "tonal",
    src: null,
    tonalCssVar: "--color-backdrop-sky",
    previewGradient: "var(--color-backdrop-sky)",
  },
  {
    id: "tone-warm",
    label: "暖沙素笺",
    credit: "静谧色带",
    kind: "tonal",
    src: null,
    tonalCssVar: "--color-backdrop-warm",
    previewGradient: "var(--color-backdrop-warm)",
  },
  {
    id: "tone-mist",
    label: "晨雾留白",
    credit: "静谧色带",
    kind: "tonal",
    src: null,
    tonalCssVar: "--color-backdrop-pure",
    previewGradient: "var(--color-backdrop-pure)",
  },
  {
    id: "tone-sage",
    label: "苔绿微风",
    credit: "静谧色带",
    kind: "tonal",
    src: null,
    tonalCssVar: "--color-backdrop-sage",
    previewGradient: "var(--color-backdrop-sage)",
  },
];

export const REMOTE_COVER_FALLBACK_OPTIONS: readonly DocumentCoverOption[] = [
  {
    id: "storm-cobalt",
    label: "加利利海上的风暴",
    credit: "伦勃朗 · 1633",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/storm-cobalt.webp`,
    previewGradient: "var(--color-cover-storm-cobalt)",
  },
  {
    id: "collab-cobalt",
    label: "触碰与勿忘我",
    credit: "Silan · 丝绒钴蓝",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/collab-cobalt.webp`,
    previewGradient: "var(--color-cover-collab-cobalt)",
  },
  {
    id: "memory-cobalt",
    label: "勿忘我花落",
    credit: "Silan · 丝绒钴蓝",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/memory-cobalt.webp`,
    previewGradient: "var(--color-cover-memory-cobalt)",
  },
  {
    id: "hero-cobalt",
    label: "钴蓝圣女与勿忘我",
    credit: "维拉斯开兹 · 1645",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/hero-cobalt.webp`,
    previewGradient: "var(--color-cover-hero-cobalt)",
  },
  {
    id: "sainte-adresse",
    label: "圣阿德雷斯花园",
    credit: "莫奈 · 1867",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/sainte-adresse.webp`,
    previewGradient: "var(--color-cover-sainte-adresse)",
  },
  {
    id: "vantage",
    label: "观海胜境",
    credit: "阿尔玛-塔德玛",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/vantage.webp`,
    previewGradient: "var(--color-cover-vantage)",
  },
  {
    id: "ionian",
    label: "爱奥尼亚海风",
    credit: "阿尔玛-塔德玛",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/ionian.webp`,
    previewGradient: "var(--color-cover-ionian)",
  },
  {
    id: "chalk-cliffs",
    label: "吕根岛白垩崖",
    credit: "弗里德里希 · 1818",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/chalk-cliffs.webp`,
    previewGradient: "var(--color-cover-chalk-cliffs)",
  },
  {
    id: "monk-cobalt",
    label: "海边僧侣",
    credit: "弗里德里希",
    kind: "remote",
    src: `${REMOTE_COVER_BASE_URL}/monk-cobalt.webp`,
    previewGradient: "var(--color-cover-monk-cobalt)",
  },
];

export const NONE_COVER_OPTION: DocumentCoverOption = {
  id: "none",
  label: "无封面",
  credit: "纯净纸面",
  kind: "none",
  src: null,
};

export const DOCUMENT_COVER_OPTIONS: readonly DocumentCoverOption[] = [
  NONE_COVER_OPTION,
  ...TONAL_COVER_OPTIONS,
  ...REMOTE_COVER_FALLBACK_OPTIONS,
];

/**
 * Ultra-light (< 1.2 KB each) offline procedural SVG oil-light & horizon compositions
 * for the 9 curated masterpieces. Uses pure `currentColor` opacity geometry (zero raw colors,
 * zero feTurbulence, zero raster bytes) layered over each cover's bespoke Cobalt CSS palette.
 */
const CURATED_ARTWORK_BODIES: Readonly<Record<string, string>> = {
  "storm-cobalt":
    "<defs><radialGradient id='g' cx='76%' cy='18%' r='64%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.62'/><stop offset='100%' stop-color='currentColor' stop-opacity='0'/></radialGradient></defs><rect width='800' height='200' fill='url(#g)'/><path d='M520 0L760 0L430 200L270 200Z' fill='currentColor' fill-opacity='0.18'/><path d='M0 148Q190 106 390 138T800 118L800 200L0 200Z' fill='currentColor' fill-opacity='0.28'/><path d='M0 172Q230 136 450 166T800 148L800 200L0 200Z' fill='currentColor' fill-opacity='0.36'/><path d='M358 42L334 146M358 48L416 132L340 138Z' stroke='currentColor' stroke-opacity='0.34' stroke-width='2' fill='currentColor' fill-opacity='0.16'/>",
  "collab-cobalt":
    "<defs><radialGradient id='g' cx='62%' cy='36%' r='58%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.58'/><stop offset='100%' stop-color='currentColor' stop-opacity='0'/></radialGradient></defs><rect width='800' height='200' fill='url(#g)'/><circle cx='504' cy='76' r='54' fill='currentColor' fill-opacity='0.2'/><path d='M0 152C210 118 420 118 800 156L800 200L0 200Z' fill='currentColor' fill-opacity='0.22'/><g fill='currentColor' fill-opacity='0.44'><circle cx='486' cy='78' r='9'/><circle cx='504' cy='65' r='9'/><circle cx='520' cy='78' r='9'/><circle cx='513' cy='96' r='9'/><circle cx='493' cy='96' r='9'/><circle cx='612' cy='58' r='6'/><circle cx='624' cy='50' r='6'/><circle cx='634' cy='59' r='6'/></g>",
  "memory-cobalt":
    "<defs><radialGradient id='g' cx='34%' cy='26%' r='62%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.52'/><stop offset='100%' stop-color='currentColor' stop-opacity='0'/></radialGradient></defs><rect width='800' height='200' fill='url(#g)'/><ellipse cx='276' cy='54' rx='92' ry='36' fill='currentColor' fill-opacity='0.18'/><path d='M0 134Q260 112 520 132T800 124L800 200L0 200Z' fill='currentColor' fill-opacity='0.2'/><g fill='currentColor' fill-opacity='0.42'><ellipse cx='214' cy='68' rx='11' ry='6' transform='rotate(-22 214 68)'/><ellipse cx='318' cy='92' rx='10' ry='5' transform='rotate(18 318 92)'/><ellipse cx='432' cy='116' rx='12' ry='5' transform='rotate(-14 432 116)'/><ellipse cx='558' cy='138' rx='9' ry='4' transform='rotate(24 558 138)'/></g>",
  "hero-cobalt":
    "<defs><linearGradient id='g' x1='0%' y1='0%' x2='85%' y2='100%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.56'/><stop offset='58%' stop-color='currentColor' stop-opacity='0.12'/><stop offset='100%' stop-color='currentColor' stop-opacity='0.34'/></linearGradient></defs><path d='M0 0L460 0L720 200L0 200Z' fill='url(#g)'/><path d='M168 200C168 78 256 18 364 18C472 18 560 78 560 200' fill='none' stroke='currentColor' stroke-opacity='0.3' stroke-width='2'/><circle cx='364' cy='86' r='38' fill='currentColor' fill-opacity='0.22'/><path d='M180 200Q364 124 548 200Z' fill='currentColor' fill-opacity='0.26'/>",
  "sainte-adresse":
    "<defs><linearGradient id='g' x1='0%' y1='0%' x2='0%' y2='100%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.48'/><stop offset='58%' stop-color='currentColor' stop-opacity='0.14'/><stop offset='100%' stop-color='currentColor' stop-opacity='0.36'/></linearGradient></defs><rect width='800' height='116' fill='url(#g)'/><rect y='116' width='800' height='84' fill='currentColor' fill-opacity='0.22'/><line x1='0' y1='116' x2='800' y2='116' stroke='currentColor' stroke-opacity='0.45' stroke-width='1.5'/><path d='M242 112L254 82L264 112ZM534 112L544 88L552 112Z' fill='currentColor' fill-opacity='0.44'/><path d='M0 166L800 166M80 166L80 200M220 166L220 200M360 166L360 200M500 166L500 200M640 166L640 200' stroke='currentColor' stroke-opacity='0.28' stroke-width='2'/>",
  vantage:
    "<defs><radialGradient id='g' cx='68%' cy='30%' r='60%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.52'/><stop offset='100%' stop-color='currentColor' stop-opacity='0'/></radialGradient></defs><rect width='800' height='200' fill='url(#g)'/><rect y='112' width='800' height='42' fill='currentColor' fill-opacity='0.18'/><rect y='154' width='800' height='46' fill='currentColor' fill-opacity='0.3'/><rect x='88' y='0' width='26' height='154' fill='currentColor' fill-opacity='0.28'/><rect x='216' y='0' width='20' height='154' fill='currentColor' fill-opacity='0.22'/><line x1='0' y1='154' x2='800' y2='154' stroke='currentColor' stroke-opacity='0.44' stroke-width='2'/>",
  ionian:
    "<defs><radialGradient id='g' cx='56%' cy='38%' r='52%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.6'/><stop offset='100%' stop-color='currentColor' stop-opacity='0'/></radialGradient></defs><rect width='800' height='200' fill='url(#g)'/><circle cx='448' cy='72' r='28' fill='currentColor' fill-opacity='0.36'/><path d='M0 120L320 120Q240 96 140 98L0 104Z' fill='currentColor' fill-opacity='0.22'/><rect y='120' width='800' height='80' fill='currentColor' fill-opacity='0.18'/><path d='M390 134L506 134M406 148L490 148M420 162L476 162' stroke='currentColor' stroke-opacity='0.46' stroke-width='2' stroke-linecap='round'/>",
  "chalk-cliffs":
    "<defs><linearGradient id='g' x1='0%' y1='0%' x2='0%' y2='100%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.38'/><stop offset='100%' stop-color='currentColor' stop-opacity='0.08'/></linearGradient></defs><rect width='800' height='200' fill='url(#g)'/><rect y='108' width='800' height='92' fill='currentColor' fill-opacity='0.2'/><path d='M0 0L188 0C162 56 176 98 224 148L178 200L0 200Z' fill='currentColor' fill-opacity='0.42'/><path d='M800 0L616 0C642 48 622 104 584 156L626 200L800 200Z' fill='currentColor' fill-opacity='0.42'/><path d='M392 104L400 82L407 104Z' fill='currentColor' fill-opacity='0.46'/>",
  "monk-cobalt":
    "<defs><linearGradient id='g' x1='0%' y1='0%' x2='0%' y2='100%'><stop offset='0%' stop-color='currentColor' stop-opacity='0.46'/><stop offset='72%' stop-color='currentColor' stop-opacity='0.12'/><stop offset='100%' stop-color='currentColor' stop-opacity='0.42'/></linearGradient></defs><rect width='800' height='152' fill='url(#g)'/><ellipse cx='420' cy='134' rx='340' ry='22' fill='currentColor' fill-opacity='0.2'/><rect y='148' width='800' height='22' fill='currentColor' fill-opacity='0.3'/><path d='M0 168Q260 156 540 168T800 164L800 200L0 200Z' fill='currentColor' fill-opacity='0.44'/><rect x='294' y='146' width='4' height='18' rx='2' fill='currentColor' fill-opacity='0.58'/>",
};

export function getCuratedCoverArtworkDataUri(id: string | null | undefined): string | null {
  if (!id) return null;
  const normalizedId = id === "parasol" || id === "parasol-sky" ? "collab-cobalt" : id.trim();
  const body = CURATED_ARTWORK_BODIES[normalizedId];
  if (!body) return null;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 200' preserveAspectRatio='none'>${body}</svg>`;
  const encoded = encodeURIComponent(svg)
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  return `data:image/svg+xml;utf8,${encoded}`;
}

export function buildCompactCoverTiles(
  gallery: readonly DocumentCoverOption[] = DOCUMENT_COVER_OPTIONS,
): readonly DocumentCoverOption[] {
  const seen = new Set<string>();
  const ordered: DocumentCoverOption[] = [];
  const candidates = [
    NONE_COVER_OPTION,
    ...gallery.filter((opt) => opt.kind === "remote"),
    ...TONAL_COVER_OPTIONS,
  ];
  for (const item of candidates) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    ordered.push(item);
  }
  return ordered;
}

/**
 * Pure Scroll-Spy resolver: picks the active heading ID whose top edge has crossed
 * `activationOffsetPx` inside the note scroll viewport, falling back to the first heading near top.
 */
export function computeActiveOutlineHeadingId(
  headingIds: readonly string[],
  getRelativeTop: (headingId: string) => number | null,
  activationOffsetPx = 96,
): string | null {
  if (headingIds.length === 0) return null;
  let candidate: string | null = headingIds[0] ?? null;
  for (const id of headingIds) {
    const relTop = getRelativeTop(id);
    if (relTop !== null && relTop <= activationOffsetPx) {
      candidate = id;
    }
  }
  return candidate;
}

export function resolveActiveHeadingInScrollContainer(
  container: HTMLElement,
  headingIds: readonly string[],
): string | null {
  if (headingIds.length === 0) return null;
  const containerRect = container.getBoundingClientRect();
  return computeActiveOutlineHeadingId(headingIds, (id) => {
    const el = container.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.top !== 0 || rect.height !== 0 || containerRect.top !== 0) return rect.top - containerRect.top;
    if (el.offsetTop !== 0 || container.scrollTop !== 0) return el.offsetTop - container.scrollTop;
    return 0;
  });
}

export const MARGIN_NOTE_TRIGGER_LABELS: Readonly<Record<MarginNote["trigger"], string>> = {
  draft_closed: "成稿复核",
  folder_new_material: "新材料关联",
  commitment_due_soon: "临近跟进",
};

export const MARGIN_NOTE_STATUS_LABELS: Readonly<Record<MarginNote["status"], string>> = {
  open: "待看",
  accepted: "已采纳",
  dismissed: "已忽略",
  archived: "已归档",
};

export function parseSurfaceSpecFromBlockContent(content: string): SurfaceSpecV1 | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const unwrapped = trimmed.startsWith("```")
    ? trimmed.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "").trim()
    : trimmed;
  try {
    const raw = JSON.parse(unwrapped) as unknown;
    const direct = SurfaceSpecV1Schema.safeParse(raw);
    if (direct.success) return direct.data;
    if (raw && typeof raw === "object" && "surfaceSpec" in raw) {
      const nested = SurfaceSpecV1Schema.safeParse((raw as Record<string, unknown>).surfaceSpec);
      if (nested.success) return nested.data;
    }
  } catch {
    return null;
  }
  return null;
}

export function isCustomCoverUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function normalizeCustomCoverUrl(raw: string): DocumentCoverId | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return isCustomCoverUrl(withScheme) ? (withScheme as DocumentCoverId) : null;
}

export interface ResolvedDocumentCover {
  readonly kind: "none" | "remote" | "tonal" | "custom";
  readonly src: string | null;
  readonly tonalCssVar: string | null;
  readonly previewGradient: string | null;
  readonly artworkDataUri: string | null;
  readonly label: string;
  readonly credit: string;
}

export function resolveDocumentCover(
  id: DocumentCoverId | null | undefined,
  gallery: readonly DocumentCoverOption[] = DOCUMENT_COVER_OPTIONS,
): ResolvedDocumentCover {
  if (!id || id === "none") {
    return {
      kind: "none",
      src: null,
      tonalCssVar: null,
      previewGradient: null,
      artworkDataUri: null,
      label: NONE_COVER_OPTION.label,
      credit: NONE_COVER_OPTION.credit,
    };
  }

  const normalizedId = id === "parasol" || id === "parasol-sky" ? "collab-cobalt" : id;
  const fallbackMatch = DOCUMENT_COVER_OPTIONS.find((opt) => opt.id === normalizedId);
  const found = gallery.find((opt) => opt.id === normalizedId) ?? fallbackMatch;

  if (found) {
    return {
      kind: found.kind,
      src: found.src,
      tonalCssVar: found.tonalCssVar ?? null,
      previewGradient:
        found.previewGradient ??
        fallbackMatch?.previewGradient ??
        (found.tonalCssVar ? `var(${found.tonalCssVar})` : "var(--color-cover-collab-cobalt)"),
      artworkDataUri: getCuratedCoverArtworkDataUri(normalizedId),
      label: found.label,
      credit: found.credit,
    };
  }

  if (isCustomCoverUrl(normalizedId)) {
    return {
      kind: "custom",
      src: normalizedId.trim(),
      tonalCssVar: null,
      previewGradient: "var(--color-backdrop-pure)",
      artworkDataUri: null,
      label: "自定义封面",
      credit: "外部图片链接",
    };
  }

  return {
    kind: "none",
    src: null,
    tonalCssVar: null,
    previewGradient: null,
    artworkDataUri: null,
    label: NONE_COVER_OPTION.label,
    credit: NONE_COVER_OPTION.credit,
  };
}

export function getDocumentCoverSrc(
  id: DocumentCoverId,
  gallery: readonly DocumentCoverOption[] = DOCUMENT_COVER_OPTIONS,
): string | null {
  return resolveDocumentCover(id, gallery).src;
}

interface RemoteCoverGalleryPayloadItem {
  readonly id?: unknown;
  readonly label?: unknown;
  readonly title?: unknown;
  readonly credit?: unknown;
  readonly subtitle?: unknown;
  readonly artist?: unknown;
  readonly url?: unknown;
  readonly imageUrl?: unknown;
  readonly src?: unknown;
}

function parseRemoteGalleryResponse(raw: unknown): DocumentCoverOption[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).covers)
      ? ((raw as Record<string, unknown>).covers as unknown[])
      : [];

  const parsed: DocumentCoverOption[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as RemoteCoverGalleryPayloadItem;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const rawUrl =
      typeof rec.imageUrl === "string"
        ? rec.imageUrl.trim()
        : typeof rec.url === "string"
          ? rec.url.trim()
          : typeof rec.src === "string"
            ? rec.src.trim()
            : id
              ? `${REMOTE_COVER_BASE_URL}/${encodeURIComponent(id)}.webp`
              : "";
    if (!id || !isCustomCoverUrl(rawUrl)) continue;
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : typeof rec.title === "string" && rec.title.trim()
          ? rec.title.trim()
          : id;
    const credit =
      typeof rec.credit === "string" && rec.credit.trim()
        ? rec.credit.trim()
        : typeof rec.subtitle === "string" && rec.subtitle.trim()
          ? rec.subtitle.trim()
          : typeof rec.artist === "string" && rec.artist.trim()
            ? rec.artist.trim()
            : "Silan 画廊";
    const fallbackPreset = REMOTE_COVER_FALLBACK_OPTIONS.find((opt) => opt.id === id);
    const fallbackPalette =
      fallbackPreset?.previewGradient ??
      REMOTE_COVER_FALLBACK_OPTIONS[parsed.length % REMOTE_COVER_FALLBACK_OPTIONS.length]
        ?.previewGradient ??
      "var(--color-cover-collab-cobalt)";
    parsed.push({
      id,
      label,
      credit,
      kind: "remote",
      src: rawUrl,
      previewGradient: fallbackPalette,
    });
  }
  return parsed;
}

let cachedRemoteGallery: readonly DocumentCoverOption[] | null = null;
let inflightGalleryPromise: Promise<readonly DocumentCoverOption[]> | null = null;

export function resetCoverGalleryCache(): void {
  cachedRemoteGallery = null;
  inflightGalleryPromise = null;
}

/**
 * Fetches online cover options from `GET /api/system/cover-gallery` and merges them with
 * calm offline tonal strips. Gracefully degrades when offline or when endpoint is absent.
 */
export async function fetchCoverGallery(): Promise<readonly DocumentCoverOption[]> {
  if (cachedRemoteGallery) return cachedRemoteGallery;
  if (inflightGalleryPromise) return inflightGalleryPromise;

  inflightGalleryPromise = (async () => {
    try {
      const payload = await fetchJson<unknown>("/api/system/cover-gallery");
      const remoteItems = parseRemoteGalleryResponse(payload);
      const effectiveRemote =
        remoteItems.length > 0 ? remoteItems : REMOTE_COVER_FALLBACK_OPTIONS;
      const merged: readonly DocumentCoverOption[] = [
        NONE_COVER_OPTION,
        ...TONAL_COVER_OPTIONS,
        ...effectiveRemote,
      ];
      cachedRemoteGallery = merged;
      return merged;
    } catch {
      return DOCUMENT_COVER_OPTIONS;
    } finally {
      inflightGalleryPromise = null;
    }
  })();

  return inflightGalleryPromise;
}
