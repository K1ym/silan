import { SurfaceSpecV1Schema, type MarginNote, type SurfaceSpecV1 } from "@silan/contracts";
import { fetchJson } from "../transport/http.ts";

/**
 * Curated online oil-painting gallery & pure museum-light tonal cover catalog for Notes Studio.
 * Zero procedural geometric SVG wireframes; offline presets use smooth atmospheric CSS gradients.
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

export type DocumentCoverId =
  | PresetDocumentCoverId
  | `https://${string}`
  | `http://${string}`
  | (string & {});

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
 * Deprecated procedural SVG overlay slot — intentionally returns `null` so offline cover
 * fallbacks render pure atmospheric museum-light CSS gradients without geometric wireframe SVG slop.
 */
export function getCuratedCoverArtworkDataUri(_id: string | null | undefined): string | null {
  return null;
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
    if (rect.top !== 0 || rect.height !== 0 || containerRect.top !== 0) {
      return rect.top - containerRect.top;
    }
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
      artworkDataUri: null,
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
