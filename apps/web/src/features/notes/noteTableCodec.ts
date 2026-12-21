import type { JSONContent } from "@tiptap/core";
import { TableKit } from "@tiptap/extension-table";
import { parseInline, tiptapNodeToMarkdown } from "@/features/notes/noteMarkdownCodec";

export type GfmTableAlign = "left" | "center" | "right" | null;

/** Real Tiptap table extension bundle with horizontal-scroll `.tableWrapper` and non-overflowing layout. */
export const NoteTableKit = TableKit.configure({
  table: {
    resizable: false,
    renderWrapper: true,
  },
});

const SEPARATOR_CELL_RX = /^:?-{1,}:?$/;

function countTrailingBackslashes(str: string, endExclusive: number): number {
  let count = 0;
  for (let i = endExclusive - 1; i >= 0 && str[i] === "\\"; i -= 1) count += 1;
  return count;
}

/**
 * Splits a single GFM pipe-table row into trimmed raw cell strings while respecting:
 * - escaped pipes (`\|`) outside and inside inline code spans
 * - unescaped pipes inside inline backtick code spans (e.g. `` `a | b` ``)
 * - optional leading and trailing outer pipes
 */
export function splitGfmTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && countTrailingBackslashes(s, s.length - 1) % 2 === 0) {
    s = s.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = "";
  let codeTicks = 0;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\") {
      const next = s[i + 1];
      if (next === "|") {
        cur += "|";
        i += 1;
        continue;
      }
      if (next === "\\") {
        cur += "\\\\";
        i += 1;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < s.length && s[i + run] === "`") run += 1;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      cur += "`".repeat(run);
      i += run - 1;
      continue;
    }
    if (ch === "|" && codeTicks === 0) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function isGfmSeparatorRow(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((c) => SEPARATOR_CELL_RX.test(c.trim()));
}

function parseColumnAlign(sepCell: string): GfmTableAlign {
  const t = sepCell.trim();
  const left = t.startsWith(":");
  const right = t.endsWith(":");
  if (left && right) return "center";
  if (left) return "left";
  if (right) return "right";
  return null;
}

function formatColumnAlign(align: GfmTableAlign): string {
  if (align === "center") return ":---:";
  if (align === "left") return ":---";
  if (align === "right") return "---:";
  return "---";
}

function normalizeAlignValue(val: unknown): GfmTableAlign {
  if (val === "left" || val === "center" || val === "right") return val;
  return null;
}

function buildCellNode(
  type: "tableHeader" | "tableCell",
  rawText: string,
  align: GfmTableAlign,
): JSONContent {
  const normalized = rawText.replace(/<br\s*\/?>/gi, "\n");
  const inline = normalized ? parseInline(normalized) : [];
  const attrs: Record<string, unknown> = {};
  if (align) attrs.align = align;
  return {
    type,
    ...(Object.keys(attrs).length ? { attrs } : {}),
    content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
  };
}

/** Parses a GFM pipe table markdown string into a valid rectangular Tiptap `table` JSON node. */
export function gfmTableToTiptap(raw: string, attrs?: Record<string, unknown>): JSONContent {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      type: "table",
      attrs: { ...(attrs ?? {}) },
      content: [
        { type: "tableRow", content: [buildCellNode("tableHeader", "", null), buildCellNode("tableHeader", "", null)] },
        { type: "tableRow", content: [buildCellNode("tableCell", "", null), buildCellNode("tableCell", "", null)] },
      ],
    };
  }

  const parsedRows = lines.map(splitGfmTableRow);
  const hasSeparator = parsedRows.length >= 2 && isGfmSeparatorRow(parsedRows[1]);
  const headerCells = parsedRows[0];
  const sepCells = hasSeparator ? parsedRows[1] : [];
  const bodyRows = hasSeparator ? parsedRows.slice(2) : parsedRows.slice(1);

  const colCount = Math.max(
    1,
    headerCells.length,
    sepCells.length,
    ...bodyRows.map((r) => r.length),
  );
  const aligns: GfmTableAlign[] = Array.from({ length: colCount }, (_, idx) =>
    idx < sepCells.length ? parseColumnAlign(sepCells[idx]) : null,
  );

  const makeRow = (cells: readonly string[], cellType: "tableHeader" | "tableCell"): JSONContent => ({
    type: "tableRow",
    content: Array.from({ length: colCount }, (_, idx) =>
      buildCellNode(cellType, cells[idx] ?? "", aligns[idx]),
    ),
  });

  const rows: JSONContent[] = [
    makeRow(headerCells, "tableHeader"),
    ...bodyRows.map((row) => makeRow(row, "tableCell")),
  ];

  return {
    type: "table",
    attrs: { ...(attrs ?? {}) },
    content: rows,
  };
}

/** Escapes literal pipe characters inside a serialized table cell so GFM column splitting stays lossless. */
export function escapeGfmTableCell(cellMarkdown: string): string {
  let out = "";
  for (let i = 0; i < cellMarkdown.length; i += 1) {
    const ch = cellMarkdown[i];
    if (ch === "|") {
      if (countTrailingBackslashes(cellMarkdown, i) % 2 === 0) out += "\\|";
      else out += "|";
    } else {
      out += ch;
    }
  }
  return out;
}

function serializeTableCell(cell: JSONContent): string {
  const blocks = cell.content ?? [];
  if (blocks.length === 0) return "";
  const parts = blocks
    .map((child) => tiptapNodeToMarkdown(child).trim().replace(/\n+/g, "<br>"))
    .filter((p, idx, arr) => p.length > 0 || arr.length === 1);
  return escapeGfmTableCell(parts.join("<br>").trim());
}

/** Serializes a Tiptap `table` JSON node back into canonical GFM pipe-table markdown. */
export function tiptapTableToGfm(node: JSONContent): string {
  const rows = (node.content ?? []).filter((r) => r.type === "tableRow");
  if (rows.length === 0) return "|  |\n| --- |";

  const matrix = rows.map((row) =>
    (row.content ?? []).filter((c) => c.type === "tableHeader" || c.type === "tableCell"),
  );
  const colCount = Math.max(1, ...matrix.map((cells) => cells.length));

  const aligns: GfmTableAlign[] = Array.from({ length: colCount }, (_, colIdx) => {
    for (const cells of matrix) {
      const a = normalizeAlignValue(cells[colIdx]?.attrs?.align);
      if (a) return a;
    }
    return null;
  });

  const formatRow = (cells: readonly JSONContent[]): string => {
    const serialized = Array.from({ length: colCount }, (_, idx) =>
      idx < cells.length ? serializeTableCell(cells[idx]) : "",
    );
    return `| ${serialized.join(" | ")} |`;
  };

  const lines: string[] = [
    formatRow(matrix[0] ?? []),
    `| ${aligns.map(formatColumnAlign).join(" | ")} |`,
    ...matrix.slice(1).map(formatRow),
  ];

  return lines.join("\n");
}
