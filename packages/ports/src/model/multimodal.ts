import crypto from "node:crypto";
import zlib from "node:zlib";
import type { ImageContent } from "@earendil-works/pi-ai";

export const ALLOWED_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_PDF_STREAM_UNCOMPRESSED_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_PDF_TOTAL_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_PDF_STREAMS = 256;
export const DEFAULT_MAX_PDF_COMPRESSION_RATIO = 200;
export const DEFAULT_MAX_TABULAR_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_TEXT_CHARS = 200_000;
export const DEFAULT_MAX_CSV_PREVIEW_ROWS = 50;

export interface ParsedImageAttachment {
  kind: "image";
  filename?: string;
  mimeType: AllowedImageMimeType;
  byteLength: number;
  sha256: string;
  width?: number;
  height?: number;
  dataBase64: string;
  contentBlock: ImageContent;
}

export interface ParsedTabularAttachment {
  kind: "table";
  format: "csv" | "tsv";
  filename?: string;
  headers: string[];
  rowCount: number;
  columnCount: number;
  columnTypes: Record<string, "number" | "boolean" | "string" | "empty">;
  previewRows: string[][];
  truncatedRows: number;
  markdownSummary: string;
}

export interface ParsedTextAttachment {
  kind: "text";
  format: "text" | "markdown";
  filename?: string;
  text: string;
  originalChars: number;
  truncated: boolean;
  omittedChars: number;
}

export interface ParsedPdfAttachment {
  kind: "pdf";
  filename?: string;
  byteLength: number;
  sha256: string;
  extracted: boolean;
  isScannedImageOnly: boolean;
  requiresExternalExtractor: boolean;
  text: string;
  truncated: boolean;
  omittedChars: number;
  hasCompressedStreams?: boolean;
  decompressedBytes?: number;
  extractedVia?: "native" | "extractor" | "ocr" | "none";
}

export type PdfTextExtractor = (buffer: Buffer, filename?: string) => Promise<string> | string;

