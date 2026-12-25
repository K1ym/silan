import crypto from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";

export const DEFAULT_MAX_XLSX_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_XLSX_ENTRIES = 256;
export const DEFAULT_MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_XLSX_COMPRESSION_RATIO = 100;
export const DEFAULT_MAX_XLSX_PREVIEW_ROWS = 50;
const MAX_SHEET_COLUMNS = 16_384;
const MAX_SHEET_ROWS = 200_000;
const MAX_DENSE_CELLS = 500_000;

export type XlsxCellValue = string | number | boolean | Date | null;
export type XlsxParsedCellValue = string | number | boolean | null;
export type XlsxColumnType = "number" | "boolean" | "date" | "string" | "empty";

export interface XlsxWriteSheetInput {
  readonly name: string;
  readonly rows: ReadonlyArray<ReadonlyArray<XlsxCellValue | undefined>>;
}
export interface WriteXlsxWorkbookOptions {
  readonly sheets: readonly XlsxWriteSheetInput[];
  /** Neutralizes leading `=`, `+`, `-`, `@`, `\t`, `\r` formula-injection strings with `'` (default `true`). */
  readonly neutralizeFormulaInjection?: boolean;
}
export interface ParsedXlsxSheet {
  readonly name: string;
  readonly sheetPath: string;
  readonly headers: string[];
  readonly rawRows: XlsxParsedCellValue[][];
  readonly rows: string[][];
  readonly rowCount: number;
  readonly columnCount: number;
  readonly columnTypes: Record<string, XlsxColumnType>;
  readonly previewRows: string[][];
  readonly truncatedRows: number;
  readonly markdownPreview: string;
}
export interface ParsedXlsxAttachment {
  readonly kind: "xlsx";
  readonly filename?: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly sheetCount: number;
  readonly sheets: ParsedXlsxSheet[];
  readonly markdownPreview: string;
}
export interface ParseXlsxAttachmentOptions {
  readonly data: Buffer;
  readonly filename?: string;
  readonly maxBytes?: number;
  readonly maxEntries?: number;
  readonly maxEntryUncompressedBytes?: number;
  readonly maxTotalUncompressedBytes?: number;
  readonly maxCompressionRatio?: number;
  readonly maxPreviewRows?: number;
}

const FORMULA_INJECTION_RX = /^[\s\u0000-\u001f]*[=+\-@\t\r]/;
const ISO_DATE_RX = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?$/;
const XML_XXE_RX = /<!\s*(?:DOCTYPE|ENTITY)\b/i;
const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

export function neutralizeSpreadsheetFormula(value: string): string {
  return value.length > 0 && FORMULA_INJECTION_RX.test(value) ? `'${value}` : value;
}

export function columnLettersToIndex(letters: string): number {
  const upper = letters.toUpperCase();
  if (!/^[A-Z]{1,4}$/.test(upper)) throw new Error(`XlsxInvalidCellRef: invalid column letters '${letters}'`);
  let idx = 0;
  for (let i = 0; i < upper.length; i += 1) idx = idx * 26 + (upper.charCodeAt(i) - 64);
  return idx - 1;
}

export function columnIndexToLetters(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_SHEET_COLUMNS) throw new Error(`XlsxInvalidColumnIndex: ${index}`);
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const escapeXml = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, tok: string) => {
    if (tok === "amp") return "&";
    if (tok === "lt") return "<";
    if (tok === "gt") return ">";
    if (tok === "quot") return '"';
    if (tok === "apos") return "'";
    const cp = tok.startsWith("#x") || tok.startsWith("#X") ? parseInt(tok.slice(2), 16) : parseInt(tok.slice(1), 10);
    return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

function assertSafeXml(xml: string, entryName: string): void {
  if (XML_XXE_RX.test(xml)) throw new Error(`XlsxXxeBlocked: forbidden XML DOCTYPE/ENTITY declaration in '${entryName}'`);
}

function assertSafeZipEntryName(rawName: string): string {
  if (!rawName || rawName.includes("\u0000") || rawName.includes("\\") || rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) {
    throw new Error(`XlsxPathTraversalDenied: invalid archive entry '${rawName}'`);
  }
  if (rawName.split("/").some((seg) => seg === ".." || seg === ".")) {
    throw new Error(`XlsxPathTraversalDenied: traversal segment in archive entry '${rawName}'`);
  }
  const normalized = path.posix.normalize(rawName);
  if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`XlsxPathTraversalDenied: escaped archive entry '${rawName}'`);
  }
  return normalized;
}

