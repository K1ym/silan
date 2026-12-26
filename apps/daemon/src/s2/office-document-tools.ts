import path from "node:path";
import { z } from "zod";
import {
  S2SpreadsheetSheetInputSchema,
  S2SpreadsheetWriteArgsSchema,
  stageOrExecuteCoEditBatch,
  type S2BatchSagaBackend,
  type S2BatchToolResult,
  type S2SpreadsheetCellValue,
  type S2SpreadsheetEditOp,
  type S2SpreadsheetWriteArgs,
  type S2ToolInvocationContext,
} from "../../../../packages/cognition/src/index.ts";
import type { Space } from "../../../../packages/contracts/src/index.ts";
import { PreStateMismatchError, type PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import {
  columnLettersToIndex,
  parsePdfAttachment,
  parseXlsxAttachment,
  writeXlsxWorkbook,
  type PdfTextExtractor,
} from "../../../../packages/ports/src/model/index.ts";
import type { OutboundLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { inspectSensitiveWritePayload } from "../security/sensitive-write-guard.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

export const XLSX_WORKBOOK_PAYLOAD_PREFIX = "SILAN_XLSX_WORKBOOK_V1\n";
const MAX_XLSX_WRITE_BYTES = 4 * 1024 * 1024;
const MAX_EDIT_ROW_INDEX = 50_000;
const MAX_EDIT_COL_INDEX = 256;

const XlsxWorkbookPayloadSchema = z.object({ sheets: z.array(S2SpreadsheetSheetInputSchema).min(1).max(32) }).strict();

export interface NormalizedXlsxSheet {
  name: string;
  rows: S2SpreadsheetCellValue[][];
}

export const isPdfPath = (filePath: string): boolean => path.extname(filePath.trim()).toLowerCase() === ".pdf";
export const isXlsxPath = (filePath: string): boolean => path.extname(filePath.trim()).toLowerCase() === ".xlsx";
export const isXlsxWorkbookPayload = (content: string): boolean => content.startsWith(XLSX_WORKBOOK_PAYLOAD_PREFIX);
export const encodeXlsxWorkbookPayload = (sheets: readonly NormalizedXlsxSheet[]): string =>
  `${XLSX_WORKBOOK_PAYLOAD_PREFIX}${JSON.stringify({ sheets }, null, 2)}`;

/** Compiles a canonical `SILAN_XLSX_WORKBOOK_V1` plaintext spec into a deterministic OOXML `.xlsx` Buffer. */
export function compileXlsxWorkbookPayload(payload: string): Buffer {
  if (!isXlsxWorkbookPayload(payload)) throw new Error("InvalidXlsxWorkbookPayload: missing canonical workbook header");
  const parsed = XlsxWorkbookPayloadSchema.parse(JSON.parse(payload.slice(XLSX_WORKBOOK_PAYLOAD_PREFIX.length)));
  const buf = writeXlsxWorkbook({ sheets: parsed.sheets, neutralizeFormulaInjection: true });
  if (buf.byteLength > MAX_XLSX_WRITE_BYTES) {
    throw new Error(`XlsxWriteTooLarge: compiled workbook (${buf.byteLength}B) exceeds ${MAX_XLSX_WRITE_BYTES}B cap`);
  }
  return buf;
}

export function renderExistingXlsxForDiff(rawBytes: Buffer, filename: string): string {
  try {
    const parsed = parseXlsxAttachment({ data: rawBytes, filename });
    return encodeXlsxWorkbookPayload(
      parsed.sheets.map((s) => ({ name: s.name, rows: s.rawRows.map((r) => r.map((c) => c ?? null)) })),
    );
  } catch {
    return "(unparseable binary xlsx)";
  }
}

function resolveMountCandidatePath(port: PlainFolderPort, requestedPath: string): string {
  const trimmed = requestedPath.trim();
  if (trimmed.split(/[\\/]+/).includes("..") || path.isAbsolute(trimmed)) return trimmed;
  const mounts = port.getMountedFolders();
  return mounts.length === 1 ? trimmed : path.resolve(mounts[0]!, trimmed);
}

function sliceLinesWindow(text: string, startLine: number, maxLines: number) {
  const lines = text.length === 0 ? [] : text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const startIdx = Math.max(0, startLine - 1);
  const slice = lines.slice(startIdx, startIdx + maxLines);
  return { totalLines: lines.length, startLine: startIdx + 1, linesReturned: slice.length, sliced: slice.join("\n") };
}

/**
 * Safely reads a mounted `.pdf` or `.xlsx` file through `PlainFolderPort` (enforcing mounted-folder
 * whitelist, `secretsDir` denylist, and anti-symlink checks) and returns structured text/tables + metadata.
 */
export async function readMountedOfficeDocument(params: {
  readonly port: PlainFolderPort;
  readonly requestedPath: string;
  readonly startLine: number;
  readonly maxLines: number;
  readonly sheet?: string;
  readonly redactText: (text: string) => string;
  readonly ocrExtractor?: PdfTextExtractor;
}): Promise<Record<string, unknown>> {
  const candidate = resolveMountCandidatePath(params.port, params.requestedPath);
  let read: ReturnType<PlainFolderPort["readFile"]>;
  try {
    read = params.port.readFile(candidate);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (msg.includes("FileNotFound") || code === "ENOENT") {
      return {
        targetKind: "file", documentKind: isPdfPath(params.requestedPath) ? "pdf" : "xlsx",
        path: params.requestedPath, existed: false, sha256: null, totalLines: 0, startLine: 1, linesReturned: 0, content: "",
      };
    }
    throw err;
  }

  const filename = path.basename(read.path);
  if (isPdfPath(read.path)) {
    const parsed = await parsePdfAttachment({ data: read.content, filename, ocrExtractor: params.ocrExtractor });
    const rendered = parsed.extracted
      ? parsed.text
      : parsed.isScannedImageOnly
        ? "[Scanned image-only PDF: no selectable text layer was extracted; OCR or an external extractor is required.]"
        : "[Empty PDF text layer: no extractable text was found in this PDF.]";
    const win = sliceLinesWindow(rendered, params.startLine, params.maxLines);
    return {
      targetKind: "file", documentKind: "pdf", path: params.requestedPath, canonicalPath: read.path,
      existed: true, sha256: read.sha256, byteLength: read.sizeBytes,
      totalLines: win.totalLines, startLine: win.startLine, linesReturned: win.linesReturned,
      content: params.redactText(win.sliced),
      metadata: {
        extracted: parsed.extracted, isScannedImageOnly: parsed.isScannedImageOnly,
        requiresExternalExtractor: parsed.requiresExternalExtractor, extractedVia: parsed.extractedVia ?? "none",
        hasCompressedStreams: Boolean(parsed.hasCompressedStreams), truncated: parsed.truncated, omittedChars: parsed.omittedChars,
      },
    };
  }

  const parsed = parseXlsxAttachment({ data: read.content, filename });
  let selectedSheets = parsed.sheets;
  if (params.sheet) {
    const wanted = params.sheet.trim();
    const matched =
      parsed.sheets.find((s) => s.name === wanted) ??
      parsed.sheets.find((s) => s.name.toLowerCase() === wanted.toLowerCase());
    if (!matched) {
      throw new Error(`XlsxSheetNotFound: sheet '${wanted}' not found (available: ${parsed.sheets.map((s) => s.name).join(", ")})`);
    }
    selectedSheets = [matched];
  }
  const win = sliceLinesWindow(selectedSheets.map((s) => s.markdownPreview).join("\n\n"), params.startLine, params.maxLines);
  return {
    targetKind: "file", documentKind: "xlsx", path: params.requestedPath, canonicalPath: read.path,
    existed: true, sha256: read.sha256, byteLength: read.sizeBytes,
    totalLines: win.totalLines, startLine: win.startLine, linesReturned: win.linesReturned,
    content: params.redactText(win.sliced),
    metadata: {
      sheetCount: parsed.sheetCount,
      sheetNames: parsed.sheets.map((s) => params.redactText(s.name)),
      sheets: selectedSheets.map((s) => ({
        name: params.redactText(s.name), headers: s.headers.map(params.redactText),
        rowCount: s.rowCount, columnCount: s.columnCount, columnTypes: s.columnTypes,
        previewRows: s.previewRows.map((row) => row.map(params.redactText)), truncatedRows: s.truncatedRows,
      })),
    },
  };
}

function findTargetSheet(sheets: NormalizedXlsxSheet[], sheetName?: string): NormalizedXlsxSheet {
  if (sheets.length === 0) throw new Error("XlsxSheetNotFound: workbook has no worksheets; create one with 'upsert_sheet' first");
  if (!sheetName) return sheets[0]!;
  const target =
    sheets.find((s) => s.name === sheetName) ??
    sheets.find((s) => s.name.toLowerCase() === sheetName.toLowerCase());
  if (!target) {
    throw new Error(`XlsxSheetNotFound: sheet '${sheetName}' not found (available: ${sheets.map((s) => s.name).join(", ")})`);
  }
  return target;
}

function applySpreadsheetOperations(baseSheets: NormalizedXlsxSheet[], operations: readonly S2SpreadsheetEditOp[]): NormalizedXlsxSheet[] {
  const sheets: NormalizedXlsxSheet[] = baseSheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => [...r]) }));
  for (const op of operations) {
    if (op.op === "upsert_sheet") {
      const idx = sheets.findIndex((s) => s.name.toLowerCase() === op.sheet.toLowerCase());
      const next: NormalizedXlsxSheet = { name: op.sheet, rows: op.rows.map((r) => [...r]) };
      if (idx >= 0) sheets[idx] = next;
      else sheets.push(next);
      continue;
    }
    if (op.op === "delete_sheet") {
      const idx = sheets.findIndex((s) => s.name.toLowerCase() === op.sheet.toLowerCase());
      if (idx < 0) throw new Error(`XlsxSheetNotFound: sheet '${op.sheet}' not found`);
      sheets.splice(idx, 1);
      continue;
    }
    const target = findTargetSheet(sheets, op.sheet);
    if (op.op === "append_rows") {
      for (const row of op.rows) target.rows.push([...row]);
    } else if (op.op === "replace_row") {
      const rIdx = op.rowIndex - 1;
      if (rIdx >= MAX_EDIT_ROW_INDEX) throw new Error(`XlsxRowLimitExceeded: row ${op.rowIndex} exceeds cap ${MAX_EDIT_ROW_INDEX}`);
      while (target.rows.length <= rIdx) target.rows.push([]);
      target.rows[rIdx] = [...op.values];
    } else if (op.op === "set_cells") {
      for (const edit of op.cells) {
        const match = /^([A-Za-z]{1,4})(\d+)$/.exec(edit.cell);
        if (!match) throw new Error(`XlsxInvalidCellRef: '${edit.cell}'`);
        const colIdx = columnLettersToIndex(match[1]!);
        const rowIdx = Number(match[2]!) - 1;
        if (rowIdx < 0 || rowIdx >= MAX_EDIT_ROW_INDEX || colIdx >= MAX_EDIT_COL_INDEX) {
          throw new Error(`XlsxCellOutOfRange: cell '${edit.cell}' exceeds bounded edit limits`);
        }
        while (target.rows.length <= rowIdx) target.rows.push([]);
        const row = target.rows[rowIdx]!;
        while (row.length <= colIdx) row.push(null);
        row[colIdx] = edit.value;
      }
    }
  }
  if (sheets.length === 0) throw new Error("XlsxWriteError: workbook must retain at least one worksheet");
  return sheets;
}

