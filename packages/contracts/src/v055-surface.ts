import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import {
  evaluateSafeSurfaceFormula,
  FormulaIdentifierSchema,
  isForbiddenSurfaceIdentifier,
  SAFE_SURFACE_FORMULA_MAX_LENGTH,
  validateSafeSurfaceFormula,
} from "./v055-surface-formula.ts";

export {
  evaluateSafeSurfaceFormula,
  FORBIDDEN_SURFACE_IDENTIFIERS,
  FormulaIdentifierSchema,
  isForbiddenSurfaceIdentifier,
  SAFE_SURFACE_FORMULA_FUNCTIONS,
  SAFE_SURFACE_FORMULA_MAX_DEPTH,
  SAFE_SURFACE_FORMULA_MAX_LENGTH,
  SAFE_SURFACE_FORMULA_MAX_TOKENS,
  validateSafeSurfaceFormula,
  type SafeSurfaceFormulaFunction,
  type SafeSurfaceFormulaValidationResult,
} from "./v055-surface-formula.ts";

// ============================================================================
// Silan v0.5.5-W3: Declarative SurfaceSpecV1 (100% Pure Data, Zero JS Execution)
// ============================================================================

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

const SafeSurfaceKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !CONTROL_CHAR_RX.test(v), "Key must not contain control characters")
  .refine((v) => !isForbiddenSurfaceIdentifier(v), "Forbidden identifier");

function strictSafeRecord<K extends z.ZodType<string>, V extends z.ZodTypeAny>(keySchema: K, valueSchema: V) {
  return z
    .unknown()
    .superRefine((val, ctx) => {
      if (!val || typeof val !== "object" || Array.isArray(val)) return;
      for (const key of Object.keys(val as Record<string, unknown>)) {
        if (isForbiddenSurfaceIdentifier(key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `Forbidden identifier '${key}' in record keys`,
          });
        }
      }
    })
    .pipe(z.record(keySchema, valueSchema));
}

// --- 8 Declarative Primitive Schemas ---

const SurfaceScalarSchema = z.union([
  z.string().max(1000).refine((v) => !CONTROL_CHAR_RX.test(v), "Cell string must not contain control characters"),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const StructuredTableColumnSchema = z
  .object({
    key: SafeSurfaceKeySchema,
    label: z.string().trim().min(1).max(120),
    align: z.enum(["left", "center", "right"]).default("left"),
    format: z.enum(["text", "number", "currency", "percent", "date", "badge"]).default("text"),
    sortable: z.boolean().optional(),
  })
  .strict();

export const StructuredTablePrimitiveSchema = z
  .object({
    kind: z.literal("structured_table"),
    columns: z.array(StructuredTableColumnSchema).min(1).max(24),
    rows: z.array(strictSafeRecord(SafeSurfaceKeySchema, SurfaceScalarSchema)).max(500),
    caption: z.string().trim().min(1).max(300).optional(),
    summaryRow: strictSafeRecord(SafeSurfaceKeySchema, SurfaceScalarSchema).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const colKeys = new Set<string>();
    val.columns.forEach((col, idx) => {
      if (colKeys.has(col.key)) {
        ctx.addIssue({ code: "custom", path: ["columns", idx, "key"], message: `Duplicate column key '${col.key}'` });
      }
      colKeys.add(col.key);
    });
    val.rows.forEach((row, rIdx) => {
      if (Object.keys(row).length > 32) {
        ctx.addIssue({ code: "custom", path: ["rows", rIdx], message: "Row exceeds max 32 keys" });
      }
    });
  });

const SafeComparisonOptionIdSchema = IdSchema.refine(
  (v) => !isForbiddenSurfaceIdentifier(v),
  "Forbidden identifier",
);

export const ComparisonOptionSchema = z
  .object({
    id: SafeComparisonOptionIdSchema,
    label: z.string().trim().min(1).max(160),
    subtitle: z.string().trim().min(1).max(240).optional(),
    recommended: z.boolean().optional(),
  })
  .strict();

export const ComparisonCriterionSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(160),
    weight: z.number().finite().min(0).max(100).optional(),
    values: strictSafeRecord(SafeComparisonOptionIdSchema, z.string().trim().max(500)),
  })
  .strict();

