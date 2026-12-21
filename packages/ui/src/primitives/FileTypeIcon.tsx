import type { ComponentType } from "react";
import {
  Archive,
  FileCode,
  FileCsv,
  FilePdf,
  FileText,
  FilmStrip,
  Folder,
  FolderOpen,
  Image,
  MusicNotes,
  SilanUiIcon,
  Table,
} from "../icons";
import { cn } from "../lib/cn";

export type FileKind =
  | "note"
  | "doc"
  | "code"
  | "table"
  | "pdf"
  | "image"
  | "video"
  | "audio"
  | "folder"
  | "folder-open"
  | "archive"
  | "unknown";

export type FileTypeIconProps = {
  name?: string;
  kind?: FileKind;
  size?: number;
  active?: boolean;
  className?: string;
};

type PhosphorIconComponent = ComponentType<{
  size?: number;
  weight?: "regular" | "duotone";
  className?: string;
  "aria-hidden"?: boolean;
}>;

const EXTENSION_GROUPS: ReadonlyArray<readonly [FileKind, readonly string[]]> = [
  ["note", ["md", "mdx", "markdown", "silan", "note", "org", "wiki"]],
  ["doc", ["txt", "rtf", "doc", "docx", "odt", "pages", "tex"]],
  [
    "code",
    [
      "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift",
      "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "json", "jsonc",
      "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss", "less", "vue", "svelte",
      "astro", "graphql", "gql", "proto", "prisma", "ini", "cfg", "conf", "env",
    ],
  ],
  ["table", ["csv", "tsv", "xls", "xlsx", "ods", "numbers", "parquet"]],
  ["pdf", ["pdf"]],
  [
    "image",
    ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff", "heic", "heif", "psd", "fig"],
  ],
  ["video", ["mp4", "mov", "webm", "mkv", "avi", "m4v", "ogv"]],
  ["audio", ["mp3", "wav", "flac", "aac", "ogg", "m4a", "opus", "wma", "aiff"]],
  ["archive", ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst", "dmg", "iso"]],
];

const EXTENSION_KIND_MAP = new Map<string, FileKind>(
  EXTENSION_GROUPS.flatMap(([kind, exts]) => exts.map((ext) => [ext, kind] as const)),
);

const CODE_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "procfile",
  "gemfile",
  "rakefile",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".env",
]);

const KIND_ICON_SPEC: Record<
  Exclude<FileKind, "note" | "table">,
  { Icon: PhosphorIconComponent; idleColor: string }
> = {
  doc: { Icon: FileText, idleColor: "text-ink-2" },
  code: { Icon: FileCode, idleColor: "text-accent-ink" },
  pdf: { Icon: FilePdf, idleColor: "text-red" },
  image: { Icon: Image, idleColor: "text-amber" },
  video: { Icon: FilmStrip, idleColor: "text-amber" },
  audio: { Icon: MusicNotes, idleColor: "text-accent-ink" },
  folder: { Icon: Folder, idleColor: "text-ink-2" },
  "folder-open": { Icon: FolderOpen, idleColor: "text-accent-ink" },
  archive: { Icon: Archive, idleColor: "text-ink-3" },
  unknown: { Icon: FileText, idleColor: "text-ink-3" },
};

/**
 * Resolves a filename or path into a semantic `FileKind`.
 */
export function resolveFileKind(filename?: string): FileKind {
  const trimmed = filename?.trim();
  if (!trimmed) return "unknown";
  if (trimmed.endsWith("/") || trimmed.endsWith("\\")) return "folder";

  const base = trimmed.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (!base) return "unknown";
  if (CODE_BASENAMES.has(base)) return "code";

  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "unknown";
  return EXTENSION_KIND_MAP.get(base.slice(dotIdx + 1)) ?? "unknown";
}

function isDelimitedTableFile(filename?: string): boolean {
  return filename !== undefined && /\.(?:csv|tsv)$/i.test(filename.trim());
}

/**
 * Semantic file and folder icon resolver aligned with Silan's Phosphor 1.5px + Cobalt Duotone canon.
 */
export function FileTypeIcon({
  name,
  kind,
  size = 16,
  active = false,
  className,
}: FileTypeIconProps) {
  const resolvedKind = kind ?? resolveFileKind(name);

  if (resolvedKind === "note") {
    return (
      <SilanUiIcon
        name="dynamic-note"
        size={size}
        active={active}
        className={cn("shrink-0 text-accent-ink", className)}
      />
    );
  }

  const weight = active ? "duotone" : "regular";

  if (resolvedKind === "table") {
    const TableIcon = isDelimitedTableFile(name) ? FileCsv : Table;
    return (
      <TableIcon
        size={size}
        weight={weight}
        aria-hidden={true}
        className={cn("shrink-0", active ? "text-accent-ink" : "text-green", className)}
      />
    );
  }

  const { Icon, idleColor } = KIND_ICON_SPEC[resolvedKind];
  return (
    <Icon
      size={size}
      weight={weight}
      aria-hidden={true}
      className={cn("shrink-0", active ? "text-accent-ink" : idleColor, className)}
    />
  );
}