/**
 * Generates or revises a mounted `.xlsx` workbook via the S2 reversible co-edit batch chain:
 * enforces `PlainFolderPort` whitelist / no-`secretsDir` / anti-symlink checks + real `OutboundLeakFirewall`
 * inspection on every sheet/cell, preserves exact binary preimage snapshots, and supports 1-click undo.
 */
export async function executeSpreadsheetWrite(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly portFactory: (deps: RouteSafeDaemonDeps, space: Space) => PlainFolderPort;
  readonly sagaBackend: S2BatchSagaBackend | null;
  readonly firewall: OutboundLeakFirewall;
  readonly args: S2SpreadsheetWriteArgs;
  readonly ctx: S2ToolInvocationContext;
  readonly redactText: (text: string) => string;
}): Promise<S2BatchToolResult> {
  if (!params.space || !params.sagaBackend) {
    throw new Error("SpaceRequiredForEffectClass: spreadsheet_write requires a Space");
  }
  const parsedArgs = S2SpreadsheetWriteArgsSchema.parse(params.args);
  const port = params.portFactory(params.deps, params.space);
  const canonicalTarget = port.resolveSafePath(resolveMountCandidatePath(port, parsedArgs.path));

  let currentExisted = false;
  let currentSha256: string | null = null;
  let existingBuffer: Buffer | null = null;
  try {
    const read = port.readFile(canonicalTarget);
    currentExisted = true;
    currentSha256 = read.sha256;
    existingBuffer = read.content;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (!msg.includes("FileNotFound") && code !== "ENOENT") throw err;
  }

  if (parsedArgs.expectedPreState) {
    const exp = parsedArgs.expectedPreState;
    if (exp.existed !== currentExisted || (currentExisted ? exp.sha256 !== currentSha256 : exp.sha256 !== null)) {
      throw new PreStateMismatchError(parsedArgs.path, exp, { existed: currentExisted, sha256: currentSha256 });
    }
  }

  const nextSheets: NormalizedXlsxSheet[] = parsedArgs.sheets
    ? parsedArgs.sheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => [...r]) }))
    : applySpreadsheetOperations(
        existingBuffer
          ? parseXlsxAttachment({ data: existingBuffer, filename: path.basename(canonicalTarget) }).sheets.map((s) => ({
              name: s.name,
              rows: s.rawRows.map((r) => r.map((c) => c ?? null)),
            }))
          : [],
        parsedArgs.operations!,
      );

  const leakTexts: string[] = [parsedArgs.path, parsedArgs.summary];
  for (const sheet of nextSheets) {
    leakTexts.push(sheet.name);
    for (const row of sheet.rows) {
      for (const cell of row) {
        if (typeof cell === "string" && cell.length > 0) leakTexts.push(cell);
      }
    }
  }
  const leakVerdict = inspectSensitiveWritePayload({ firewall: params.firewall, texts: leakTexts, sourceKind: "note" });
  if (leakVerdict.action !== "allow") {
    throw new Error(`SecretLeakBlocked: ${leakVerdict.findings.map((f) => f.kind).join(",") || "secret detected in spreadsheet_write"}`);
  }

  const encodedPayload = encodeXlsxWorkbookPayload(nextSheets);
  compileXlsxWorkbookPayload(encodedPayload);

  const outcome = await stageOrExecuteCoEditBatch({
    input: {
      summary: parsedArgs.summary,
      files: [{ path: parsedArgs.path, newContent: encodedPayload, expectedPreState: { existed: currentExisted, sha256: currentSha256 }, createParents: parsedArgs.createParents }],
      notes: [],
      ...(parsedArgs.proposeDirectoryGrant !== undefined ? { proposeDirectoryGrant: parsedArgs.proposeDirectoryGrant } : {}),
      ...(parsedArgs.requestedTerm !== undefined ? { requestedTerm: parsedArgs.requestedTerm } : {}),
    },
    backend: params.sagaBackend,
    kernel: params.deps.kernel,
    trustCellStore: params.deps.trustCellStore,
    cap: params.ctx.cap,
    signal: params.ctx.signal,
  });

  return {
    status: outcome.status, batchId: outcome.batchId, fiberId: outcome.fiberId,
    summary: params.redactText(outcome.manifest.summary), unifiedDiffs: outcome.unifiedDiffs,
    ...(outcome.explicitOnceEligible !== undefined ? { explicitOnceEligible: outcome.explicitOnceEligible } : {}),
    ...(outcome.manifest.grantId !== undefined ? { grantId: outcome.manifest.grantId } : {}),
    ...(outcome.manifest.grantVersion !== undefined ? { grantVersion: outcome.manifest.grantVersion } : {}),
    ...(outcome.grantProposal !== undefined ? { grantProposal: outcome.grantProposal } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}