export const ComparisonMatrixPrimitiveSchema = z
  .object({
    kind: z.literal("comparison_matrix"),
    options: z.array(ComparisonOptionSchema).min(2).max(12),
    criteria: z.array(ComparisonCriterionSchema).min(1).max(32),
    verdict: z.string().trim().min(1).max(600).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const optIds = new Set<string>();
    val.options.forEach((o, idx) => {
      if (optIds.has(o.id)) {
        ctx.addIssue({ code: "custom", path: ["options", idx, "id"], message: `Duplicate option id '${o.id}'` });
      }
      optIds.add(o.id);
    });
    const critIds = new Set<string>();
    val.criteria.forEach((c, idx) => {
      if (critIds.has(c.id)) {
        ctx.addIssue({ code: "custom", path: ["criteria", idx, "id"], message: `Duplicate criterion id '${c.id}'` });
      }
      critIds.add(c.id);
      for (const optKey of Object.keys(c.values)) {
        if (!optIds.has(optKey)) {
          ctx.addIssue({
            code: "custom",
            path: ["criteria", idx, "values", optKey],
            message: `Criterion '${c.id}' references unknown option '${optKey}'`,
          });
        }
      }
    });
  });

export const ParameterTunerInputSchema = z
  .object({
    id: FormulaIdentifierSchema,
    label: z.string().trim().min(1).max(160),
    value: z.number().finite(),
    min: z.number().finite(),
    max: z.number().finite(),
    step: z.number().finite().positive().optional(),
    unit: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.min > v.max) {
      ctx.addIssue({ code: "custom", path: ["min"], message: "Input min must be <= max" });
    }
    if (v.value < v.min || v.value > v.max) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Input value must be within [min, max]" });
    }
  });

export const ParameterTunerDerivedSchema = z
  .object({
    id: FormulaIdentifierSchema,
    label: z.string().trim().min(1).max(160),
    formula: z.string().trim().min(1).max(SAFE_SURFACE_FORMULA_MAX_LENGTH),
    unit: z.string().trim().min(1).max(32).optional(),
    precision: z.number().int().min(0).max(6).optional(),
  })
  .strict();

export const ParameterTunerPrimitiveSchema = z
  .object({
    kind: z.literal("parameter_tuner"),
    inputs: z.array(ParameterTunerInputSchema).min(1).max(24),
    derived: z.array(ParameterTunerDerivedSchema).min(1).max(24),
  })
  .strict()
  .superRefine((val, ctx) => {
    const inputIds = new Set<string>();
    val.inputs.forEach((inp, idx) => {
      if (inputIds.has(inp.id)) {
        ctx.addIssue({ code: "custom", path: ["inputs", idx, "id"], message: `Duplicate input id '${inp.id}'` });
      }
      inputIds.add(inp.id);
    });
    const derivedIds = new Set<string>();
    val.derived.forEach((der, idx) => {
      if (derivedIds.has(der.id) || inputIds.has(der.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["derived", idx, "id"],
          message: `Duplicate or colliding derived id '${der.id}'`,
        });
      }
      derivedIds.add(der.id);
      const check = validateSafeSurfaceFormula(der.formula, inputIds);
      if (!check.ok) {
        ctx.addIssue({
          code: "custom",
          path: ["derived", idx, "formula"],
          message: `Unsafe or invalid formula: ${check.error}`,
        });
      }
    });
  });

export const DataSeriesPointSchema = z
  .object({
    x: z.union([z.string().trim().min(1).max(80), z.number().finite()]),
    y: z.number().finite(),
    label: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const DataSeriesSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(120),
    unit: z.string().trim().min(1).max(32).optional(),
    points: z.array(DataSeriesPointSchema).min(1).max(200),
  })
  .strict();

