import type { S2BatchFilePatch, S2FileLineEdit, S2FileTextEdit } from "../../contracts/src/index.ts";

export const S2_FILE_PATCH_MAX_BYTES = 4 * 1024 * 1024;

export type S2FilePatchErrorCode =
  | "PatchTargetNotFound"
  | "PatchTargetAmbiguous"
  | "PatchEditsOverlap"
  | "PatchNoChange"
  | "PatchLineOutOfRange"
  | "PatchSizeLimitExceeded"
  | "PatchNewFilePartialDenied";

export class S2FilePatchError extends Error {
  readonly code: S2FilePatchErrorCode;
  constructor(code: S2FilePatchErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "S2FilePatchError";
    this.code = code;
  }
}

export interface ResolvedBatchFilePatch {
  newContent: string;
  bytesChanged: number;
  mode: "full" | "edits" | "lineEdits";
  /** Untouched pre-edit slices with edited spans replaced by gap markers (for delta leak inspection). */
  untouchedBaseline?: string;
  /** Concatenated newly inserted edit text (for direct secret inspection independent of baseline). */
  insertedText?: string;
}
interface RawLine { lineNumber: number; startOffset: number; contentEndOffset: number; fullEndOffset: number; eol: "\r\n" | "\n" | ""; }
interface NormalizedDoc { text: string; rawStart: number[]; rawEnd: number[]; lineContentEnd: number[]; }
interface ResolvedSpan { start: number; end: number; replacement: string; }

function adaptEol(text: string, targetEol: "\r\n" | "\n"): string {
  const lf = text.replace(/\r\n/g, "\n");
  return targetEol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
}

function normalizeChars(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00A0/g, " ");
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (needle.length === 0) return [];
  const hits: number[] = [];
  for (let from = 0; from <= haystack.length - needle.length; ) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    hits.push(idx);
    from = idx + 1;
  }
  return hits;
}

function parseLines(text: string): RawLine[] {
  const lines: RawLine[] = [];
  for (let pos = 0, lineNumber = 1; pos < text.length; lineNumber += 1) {
    const lfIdx = text.indexOf("\n", pos);
    if (lfIdx === -1) {
      lines.push({ lineNumber, startOffset: pos, contentEndOffset: text.length, fullEndOffset: text.length, eol: "" });
      break;
    }
    const isCrlf = lfIdx > pos && text.charCodeAt(lfIdx - 1) === 13;
    lines.push({ lineNumber, startOffset: pos, contentEndOffset: isCrlf ? lfIdx - 1 : lfIdx, fullEndOffset: lfIdx + 1, eol: isCrlf ? "\r\n" : "\n" });
    pos = lfIdx + 1;
  }
  return lines;
}

function buildNormalizedDoc(raw: string, lines: RawLine[]): NormalizedDoc {
  const chunks: string[] = [];
  const rawStart: number[] = [];
  const rawEnd: number[] = [];
  const lineContentEnd: number[] = [];
  for (const line of lines) {
    const normLine = normalizeChars(raw.slice(line.startOffset, line.contentEndOffset)).replace(/[ \t]+$/, "");
    chunks.push(normLine);
    for (let j = 0; j < normLine.length; j++) {
      rawStart.push(line.startOffset + j);
      rawEnd.push(line.startOffset + j + 1);
      lineContentEnd.push(line.contentEndOffset);
    }
    if (line.eol !== "") {
      chunks.push("\n");
      rawStart.push(line.contentEndOffset);
      rawEnd.push(line.fullEndOffset);
      lineContentEnd.push(line.fullEndOffset);
    }
  }
  return { text: chunks.join(""), rawStart, rawEnd, lineContentEnd };
}

