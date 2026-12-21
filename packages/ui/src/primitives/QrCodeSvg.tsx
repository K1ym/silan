import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "../lib/cn";

const QUIET_ZONE = 4;

export type QrSvgMatrixPath = {
  path: string;
  viewSize: number;
  moduleCount: number;
};

export type QrCodeSvgProps = {
  value: string;
  size?: number;
  label?: string;
  className?: string;
};

/**
 * Pure QR matrix path builder powered by `uqr` (`ecc: "M"` + 4-module quiet zone).
 * Produces a single SVG `<path d="..." />` string for crisp, declarative React rendering.
 */
export function buildQrSvgPath(value: string): QrSvgMatrixPath {
  const trimmed = value.trim();
  if (!trimmed) return { path: "", viewSize: 1, moduleCount: 0 };
  let rows: boolean[][];
  try {
    rows = encode(trimmed, { ecc: "M", border: 0 }).data;
  } catch {
    return { path: "", viewSize: 1, moduleCount: 0 };
  }
  const size = rows.length;
  const segments: string[] = [];
  let moduleCount = 0;

  for (let y = 0; y < size; y += 1) {
    const row = rows[y];
    if (!row) continue;
    for (let x = 0; x < row.length; x += 1) {
      if (row[x]) {
        segments.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
        moduleCount += 1;
      }
    }
  }
  return { path: segments.join(""), viewSize: size + QUIET_ZONE * 2, moduleCount };
}

/**
 * Pure React SVG QR code component (zero raw HTML injection, zero external requests).
 */
export function QrCodeSvg({
  value,
  size = 148,
  label = "配对二维码",
  className,
}: QrCodeSvgProps) {
  const qr = useMemo(() => buildQrSvgPath(value), [value]);

  if (!qr.path) {
    return (
      <div
        role="img"
        aria-label={label}
        style={{ width: size, height: size }}
        className={cn("flex items-center justify-center rounded-row border border-line bg-inset text-meta text-ink-4", className)}
      >
        暂无二维码
      </div>
    );
  }

  return (
    <div className={cn("inline-flex shrink-0 items-center justify-center rounded-row border border-line-strong bg-surface p-2 text-ink", className)}>
      <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${qr.viewSize} ${qr.viewSize}`} shapeRendering="crispEdges" className="block">
        <rect width={qr.viewSize} height={qr.viewSize} fill="var(--surface)" />
        <path d={qr.path} fill="currentColor" />
      </svg>
    </div>
  );
}