function isZlibBombError(err: unknown): boolean {
  if (err instanceof RangeError) return true;
  const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
  return code === "ERR_BUFFER_TOO_LARGE" || code === "ERR_BUFFER_OUT_OF_BOUNDS";
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.byteLength - 65_557);
  for (let i = buf.byteLength - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.byteLength) return i;
  }
  return -1;
}

function readZipEntriesSecure(
  buf: Buffer,
  limits: { maxEntries: number; maxEntryUncompressedBytes: number; maxTotalUncompressedBytes: number; maxCompressionRatio: number },
): Map<string, Buffer> {
  if (buf.byteLength < 22) throw new Error("XlsxInvalidArchive: buffer too small for ZIP archive");
  const eocdOff = findEocdOffset(buf);
  if (eocdOff < 0) throw new Error("XlsxInvalidArchive: missing ZIP end-of-central-directory record");
  const entryCount = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new Error("XlsxInvalidArchive: ZIP64 archives are not supported");
  if (entryCount > limits.maxEntries) throw new Error(`XlsxZipLimitExceeded: entry count ${entryCount} exceeds cap ${limits.maxEntries}`);
  if (cdOffset + cdSize > eocdOff) throw new Error("XlsxInvalidArchive: central directory bounds exceed archive size");

  const entries = new Map<string, Buffer>();
  let totalUncompressed = 0;
  let offset = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > cdOffset + cdSize || buf.readUInt32LE(offset) !== 0x02014b50) throw new Error("XlsxInvalidArchive: corrupt central directory header");
    const method = buf.readUInt16LE(offset + 10);
    const expectedCrc = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const declaredUncompressed = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOff = buf.readUInt32LE(offset + 42);
    if (offset + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) throw new Error("XlsxInvalidArchive: truncated central directory entry");
    const rawName = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
    if (rawName.endsWith("/")) continue;

    const name = assertSafeZipEntryName(rawName);
    if (entries.has(name)) throw new Error(`XlsxInvalidArchive: duplicate archive entry '${name}'`);
    if (declaredUncompressed > limits.maxEntryUncompressedBytes || totalUncompressed + declaredUncompressed > limits.maxTotalUncompressedBytes) {
      throw new Error(`XlsxZipBombDetected: entry '${name}' uncompressed size exceeds safety cap`);
    }
    if (localHeaderOff + 30 > buf.byteLength || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) throw new Error(`XlsxInvalidArchive: corrupt local header for '${name}'`);
    const dataStart = localHeaderOff + 30 + buf.readUInt16LE(localHeaderOff + 26) + buf.readUInt16LE(localHeaderOff + 28);
    if (dataStart + compressedSize > buf.byteLength) throw new Error(`XlsxInvalidArchive: truncated payload for '${name}'`);
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);
    const entryCap = Math.min(limits.maxEntryUncompressedBytes, limits.maxTotalUncompressedBytes - totalUncompressed);

    let uncompressed: Buffer;
    if (method === 0) {
      if (compressed.byteLength > entryCap) throw new Error(`XlsxZipBombDetected: stored entry '${name}' exceeds cap`);
      uncompressed = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        uncompressed = zlib.inflateRawSync(compressed, { maxOutputLength: entryCap });
      } catch (err) {
        if (isZlibBombError(err)) throw new Error(`XlsxZipBombDetected: entry '${name}' exceeded cap ${entryCap}`);
        throw new Error(`XlsxCorruptArchive: failed to inflate entry '${name}'`);
      }
      if (uncompressed.byteLength >= 4096 && (compressed.byteLength === 0 || uncompressed.byteLength / compressed.byteLength > limits.maxCompressionRatio)) {
        throw new Error(`XlsxZipBombDetected: entry '${name}' compression ratio exceeds cap ${limits.maxCompressionRatio}x`);
      }
    } else {
      throw new Error(`XlsxUnsupportedCompression: method ${method} for '${name}'`);
    }
    if ((zlib.crc32(uncompressed) >>> 0) !== expectedCrc) throw new Error(`XlsxCorruptArchive: CRC-32 mismatch for '${name}'`);
    totalUncompressed += uncompressed.byteLength;
    if (totalUncompressed > limits.maxTotalUncompressedBytes) throw new Error("XlsxZipBombDetected: total uncompressed size exceeds cap");
    entries.set(name, uncompressed);
  }
  return entries;
}