function applySpans(path: string, currentContent: string, spans: ResolvedSpan[], maxBytes: number, mode: "edits" | "lineEdits"): ResolvedBatchFilePatch {
  let newContent = currentContent;
  let untouchedBaseline = currentContent;
  let bytesChanged = 0;
  const insertedParts: string[] = [];
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i]!;
    bytesChanged += Math.max(Buffer.byteLength(currentContent.slice(s.start, s.end), "utf8"), Buffer.byteLength(s.replacement, "utf8"));
    newContent = newContent.slice(0, s.start) + s.replacement + newContent.slice(s.end);
    untouchedBaseline = untouchedBaseline.slice(0, s.start) + "\n\u0000\n" + untouchedBaseline.slice(s.end);
    if (s.replacement.length > 0) insertedParts.push(s.replacement);
  }
  if (newContent === currentContent) throw new S2FilePatchError("PatchNoChange", `Patch produced no change for '${path}'`);
  if (Buffer.byteLength(newContent, "utf8") > maxBytes) {
    throw new S2FilePatchError("PatchSizeLimitExceeded", `Patched file '${path}' exceeds ${maxBytes} UTF-8 bytes`);
  }
  return { newContent, bytesChanged, mode, untouchedBaseline, insertedText: insertedParts.reverse().join("\n") };
}

function resolveTextEdits(path: string, currentContent: string, edits: S2FileTextEdit[], eol: "\r\n" | "\n", maxBytes: number): ResolvedBatchFilePatch {
  let charNormDoc: string | undefined;
  let normDoc: NormalizedDoc | undefined;
  const spans: ResolvedSpan[] = [];

  for (let idx = 0; idx < edits.length; idx++) {
    const { oldText, newText } = edits[idx]!;
    let needle = oldText;
    let hits = findAllOccurrences(currentContent, needle);
    if (hits.length === 0 && eol === "\r\n" && !needle.includes("\r\n") && needle.includes("\n")) {
      needle = adaptEol(needle, "\r\n");
      hits = findAllOccurrences(currentContent, needle);
    }
    if (hits.length > 1) throw new S2FilePatchError("PatchTargetAmbiguous", `Edit #${idx + 1} in '${path}' matched ${hits.length} locations`);
    if (hits.length === 1) {
      const start = hits[0]!;
      const end = start + needle.length;
      const spanText = currentContent.slice(start, end);
      const useCrlf = spanText.includes("\r\n") || (eol === "\r\n" && !spanText.includes("\n"));
      spans.push({ start, end, replacement: useCrlf ? adaptEol(newText, "\r\n") : newText });
      continue;
    }

    if (!oldText.includes("\n") && !oldText.includes("\r")) {
      charNormDoc ??= normalizeChars(currentContent);
      const charNormOld = normalizeChars(oldText);
      const charHits = findAllOccurrences(charNormDoc, charNormOld);
      if (charHits.length > 1) throw new S2FilePatchError("PatchTargetAmbiguous", `Normalized edit #${idx + 1} in '${path}' matched ${charHits.length} locations`);
      if (charHits.length === 1) {
        const start = charHits[0]!;
        const end = start + charNormOld.length;
        const useCrlf = currentContent.slice(start, end).includes("\r\n") || eol === "\r\n";
        spans.push({ start, end, replacement: useCrlf ? adaptEol(newText, "\r\n") : newText });
        continue;
      }
    }

    normDoc ??= buildNormalizedDoc(currentContent, parseLines(currentContent));
    const oldLines = adaptEol(oldText, "\n").split("\n");
    const normOldLines = oldLines.map((l) => normalizeChars(l).replace(/[ \t]+$/, ""));
    const normOld = normOldLines.join("\n");
    if (normOld.length === 0) throw new S2FilePatchError("PatchTargetNotFound", `Edit #${idx + 1} in '${path}' did not match`);
    const requireEol = normOldLines[normOldLines.length - 1]!.length > 0 && /[ \t\u00A0]+$/.test(oldLines[oldLines.length - 1]!);
    let normHits = findAllOccurrences(normDoc.text, normOld);
    if (requireEol) normHits = normHits.filter((p) => p + normOld.length === normDoc!.text.length || normDoc!.text[p + normOld.length] === "\n");
    if (normHits.length === 0) throw new S2FilePatchError("PatchTargetNotFound", `Edit #${idx + 1} in '${path}' did not match`);
    if (normHits.length > 1) throw new S2FilePatchError("PatchTargetAmbiguous", `Normalized edit #${idx + 1} in '${path}' matched ${normHits.length} locations`);
    const mStart = normHits[0]!;
    const mEnd = mStart + normOld.length;
    const lastIdx = mEnd - 1;
    const atLineEnd = mEnd === normDoc.text.length || normDoc.text[mEnd] === "\n";
    const start = normDoc.rawStart[mStart]!;
    const end = normDoc.text[lastIdx] === "\n" ? normDoc.rawEnd[lastIdx]! : atLineEnd ? normDoc.lineContentEnd[lastIdx]! : normDoc.rawEnd[lastIdx]!;
    const useCrlf = currentContent.slice(start, end).includes("\r\n") || eol === "\r\n";
    spans.push({ start, end, replacement: useCrlf ? adaptEol(newText, "\r\n") : newText });
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.start < spans[i - 1]!.end) throw new S2FilePatchError("PatchEditsOverlap", `File '${path}' has overlapping text edits`);
  }
  return applySpans(path, currentContent, spans, maxBytes, "edits");
}