function sniffImageMime(buf: Buffer): AllowedImageMimeType | null {
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.byteLength >= 6 &&
    buf.subarray(0, 4).toString("ascii") === "GIF8" &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function parseImageDimensions(buf: Buffer, mime: AllowedImageMimeType): { width?: number; height?: number } {
  if (mime === "image/png" && buf.byteLength >= 24 && buf.subarray(12, 16).toString("ascii") === "IHDR") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (mime === "image/gif" && buf.byteLength >= 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  return {};
}

export function parseImageAttachment(params: {
  data: Buffer;
  mimeType: string;
  filename?: string;
  maxBytes?: number;
}): ParsedImageAttachment {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const declared = params.mimeType.trim().toLowerCase() as AllowedImageMimeType;
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(declared)) {
    throw new Error(`UnsupportedImageMime: ${params.mimeType}`);
  }
  if (params.data.byteLength === 0) {
    throw new Error("EmptyImageBuffer: image data must be non-empty");
  }
  if (params.data.byteLength > maxBytes) {
    throw new Error(`ImageTooLarge: ${params.data.byteLength} bytes exceeds cap ${maxBytes}`);
  }
  const sniffed = sniffImageMime(params.data);
  if (!sniffed) {
    throw new Error("InvalidImageMagicBytes: unrecognized image header");
  }
  if (sniffed !== declared) {
    throw new Error(`ImageMimeMismatch: declared ${declared} but magic bytes indicate ${sniffed}`);
  }

  const dims = parseImageDimensions(params.data, sniffed);
  const dataBase64 = params.data.toString("base64");
  const sha256 = crypto.createHash("sha256").update(params.data).digest("hex");
  return {
    kind: "image",
    filename: params.filename,
    mimeType: sniffed,
    byteLength: params.data.byteLength,
    sha256,
    width: dims.width,
    height: dims.height,
    dataBase64,
    contentBlock: { type: "image", data: dataBase64, mimeType: sniffed },
  };
}

function parseDelimitedRecords(raw: string, delimiter: string): string[][] {
  const text = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function inferColumnType(values: string[]): "number" | "boolean" | "string" | "empty" {
  const nonEmpty = values.filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return "empty";
  if (nonEmpty.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) return "number";
  if (nonEmpty.every((v) => /^(?:true|false)$/i.test(v))) return "boolean";
  return "string";
}

function escapeMdCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function parseTabularAttachment(params: {
  text: string | Buffer;
  format?: "csv" | "tsv";
  filename?: string;
  maxPreviewRows?: number;
  maxBytes?: number;
}): ParsedTabularAttachment {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_TABULAR_BYTES;
  const byteLength = Buffer.isBuffer(params.text)
    ? params.text.byteLength
    : Buffer.byteLength(params.text, "utf8");
  if (byteLength > maxBytes) {
    throw new Error(`TabularTooLarge: ${byteLength} bytes exceeds cap ${maxBytes}`);
  }
  const raw = Buffer.isBuffer(params.text) ? params.text.toString("utf8") : params.text;
  const format = params.format ?? (params.filename?.toLowerCase().endsWith(".tsv") ? "tsv" : "csv");
  const delimiter = format === "tsv" ? "\t" : ",";
  const maxPreview = params.maxPreviewRows ?? DEFAULT_MAX_CSV_PREVIEW_ROWS;

  const allRows = parseDelimitedRecords(raw, delimiter);
  if (allRows.length === 0) {
    return {
      kind: "table",
      format,
      filename: params.filename,
      headers: [],
      rowCount: 0,
      columnCount: 0,
      columnTypes: {},
      previewRows: [],
      truncatedRows: 0,
      markdownSummary: "(empty table)",
    };
  }

  const headers = allRows[0];
  const dataRows = allRows.slice(1).map((r) => {
    const padded = r.slice(0, headers.length);
    while (padded.length < headers.length) padded.push("");
    return padded;
  });

  const columnTypes: Record<string, "number" | "boolean" | "string" | "empty"> = {};
  headers.forEach((h, idx) => {
    const rawKey = h || `col_${idx + 1}`;
    const safeKey =
      rawKey === "__proto__" || rawKey === "constructor" || rawKey === "prototype"
        ? `col_${idx + 1}`
        : rawKey;
    Object.defineProperty(columnTypes, safeKey, {
      value: inferColumnType(dataRows.map((r) => r[idx] ?? "")),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  });

  const previewRows = dataRows.slice(0, maxPreview);
  const truncatedRows = Math.max(0, dataRows.length - previewRows.length);

  const mdLines = [
    `| ${headers.map(escapeMdCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...previewRows.map((r) => `| ${r.map(escapeMdCell).join(" | ")} |`),
  ];
  if (truncatedRows > 0) {
    mdLines.push(`_(${truncatedRows} additional rows omitted)_`);
  }

  return {
    kind: "table",
    format,
    filename: params.filename,
    headers,
    rowCount: dataRows.length,
    columnCount: headers.length,
    columnTypes,
    previewRows,
    truncatedRows,
    markdownSummary: mdLines.join("\n"),
  };
}

export function parseTextAttachment(params: {
  text: string | Buffer;
  format?: "text" | "markdown";
  filename?: string;
  maxChars?: number;
}): ParsedTextAttachment {
  const maxChars = params.maxChars ?? DEFAULT_MAX_TEXT_CHARS;
  const raw = Buffer.isBuffer(params.text) ? params.text.toString("utf8") : params.text;
  const normalized = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      let end = line.length;
      while (end > 0 && (line.charCodeAt(end - 1) === 0x20 || line.charCodeAt(end - 1) === 0x09)) {
        end -= 1;
      }
      return end === line.length ? line : line.slice(0, end);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const truncated = normalized.length > maxChars;
  const text = truncated ? normalized.slice(0, maxChars) : normalized;
  return {
    kind: "text",
    format: params.format ?? (params.filename?.toLowerCase().endsWith(".md") ? "markdown" : "text"),
    filename: params.filename,
    text,
    originalChars: normalized.length,
    truncated,
    omittedChars: Math.max(0, normalized.length - text.length),
  };
}

const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const UTF16BE_DECODER = new TextDecoder("utf-16be");
const STREAM_MARKER = Buffer.from("stream", "ascii");
const ENDSTREAM_MARKER = Buffer.from("endstream", "ascii");

function isPdfDelimiterOrSpace(code: number | undefined): boolean {
  if (code === undefined) return true;
  return (
    code <= 0x20 ||
    code === 0x28 || // (
    code === 0x29 || // )
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x5b || // [
    code === 0x5d || // ]
    code === 0x2f // /
  );
}

function decodeUtf16BeBytes(bytes: Buffer): string {
  const start = bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : 0;
  const evenLen = Math.floor((bytes.byteLength - start) / 2) * 2;
  if (evenLen <= 0) return "";
  return UTF16BE_DECODER.decode(bytes.subarray(start, start + evenLen));
}

function decodePdfBytesToText(bytes: Buffer): string {
  if (bytes.byteLength === 0) return "";
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes);
  }
  try {
    return STRICT_UTF8_DECODER.decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

function decodePdfHexString(rawHex: string): string {
  const clean = rawHex.replace(/\s+/g, "");
  if (clean.length === 0 || !/^[0-9a-fA-F]+$/.test(clean)) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, "hex");
  return decodePdfBytesToText(bytes);
}

interface PdfScanGuards {
  noClosingParen: boolean;
  unmatchedOpenParens: Set<number>;
  remainingLiteralScanSteps: number;
  remainingArrayScanSteps: number;
  noClosingAngle: boolean;
  noClosingBracket: boolean;
}

function isPdfHexOrWsCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66) ||
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0x00
  );
}

function readPdfLiteralString(
  latin: string,
  startIdx: number,
  guards?: PdfScanGuards,
): { value: string; nextIdx: number } | null {
  if (latin[startIdx] !== "(") return null;
  if (
    guards &&
    (guards.noClosingParen || guards.remainingLiteralScanSteps <= 0 || guards.unmatchedOpenParens.has(startIdx))
  ) {
    return null;
  }
  const bytes: number[] = [];
  const openStack: number[] = [startIdx];
  const escapedOpensAtDepth1: number[] = [];
  let sawClose = false;
  let stepBudgetExhausted = false;
  let j = startIdx + 1;
  while (j < latin.length && openStack.length > 0) {
    if (guards) {
      if (guards.remainingLiteralScanSteps <= 0) {
        stepBudgetExhausted = true;
        break;
      }
      guards.remainingLiteralScanSteps -= 1;
    }
    const ch = latin[j]!;
    if (ch === "\\") {
      const next = latin[j + 1];
      if (next === undefined) break;
      if (next === "(" && openStack.length === 1) {
        escapedOpensAtDepth1.push(j + 1);
      }
      if (next === "\r") {
        j += latin[j + 2] === "\n" ? 3 : 2;
        continue;
      }
      if (next === "\n") {
        j += 2;
        continue;
      }
      if (next >= "0" && next <= "7") {
        let oct = next;
        let step = 2;
        if (latin[j + 2] && latin[j + 2]! >= "0" && latin[j + 2]! <= "7") {
          oct += latin[j + 2]!;
          step = 3;
          if (latin[j + 3] && latin[j + 3]! >= "0" && latin[j + 3]! <= "7") {
            oct += latin[j + 3]!;
            step = 4;
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        j += step;
        continue;
      }
      if (next === "n") bytes.push(0x0a);
      else if (next === "r") bytes.push(0x0d);
      else if (next === "t") bytes.push(0x09);
      else if (next === "b") bytes.push(0x08);
      else if (next === "f") bytes.push(0x0c);
      else bytes.push(next.charCodeAt(0) & 0xff);
      j += 2;
      continue;
    }
    if (ch === "(") {
      openStack.push(j);
      bytes.push(0x28);
      j += 1;
      continue;
    }
    if (ch === ")") {
      sawClose = true;
      openStack.pop();
      j += 1;
      if (openStack.length > 0) bytes.push(0x29);
      continue;
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
    j += 1;
  }
  if (openStack.length !== 0) {
    if (guards && !stepBudgetExhausted) {
      if (!sawClose) {
        guards.noClosingParen = true;
      } else {
        for (const idx of openStack) guards.unmatchedOpenParens.add(idx);
        for (const idx of escapedOpensAtDepth1) guards.unmatchedOpenParens.add(idx);
      }
    }
    return null;
  }
  return { value: decodePdfBytesToText(Buffer.from(bytes)), nextIdx: j };
}

function readPdfHexToken(
  latin: string,
  startIdx: number,
  guards?: PdfScanGuards,
): { value: string; nextIdx: number } | null {
  if (guards?.noClosingAngle) return null;
  if (latin[startIdx] !== "<" || latin[startIdx + 1] === "<") return null;
  let j = startIdx + 1;
  while (j < latin.length) {
    const code = latin.charCodeAt(j);
    if (code === 0x3e) {
      return { value: decodePdfHexString(latin.slice(startIdx + 1, j)), nextIdx: j + 1 };
    }
    if (!isPdfHexOrWsCode(code)) return null;
    j += 1;
  }
  if (guards) guards.noClosingAngle = true;
  return null;
}

function skipPdfWs(latin: string, idx: number): number {
  let k = idx;
  while (k < latin.length) {
    const code = latin.charCodeAt(k);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c || code === 0x00) {
      k += 1;
    } else if (code === 0x25) {
      // PDF line comment `%...`
      while (k < latin.length && latin[k] !== "\n" && latin[k] !== "\r") k += 1;
    } else {
      break;
    }
  }
  return k;
}

function matchTextShowOperator(latin: string, idx: number): number {
  const k = skipPdfWs(latin, idx);
  if (latin[k] === "T" && latin[k + 1] === "j" && isPdfDelimiterOrSpace(latin.charCodeAt(k + 2))) {
    return k + 2;
  }
  if (latin[k] === "'" || latin[k] === '"') {
    return k + 1;
  }
  return -1;
}

/**
 * O(N) linear extractor for PDF text operators: `(...) Tj`, `<FEFF...> Tj`, and `[ ... ] TJ`.
 */
function extractPdfTextOperators(buf: Buffer): string {
  const latin = buf.toString("latin1");
  const chunks: string[] = [];
  const scanStepBudget = Math.max(8_192, latin.length * 4);
  const guards: PdfScanGuards = {
    noClosingParen: false,
    unmatchedOpenParens: new Set<number>(),
    remainingLiteralScanSteps: scanStepBudget,
    remainingArrayScanSteps: scanStepBudget,
    noClosingAngle: false,
    noClosingBracket: false,
  };
  let i = 0;

  while (i < latin.length) {
    const ch = latin[i]!;
    if (ch === "%") {
      while (i < latin.length && latin[i] !== "\n" && latin[i] !== "\r") i += 1;
      continue;
    }

    if (ch === "(" && !guards.noClosingParen && guards.remainingLiteralScanSteps > 0) {
      const lit = readPdfLiteralString(latin, i, guards);
      if (lit) {
        const afterOp = matchTextShowOperator(latin, lit.nextIdx);
        if (afterOp >= 0) {
          if (lit.value.trim().length > 0) chunks.push(lit.value);
          i = afterOp;
          continue;
        }
        i = lit.nextIdx;
        continue;
      }
    } else if (ch === "<" && latin[i + 1] !== "<" && !guards.noClosingAngle) {
      const hex = readPdfHexToken(latin, i, guards);
      if (hex) {
        const afterOp = matchTextShowOperator(latin, hex.nextIdx);
        if (afterOp >= 0) {
          if (hex.value.trim().length > 0) chunks.push(hex.value);
          i = afterOp;
          continue;
        }
        i = hex.nextIdx;
        continue;
      }
    } else if (ch === "[" && !guards.noClosingBracket && guards.remainingArrayScanSteps > 0) {
      let j = i + 1;
      let combined = "";
      let closed = false;
      while (j < latin.length) {
        if (guards.remainingArrayScanSteps <= 0) break;
        guards.remainingArrayScanSteps -= 1;
        j = skipPdfWs(latin, j);
        const cur = latin[j];
        if (cur === undefined) {
          guards.noClosingBracket = true;
          break;
        }
        if (cur === "]") {
          closed = true;
          j += 1;
          break;
        }
        if (cur === "(") {
          const lit = readPdfLiteralString(latin, j, guards);
          if (!lit) break;
          combined += lit.value;
          j = lit.nextIdx;
        } else if (cur === "<" && latin[j + 1] !== "<") {
          const hex = readPdfHexToken(latin, j, guards);
          if (!hex) break;
          combined += hex.value;
          j = hex.nextIdx;
        } else if (cur === "-" || cur === "+" || cur === "." || (cur >= "0" && cur <= "9")) {
          const numStart = j;
          j += 1;
          while (j < latin.length && ((latin[j]! >= "0" && latin[j]! <= "9") || latin[j] === ".")) j += 1;
          const kern = Number(latin.slice(numStart, j));
          if (Number.isFinite(kern) && kern <= -180 && combined.length > 0 && !combined.endsWith(" ")) {
            combined += " ";
          }
        } else {
          break;
        }
      }
      if (closed) {
        const opIdx = skipPdfWs(latin, j);
        if (latin[opIdx] === "T" && latin[opIdx + 1] === "J" && isPdfDelimiterOrSpace(latin.charCodeAt(opIdx + 2))) {
          if (combined.trim().length > 0) chunks.push(combined);
          i = opIdx + 2;
          continue;
        }
      }
    }

    i += 1;
  }

  return chunks.join("\n");
}

function isZlibLimitError(err: unknown): boolean {
  if (err instanceof RangeError) return true;
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (code === "ERR_BUFFER_TOO_LARGE" || code === "ERR_BUFFER_OUT_OF_BOUNDS") return true;
  }
  const msg = err instanceof Error ? err.message : "";
  return /maxOutputLength|larger than|buffer.*too large/i.test(msg);
}

function findPrecedingPdfDict(buf: Buffer, streamIdx: number): string {
  const windowStart = Math.max(0, streamIdx - 4096);
  const windowStr = buf.subarray(windowStart, streamIdx).toString("latin1");
  const endDict = windowStr.lastIndexOf(">>");
  if (endDict < 0) return "";
  let depth = 0;
  for (let i = endDict + 1; i >= 1; i -= 1) {
    if (windowStr[i] === ">" && windowStr[i - 1] === ">") {
      depth += 1;
      i -= 1;
    } else if (windowStr[i] === "<" && windowStr[i - 1] === "<") {
      depth -= 1;
      if (depth === 0) return windowStr.slice(i - 1, endDict + 2);
      i -= 1;
    }
  }
  return "";
}

function inflateFlateStreamBounded(rawSlice: Buffer, maxOutputLength: number): Buffer | null {
  try {
    return zlib.inflateSync(rawSlice, { maxOutputLength });
  } catch (err) {
    if (isZlibLimitError(err)) {
      throw new Error(`PdfDecompressionLimitExceeded: FlateDecode stream exceeds ${maxOutputLength} byte cap`);
    }
  }
  try {
    return zlib.inflateRawSync(rawSlice, { maxOutputLength });
  } catch (err) {
    if (isZlibLimitError(err)) {
      throw new Error(`PdfDecompressionLimitExceeded: raw FlateDecode stream exceeds ${maxOutputLength} byte cap`);
    }
    return null;
  }
}

function containsImageSubtype(buf: Buffer): boolean {
  return /\/Subtype\s*\/Image(?![A-Za-z0-9_])/.test(buf.toString("latin1"));
}

function extractPdfNativeContent(
  buf: Buffer,
  opts: {
    maxStreamUncompressedBytes: number;
    maxTotalUncompressedBytes: number;
    maxStreams: number;
    maxCompressionRatio: number;
  },
): {
  text: string;
  hasImageStreams: boolean;
  hasCompressedStreams: boolean;
  decompressedBytes: number;
} {
  const chunks: string[] = [];
  let hasImageStreams = containsImageSubtype(buf);
  let hasCompressedStreams = false;
  let decompressedBytes = 0;
  let streamCount = 0;
  let pos = 0;

  while (pos < buf.byteLength) {
    const sIdx = buf.indexOf(STREAM_MARKER, pos);
    if (sIdx < 0) break;

    const prevByte = sIdx > 0 ? buf[sIdx - 1] : 0x20;
    const afterStart = sIdx + STREAM_MARKER.byteLength;
    let bodyStart = -1;
    if (buf[afterStart] === 0x0d && buf[afterStart + 1] === 0x0a) bodyStart = afterStart + 2;
    else if (buf[afterStart] === 0x0a || buf[afterStart] === 0x0d) bodyStart = afterStart + 1;

    if (!isPdfDelimiterOrSpace(prevByte) || bodyStart < 0) {
      pos = afterStart;
      continue;
    }

    const eIdx = buf.indexOf(ENDSTREAM_MARKER, bodyStart);
    if (eIdx < 0) break;

    streamCount += 1;
    if (streamCount > opts.maxStreams) {
      throw new Error(`PdfDecompressionLimitExceeded: stream count exceeds cap ${opts.maxStreams}`);
    }

    let bodyEnd = eIdx;
    if (bodyEnd >= bodyStart + 2 && buf[bodyEnd - 2] === 0x0d && buf[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
    else if (bodyEnd >= bodyStart + 1 && (buf[bodyEnd - 1] === 0x0a || buf[bodyEnd - 1] === 0x0d)) bodyEnd -= 1;

    const rawSlice = buf.subarray(bodyStart, Math.max(bodyStart, bodyEnd));
    const dictText = findPrecedingPdfDict(buf, sIdx);
    const isImageStream = /\/Subtype\s*\/Image(?![A-Za-z0-9_])/.test(dictText);
    if (isImageStream) {
      hasImageStreams = true;
      pos = eIdx + ENDSTREAM_MARKER.byteLength;
      continue;
    }

    const isFlate = /\/Filter\s*(?:\/FlateDecode(?![A-Za-z0-9_])|\[[^\]]*\/FlateDecode(?![A-Za-z0-9_]))/.test(dictText);
    const hasFilter = /\/Filter\b/.test(dictText);

    if (isFlate) {
      hasCompressedStreams = true;
      const remainingTotal = opts.maxTotalUncompressedBytes - decompressedBytes;
      const streamCap = Math.min(opts.maxStreamUncompressedBytes, remainingTotal);
      if (streamCap <= 0) {
        throw new Error(
          `PdfDecompressionLimitExceeded: total decompressed PDF bytes exceed cap ${opts.maxTotalUncompressedBytes}`,
        );
      }
      const inflated = inflateFlateStreamBounded(rawSlice, streamCap);
      if (inflated) {
        if (
          inflated.byteLength >= 65_536 &&
          (rawSlice.byteLength === 0 || inflated.byteLength / rawSlice.byteLength > opts.maxCompressionRatio)
        ) {
          throw new Error(
            `PdfDecompressionLimitExceeded: compression ratio exceeds cap ${opts.maxCompressionRatio}x`,
          );
        }
        decompressedBytes += inflated.byteLength;
        if (decompressedBytes > opts.maxTotalUncompressedBytes) {
          throw new Error(
            `PdfDecompressionLimitExceeded: total decompressed PDF bytes exceed cap ${opts.maxTotalUncompressedBytes}`,
          );
        }
        const extracted = extractPdfTextOperators(inflated);
        if (extracted) chunks.push(extracted);
      }
    } else if (!hasFilter) {
      const extracted = extractPdfTextOperators(rawSlice);
      if (extracted) chunks.push(extracted);
    }

    pos = eIdx + ENDSTREAM_MARKER.byteLength;
  }

  if (streamCount === 0) {
    const inlineText = extractPdfTextOperators(buf);
    if (inlineText) chunks.push(inlineText);
  }

  return {
    text: chunks.join("\n"),
    hasImageStreams,
    hasCompressedStreams,
    decompressedBytes,
  };
}

export async function parsePdfAttachment(params: {
  data: Buffer;
  filename?: string;
  maxBytes?: number;
  maxChars?: number;
  maxStreamUncompressedBytes?: number;
  maxTotalUncompressedBytes?: number;
  maxStreams?: number;
  maxCompressionRatio?: number;
  extractor?: PdfTextExtractor;
  ocrExtractor?: PdfTextExtractor;
}): Promise<ParsedPdfAttachment> {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_PDF_BYTES;
  if (params.data.byteLength < 5 || params.data.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("InvalidPdfHeader: expected %PDF- magic prefix");
  }
  if (params.data.byteLength > maxBytes) {
    throw new Error(`PdfTooLarge: ${params.data.byteLength} bytes exceeds cap ${maxBytes}`);
  }

  const sha256 = crypto.createHash("sha256").update(params.data).digest("hex");

  if (params.extractor) {
    const rawExtracted = await params.extractor(params.data, params.filename);
    const normalized = parseTextAttachment({
      text: rawExtracted,
      format: "text",
      filename: params.filename,
      maxChars: params.maxChars,
    });
    const extracted = normalized.text.length > 0;
    const isScannedImageOnly = !extracted && containsImageSubtype(params.data);
    return {
      kind: "pdf",
      filename: params.filename,
      byteLength: params.data.byteLength,
      sha256,
      extracted,
      isScannedImageOnly,
      requiresExternalExtractor: false,
      text: normalized.text,
      truncated: normalized.truncated,
      omittedChars: normalized.omittedChars,
      extractedVia: extracted ? "extractor" : "none",
    };
  }

  const native = extractPdfNativeContent(params.data, {
    maxStreamUncompressedBytes: params.maxStreamUncompressedBytes ?? DEFAULT_MAX_PDF_STREAM_UNCOMPRESSED_BYTES,
    maxTotalUncompressedBytes: params.maxTotalUncompressedBytes ?? DEFAULT_MAX_PDF_TOTAL_UNCOMPRESSED_BYTES,
    maxStreams: params.maxStreams ?? DEFAULT_MAX_PDF_STREAMS,
    maxCompressionRatio: params.maxCompressionRatio ?? DEFAULT_MAX_PDF_COMPRESSION_RATIO,
  });

  const isScannedImageOnly = native.hasImageStreams && native.text.trim().length === 0;
  let finalRaw = native.text;
  let extractedVia: "native" | "ocr" | "none" = native.text.trim().length > 0 ? "native" : "none";

  if (isScannedImageOnly && params.ocrExtractor) {
    finalRaw = await params.ocrExtractor(params.data, params.filename);
    if (finalRaw.trim().length > 0) extractedVia = "ocr";
  }

  const normalized = parseTextAttachment({
    text: finalRaw,
    format: "text",
    filename: params.filename,
    maxChars: params.maxChars,
  });

  const extracted = normalized.text.length > 0;
  return {
    kind: "pdf",
    filename: params.filename,
    byteLength: params.data.byteLength,
    sha256,
    extracted,
    isScannedImageOnly,
    requiresExternalExtractor: !extracted,
    text: normalized.text,
    truncated: normalized.truncated,
    omittedChars: normalized.omittedChars,
    hasCompressedStreams: native.hasCompressedStreams,
    decompressedBytes: native.decompressedBytes,
    extractedVia: extracted ? extractedVia : "none",
  };
}