function buildZipArchive(files: ReadonlyArray<{ readonly name: string; readonly data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const crc = zlib.crc32(file.data) >>> 0;
    const deflated = zlib.deflateRawSync(file.data, { level: 6 });
    const useDeflate = deflated.byteLength < file.data.byteLength;
    const payload = useDeflate ? deflated : file.data;
    const method = useDeflate ? 8 : 0;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(payload.byteLength, 18);
    localHdr.writeUInt32LE(file.data.byteLength, 22);
    localHdr.writeUInt16LE(nameBuf.byteLength, 26);
    localParts.push(localHdr, nameBuf, payload);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(0x0800, 8);
    cdHdr.writeUInt16LE(method, 10);
    cdHdr.writeUInt32LE(crc, 16);
    cdHdr.writeUInt32LE(payload.byteLength, 20);
    cdHdr.writeUInt32LE(file.data.byteLength, 24);
    cdHdr.writeUInt16LE(nameBuf.byteLength, 28);
    cdHdr.writeUInt32LE(offset, 42);
    cdParts.push(cdHdr, nameBuf);
    offset += localHdr.byteLength + nameBuf.byteLength + payload.byteLength;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function isXmlAttrNameStart(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

function isXmlAttrNameChar(code: number): boolean {
  return (
    isXmlAttrNameStart(code) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x3a ||
    code === 0x2e ||
    code === 0x2d
  );
}

function isXmlWsCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function parseXmlAttrs(attrRaw: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  let i = 0;
  const len = attrRaw.length;
  while (i < len) {
    while (i < len && !isXmlAttrNameStart(attrRaw.charCodeAt(i))) i += 1;
    if (i >= len) break;
    const nameStart = i;
    i += 1;
    while (i < len && isXmlAttrNameChar(attrRaw.charCodeAt(i))) i += 1;
    const name = attrRaw.slice(nameStart, i);
    while (i < len && isXmlWsCode(attrRaw.charCodeAt(i))) i += 1;
    if (i >= len || attrRaw.charCodeAt(i) !== 0x3d) continue; // '='
    i += 1;
    while (i < len && isXmlWsCode(attrRaw.charCodeAt(i))) i += 1;
    if (i >= len) break;
    const quoteCode = attrRaw.charCodeAt(i);
    if (quoteCode !== 0x22 && quoteCode !== 0x27) continue; // '"' or "'"
    const quoteChar = quoteCode === 0x22 ? '"' : "'";
    const closeIdx = attrRaw.indexOf(quoteChar, i + 1);
    if (closeIdx < 0) break;
    attrs[name] = decodeXmlEntities(attrRaw.slice(i + 1, closeIdx));
    i = closeIdx + 1;
  }
  return attrs;
}

function stripQuotedAndBracketedFormatSegments(formatCode: string): string {
  let out = "";
  let i = 0;
  let noMoreQuote = false;
  let noMoreBracket = false;
  while (i < formatCode.length) {
    const ch = formatCode[i]!;
    if (ch === '"' && !noMoreQuote) {
      const closeIdx = formatCode.indexOf('"', i + 1);
      if (closeIdx < 0) {
        noMoreQuote = true;
        out += ch;
        i += 1;
      } else {
        i = closeIdx + 1;
      }
      continue;
    }
    if (ch === "[" && !noMoreBracket) {
      const closeIdx = formatCode.indexOf("]", i + 1);
      if (closeIdx < 0) {
        noMoreBracket = true;
        out += ch;
        i += 1;
      } else {
        i = closeIdx + 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function isXmlTagNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

/**
 * Strict O(N) cursor scanner for XML elements (`<tag .../>` or `<tag ...>...</tag>`).
 * Prevents O(N^2) regex backtracking on unclosed repeated tags (e.g. `"<row>".repeat(30_000)`).
 */
function forEachXmlElement(
  xml: string,
  tagName: string,
  onElement: (attrsRaw: string, inner: string | null) => void,
): void {
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let pos = 0;
  while (pos < xml.length) {
    const openIdx = xml.indexOf(openPrefix, pos);
    if (openIdx < 0) break;
    const afterNameIdx = openIdx + openPrefix.length;
    if (!isXmlTagNameBoundary(xml[afterNameIdx])) {
      pos = afterNameIdx;
      continue;
    }
    const gtIdx = xml.indexOf(">", afterNameIdx);
    if (gtIdx < 0) break;
    const selfClosing = gtIdx > afterNameIdx && xml[gtIdx - 1] === "/";
    const attrsRaw = xml.slice(afterNameIdx, selfClosing ? gtIdx - 1 : gtIdx);
    if (selfClosing) {
      onElement(attrsRaw, null);
      pos = gtIdx + 1;
      continue;
    }
    const closeIdx = xml.indexOf(closeTag, gtIdx + 1);
    if (closeIdx < 0) break;
    onElement(attrsRaw, xml.slice(gtIdx + 1, closeIdx));
    pos = closeIdx + closeTag.length;
  }
}

function extractFirstXmlTagText(xml: string, tagName: string): string | null {
  let found: string | null = null;
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let pos = 0;
  while (pos < xml.length) {
    const openIdx = xml.indexOf(openPrefix, pos);
    if (openIdx < 0) break;
    const afterNameIdx = openIdx + openPrefix.length;
    if (!isXmlTagNameBoundary(xml[afterNameIdx])) {
      pos = afterNameIdx;
      continue;
    }
    const gtIdx = xml.indexOf(">", afterNameIdx);
    if (gtIdx < 0) break;
    if (gtIdx > afterNameIdx && xml[gtIdx - 1] === "/") return "";
    const closeIdx = xml.indexOf(closeTag, gtIdx + 1);
    if (closeIdx < 0) break;
    found = decodeXmlEntities(xml.slice(gtIdx + 1, closeIdx));
    break;
  }
  return found;
}

function extractTagTextConcat(xml: string, tagName: string): string {
  const parts: string[] = [];
  forEachXmlElement(xml, tagName, (_attrsRaw, inner) => {
    if (inner !== null) parts.push(decodeXmlEntities(inner));
  });
  return parts.join("");
}

function parseSharedStringsXml(xml: string): string[] {
  assertSafeXml(xml, "xl/sharedStrings.xml");
  const out: string[] = [];
  forEachXmlElement(xml, "si", (_attrsRaw, inner) => {
    if (inner !== null) out.push(extractTagTextConcat(inner, "t"));
  });
  return out;
}

function parseDateStyleIndices(xml: string | undefined): Set<number> {
  const dateStyles = new Set<number>();
  if (!xml) return dateStyles;
  assertSafeXml(xml, "xl/styles.xml");
  const customDateFmtIds = new Set<number>();
  forEachXmlElement(xml, "numFmt", (attrsRaw) => {
    const attrs = parseXmlAttrs(attrsRaw);
    const id = Number(attrs.numFmtId);
    if (Number.isInteger(id) && /[ymd]/i.test(stripQuotedAndBracketedFormatSegments(attrs.formatCode ?? ""))) {
      customDateFmtIds.add(id);
    }
  });
  let cellXfsInner: string | null = null;
  forEachXmlElement(xml, "cellXfs", (_attrsRaw, inner) => {
    if (cellXfsInner === null && inner !== null) cellXfsInner = inner;
  });
  if (!cellXfsInner) return dateStyles;
  let idx = 0;
  forEachXmlElement(cellXfsInner, "xf", (attrsRaw) => {
    const numFmtId = Number(parseXmlAttrs(attrsRaw).numFmtId ?? "-1");
    if (BUILTIN_DATE_FMT_IDS.has(numFmtId) || customDateFmtIds.has(numFmtId)) dateStyles.add(idx);
    idx += 1;
  });
  return dateStyles;
}

function excelSerialToIsoDate(serial: number): string {
  const dt = new Date(Math.round(EXCEL_EPOCH_UTC_MS + serial * MS_PER_DAY));
  if (Number.isNaN(dt.getTime())) return String(serial);
  const iso = dt.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

function resolveWorkbookSheets(entries: Map<string, Buffer>): Array<{ name: string; sheetPath: string }> {
  const relsById = new Map<string, string>();
  const relsBuf = entries.get("xl/_rels/workbook.xml.rels");
  if (relsBuf) {
    const relsXml = relsBuf.toString("utf8");
    assertSafeXml(relsXml, "xl/_rels/workbook.xml.rels");
    forEachXmlElement(relsXml, "Relationship", (attrsRaw) => {
      const attrs = parseXmlAttrs(attrsRaw);
      if (!attrs.Id || !attrs.Target) return;
      if (attrs.Target.includes("\u0000") || attrs.Target.includes("\\") || attrs.Target.split("/").some((seg) => seg === "..")) {
        throw new Error(`XlsxPathTraversalDenied: traversal segment in workbook relationship '${attrs.Target}'`);
      }
      relsById.set(
        attrs.Id,
        attrs.Target.startsWith("/") ? assertSafeZipEntryName(attrs.Target.slice(1)) : assertSafeZipEntryName(path.posix.join("xl", attrs.Target)),
      );
    });
  }
  const sheets: Array<{ name: string; sheetPath: string }> = [];
  const wbBuf = entries.get("xl/workbook.xml");
  if (wbBuf) {
    const wbXml = wbBuf.toString("utf8");
    assertSafeXml(wbXml, "xl/workbook.xml");
    let fallbackIdx = 1;
    forEachXmlElement(wbXml, "sheet", (attrsRaw) => {
      const attrs = parseXmlAttrs(attrsRaw);
      const rid = attrs["r:id"] ?? attrs.id;
      const target = (rid ? relsById.get(rid) : undefined) ?? `xl/worksheets/sheet${fallbackIdx}.xml`;
      if (entries.has(target)) sheets.push({ name: attrs.name?.trim() || `Sheet${fallbackIdx}`, sheetPath: target });
      fallbackIdx += 1;
    });
  }
  if (sheets.length === 0) {
    [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach((p, idx) => sheets.push({ name: `Sheet${idx + 1}`, sheetPath: p }));
  }
  return sheets;
}

function inferXlsxColumnType(values: readonly XlsxParsedCellValue[]): XlsxColumnType {
  const nonEmpty = values.filter((v) => v !== null && v !== "");
  if (nonEmpty.length === 0) return "empty";
  if (nonEmpty.every((v) => typeof v === "boolean")) return "boolean";
  if (nonEmpty.every((v) => typeof v === "number")) return "number";
  if (nonEmpty.every((v) => typeof v === "string" && ISO_DATE_RX.test(v))) return "date";
  return "string";
}

function parseWorksheetXml(params: {
  name: string; sheetPath: string; xml: string; sharedStrings: readonly string[]; dateStyles: ReadonlySet<number>; maxPreviewRows: number;
}): ParsedXlsxSheet {
  assertSafeXml(params.xml, params.sheetPath);
  const sparseRows = new Map<number, Map<number, XlsxParsedCellValue>>();
  let maxCol = -1;
  let autoRow = 0;

  forEachXmlElement(params.xml, "row", (rowAttrsRaw, rowInner) => {
    const rAttrs = parseXmlAttrs(rowAttrsRaw);
    const rowIdx = rAttrs.r && /^\d+$/.test(rAttrs.r) ? Number(rAttrs.r) - 1 : autoRow;
    autoRow = rowIdx + 1;
    if (rowIdx < 0 || rowIdx >= MAX_SHEET_ROWS) throw new Error(`XlsxRowLimitExceeded: row ${rowIdx + 1} exceeds cap`);

    if (!rowInner) return;

    let autoCol = 0;
    const cellMap = sparseRows.get(rowIdx) ?? new Map<number, XlsxParsedCellValue>();
    forEachXmlElement(rowInner, "c", (cellAttrsRaw, cellInner) => {
      const cAttrs = parseXmlAttrs(cellAttrsRaw);
      const inner = cellInner ?? "";
      let colIdx = autoCol;
      if (cAttrs.r) {
        const refMatch = /^([A-Za-z]{1,4})(\d+)$/.exec(cAttrs.r);
        if (!refMatch) throw new Error(`XlsxInvalidCellRef: '${cAttrs.r}'`);
        colIdx = columnLettersToIndex(refMatch[1]!);
      }
      autoCol = colIdx + 1;
      if (colIdx >= MAX_SHEET_COLUMNS) throw new Error(`XlsxColumnLimitExceeded: column ${colIdx} exceeds cap`);

      const cellType = cAttrs.t ?? "n";
      const styleIdx = cAttrs.s !== undefined ? Number(cAttrs.s) : -1;
      let val: XlsxParsedCellValue = null;
      if (cellType === "inlineStr") {
        val = extractTagTextConcat(inner, "t");
      } else {
        const rawV = extractFirstXmlTagText(inner, "v") ?? "";
        if (cellType === "s") {
          const sIdx = Number(rawV);
          val = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < params.sharedStrings.length ? params.sharedStrings[sIdx]! : "";
        } else if (cellType === "b") {
          val = rawV === "1" || rawV.toLowerCase() === "true";
        } else if (cellType === "str" || cellType === "e" || cellType === "d") {
          val = rawV;
        } else if (rawV !== "") {
          const num = Number(rawV);
          val = Number.isFinite(num) ? (params.dateStyles.has(styleIdx) ? excelSerialToIsoDate(num) : num) : rawV;
        }
      }
      if (val !== null) {
        cellMap.set(colIdx, val);
        if (colIdx > maxCol) maxCol = colIdx;
      }
    });
    if (cellMap.size > 0) sparseRows.set(rowIdx, cellMap);
  });

  const colCount = maxCol + 1;
  if (sparseRows.size === 0 || colCount <= 0) {
    return { name: params.name, sheetPath: params.sheetPath, headers: [], rawRows: [], rows: [], rowCount: 0, columnCount: 0, columnTypes: {}, previewRows: [], truncatedRows: 0, markdownPreview: `### ${params.name}\n(empty sheet)` };
  }
  if (sparseRows.size * colCount > MAX_DENSE_CELLS) {
    throw new Error(
      `XlsxCellLimitExceeded: dense cell grid (${sparseRows.size} x ${colCount} = ${sparseRows.size * colCount}) exceeds cap ${MAX_DENSE_CELLS}`,
    );
  }
  const rawRows: XlsxParsedCellValue[][] = [...sparseRows.keys()].sort((a, b) => a - b).map((rIdx) => {
    const dense: XlsxParsedCellValue[] = new Array(colCount).fill(null);
    for (const [cIdx, v] of sparseRows.get(rIdx)!.entries()) dense[cIdx] = v;
    return dense;
  });
  const headers = rawRows[0]!.map((v, idx) => (v === null || String(v).trim() === "" ? `col_${idx + 1}` : String(v)));
  const dataRawRows = rawRows.slice(1);
  const rows = dataRawRows.map((r) => r.map((v) => (v === null ? "" : String(v))));
  const columnTypes: Record<string, XlsxColumnType> = {};
  headers.forEach((h, idx) => {
    const safeKey =
      h === "__proto__" || h === "constructor" || h === "prototype" ? `col_${idx + 1}` : h;
    Object.defineProperty(columnTypes, safeKey, {
      value: inferXlsxColumnType(dataRawRows.map((r) => r[idx] ?? null)),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  });
  const previewRows = rows.slice(0, params.maxPreviewRows);
  const truncatedRows = Math.max(0, rows.length - previewRows.length);
  const fmtMd = (c: string) => c.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const mdLines = [`### ${params.name}`, `| ${headers.map(fmtMd).join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`, ...previewRows.map((r) => `| ${r.map(fmtMd).join(" | ")} |`)];
  if (truncatedRows > 0) mdLines.push(`_(${truncatedRows} additional rows omitted)_`);
  return { name: params.name, sheetPath: params.sheetPath, headers, rawRows, rows, rowCount: rows.length, columnCount: colCount, columnTypes, previewRows, truncatedRows, markdownPreview: mdLines.join("\n") };
}

/** Parses an OOXML `.xlsx` workbook buffer with zero external dependencies and ZIP-bomb/XXE/traversal guards (`F-03.01`). */
export function parseXlsxAttachment(params: ParseXlsxAttachmentOptions): ParsedXlsxAttachment {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_XLSX_BYTES;
  if (params.data.byteLength === 0) throw new Error("EmptyXlsxBuffer: xlsx buffer must be non-empty");
  if (params.data.byteLength > maxBytes) throw new Error(`XlsxTooLarge: ${params.data.byteLength} bytes exceeds cap ${maxBytes}`);

  const entries = readZipEntriesSecure(params.data, {
    maxEntries: params.maxEntries ?? DEFAULT_MAX_XLSX_ENTRIES,
    maxEntryUncompressedBytes: params.maxEntryUncompressedBytes ?? DEFAULT_MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES,
    maxTotalUncompressedBytes: params.maxTotalUncompressedBytes ?? DEFAULT_MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES,
    maxCompressionRatio: params.maxCompressionRatio ?? DEFAULT_MAX_XLSX_COMPRESSION_RATIO,
  });
  const sharedStrings = entries.has("xl/sharedStrings.xml") ? parseSharedStringsXml(entries.get("xl/sharedStrings.xml")!.toString("utf8")) : [];
  const dateStyles = parseDateStyleIndices(entries.get("xl/styles.xml")?.toString("utf8"));
  const sheetRefs = resolveWorkbookSheets(entries);
  if (sheetRefs.length === 0) throw new Error("XlsxInvalidWorkbook: workbook contains no worksheets");

  const maxPreviewRows = params.maxPreviewRows ?? DEFAULT_MAX_XLSX_PREVIEW_ROWS;
  const sheets = sheetRefs.map((ref) =>
    parseWorksheetXml({ name: ref.name, sheetPath: ref.sheetPath, xml: entries.get(ref.sheetPath)!.toString("utf8"), sharedStrings, dateStyles, maxPreviewRows }),
  );
  return {
    kind: "xlsx", filename: params.filename, byteLength: params.data.byteLength,
    sha256: crypto.createHash("sha256").update(params.data).digest("hex"),
    sheetCount: sheets.length, sheets, markdownPreview: sheets.map((s) => s.markdownPreview).join("\n\n"),
  };
}

function sanitizeSheetName(raw: string, index: number, used: Set<string>): string {
  const cleaned = raw.replace(/[:\\/?*[\]]/g, "_").trim().slice(0, 31) || `Sheet${index + 1}`;
  let candidate = cleaned;
  for (let suffix = 2; used.has(candidate.toLowerCase()); suffix += 1) {
    const tag = `_${suffix}`;
    candidate = `${cleaned.slice(0, 31 - tag.length)}${tag}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Writes multi-sheet tabular data into a standards-compliant OOXML `.xlsx` Buffer with formula-injection neutralization (`neutralizeFormulaInjection = true`). */
export function writeXlsxWorkbook(params: WriteXlsxWorkbookOptions): Buffer {
  if (!params.sheets || params.sheets.length === 0) throw new Error("XlsxWriteError: at least one worksheet is required");
  const neutralize = params.neutralizeFormulaInjection !== false;
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();
  const internString = (raw: string): number => {
    const safe = neutralize ? neutralizeSpreadsheetFormula(raw) : raw;
    const existing = sharedIndex.get(safe);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(safe);
    sharedIndex.set(safe, idx);
    return idx;
  };

  const usedNames = new Set<string>();
  const sheetFiles = params.sheets.map((sheet, sIdx) => {
    const safeName = sanitizeSheetName(sheet.name, sIdx, usedNames);
    const rowXmls: string[] = [];
    sheet.rows.forEach((row, rIdx) => {
      const cellsXml: string[] = [];
      row.forEach((cell, cIdx) => {
        if (cell === null || cell === undefined) return;
        const ref = `${columnIndexToLetters(cIdx)}${rIdx + 1}`;
        if (typeof cell === "boolean") cellsXml.push(`<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`);
        else if (typeof cell === "number" && Number.isFinite(cell)) cellsXml.push(`<c r="${ref}"><v>${cell}</v></c>`);
        else if (cell instanceof Date && !Number.isNaN(cell.getTime())) cellsXml.push(`<c r="${ref}" s="1"><v>${(cell.getTime() - EXCEL_EPOCH_UTC_MS) / MS_PER_DAY}</v></c>`);
        else {
          const strVal = String(cell);
          if (strVal.length > 0) cellsXml.push(`<c r="${ref}" t="s"><v>${internString(strVal)}</v></c>`);
        }
      });
      if (cellsXml.length > 0) rowXmls.push(`<row r="${rIdx + 1}">${cellsXml.join("")}</row>`);
    });
    return {
      name: safeName, relId: `rId${sIdx + 1}`, path: `xl/worksheets/sheet${sIdx + 1}.xml`,
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXmls.join("")}</sheetData></worksheet>`,
    };
  });

  const xmlDecl = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const contentTypesXml = `${xmlDecl}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>${sheetFiles.map((s) => `<Override PartName="/${s.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`;
  const rootRelsXml = `${xmlDecl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbookXml = `${xmlDecl}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetFiles.map((s, idx) => `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="${s.relId}"/>`).join("")}</sheets></workbook>`;
  const wbRelsXml = `${xmlDecl}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetFiles.map((s) => `<Relationship Id="${s.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.path.slice(3)}"/>`).join("")}<Relationship Id="rId${sheetFiles.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${sheetFiles.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const stylesXml = `${xmlDecl}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const sharedStringsXml = `${xmlDecl}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings.map((s) => `<si><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ""}>${escapeXml(s)}</t></si>`).join("")}</sst>`;

  return buildZipArchive([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(wbRelsXml, "utf8") },
    { name: "xl/styles.xml", data: Buffer.from(stylesXml, "utf8") },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sharedStringsXml, "utf8") },
    ...sheetFiles.map((s) => ({ name: s.path, data: Buffer.from(s.xml, "utf8") })),
  ]);
}