export const DataSeriesChartPrimitiveSchema = z
  .object({
    kind: z.literal("data_series_chart"),
    chartType: z.enum(["line", "bar", "area"]),
    xLabel: z.string().trim().min(1).max(80).optional(),
    yLabel: z.string().trim().min(1).max(80).optional(),
    series: z.array(DataSeriesSchema).min(1).max(8),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.series.forEach((s, idx) => {
      if (seen.has(s.id)) {
        ctx.addIssue({ code: "custom", path: ["series", idx, "id"], message: `Duplicate series id '${s.id}'` });
      }
      seen.add(s.id);
    });
  });

export const ChecklistPlanItemSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(300),
    checked: z.boolean().default(false),
    note: z.string().trim().min(1).max(500).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD").optional(),
    ownerDirection: z.enum(["owed_by_me", "owed_to_me"]).optional(),
  })
  .strict();

export const ChecklistPlanPrimitiveSchema = z
  .object({
    kind: z.literal("checklist_plan"),
    items: z.array(ChecklistPlanItemSchema).min(1).max(100),
    allowReorder: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.items.forEach((item, idx) => {
      if (seen.has(item.id)) {
        ctx.addIssue({ code: "custom", path: ["items", idx, "id"], message: `Duplicate checklist item id '${item.id}'` });
      }
      seen.add(item.id);
    });
  });

export const DecisionChoiceOptionSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(600).optional(),
    pros: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
    cons: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
    assumptions: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
  })
  .strict();

export const DecisionChoicePrimitiveSchema = z
  .object({
    kind: z.literal("decision_choice"),
    question: z.string().trim().min(1).max(500),
    options: z.array(DecisionChoiceOptionSchema).min(2).max(12),
    selectedOptionId: IdSchema.nullable().optional(),
    multiSelect: z.boolean().default(false),
    selectedOptionIds: z.array(IdSchema).max(12).optional(),
    revisitCondition: z.string().trim().min(1).max(400).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const optIds = new Set<string>();
    val.options.forEach((opt, idx) => {
      if (optIds.has(opt.id)) {
        ctx.addIssue({ code: "custom", path: ["options", idx, "id"], message: `Duplicate option id '${opt.id}'` });
      }
      optIds.add(opt.id);
    });
    if (val.selectedOptionId && !optIds.has(val.selectedOptionId)) {
      ctx.addIssue({
        code: "custom",
        path: ["selectedOptionId"],
        message: `selectedOptionId '${val.selectedOptionId}' does not match any option`,
      });
    }
    val.selectedOptionIds?.forEach((selId, idx) => {
      if (!optIds.has(selId)) {
        ctx.addIssue({
          code: "custom",
          path: ["selectedOptionIds", idx],
          message: `selectedOptionIds[${idx}] '${selId}' does not match any option`,
        });
      }
    });
  });

export const MetricStripItemSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(120),
    value: z.union([z.string().trim().min(1).max(80), z.number().finite()]),
    unit: z.string().trim().min(1).max(32).optional(),
    delta: z.string().trim().min(1).max(64).optional(),
    trend: z.enum(["up", "down", "flat"]).optional(),
    note: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export const MetricStripPrimitiveSchema = z
  .object({
    kind: z.literal("metric_strip"),
    metrics: z.array(MetricStripItemSchema).min(1).max(12),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.metrics.forEach((m, idx) => {
      if (seen.has(m.id)) {
        ctx.addIssue({ code: "custom", path: ["metrics", idx, "id"], message: `Duplicate metric id '${m.id}'` });
      }
      seen.add(m.id);
    });
  });