function resolveLineEdits(path: string, currentContent: string, lineEdits: S2FileLineEdit[], eol: "\r\n" | "\n", maxBytes: number): ResolvedBatchFilePatch {
  const lines = parseLines(currentContent);
  for (const edit of lineEdits) {
    if (!Number.isInteger(edit.startLine) || !Number.isInteger(edit.endLine) || edit.startLine < 1 || edit.endLine < edit.startLine || edit.endLine > lines.length) {
      throw new S2FilePatchError("PatchLineOutOfRange", `Line range ${edit.startLine}..${edit.endLine} out of range for '${path}' (${lines.length} lines)`);
    }
  }
  const sorted = [...lineEdits].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.startLine <= sorted[i - 1]!.endLine) throw new S2FilePatchError("PatchEditsOverlap", `File '${path}' has overlapping line edits`);
  }
  const spans: ResolvedSpan[] = sorted.map((edit) => {
    const first = lines[edit.startLine - 1]!;
    const last = lines[edit.endLine - 1]!;
    if (edit.newText === "") return { start: first.startOffset, end: last.fullEndOffset, replacement: "" };
    let adapted = adaptEol(edit.newText, eol);
    if (adapted.endsWith(eol)) adapted = adapted.slice(0, adapted.length - eol.length);
    return { start: first.startOffset, end: last.contentEndOffset, replacement: adapted };
  });
  return applySpans(path, currentContent, spans, maxBytes, "lineEdits");
}

export function resolveBatchFilePatch(params: {
  path: string;
  currentExisted: boolean;
  currentContent: string;
  patch: S2BatchFilePatch;
  maxBytes?: number;
}): ResolvedBatchFilePatch {
  const { path, currentExisted, currentContent, patch } = params;
  const maxBytes = params.maxBytes ?? S2_FILE_PATCH_MAX_BYTES;
  if (patch.newContent !== undefined) {
    const newBytes = Buffer.byteLength(patch.newContent, "utf8");
    if (newBytes > maxBytes) throw new S2FilePatchError("PatchSizeLimitExceeded", `File '${path}' exceeds ${maxBytes} UTF-8 bytes`);
    return { newContent: patch.newContent, bytesChanged: Math.max(newBytes, Buffer.byteLength(currentContent, "utf8")), mode: "full" };
  }
  if (!currentExisted) throw new S2FilePatchError("PatchNewFilePartialDenied", `Partial file patch requires an existing file for '${path}'`);
  const eol: "\r\n" | "\n" = currentContent.includes("\r\n") ? "\r\n" : "\n";
  if (patch.edits !== undefined) return resolveTextEdits(path, currentContent, patch.edits, eol, maxBytes);
  if (patch.lineEdits !== undefined) return resolveLineEdits(path, currentContent, patch.lineEdits, eol, maxBytes);
  throw new S2FilePatchError("PatchNoChange", `No patch operation provided for '${path}'`);
}