export const DiffPreviewPrimitiveSchema = z
  .object({
    kind: z.literal("diff_preview"),
    contentType: z.enum(["prose", "markdown", "table", "code"]).default("prose"),
    beforeLabel: z.string().trim().min(1).max(120).default("Before"),
    afterLabel: z.string().trim().min(1).max(120).default("After"),
    beforeText: z.string().max(32_000),
    afterText: z.string().max(32_000),
    language: z.string().trim().min(1).max(40).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const SURFACE_PRIMITIVE_KINDS = [
  "structured_table",
  "comparison_matrix",
  "parameter_tuner",
  "data_series_chart",
  "checklist_plan",
  "decision_choice",
  "metric_strip",
  "diff_preview",
] as const;

export const SurfacePrimitiveSchema = z.discriminatedUnion("kind", [
  StructuredTablePrimitiveSchema,
  ComparisonMatrixPrimitiveSchema,
  ParameterTunerPrimitiveSchema,
  DataSeriesChartPrimitiveSchema,
  ChecklistPlanPrimitiveSchema,
  DecisionChoicePrimitiveSchema,
  MetricStripPrimitiveSchema,
  DiffPreviewPrimitiveSchema,
]);
export type SurfacePrimitive = z.infer<typeof SurfacePrimitiveSchema>;

// --- Controlled Local Read-Only Data Binding (Zero URLs / SQL / Shell / JS) ---

const SAFE_BINDING_FIELD_RX = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const SURFACE_BINDING_FORBIDDEN_VALUE_RX =
  /(?:=>|\b(?:eval|Function|new|return|import|require|window|globalThis|process|__proto__|constructor|prototype)\b|[;{}()`]|(?:https?|ftp|file|javascript|data|vbscript):(?:\/\/)?)/i;

export function isSafeSurfaceBindingValue(value: string): boolean {
  return !CONTROL_CHAR_RX.test(value) && !SURFACE_BINDING_FORBIDDEN_VALUE_RX.test(value);
}

export const SURFACE_DATA_BINDING_SOURCES = [
  "commitments",
  "today_calendar",
  "wiki_stats",
  "space_notes",
  "space_memory_summary",
  "note_table",
] as const;
export const SurfaceDataBindingSourceSchema = z.enum(SURFACE_DATA_BINDING_SOURCES);
export type SurfaceDataBindingSource = z.infer<typeof SurfaceDataBindingSourceSchema>;

export const SURFACE_DATA_BINDING_FILTER_OPS = ["eq", "neq", "in", "gte", "lte", "contains"] as const;
export const SurfaceDataBindingFilterOpSchema = z.enum(SURFACE_DATA_BINDING_FILTER_OPS);
export type SurfaceDataBindingFilterOp = z.infer<typeof SurfaceDataBindingFilterOpSchema>;

export const SurfaceDataBindingFieldSchema = z
  .string()
  .trim()
  .regex(SAFE_BINDING_FIELD_RX, "Binding field must be a simple identifier [a-zA-Z_][a-zA-Z0-9_]*")
  .refine((v) => !isForbiddenSurfaceIdentifier(v), "Forbidden identifier in binding field");

const SurfaceDataBindingSafeStringSchema = z
  .string()
  .max(200)
  .refine(isSafeSurfaceBindingValue, "Arbitrary JavaScript expressions, control chars, or URLs are forbidden in surface data bindings");

export const SurfaceDataBindingFilterValueSchema = z.union([
  SurfaceDataBindingSafeStringSchema,
  z.number().finite(),
  z.boolean(),
  z.null(),
  z
    .array(
      z
        .string()
        .max(128)
        .refine(
          isSafeSurfaceBindingValue,
          "Arbitrary JavaScript expressions, control chars, or URLs are forbidden in surface data bindings",
        ),
    )
    .max(16),
]);
export type SurfaceDataBindingFilterValue = z.infer<typeof SurfaceDataBindingFilterValueSchema>;

export const SurfaceDataBindingFilterSchema = z
  .object({
    field: SurfaceDataBindingFieldSchema,
    op: SurfaceDataBindingFilterOpSchema,
    value: SurfaceDataBindingFilterValueSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.op === "in" && !Array.isArray(val.value)) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Filter op 'in' requires an array of strings" });
    }
    if (val.op === "contains" && typeof val.value !== "string") {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Filter op 'contains' requires a string value" });
    }
    if ((val.op === "gte" || val.op === "lte") && typeof val.value !== "number" && typeof val.value !== "string") {
      ctx.addIssue({ code: "custom", path: ["value"], message: `Filter op '${val.op}' requires a number or string value` });
    }
  });
export type SurfaceDataBindingFilter = z.infer<typeof SurfaceDataBindingFilterSchema>;

export const SurfaceDataBindingSortSchema = z
  .object({
    field: SurfaceDataBindingFieldSchema,
    direction: z.enum(["asc", "desc"]).default("asc"),
  })
  .strict();
export type SurfaceDataBindingSort = z.infer<typeof SurfaceDataBindingSortSchema>;

export const SurfaceDataBindingSchema = z
  .object({
    source: SurfaceDataBindingSourceSchema,
    readOnly: z.literal(true).default(true),
    allowArbitraryJsExpression: z.literal(false).default(false),
    spaceId: SpaceIdSchema.optional(),
    noteId: IdSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    refreshMode: z.enum(["manual", "on_open", "hourly"]).default("manual"),
    filters: z.array(SurfaceDataBindingFilterSchema).max(16).optional(),
    sortBy: SurfaceDataBindingSortSchema.optional(),
  })
  .strict();
export type SurfaceDataBinding = z.infer<typeof SurfaceDataBindingSchema>;

const SurfaceStateValueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(128)).max(32),
]);

export const SurfaceStateSchema = strictSafeRecord(SafeSurfaceKeySchema, SurfaceStateValueSchema).refine(
  (rec) => Object.keys(rec).length <= 64,
  "Surface state exceeds max 64 entries",
);
export type SurfaceState = z.infer<typeof SurfaceStateSchema>;

export const SurfaceProvenanceSchema = z
  .object({
    spaceId: SpaceIdSchema.optional(),
    turnId: IdSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    createdAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type SurfaceProvenance = z.infer<typeof SurfaceProvenanceSchema>;

export const SURFACE_SPEC_MAX_BYTES = 128 * 1024;
const UTF8_ENCODER = new TextEncoder();

export const SurfaceSpecV1Schema = z
  .object({
    version: z.literal(1),
    id: IdSchema,
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(500).optional(),
    primitive: SurfacePrimitiveSchema,
    binding: SurfaceDataBindingSchema.optional(),
    state: SurfaceStateSchema.optional(),
    pinnedToToday: z.boolean().optional(),
    provenance: SurfaceProvenanceSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const serializedBytes = UTF8_ENCODER.encode(JSON.stringify(val)).length;
    if (serializedBytes > SURFACE_SPEC_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `SurfaceSpecV1 exceeds max serialized size (${SURFACE_SPEC_MAX_BYTES} UTF-8 bytes)`,
      });
    }
  });
export type SurfaceSpecV1 = z.infer<typeof SurfaceSpecV1Schema>;

// --- Pure Clean GFM Markdown Renderer (Zero Raw JSON Dumps) ---

function escapeMdCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  return String(value).replace(/\r\n/g, "\n").replace(/\n/g, " ").replace(/\|/g, "\\|").trim() || "—";
}

function alignSeparator(align: "left" | "center" | "right"): string {
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  return ":---";
}

function formatNumber(n: number, precision?: number): string {
  if (!Number.isFinite(n)) return "—";
  if (precision !== undefined) return n.toFixed(precision);
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

function formatDirectionLabel(dir: "owed_by_me" | "owed_to_me"): string {
  return dir === "owed_by_me" ? "我来跟进" : "对方跟进";
}

function renderCodeBlock(text: string, lang?: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  const backtickRuns = normalized.match(/`+/g);
  const maxRun = backtickRuns ? Math.max(...backtickRuns.map((run) => run.length)) : 0;
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  const safeLang = lang ? lang.replace(/[^A-Za-z0-9_+-]/g, "") : "";
  return `${fence}${safeLang}\n${normalized}\n${fence}`;
}

function renderProseQuote(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return normalized
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

export interface SurfaceMarkdownHistoricalRecord {
  recordId: string;
  label: string;
  ruleVersionUsed: number;
  inputsSnapshot: Readonly<Record<string, number | string | boolean | null>>;
  derivedOutputs: Readonly<Record<string, number | null>>;
  savedAtMs: number;
}

export interface SurfaceMarkdownDegradationOptions {
  ruleVersion?: number;
  manualOverrides?: Readonly<Record<string, number | string | boolean | null>>;
  historicalRecords?: readonly SurfaceMarkdownHistoricalRecord[];
}

function formatKeyValPairs(rec: Readonly<Record<string, number | string | boolean | null>>): string {
  const entries = Object.entries(rec).filter(([k]) => !isForbiddenSurfaceIdentifier(k));
  if (entries.length === 0) return "—";
  return entries
    .map(([k, v]) => `${k}=${typeof v === "number" ? formatNumber(v) : v === null ? "—" : String(v)}`)
    .join(", ");
}

/**
 * Deterministically converts any validated `SurfaceSpecV1` into clean human-readable GFM Markdown
 * (tables, task lists, metric tables, structured comparisons, formulas) with ZERO raw JSON dumps.
 * Optional degradation metadata preserves human-locked overrides and frozen historical records losslessly.
 */
export function surfaceSpecToCleanMarkdown(
  spec: SurfaceSpecV1,
  opts?: SurfaceMarkdownDegradationOptions,
): string {
  const parts: string[] = [`### ${spec.title.trim()}`];
  if (spec.summary?.trim()) {
    parts.push(spec.summary.trim());
  }
  if (opts?.ruleVersion !== undefined) {
    parts.push(`_Rule version: v${opts.ruleVersion}_`);
  }

  const p = spec.primitive;
  switch (p.kind) {
    case "structured_table": {
      if (p.caption) parts.push(`_${p.caption}_`);
      const header = `| ${p.columns.map((c) => escapeMdCell(c.label)).join(" | ")} |`;
      const sep = `| ${p.columns.map((c) => alignSeparator(c.align)).join(" | ")} |`;
      const bodyLines = p.rows.map(
        (row) =>
          `| ${p.columns
            .map((c) => escapeMdCell(Object.prototype.hasOwnProperty.call(row, c.key) ? row[c.key] : null))
            .join(" | ")} |`,
      );
      if (p.summaryRow) {
        const sumRow = p.summaryRow;
        bodyLines.push(
          `| ${p.columns
            .map((c) => {
              const raw = Object.prototype.hasOwnProperty.call(sumRow, c.key) ? sumRow[c.key] : null;
              return raw === null || raw === undefined ? "—" : `**${escapeMdCell(raw)}**`;
            })
            .join(" | ")} |`,
        );
      }
      parts.push([header, sep, ...bodyLines].join("\n"));
      break;
    }

    case "comparison_matrix": {
      const headers = ["Criterion", ...p.options.map((o) => (o.recommended ? `${o.label} (Recommended)` : o.label))];
      const headerLine = `| ${headers.map(escapeMdCell).join(" | ")} |`;
      const sepLine = `| ${headers.map(() => ":---").join(" | ")} |`;
      const rows = p.criteria.map((crit) => {
        const label = crit.weight !== undefined ? `${crit.label} (${crit.weight}%)` : crit.label;
        const cells = p.options.map((o) =>
          escapeMdCell(Object.prototype.hasOwnProperty.call(crit.values, o.id) ? crit.values[o.id] : null),
        );
        return `| ${escapeMdCell(label)} | ${cells.join(" | ")} |`;
      });
      parts.push([headerLine, sepLine, ...rows].join("\n"));
      if (p.verdict) parts.push(`> ${p.verdict}`);
      break;
    }

    case "parameter_tuner": {
      const activeVars: Record<string, number> = Object.create(null) as Record<string, number>;
      const inputLines = ["| Parameter | Value | Range |", "| :--- | ---: | ---: |"];
      for (const inp of p.inputs) {
        const manualVal =
          opts?.manualOverrides && Object.prototype.hasOwnProperty.call(opts.manualOverrides, inp.id)
            ? opts.manualOverrides[inp.id]
            : undefined;
        const stateOverride =
          spec.state && Object.prototype.hasOwnProperty.call(spec.state, inp.id) ? spec.state[inp.id] : undefined;
        const chosen = typeof manualVal === "number" && Number.isFinite(manualVal) ? manualVal : stateOverride;
        const effectiveValue =
          typeof chosen === "number" && Number.isFinite(chosen)
            ? Math.min(inp.max, Math.max(inp.min, chosen))
            : inp.value;
        activeVars[inp.id] = effectiveValue;
        const unitSuffix = inp.unit ? ` ${inp.unit}` : "";
        inputLines.push(
          `| ${escapeMdCell(inp.label)} | ${escapeMdCell(`${formatNumber(effectiveValue)}${unitSuffix}`)} | ${escapeMdCell(`${formatNumber(inp.min)} – ${formatNumber(inp.max)}${unitSuffix}`)} |`,
        );
      }
      parts.push(inputLines.join("\n"));

      const derivedLines = ["| Output | Value | Formula |", "| :--- | ---: | :--- |"];
      for (const der of p.derived) {
        const computed = evaluateSafeSurfaceFormula(der.formula, activeVars);
        const formattedVal =
          computed === null ? "—" : `${formatNumber(computed, der.precision)}${der.unit ? ` ${der.unit}` : ""}`;
        derivedLines.push(
          `| ${escapeMdCell(der.label)} | **${escapeMdCell(formattedVal)}** | \`${escapeMdCell(der.formula)}\` |`,
        );
      }
      parts.push(derivedLines.join("\n"));
      break;
    }

    case "data_series_chart": {
      const xHead = p.xLabel ?? "X";
      const seriesLabels = p.series.map((s) => (s.unit ? `${s.label} (${s.unit})` : s.label));
      parts.push(`Chart (${p.chartType}): ${seriesLabels.join(", ")}`);
      const xKeys: string[] = [];
      const xSeen = new Set<string>();
      const seriesMaps = p.series.map((s) => {
        const m = new Map<string, number>();
        for (const pt of s.points) {
          const xKey = String(pt.x);
          if (!xSeen.has(xKey)) {
            xSeen.add(xKey);
            xKeys.push(xKey);
          }
          m.set(xKey, pt.y);
        }
        return m;
      });
      const header = `| ${[xHead, ...seriesLabels].map(escapeMdCell).join(" | ")} |`;
      const sep = `| :--- | ${p.series.map(() => "---:").join(" | ")} |`;
      const rows = xKeys.map((xKey) => {
        const vals = seriesMaps.map((m) => (m.has(xKey) ? formatNumber(m.get(xKey)!) : "—"));
        return `| ${escapeMdCell(xKey)} | ${vals.map(escapeMdCell).join(" | ")} |`;
      });
      parts.push([header, sep, ...rows].join("\n"));
      break;
    }

    case "checklist_plan": {
      const lines = p.items.map((item) => {
        const stateOverride =
          spec.state && Object.prototype.hasOwnProperty.call(spec.state, item.id) ? spec.state[item.id] : undefined;
        const checked = typeof stateOverride === "boolean" ? stateOverride : item.checked;
        const meta: string[] = [];
        if (item.ownerDirection) meta.push(formatDirectionLabel(item.ownerDirection));
        if (item.dueDate) meta.push(item.dueDate);
        const suffix = meta.length > 0 ? ` (${meta.join(" · ")})` : "";
        const notePart = item.note ? ` — ${item.note}` : "";
        return `- [${checked ? "x" : " "}] ${item.label}${suffix}${notePart}`;
      });
      parts.push(lines.join("\n"));
      break;
    }

    case "decision_choice": {
      parts.push(`**${p.question}**`);
      const selected = new Set<string>();
      if (p.selectedOptionId) selected.add(p.selectedOptionId);
      for (const sid of p.selectedOptionIds ?? []) selected.add(sid);
      const lines: string[] = [];
      for (const opt of p.options) {
        const mark = selected.has(opt.id) ? "x" : " ";
        const summaryPart = opt.summary ? ` — ${opt.summary}` : "";
        lines.push(`- [${mark}] **${opt.label}**${summaryPart}`);
        for (const pro of opt.pros) lines.push(`  - + ${pro}`);
        for (const con of opt.cons) lines.push(`  - - ${con}`);
        for (const assump of opt.assumptions) lines.push(`  - Assumption: ${assump}`);
      }
      parts.push(lines.join("\n"));
      if (p.revisitCondition) parts.push(`> Revisit if: ${p.revisitCondition}`);
      break;
    }

    case "metric_strip": {
      const header = "| Metric | Value | Change | Note |";
      const sep = "| :--- | ---: | :--- | :--- |";
      const rows = p.metrics.map((m) => {
        const valStr = typeof m.value === "number" ? formatNumber(m.value) : m.value;
        const fullVal = m.unit ? `${valStr} ${m.unit}` : valStr;
        const trendArrow = m.trend === "up" ? "↑" : m.trend === "down" ? "↓" : m.trend === "flat" ? "→" : "";
        const changeStr = [trendArrow, m.delta ?? ""].filter(Boolean).join(" ") || "—";
        return `| ${escapeMdCell(m.label)} | **${escapeMdCell(fullVal)}** | ${escapeMdCell(changeStr)} | ${escapeMdCell(m.note ?? null)} |`;
      });
      parts.push([header, sep, ...rows].join("\n"));
      break;
    }

    case "diff_preview": {
      if (p.summary) parts.push(p.summary);
      if (p.contentType === "code") {
        parts.push(`#### ${p.beforeLabel}\n\n${renderCodeBlock(p.beforeText, p.language)}`);
        parts.push(`#### ${p.afterLabel}\n\n${renderCodeBlock(p.afterText, p.language)}`);
      } else {
        parts.push(`#### ${p.beforeLabel}\n\n${renderProseQuote(p.beforeText)}`);
        parts.push(`#### ${p.afterLabel}\n\n${renderProseQuote(p.afterText)}`);
      }
      break;
    }
  }

  if (opts?.manualOverrides) {
    const manualEntries = Object.entries(opts.manualOverrides).filter(([k]) => !isForbiddenSurfaceIdentifier(k));
    if (manualEntries.length > 0) {
      const lines = [
        "#### Manual Parameters (Human-Locked)",
        "| Parameter | Value | Lock |",
        "| :--- | ---: | :--- |",
        ...manualEntries.map(
          ([k, v]) =>
            `| ${escapeMdCell(k)} | ${escapeMdCell(typeof v === "number" ? formatNumber(v) : v)} | locked_by_human |`,
        ),
      ];
      parts.push(lines.join("\n"));
    }
  }

  if (opts?.historicalRecords && opts.historicalRecords.length > 0) {
    const recLines = [
      "#### Historical Records",
      "| Label | Rule | Inputs | Outputs | Saved At |",
      "| :--- | :---: | :--- | :--- | :--- |",
      ...opts.historicalRecords.map((rec) => {
        const savedIso = new Date(rec.savedAtMs).toISOString();
        return `| ${escapeMdCell(rec.label)} | v${rec.ruleVersionUsed} | ${escapeMdCell(formatKeyValPairs(rec.inputsSnapshot))} | ${escapeMdCell(formatKeyValPairs(rec.derivedOutputs))} | ${escapeMdCell(savedIso)} |`;
      }),
    ];
    parts.push(recLines.join("\n"));
  }

  return parts.join("\n\n");
}
