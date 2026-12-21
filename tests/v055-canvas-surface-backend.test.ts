import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import {
  CanvasDocumentSchema,
  JsonCanvas10FileSchema,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  SURFACE_DATA_BINDING_SOURCES,
  SurfaceDataBindingSchema,
  SurfaceSpecV1Schema,
  evaluateSafeSurfaceFormula,
  isSafeCanvasFilePath,
  surfaceSpecToCleanMarkdown,
  validateSafeSurfaceFormula,
  type JsonCanvas10File,
  type SurfaceSpecV1,
} from "../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteStore,
  NoteValidationError,
  RevisionConflictError,
} from "../packages/notes/src/index.ts";

const T0 = 1_766_400_000_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function scanDbFilesForMarker(dir: string, baseName: string, marker: string): number {
  const needle = Buffer.from(marker, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = path.join(dir, `${baseName}${suffix}`);
    if (!fs.existsSync(filePath)) continue;
    const buf = fs.readFileSync(filePath);
    let idx = buf.indexOf(needle);
    while (idx !== -1) {
      hits += 1;
      idx = buf.indexOf(needle, idx + 1);
    }
  }
  return hits;
}

function buildDynamicSecretCanary(): string {
  // Dynamically assembled so zero static provider key literals appear in source.
  return ["sk", "proj", "X9k2M7p4Q1w8E3r6T5y0U2i4O6a8S1d3F5g7H9j2K4l6Z8x0"].join("-");
}

function buildAllEightSurfaceSpecs(): SurfaceSpecV1[] {
  return [
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_table_1",
      title: "Spring Supplier Ledger",
      summary: "Confirmed unit costs across local suppliers",
      primitive: {
        kind: "structured_table",
        caption: "Updated weekly",
        columns: [
          { key: "vendor", label: "Vendor", align: "left", format: "text" },
          { key: "unit_price", label: "Unit Price", align: "right", format: "currency" },
          { key: "lead_days", label: "Lead Time", align: "center", format: "number" },
        ],
        rows: [
          { vendor: "Meadow Dairy", unit_price: 68.5, lead_days: 2 },
          { vendor: "Harbor Mill", unit_price: 42, lead_days: 4 },
        ],
        summaryRow: { vendor: "Average", unit_price: 55.25, lead_days: 3 },
      },
      binding: { source: "space_notes", spaceId: "spc_bakery", limit: 20, refreshMode: "on_open" },
      pinnedToToday: true,
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_compare_1",
      title: "Packaging Comparison",
      primitive: {
        kind: "comparison_matrix",
        options: [
          { id: "opt_kraft", label: "Kraft Box", recommended: true },
          { id: "opt_tin", label: "Reusable Tin" },
        ],
        criteria: [
          {
            id: "crit_cost",
            label: "Unit Cost",
            weight: 60,
            values: { opt_kraft: "2.4 CNY", opt_tin: "9.8 CNY" },
          },
          {
            id: "crit_moq",
            label: "MOQ",
            weight: 40,
            values: { opt_kraft: "500", opt_tin: "200" },
          },
        ],
        verdict: "Use Kraft Box for everyday orders and Tin for gift sets.",
      },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_tuner_1",
      title: "Gross Margin Sandbox",
      summary: "Interactive pricing scenario",
      primitive: {
        kind: "parameter_tuner",
        inputs: [
          { id: "unit_price", label: "Unit Price", value: 120, min: 50, max: 300, step: 5, unit: "CNY" },
          { id: "unit_cost", label: "Unit Cost", value: 48, min: 10, max: 200, step: 2, unit: "CNY" },
          { id: "discount", label: "Discount", value: 0.1, min: 0, max: 0.5, step: 0.05 },
          { id: "qty", label: "Order Qty", value: 25, min: 1, max: 500, step: 1 },
        ],
        derived: [
          {
            id: "net_profit",
            label: "Net Profit",
            formula: "round((unit_price * (1 - discount) - unit_cost) * qty, 2)",
            unit: "CNY",
            precision: 2,
          },
          {
            id: "capped_margin",
            label: "Margin Rate",
            formula: "clamp((unit_price * (1 - discount) - unit_cost) / unit_price, 0, 1)",
            precision: 3,
          },
          {
            id: "tier_bonus",
            label: "Tier Bonus",
            formula: "qty >= 20 ? max(100, floor(qty * 5)) : min(50, abs(qty))",
            unit: "CNY",
            precision: 0,
          },
        ],
      },
      state: { qty: 30 },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_chart_1",
      title: "Weekly Foot Traffic",
      primitive: {
        kind: "data_series_chart",
        chartType: "area",
        xLabel: "Day",
        yLabel: "Visits",
        series: [
          {
            id: "s_walkin",
            label: "Walk-in",
            unit: "guests",
            points: [
              { x: "Mon", y: 84 },
              { x: "Tue", y: 96 },
              { x: "Wed", y: 112 },
            ],
          },
        ],
      },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_check_1",
      title: "Launch Readiness",
      primitive: {
        kind: "checklist_plan",
        items: [
          { id: "chk_1", label: "Verify Q4 invoice delta", checked: true, ownerDirection: "owed_by_me", dueDate: "2026-12-22" },
          { id: "chk_2", label: "Confirm carrier tracking number", checked: false, ownerDirection: "owed_to_me", note: "Waiting on dispatch" },
        ],
      },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_decision_1",
      title: "Chapter Structure Decision",
      primitive: {
        kind: "decision_choice",
        question: "Which narrative order opens Chapter 3?",
        options: [
          {
            id: "opt_chrono",
            label: "Chronological",
            summary: "Follows field notes strictly by date",
            pros: ["Clear timeline"],
            cons: ["Slower hook"],
            assumptions: ["Readers read linearly"],
          },
          {
            id: "opt_thematic",
            label: "Thematic",
            summary: "Leads with the central tension",
            pros: ["Immediate stakes"],
            cons: ["Needs concise date anchors"],
          },
        ],
        selectedOptionId: "opt_thematic",
        revisitCondition: "Beta readers report timeline confusion",
      },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_metric_1",
      title: "Monthly Highlights",
      primitive: {
        kind: "metric_strip",
        metrics: [
          { id: "m_rev", label: "Revenue", value: 48200, unit: "CNY", delta: "+12%", trend: "up", note: "Holiday boost" },
          { id: "m_open", label: "Open Follow-ups", value: 3, trend: "down" },
        ],
      },
    }),
    SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_diff_1",
      title: "Clause 4 Revision Preview",
      primitive: {
        kind: "diff_preview",
        contentType: "prose",
        beforeLabel: "Draft v1",
        afterLabel: "Draft v2",
        beforeText: "Payment is due within 45 days of delivery.",
        afterText: "Payment is due within 15 business days of signed acceptance.",
        summary: "Shortened payment window to improve cash flow.",
      },
    }),
  ];
}

// ============================================================================
// 1. SurfaceSpecV1: All 8 Primitives, Formula Security, Clean Markdown & NoteStore
// ============================================================================

test("W3-SURF-1: All 8 SurfaceSpecV1 primitives validate, render clean GFM Markdown (0 raw JSON), and integrate cleanly with NoteStore", () => {
  const specs = buildAllEightSurfaceSpecs();
  assert.equal(specs.length, 8);

  // Verify all 3 chart types (line, bar, area) and all 5 binding sources
  for (const chartType of ["line", "bar", "area"] as const) {
    const parsed = SurfaceSpecV1Schema.parse({
      version: 1,
      id: `surf_chart_${chartType}`,
      title: `Chart ${chartType}`,
      primitive: {
        kind: "data_series_chart",
        chartType,
        series: [{ id: "s1", label: "Series", points: [{ x: "Jan", y: 10 }] }],
      },
    });
    assert.equal(parsed.primitive.kind, "data_series_chart");
  }

  for (const source of SURFACE_DATA_BINDING_SOURCES) {
    const b = SurfaceDataBindingSchema.parse({ source, limit: 10 });
    assert.equal(b.source, source);
  }
  assert.equal(
    SurfaceDataBindingSchema.safeParse({ source: "https://evil.example/api" }).success,
    false,
  );
  assert.equal(
    SurfaceDataBindingSchema.safeParse({ source: "commitments", sql: "SELECT * FROM notes" }).success,
    false,
  );

  for (const spec of specs) {
    const md = surfaceSpecToCleanMarkdown(spec);
    assert.ok(md.includes(`### ${spec.title}`), `Markdown should include heading for ${spec.id}`);
    assert.equal(md.includes('"primitive"'), false, `Markdown for ${spec.id} must not dump raw JSON`);
    assert.equal(md.includes('"version":1'), false, `Markdown for ${spec.id} must not dump raw JSON`);
    assert.equal(md.includes(`"${spec.id}"`), false, `Markdown for ${spec.id} must not dump raw IDs as JSON`);
  }

  // Verify ParameterTuner computes derived outputs using state override (qty=30)
  const tunerSpec = specs.find((s) => s.primitive.kind === "parameter_tuner")!;
  const tunerMd = surfaceSpecToCleanMarkdown(tunerSpec);
  // (120 * 0.9 - 48) * 30 = 60 * 30 = 1800.00
  assert.ok(tunerMd.includes("1800.00 CNY"), `Expected computed Net Profit in tuner markdown:\n${tunerMd}`);
  assert.ok(tunerMd.includes("0.500"), `Expected computed Margin Rate in tuner markdown:\n${tunerMd}`);
  assert.ok(tunerMd.includes("150 CNY"), `Expected computed Tier Bonus in tuner markdown:\n${tunerMd}`);

  // Verify Checklist uses canonical bilingual labels (我来跟进 / 对方跟进)
  const checkMd = surfaceSpecToCleanMarkdown(specs.find((s) => s.primitive.kind === "checklist_plan")!);
  assert.ok(checkMd.includes("- [x] Verify Q4 invoice delta (我来跟进 · 2026-12-22)"));
  assert.ok(checkMd.includes("- [ ] Confirm carrier tracking number (对方跟进)"));

  // NoteStore `"surface"` Dynamic Note block integration: clean export + FTS5 indexing (0 raw JSON)
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    const note = store.createNote({
      id: "note_surface_v1",
      spaceId: "spc_shop",
      compartmentId: "cmp_shop",
      title: "Weekly Shop Review",
      author: "user",
      actorId: "human:lev",
      blocks: [
        { id: "blk_intro", kind: "paragraph", content: "Weekly shop review notes" },
        { id: "blk_tuner", kind: "surface", content: JSON.stringify(tunerSpec) },
      ],
    });

    const exportedMd = store.exportMarkdown(note.id, { includeAnchors: false });
    assert.ok(exportedMd.includes("### Gross Margin Sandbox"));
    assert.ok(exportedMd.includes("1800.00 CNY"));
    assert.equal(exportedMd.includes('"primitive"'), false);
    assert.equal(exportedMd.includes("surf_tuner_1"), false);

    // Code diff_preview renders clean fenced code blocks (zero raw JSON)
    const codeDiff = SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_code_diff",
      title: "Config Change",
      primitive: {
        kind: "diff_preview",
        contentType: "code",
        language: "json",
        beforeLabel: "Old",
        afterLabel: "New",
        beforeText: '{"timeout": 5}',
        afterText: '{"timeout": 15}',
      },
    });
    const codeDiffMd = surfaceSpecToCleanMarkdown(codeDiff);
    assert.ok(codeDiffMd.includes("```json\n"));
    assert.equal(codeDiffMd.includes('"primitive"'), false);

    // Searchable via FTS5 by clean Markdown text, NOT raw JSON keys
    const byTitle = store.searchNotes({ query: "Gross Margin Sandbox", spaceId: "spc_shop" });
    assert.equal(byTitle.length, 1);
    assert.equal(byTitle[0].blockId, "blk_tuner");
    assert.equal(byTitle[0].snippet.includes('"primitive"'), false);

    const byJsonKey = store.searchNotes({ query: "parameter_tuner", spaceId: "spc_shop" });
    assert.equal(byJsonKey.length, 0, "Raw JSON schema discriminator must not leak into FTS5 index");
  } finally {
    store.close();
  }
});

test("W3-SURF-2: Formula validator strictly blocks injection, prototype pollution, member access, undeclared identifiers, and DoS", () => {
  const hostileFormulas = [
    "__proto__",
    "a + __proto__",
    "constructor",
    "prototype",
    "eval(a)",
    "Function(a)",
    "globalThis",
    "window",
    "process",
    "require(a)",
    "import(a)",
    "a.toString",
    "a.constructor",
    "a[0]",
    "a['constructor']",
    "a = 1",
    "a === b ? 1 : 0",
    "a !== b ? 1 : 0",
    "`${a}`",
    '"hello"',
    "'hello'",
    "a; b",
    "Math.max(a, b)",
    "__custom_hidden + 1",
    "min(a)",
    "clamp(a, b)",
    "abs(a, b)",
    "(".repeat(13) + "a" + ")".repeat(13),
    "a + ".repeat(140) + "a",
    "",
    "   ",
    "1.2.3",
    ".5 + a",
    "a.",
  ];

  for (const expr of hostileFormulas) {
    const res = validateSafeSurfaceFormula(expr, ["a", "b"]);
    assert.equal(res.ok, false, `Expected formula to be rejected: ${JSON.stringify(expr)}`);
  }

  // Boundary: depth 12 allowed, depth 13 blocked
  assert.equal(validateSafeSurfaceFormula("(".repeat(12) + "a" + ")".repeat(12), ["a"]).ok, true);
  assert.equal(validateSafeSurfaceFormula("(".repeat(13) + "a" + ")".repeat(13), ["a"]).ok, false);

  // Undeclared identifier blocked inside ParameterTunerPrimitiveSchema
  const badTuner = SurfaceSpecV1Schema.safeParse({
    version: 1,
    id: "surf_bad_var",
    title: "Bad Tuner",
    primitive: {
      kind: "parameter_tuner",
      inputs: [{ id: "price", label: "Price", value: 10, min: 0, max: 100 }],
      derived: [{ id: "total", label: "Total", formula: "price * ghost_var" }],
    },
  });
  assert.equal(badTuner.success, false);

  // Forbidden input identifier name blocked
  const badInputName = SurfaceSpecV1Schema.safeParse({
    version: 1,
    id: "surf_bad_input",
    title: "Bad Input",
    primitive: {
      kind: "parameter_tuner",
      inputs: [{ id: "constructor", label: "Bad", value: 1, min: 0, max: 10 }],
      derived: [{ id: "out", label: "Out", formula: "1 + 1" }],
    },
  });
  assert.equal(badInputName.success, false);

  // Division by zero evaluates cleanly to null without throwing
  assert.equal(evaluateSafeSurfaceFormula("a / b", { a: 10, b: 0 }), null);
  assert.equal(evaluateSafeSurfaceFormula("b != 0 ? a / b : 0", { a: 10, b: 0 }), 0);
  assert.equal(evaluateSafeSurfaceFormula("ceil(a / 3) + floor(b / 2)", { a: 7, b: 5 }), 5);
});

// ============================================================================
// 2. Obsidian JSON Canvas 1.0 Lossless Round-Trip & Security Rejection
// ============================================================================

test("W3-CNV-1: Obsidian JSON Canvas 1.0 lossless export/import round-trip and hostile URL/path rejection", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    const surfaceSpec = buildAllEightSurfaceSpecs()[2]; // parameter_tuner
    const created = store.createCanvas({
      id: "cnv_roundtrip",
      spaceId: "spc_studio",
      compartmentId: "cmp_studio",
      title: "Product Strategy Board",
      kind: "evidence_board",
      tags: ["strategy", "q4"],
      author: "user",
      actorId: "human:lev",
      nodes: [
        {
          id: "n_grp",
          type: "group",
          x: -20,
          y: -20,
          width: 700,
          height: 500,
          color: "4",
          label: "Primary Evidence",
          background: "assets/grid.png",
          backgroundStyle: "cover",
        },
        {
          id: "n_text",
          type: "text",
          x: 0,
          y: 0,
          width: 280,
          height: 180,
          color: "#2F5FA8",
          text: "## Hypothesis\nLocal roasting cuts freight cost by 18%.",
          silan: { refNoteId: "note_123", sourceRef: "turn:1", surfaceSpec },
        },
        {
          id: "n_file",
          type: "file",
          x: 320,
          y: 0,
          width: 260,
          height: 160,
          color: "2",
          file: "notes/roasting-report.md",
          subpath: "#cost-breakdown",
        },
        {
          id: "n_link",
          type: "link",
          x: 320,
          y: 220,
          width: 260,
          height: 120,
          url: "https://jsoncanvas.org/spec/1.0/",
        },
      ],
      edges: [
        {
          id: "e_1",
          fromNode: "n_text",
          toNode: "n_file",
          fromSide: "right",
          toSide: "left",
          fromEnd: "none",
          toEnd: "arrow",
          color: "#2F5FA8",
          label: "supported by",
          silan: { relationKind: "evidence" },
        },
        {
          id: "e_2",
          fromNode: "n_file",
          toNode: "n_link",
          fromSide: "bottom",
          toSide: "top",
          toEnd: "arrow",
        },
      ],
    });

    const exported: JsonCanvas10File = store.exportJsonCanvas10(created.id, { spaceId: "spc_studio" });
    assert.equal(exported.nodes.length, 4);
    assert.equal(exported.edges.length, 2);
    assert.equal(exported.silan?.schemaVersion, 1);
    assert.equal(exported.silan?.title, "Product Strategy Board");
    assert.equal(exported.silan?.kind, "evidence_board");

    // Re-import lossless round-trip (as a different caller to confirm server derives authorship!)
    const reimported = store.importJsonCanvas10({
      id: "cnv_roundtrip_copy",
      spaceId: "spc_studio",
      compartmentId: "cmp_studio",
      canvas: exported,
      author: "silan",
      actorId: "agent:silan",
    });

    assert.equal(reimported.title, created.title);
    assert.equal(reimported.kind, created.kind);
    assert.deepStrictEqual(reimported.tags, created.tags);
    assert.equal(reimported.nodes.length, 4);
    assert.equal(reimported.edges.length, 2);
    assert.equal(reimported.nodes[0].type, "group");
    assert.equal(reimported.nodes[1].silan?.surfaceSpec?.id, surfaceSpec.id);
    // Server MUST override imported author/actorId (no forgery via .canvas import)
    for (const node of reimported.nodes) {
      assert.equal(node.silan?.author, "silan");
      assert.equal(node.silan?.actorId, "agent:silan");
    }
    for (const edge of reimported.edges) {
      assert.equal(edge.silan?.author, "silan");
      assert.equal(edge.silan?.actorId, "agent:silan");
    }

    // Export reimported and compare structural equality (ignoring authorship metadata)
    const exportedCopy = store.exportJsonCanvas10(reimported.id, { spaceId: "spc_studio" });
    assert.equal(exportedCopy.nodes.length, exported.nodes.length);
    assert.equal(exportedCopy.edges.length, exported.edges.length);
    assert.deepStrictEqual(
      exportedCopy.nodes.map((n) => ({ id: n.id, type: n.type, x: n.x, y: n.y, width: n.width, height: n.height, color: n.color })),
      exported.nodes.map((n) => ({ id: n.id, type: n.type, x: n.x, y: n.y, width: n.width, height: n.height, color: n.color })),
    );

    // Hostile URL rejection
    for (const badUrl of [
      "javascript:alert(1)",
      "JAVASCRIPT:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "https://example.com/\r\nbad",
    ]) {
      const res = JsonCanvas10FileSchema.safeParse({
        nodes: [{ id: "bad_link", type: "link", x: 0, y: 0, width: 200, height: 100, url: badUrl }],
        edges: [],
      });
      assert.equal(res.success, false, `Expected hostile URL to be rejected: ${badUrl}`);
    }

    // Path traversal rejection on file nodes and group backgrounds
    for (const badPath of [
      "../secret.md",
      "notes/../../etc/passwd",
      "/etc/passwd",
      "notes/\u0000evil.md",
      "notes\\evil.md",
      "C:/Windows/win.ini",
      "notes/%2e%2e/secret.md",
    ]) {
      const fileRes = JsonCanvas10FileSchema.safeParse({
        nodes: [{ id: "bad_file", type: "file", x: 0, y: 0, width: 200, height: 100, file: badPath }],
        edges: [],
      });
      assert.equal(fileRes.success, false, `Expected hostile file path to be rejected: ${badPath}`);

      const bgRes = JsonCanvas10FileSchema.safeParse({
        nodes: [{ id: "bad_grp", type: "group", x: 0, y: 0, width: 200, height: 100, background: badPath }],
        edges: [],
      });
      assert.equal(bgRes.success, false, `Expected hostile group background to be rejected: ${badPath}`);
    }

    // Dangling edge rejection
    const dangling = JsonCanvas10FileSchema.safeParse({
      nodes: [{ id: "n1", type: "text", x: 0, y: 0, width: 200, height: 100, text: "hi" }],
      edges: [{ id: "e_bad", fromNode: "n1", toNode: "ghost" }],
    });
    assert.equal(dangling.success, false);
  } finally {
    store.close();
  }
});

// ============================================================================
// 3. Sub-Item Optimistic Lock Auto-Rebase & Human-Author Protection
// ============================================================================

test("W3-CNV-2: Sub-item auto-rebase, overlapping conflict 409, deleted-target edge conflict, and human-author protection", () => {
  let now = T0;
  const store = new NoteStore({ nowMs: () => (now += 1000) });
  try {
    const c = store.createCanvas({
      id: "cnv_collab",
      spaceId: "spc_team",
      compartmentId: "cmp_team",
      title: "Team Brainstorm",
      author: "user",
      actorId: "human:alice",
      nodes: [
        { id: "n1", type: "text", x: 0, y: 0, width: 200, height: 120, text: "Human Card 1" },
        { id: "n2", type: "text", x: 300, y: 0, width: 200, height: 120, text: "Human Card 2" },
        { id: "n3", type: "text", x: 600, y: 0, width: 200, height: 120, text: "Human Card 3" },
      ],
      edges: [{ id: "e_human", fromNode: "n1", toNode: "n2", label: "human link" }],
    });
    assert.equal(c.revision, 1);

    // 1. Alice moves n1 from baseRevision 1 -> rev 2 (no rebase needed)
    const r2 = store.applyCanvasPatch(c.id, {
      baseRevision: 1,
      author: "user",
      actorId: "human:alice",
      spaceId: "spc_team",
      operations: [{ op: "move_node", nodeId: "n1", x: 50, y: 80 }],
    });
    assert.equal(r2.rebased, false);
    assert.equal(r2.canvas.revision, 2);

    // 2. Bob concurrently moves n2 from stale baseRevision 1 -> AUTO-REBASE cleanly!
    const r3 = store.applyCanvasPatch(c.id, {
      baseRevision: 1,
      author: "user",
      actorId: "human:bob",
      spaceId: "spc_team",
      operations: [{ op: "move_node", nodeId: "n2", x: 420, y: 150 }],
    });
    assert.equal(r3.rebased, true);
    assert.equal(r3.canvas.revision, 3);
    const n1After = r3.canvas.nodes.find((n) => n.id === "n1")!;
    const n2After = r3.canvas.nodes.find((n) => n.id === "n2")!;
    assert.equal(n1After.x, 50);
    assert.equal(n1After.y, 80);
    assert.equal(n2After.x, 420);
    assert.equal(n2After.y, 150);

    // 3. Overlapping edit on n1 from stale baseRevision 1 -> RevisionConflictError with exact node ID!
    assert.throws(
      () =>
        store.applyCanvasPatch(c.id, {
          baseRevision: 1,
          author: "user",
          actorId: "human:carol",
          spaceId: "spc_team",
          operations: [{ op: "move_node", nodeId: "n1", x: 999, y: 999 }],
        }),
      (err: unknown) => {
        assert.ok(err instanceof RevisionConflictError);
        assert.equal(err.actualRevision, 3);
        assert.ok(err.conflicts.some((item) => item.blockId === "n1" && item.kind === "modified"));
        return true;
      },
    );

    // 4. Delete n3 at rev 3 -> rev 4; then stale client at baseRevision 3 tries adding edge targeting deleted n3 -> RevisionConflictError!
    const r4 = store.applyCanvasPatch(c.id, {
      baseRevision: 3,
      author: "user",
      actorId: "human:alice",
      spaceId: "spc_team",
      operations: [{ op: "delete_node", nodeId: "n3" }],
    });
    assert.equal(r4.canvas.revision, 4);

    assert.throws(
      () =>
        store.applyCanvasPatch(c.id, {
          baseRevision: 3,
          author: "user",
          actorId: "human:bob",
          spaceId: "spc_team",
          operations: [{ op: "upsert_edge", edge: { id: "e_stale", fromNode: "n1", toNode: "n3" } }],
        }),
      (err: unknown) => {
        assert.ok(err instanceof RevisionConflictError);
        assert.ok(err.conflicts.some((item) => item.blockId === "n3" && item.kind === "deleted"));
        return true;
      },
    );

    // Current revision referencing nonexistent node fails cleanly with NoteValidationError
    assert.throws(
      () =>
        store.applyCanvasPatch(c.id, {
          baseRevision: 4,
          author: "user",
          actorId: "human:bob",
          spaceId: "spc_team",
          operations: [{ op: "upsert_edge", edge: { id: "e_bad", fromNode: "n1", toNode: "n_missing" } }],
        }),
      NoteValidationError,
    );

    // 5. AI (silan / persona) CAN insert & edit its own node, CANNOT modify/move/delete human node or edge!
    const r5 = store.applyCanvasPatch(c.id, {
      baseRevision: 4,
      author: "silan",
      actorId: "agent:silan",
      spaceId: "spc_team",
      operations: [
        { op: "upsert_node", node: { id: "n_ai", type: "text", x: 100, y: 300, width: 220, height: 100, text: "AI Synthesis" } },
        { op: "upsert_edge", edge: { id: "e_ai", fromNode: "n_ai", toNode: "n1", label: "summarizes" } },
      ],
    });
    assert.equal(r5.canvas.revision, 5);

    // AI can move its own node
    const r6 = store.applyCanvasPatch(c.id, {
      baseRevision: 5,
      author: "persona",
      actorId: "agent:persona:editor",
      spaceId: "spc_team",
      operations: [{ op: "move_node", nodeId: "n_ai", x: 140, y: 340 }],
    });
    assert.equal(r6.canvas.revision, 6);

    // AI CANNOT modify, move, or delete human node n1 or human edge e_human
    for (const forbiddenOp of [
      { op: "move_node" as const, nodeId: "n1", x: 0, y: 0 },
      { op: "upsert_node" as const, node: { id: "n1", type: "text" as const, x: 0, y: 0, width: 200, height: 120, text: "Overwritten" } },
      { op: "delete_node" as const, nodeId: "n1" },
      { op: "upsert_edge" as const, edge: { id: "e_human", fromNode: "n1", toNode: "n2", label: "hijacked" } },
      { op: "delete_edge" as const, edgeId: "e_human" },
    ]) {
      assert.throws(
        () =>
          store.applyCanvasPatch(c.id, {
            baseRevision: 6,
            author: "silan",
            actorId: "agent:silan",
            spaceId: "spc_team",
            operations: [forbiddenOp],
          }),
        HumanBlockProtectedError,
        `Expected HumanBlockProtectedError for AI op ${forbiddenOp.op}`,
      );
    }

    // Human attaches a human edge to AI node n_ai -> AI MUST NOT cascade-delete that human edge by deleting n_ai!
    const r7 = store.applyCanvasPatch(c.id, {
      baseRevision: 6,
      author: "user",
      actorId: "human:alice",
      spaceId: "spc_team",
      operations: [{ op: "upsert_edge", edge: { id: "e_human_on_ai", fromNode: "n2", toNode: "n_ai", label: "pinned" } }],
    });
    assert.equal(r7.canvas.revision, 7);

    assert.throws(
      () =>
        store.applyCanvasPatch(c.id, {
          baseRevision: 7,
          author: "silan",
          actorId: "agent:silan",
          spaceId: "spc_team",
          operations: [{ op: "delete_node", nodeId: "n_ai" }],
        }),
      HumanBlockProtectedError,
    );

    // Verify deleteCanvas works safely inside an existing outer transaction (SAVEPOINT path)
    const db = store.getDatabase();
    db.exec("BEGIN IMMEDIATE");
    try {
      const delRes = store.deleteCanvas(c.id, "spc_team");
      assert.equal(delRes.deleted, true);
      assert.equal(delRes.deletedNodes, 3);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    assert.equal(store.getCanvas(c.id), null);
  } finally {
    store.close();
  }
});

// ============================================================================
// 4. Live Isolated Daemon HTTP Routes, Isolation, Security & 0-Byte Forgetting
// ============================================================================

test("W3-HTTP-1 & W3-FORGET-1: Live daemon canvas & surface routes, isolation, Shared Space Mode A, FTS5 search, and 0-byte physical forgetting", async () => {
  const dir = makeTempDir("silan-v055-canvas-http-");
  const HUMAN_TOKEN = "tok_w3_human_admin_0123456789";
  const AGENT_A_TOKEN = "tok_w3_agent_space_a_0123456789";
  const PERSONA_A_TOKEN = "tok_w3_persona_space_a_0123456789";

  let spaceAId = "";
  const authenticator = (req: DaemonAuthRequest): DaemonAuthContext => {
    const authHeader = req.authorization ?? "";
    const tok = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (tok === HUMAN_TOKEN) return { ok: true, principal: "lev", isHuman: true, authMethod: "header" };
    if (tok === AGENT_A_TOKEN) {
      return { ok: true, principal: "silan:worker", isHuman: false, spaceId: spaceAId, authMethod: "header" };
    }
    if (tok === PERSONA_A_TOKEN) {
      return { ok: true, principal: "persona:reviewer", isHuman: false, spaceId: spaceAId, authMethod: "header" };
    }
    return { ok: false };
  };

  const daemon = await createDaemon({
    dataDir: dir,
    host: "127.0.0.1",
    port: 0,
    authenticator,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  const api = async (
    method: string,
    routePath: string,
    opts?: { token?: string | null; body?: unknown },
  ): Promise<{ status: number; headers: Headers; text: string; json: Record<string, unknown> | null }> => {
    const headers: Record<string, string> = {};
    const token = opts?.token === undefined ? HUMAN_TOKEN : opts.token;
    if (token) headers.authorization = `Bearer ${token}`;
    if (opts?.body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${daemon.url}${routePath}`, {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  try {
    // Provision Space A, Space B, Shared Space S, and Space Archive/ShredPending
    const spaceA = daemon.store.createSpace({ name: "Space Alpha", status: "active", mountedFolders: [], tags: [] }, 1);
    const spaceB = daemon.store.createSpace({ name: "Space Beta", status: "active", mountedFolders: [], tags: [] }, 1);
    const sharedSpace = daemon.store.createSpace(
      { name: "Partner Shared Space", status: "active", mountedFolders: [], tags: [] },
      1,
      { spaceKind: "shared" },
    );
    const archivedSpace = daemon.store.createSpace({ name: "Archived Space", status: "active", mountedFolders: [], tags: [] }, 1);
    daemon.store.bots.archiveSpace(archivedSpace.id, 1);
    const pendingShredSpace = daemon.store.createSpace({ name: "Pending Shred Space", status: "active", mountedFolders: [], tags: [] }, 1);
    spaceAId = spaceA.id;

    // 1. Auth guards: unauthenticated requests MUST fail with 401
    const unauthList = await api("GET", `/api/spaces/${spaceA.id}/canvases`, { token: null });
    assert.equal(unauthList.status, 401);
    const unauthSurf = await api("POST", "/api/surfaces/validate", { token: null, body: {} });
    assert.equal(unauthSurf.status, 401);

    // 2. POST /api/surfaces/validate (valid + hostile formula rejection)
    const tunerSpec = buildAllEightSurfaceSpecs()[2];
    const validSurfRes = await api("POST", "/api/surfaces/validate", { body: tunerSpec });
    assert.equal(validSurfRes.status, 200);
    assert.equal(validSurfRes.json?.valid, true);
    assert.ok(typeof validSurfRes.json?.markdown === "string" && validSurfRes.json.markdown.includes("1800.00 CNY"));

    const invalidSurfRes = await api("POST", "/api/surfaces/validate", {
      body: {
        version: 1,
        id: "surf_evil",
        title: "Evil",
        primitive: {
          kind: "parameter_tuner",
          inputs: [{ id: "x", label: "X", value: 1, min: 0, max: 10 }],
          derived: [{ id: "y", label: "Y", formula: "process.exit(1)" }],
        },
      },
    });
    assert.equal(invalidSurfRes.status, 400);
    assert.equal(invalidSurfRes.json?.valid, false);
    assert.ok(Array.isArray(invalidSurfRes.json?.issues) && invalidSurfRes.json.issues.length > 0);

    // 3. Create notes in Space A, Space B, and Shared Space S to test same-space refNoteId resolution
    const noteA = daemon.noteStore.createNote({
      id: "note_in_a",
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      title: "Alpha Pricing Brief",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_a1", kind: "paragraph", content: "Alpha internal pricing brief" }],
    });
    const noteB = daemon.noteStore.createNote({
      id: "note_in_b",
      spaceId: spaceB.id,
      compartmentId: spaceB.compartmentId,
      title: "Beta Confidential Contract",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_b1", kind: "paragraph", content: "Beta confidential secret terms" }],
    });
    const noteShared = daemon.noteStore.createNote({
      id: "note_in_shared",
      spaceId: sharedSpace.id,
      compartmentId: sharedSpace.compartmentId,
      title: "Shared Menu Board",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_s1", kind: "paragraph", content: "Shared menu update" }],
    });

    // 4. Forged authorship MUST be blocked with 403, while legitimate `"author"` column in surfaceSpec is allowed!
    const forgedCreate = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      token: AGENT_A_TOKEN,
      body: {
        title: "Forged Canvas",
        nodes: [
          {
            id: "n_forged",
            type: "text",
            x: 0,
            y: 0,
            width: 200,
            height: 100,
            text: "attempt",
            silan: { author: "user" },
          },
        ],
      },
    });
    assert.equal(forgedCreate.status, 403);

    const bookSurface: SurfaceSpecV1 = SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_books",
      title: "Reading List",
      primitive: {
        kind: "structured_table",
        columns: [
          { key: "title", label: "Title" },
          { key: "author", label: "Author" },
        ],
        rows: [{ title: "The Dispossessed", author: "Ursula K. Le Guin" }],
      },
    });

    // 5. Create Canvas A with both same-space refNoteId (noteA) and cross-space refNoteId (noteB) + bilingual text + embedded SurfaceSpecV1
    const createA = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        id: "cnv_alpha_1",
        title: "Alpha 预算与茶室规划",
        kind: "comparison",
        tags: ["预算", "alpha"],
        nodes: [
          {
            id: "n_a1",
            type: "text",
            x: 10,
            y: 20,
            width: 280,
            height: 160,
            color: "1",
            text: "供应商合同条款核对 — AlphaUniqueAsciiMarker",
            silan: { refNoteId: noteA.id, surfaceSpec: bookSurface },
          },
          {
            id: "n_a2",
            type: "text",
            x: 340,
            y: 20,
            width: 240,
            height: 140,
            text: "Cross space ref test card — 抹茶拿铁配方",
            silan: { refNoteId: noteB.id },
          },
        ],
        edges: [{ id: "e_a1", fromNode: "n_a1", toNode: "n_a2", label: "关联证据" }],
      },
    });
    assert.equal(createA.status, 201, `Create failed: ${createA.text}`);

    // GET canvas: resolves ONLY noteA, NEVER noteB!
    const getA = await api("GET", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`);
    assert.equal(getA.status, 200);
    const refNotesA = getA.json?.refNotes as Record<string, { title: string }>;
    assert.equal(refNotesA[noteA.id]?.title, "Alpha Pricing Brief");
    assert.equal(refNotesA[noteB.id], undefined, "Cross-space refNoteId MUST NOT be resolved");

    // Cross-space canvas fetch from Space B MUST fail with 403
    const crossCanvasFetch = await api("GET", `/api/spaces/${spaceB.id}/canvases/cnv_alpha_1`);
    assert.equal(crossCanvasFetch.status, 403);

    // Space-scoped agent for Space A MUST get 403 when touching Space B
    const agentCrossSpace = await api("GET", `/api/spaces/${spaceB.id}/canvases`, { token: AGENT_A_TOKEN });
    assert.equal(agentCrossSpace.status, 403);

    // 6. Secret scanner blocks dynamically constructed canary across create, patch, and import
    const secretCanary = buildDynamicSecretCanary();
    const secretCreate = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        title: "Leaky Canvas",
        nodes: [{ id: "n_sec", type: "text", x: 0, y: 0, width: 200, height: 100, text: `token=${secretCanary}` }],
      },
    });
    assert.equal(secretCreate.status, 400);
    assert.equal(secretCreate.json?.error, "SecretPasteBlocked");

    const secretPatch = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: {
        baseRevision: 1,
        operations: [
          {
            op: "upsert_node",
            node: { id: "n_sec_patch", type: "text", x: 0, y: 200, width: 200, height: 100, text: `key=${secretCanary}` },
          },
        ],
      },
    });
    assert.equal(secretPatch.status, 400);
    assert.equal(secretPatch.json?.error, "SecretPasteBlocked");

    const secretImport = await api("POST", `/api/spaces/${spaceA.id}/canvases/import`, {
      body: {
        nodes: [{ id: "n_sec_imp", type: "text", x: 0, y: 0, width: 200, height: 100, text: `imp=${secretCanary}` }],
        edges: [],
      },
    });
    assert.equal(secretImport.status, 400);
    assert.equal(secretImport.json?.error, "SecretPasteBlocked");

    // 7. HTTP PATCH auto-rebase, overlapping 409, and AI 403 HumanBlockProtected
    const patchMove1 = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 1, operations: [{ op: "move_node", nodeId: "n_a1", x: 111, y: 222 }] },
    });
    assert.equal(patchMove1.status, 200);
    assert.equal(patchMove1.json?.rebased, false);

    // Concurrent non-overlapping move on n_a2 with stale baseRevision=1 -> 200 rebased:true
    const patchRebase = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 1, operations: [{ op: "move_node", nodeId: "n_a2", x: 444, y: 555 }] },
    });
    assert.equal(patchRebase.status, 200);
    assert.equal(patchRebase.json?.rebased, true);
    assert.equal((patchRebase.json?.canvas as { revision: number }).revision, 3);

    // Concurrent overlapping move on n_a1 with stale baseRevision=1 -> 409 revision_conflict
    const patchConflict = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 1, operations: [{ op: "move_node", nodeId: "n_a1", x: 999, y: 999 }] },
    });
    assert.equal(patchConflict.status, 409);
    assert.equal(patchConflict.json?.code, "revision_conflict");
    assert.equal(patchConflict.json?.currentRevision, 3);
    assert.ok((patchConflict.json?.conflictingIds as string[]).includes("n_a1"));

    // 7b. update_meta works cleanly and concurrent overlapping update_meta triggers 409 RevisionConflict
    const metaPatch = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 3, operations: [{ op: "update_meta", title: "Alpha 预算与茶室规划 v2", tags: ["预算", "alpha", "v2"] }] },
    });
    assert.equal(metaPatch.status, 200);
    assert.equal((metaPatch.json?.canvas as { revision: number }).revision, 4);

    const metaConflict = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 3, operations: [{ op: "update_meta", title: "Stale Title Overwrite" }] },
    });
    assert.equal(metaConflict.status, 409);
    assert.equal(metaConflict.json?.code, "revision_conflict");

    const emptyMetaBad = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      body: { baseRevision: 4, operations: [{ op: "update_meta" }] },
    });
    assert.equal(emptyMetaBad.status, 400);

    const missingCanvas = await api("GET", `/api/spaces/${spaceA.id}/canvases/cnv_does_not_exist`);
    assert.equal(missingCanvas.status, 404);

    // Non-human agent / persona attempting to move or delete user node -> 403 human_block_protected
    const aiModifyHuman = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      token: AGENT_A_TOKEN,
      body: { baseRevision: 4, operations: [{ op: "move_node", nodeId: "n_a1", x: 0, y: 0 }] },
    });
    assert.equal(aiModifyHuman.status, 403);
    assert.equal(aiModifyHuman.json?.code, "human_block_protected");

    const personaDeleteHumanEdge = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      token: PERSONA_A_TOKEN,
      body: { baseRevision: 4, operations: [{ op: "delete_edge", edgeId: "e_a1" }] },
    });
    assert.equal(personaDeleteHumanEdge.status, 403);
    assert.equal(personaDeleteHumanEdge.json?.code, "human_block_protected");

    // Non-human DELETE canvas -> 403 SovereignGateDenied
    const aiDeleteCanvas = await api("DELETE", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1`, {
      token: AGENT_A_TOKEN,
    });
    assert.equal(aiDeleteCanvas.status, 403);

    // 8. Export `.canvas` & Import round-trip over HTTP (verify Content-Type and server authorship override)
    const exportRes = await api("GET", `/api/spaces/${spaceA.id}/canvases/cnv_alpha_1/export.canvas`);
    assert.equal(exportRes.status, 200);
    assert.ok(
      exportRes.headers.get("content-type")?.includes("application/json"),
      `Expected application/json content-type, got ${exportRes.headers.get("content-type")}`,
    );
    const parsedExport = JsonCanvas10FileSchema.parse(exportRes.json);
    assert.equal(parsedExport.nodes.length, 2);

    const importAsAgent = await api("POST", `/api/spaces/${spaceA.id}/canvases/import`, {
      token: AGENT_A_TOKEN,
      body: { title: "Imported Copy By Agent", canvas: parsedExport },
    });
    assert.equal(importAsAgent.status, 201);
    const importedCanvas = CanvasDocumentSchema.parse(importAsAgent.json?.canvas);
    assert.equal(importedCanvas.nodes[0].silan?.author, "silan", "Server must derive author on import");

    // 9. Bilingual CJK 1–2 char AND >=3 char `canvas_fts` search (+ wildcard / FTS syntax safety)
    const search1Char = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent("茶")}`);
    assert.equal(search1Char.status, 200);
    assert.ok((search1Char.json?.hits as unknown[]).length >= 1, "1-char CJK LIKE fallback must hit");

    const search2Char = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent("预算")}`);
    assert.equal(search2Char.status, 200);
    assert.ok((search2Char.json?.hits as unknown[]).length >= 1, "2-char CJK LIKE fallback must hit");

    const search3PlusCjk = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent("供应商合同")}`);
    assert.equal(search3PlusCjk.status, 200);
    assert.ok(
      (search3PlusCjk.json?.hits as Array<{ matchKind: string }>).some((h) => h.matchKind === "fts5"),
      ">=3 char CJK must hit FTS5 trigram",
    );

    const searchSurfaceClean = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent("Dispossessed")}`);
    assert.equal(searchSurfaceClean.status, 200);
    assert.ok((searchSurfaceClean.json?.hits as unknown[]).length >= 1, "Embedded SurfaceSpecV1 content must be indexed cleanly");

    // LIKE wildcard escaping & FTS5 operator quoting safety
    const wildcardSearch = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent("%_")}`);
    assert.equal(wildcardSearch.status, 200);
    assert.equal((wildcardSearch.json?.hits as unknown[]).length, 0, "Escaped LIKE wildcards must not match everything");

    const ftsQuoteSafety = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent('foo"bar*OR')}`);
    assert.equal(ftsQuoteSafety.status, 200);

    // 10. Shared Space Mode A isolation
    const createShared = await api("POST", `/api/spaces/${sharedSpace.id}/canvases`, {
      body: {
        id: "cnv_shared_1",
        title: "SharedBoardUniqueToken",
        nodes: [
          {
            id: "n_sh1",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: "Shared partner notes",
            silan: { refNoteId: noteShared.id },
          },
          {
            id: "n_sh2",
            type: "text",
            x: 300,
            y: 0,
            width: 240,
            height: 120,
            text: "Attempt cross ref to personal noteA",
            silan: { refNoteId: noteA.id },
          },
        ],
      },
    });
    assert.equal(createShared.status, 201);
    const getShared = await api("GET", `/api/spaces/${sharedSpace.id}/canvases/cnv_shared_1`);
    assert.equal(getShared.status, 200);
    const sharedRefNotes = getShared.json?.refNotes as Record<string, { title: string }>;
    assert.equal(sharedRefNotes[noteShared.id]?.title, "Shared Menu Board");
    assert.equal(sharedRefNotes[noteA.id], undefined, "Shared Space MUST NEVER resolve personal Space A note");

    // Personal Space A search never sees Shared Space canvas; Shared Space search never sees Space A canvas
    const leakToA = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=SharedBoardUniqueToken`);
    assert.equal((leakToA.json?.hits as unknown[]).length, 0);
    const leakToShared = await api("GET", `/api/spaces/${sharedSpace.id}/canvases?q=AlphaUniqueAsciiMarker`);
    assert.equal((leakToShared.json?.hits as unknown[]).length, 0);

    // 11. Archived space (409) & ShredPending space (410) fail-closed
    const archivedList = await api("GET", `/api/spaces/${archivedSpace.id}/canvases`);
    assert.equal(archivedList.status, 409);

    daemon.store.markPendingShredCompartment(pendingShredSpace.compartmentId, pendingShredSpace.id, ["rec_hold_1"]);
    const pendingList = await api("GET", `/api/spaces/${pendingShredSpace.id}/canvases`);
    assert.equal(pendingList.status, 410);
    const pendingCreate = await api("POST", `/api/spaces/${pendingShredSpace.id}/canvases`, {
      body: { title: "Blocked Under ShredPending" },
    });
    assert.equal(pendingCreate.status, 410);

    // 12. 0-BYTE PHYSICAL FORGETTING — Part A: Single Canvas Delete via HTTP
    const singleDeleteAscii = "SINGLE_CANVAS_DELETE_CANARY_88421";
    const singleDeleteCjk = "单张画布彻底遗忘金丝雀九九八";
    const keepSpaceBMarker = "SURVIVING_SPACE_B_CANVAS_MARKER_7731";

    const createSingleDel = await api("POST", `/api/spaces/${spaceB.id}/canvases`, {
      body: {
        id: "cnv_single_forget",
        title: `Forget ${singleDeleteCjk}`,
        nodes: [
          { id: "n_del_1", type: "text", x: 0, y: 0, width: 220, height: 120, text: singleDeleteAscii },
        ],
        edges: [],
      },
    });
    assert.equal(createSingleDel.status, 201);

    const createKeepB = await api("POST", `/api/spaces/${spaceB.id}/canvases`, {
      body: {
        id: "cnv_keep_b",
        title: "Surviving Beta Canvas",
        nodes: [
          {
            id: "n_kb1",
            type: "text",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            text: keepSpaceBMarker,
            silan: { refNoteId: noteA.id },
          },
        ],
      },
    });
    assert.equal(createKeepB.status, 201);

    // Delete single canvas via HTTP -> triggers FTS optimize + WAL truncate + VACUUM!
    const delSingleRes = await api("DELETE", `/api/spaces/${spaceB.id}/canvases/cnv_single_forget`);
    assert.equal(delSingleRes.status, 200);
    assert.equal(delSingleRes.json?.deleted, true);

    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", singleDeleteAscii),
      0,
      "Single canvas delete must leave 0 residual ASCII bytes across cognition.sqlite/-wal/-shm",
    );
    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", singleDeleteCjk),
      0,
      "Single canvas delete must leave 0 residual CJK bytes across cognition.sqlite/-wal/-shm",
    );
    assert.ok(
      scanDbFilesForMarker(dir, "cognition.sqlite", keepSpaceBMarker) > 0,
      "Sibling canvas in Space B must remain intact",
    );

    // 13. 0-BYTE PHYSICAL FORGETTING — Part B: Compartment Shred of Space A via HTTP
    const shredAscii = "COMPARTMENT_SHRED_CANVAS_CANARY_55901";
    const shredCjk = "隔舱彻底遗忘无边画布金丝雀七七六";
    const createForShred = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        id: "cnv_shred_a",
        title: `Shred ${shredCjk}`,
        nodes: [
          { id: "n_shred_1", type: "text", x: 0, y: 0, width: 240, height: 140, text: shredAscii },
        ],
      },
    });
    assert.equal(createForShred.status, 201);

    const shredRes = await api("POST", `/api/compartments/${encodeURIComponent(spaceA.compartmentId)}/shred`, {
      body: { confirm: true, teardownSpace: true },
    });
    assert.equal(shredRes.status, 200, `Compartment shred failed: ${shredRes.text}`);

    // Post-shred Space A canvas routes fail closed with 410
    const postShredGet = await api("GET", `/api/spaces/${spaceA.id}/canvases`);
    assert.equal(postShredGet.status, 410);

    // Surviving canvas in Space B has its stale refNoteId pointing to Space A's shredded note wiped to undefined!
    const getKeepBAfterShred = await api("GET", `/api/spaces/${spaceB.id}/canvases/cnv_keep_b`);
    assert.equal(getKeepBAfterShred.status, 200);
    const keepBNodes = (getKeepBAfterShred.json?.canvas as { nodes: Array<{ silan?: { refNoteId?: string } }> }).nodes;
    assert.equal(keepBNodes[0].silan?.refNoteId, undefined, "Shredded compartment refNoteId must be cleared on surviving canvases");

    // Close daemon cleanly before final binary disk scan across cognition.sqlite, -wal, -shm
    await daemon.close();

    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", shredAscii),
      0,
      "Compartment shred must leave 0 residual ASCII canvas bytes across cognition.sqlite/-wal/-shm",
    );
    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", shredCjk),
      0,
      "Compartment shred must leave 0 residual CJK canvas bytes across cognition.sqlite/-wal/-shm",
    );
    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", "AlphaUniqueAsciiMarker"),
      0,
      "Compartment shred must leave 0 residual bytes of earlier Space A canvases",
    );
    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", "供应商合同条款核对"),
      0,
      "Compartment shred must leave 0 residual CJK FTS bytes of earlier Space A canvases",
    );
    assert.ok(
      scanDbFilesForMarker(dir, "cognition.sqlite", keepSpaceBMarker) > 0,
      "Space B surviving canvas must remain intact on disk after Space A shred",
    );
  } finally {
    await daemon.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Red-Team R1 Adversarial Hardening Regressions (B1..B4 & NB1..NB4, NB6)
// ============================================================================

test("W3-R1-NB: Contract hardening regressions (NB1 forbidden comparison ids, NB2 -0 normalization, NB3 UTF-8 byte cap & dynamic code fence, NB6 tilde & double-encoded path rejection)", () => {
  // NB1: ComparisonOptionSchema & ComparisonCriterionSchema reject __proto__ / constructor / prototype
  for (const badId of ["__proto__", "constructor", "prototype"]) {
    const badOpt = SurfaceSpecV1Schema.safeParse({
      version: 1,
      id: "surf_nb1_opt",
      title: "NB1 Opt",
      primitive: {
        kind: "comparison_matrix",
        options: [
          { id: badId, label: "Bad" },
          { id: "opt_ok", label: "Good" },
        ],
        criteria: [{ id: "c1", label: "Cost", values: { opt_ok: "low" } }],
      },
    });
    assert.equal(badOpt.success, false, `Expected ComparisonOption id '${badId}' to be rejected`);

    const badCritVal = SurfaceSpecV1Schema.safeParse({
      version: 1,
      id: "surf_nb1_val",
      title: "NB1 Val",
      primitive: {
        kind: "comparison_matrix",
        options: [
          { id: "opt_1", label: "One" },
          { id: "opt_2", label: "Two" },
        ],
        criteria: [{ id: "c1", label: "Cost", values: { [badId]: "injected", opt_1: "ok" } }],
      },
    });
    assert.equal(badCritVal.success, false, `Expected ComparisonCriterion values key '${badId}' to be rejected`);
  }

  // NB2: -0 normalizes strictly to +0 in evaluateSafeSurfaceFormula
  const negZeroLiteral = evaluateSafeSurfaceFormula("-0", {});
  assert.ok(Object.is(negZeroLiteral, 0), `Expected +0, got ${String(negZeroLiteral)}`);
  const negZeroMul = evaluateSafeSurfaceFormula("-1 * a", { a: 0 });
  assert.ok(Object.is(negZeroMul, 0), `Expected +0 from -1 * 0, got ${String(negZeroMul)}`);

  // NB3a: UTF-8 byte cap rejects multi-byte CJK payload whose JS string length <= 128 KiB but UTF-8 byte size > 128 KiB
  const cjkChunk = "汉".repeat(25_000); // 25k chars = 75,000 UTF-8 bytes
  const oversizedUtf8 = SurfaceSpecV1Schema.safeParse({
    version: 1,
    id: "surf_utf8_cap",
    title: "Oversized UTF-8",
    primitive: {
      kind: "diff_preview",
      contentType: "prose",
      beforeText: cjkChunk, // 75 KB UTF-8
      afterText: cjkChunk, // 75 KB UTF-8 -> total > 150 KB UTF-8, while JS .length ~ 50k < 131,072
    },
  });
  assert.equal(oversizedUtf8.success, false, "UTF-8 byte length > 128 KiB must be rejected");

  // NB3b: Dynamic backtick fence strictly exceeds longest backtick run inside code block
  const nestedFenceSpec = SurfaceSpecV1Schema.parse({
    version: 1,
    id: "surf_fence_nb3",
    title: "Fence Escape Test",
    primitive: {
      kind: "diff_preview",
      contentType: "code",
      language: "md",
      beforeText: "````ts\nconst x = 1;\n````",
      afterText: "`````ts\nconst x = 2;\n`````",
    },
  });
  const fenceMd = surfaceSpecToCleanMarkdown(nestedFenceSpec);
  assert.ok(fenceMd.includes("`````md\n````ts\n"), `Expected 5-backtick fence for 4-backtick body:\n${fenceMd}`);
  assert.ok(fenceMd.includes("``````md\n`````ts\n"), `Expected 6-backtick fence for 5-backtick body:\n${fenceMd}`);

  // NB6: Reject leading `~` and double-encoded traversal `%25(?:2e|2f|5c|00)` in canvas file paths
  for (const badPath of [
    "~/.ssh/id_rsa",
    "~root/notes.md",
    "notes/%252e%252e/secret.md",
    "notes/%252fsecret.md",
    "notes/%255csecret.md",
    "notes/%2500null.md",
  ]) {
    assert.equal(isSafeCanvasFilePath(badPath), false, `Expected NB6 path to be rejected: ${badPath}`);
  }
});

test("W3-R1-B1..B4: Adversarial regressions for post-send canvas scrub (B1+NB6), secret keys scan (B2), cross-space refSpaceId/binding/provenance blocking & import stripping (B3), and mounted personal_mountable refNotes (B4)", async () => {
  const dir = makeTempDir("silan-v055-canvas-r1-");
  const HUMAN_TOKEN = "tok_r1_human_admin_0123456789";
  const AGENT_A_TOKEN = "tok_r1_agent_space_a_0123456789";

  let spaceAId = "";
  const authenticator = (req: DaemonAuthRequest): DaemonAuthContext => {
    const authHeader = req.authorization ?? "";
    const tok = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (tok === HUMAN_TOKEN) return { ok: true, principal: "lev", isHuman: true, authMethod: "header" };
    if (tok === AGENT_A_TOKEN) {
      return { ok: true, principal: "silan:worker", isHuman: false, spaceId: spaceAId, authMethod: "header" };
    }
    return { ok: false };
  };

  const daemon = await createDaemon({
    dataDir: dir,
    host: "127.0.0.1",
    port: 0,
    authenticator,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  const api = async (
    method: string,
    routePath: string,
    opts?: { token?: string | null; body?: unknown },
  ): Promise<{ status: number; text: string; json: Record<string, unknown> | null }> => {
    const headers: Record<string, string> = {};
    const token = opts?.token === undefined ? HUMAN_TOKEN : opts.token;
    if (token) headers.authorization = `Bearer ${token}`;
    if (opts?.body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${daemon.url}${routePath}`, {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  };

  try {
    const spaceA = daemon.store.createSpace({ name: "R1 Space A", status: "active", mountedFolders: [], tags: [] }, 1);
    const spaceB = daemon.store.createSpace({ name: "R1 Space B", status: "active", mountedFolders: [], tags: [] }, 1);
    const sharedSpace = daemon.store.createSpace(
      { name: "R1 Shared Space", status: "active", mountedFolders: [], tags: [] },
      1,
      { spaceKind: "shared" },
    );
    spaceAId = spaceA.id;

    // ------------------------------------------------------------------
    // B2: Secret-shaped provider key placed as JSON OBJECT KEY in state & structured_table.rows[0]
    // ------------------------------------------------------------------
    const keyCanary = buildDynamicSecretCanary();
    const buildKeySmuggleNode = (id: string) => ({
      id,
      type: "text" as const,
      x: 0,
      y: 0,
      width: 260,
      height: 160,
      text: "harmless node text",
      silan: {
        surfaceSpec: {
          version: 1 as const,
          id: `surf_${id}`,
          title: "Harmless Table",
          primitive: {
            kind: "structured_table" as const,
            columns: [{ key: "item", label: "Item" }],
            rows: [{ item: "ok", [keyCanary]: "v" }],
          },
          state: { [keyCanary]: true },
        },
      },
    });

    const b2Create = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: { title: "B2 Key Smuggle Create", nodes: [buildKeySmuggleNode("n_b2_create")] },
    });
    assert.equal(b2Create.status, 400);
    assert.equal(b2Create.json?.error, "SecretPasteBlocked");

    // Seed clean canvas for PATCH test
    const cleanForPatch = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        id: "cnv_b2_base",
        title: "Clean Base",
        nodes: [{ id: "n_clean", type: "text", x: 0, y: 0, width: 200, height: 100, text: "clean" }],
      },
    });
    assert.equal(cleanForPatch.status, 201);

    const b2Patch = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_b2_base`, {
      body: {
        baseRevision: 1,
        operations: [{ op: "upsert_node", node: buildKeySmuggleNode("n_b2_patch") }],
      },
    });
    assert.equal(b2Patch.status, 400);
    assert.equal(b2Patch.json?.error, "SecretPasteBlocked");

    const b2Import = await api("POST", `/api/spaces/${spaceA.id}/canvases/import`, {
      body: { nodes: [buildKeySmuggleNode("n_b2_import")], edges: [] },
    });
    assert.equal(b2Import.status, 400);
    assert.equal(b2Import.json?.error, "SecretPasteBlocked");

    // ------------------------------------------------------------------
    // B3: Cross-space refSpaceId / surfaceSpec.binding.spaceId / provenance.spaceId forgery
    // ------------------------------------------------------------------
    const b3Cases: Array<{ label: string; silan: Record<string, unknown> }> = [
      { label: "refSpaceId", silan: { refSpaceId: spaceB.id } },
      {
        label: "surfaceSpec.binding.spaceId",
        silan: {
          surfaceSpec: {
            version: 1,
            id: "surf_b3_bind",
            title: "Forged Binding",
            primitive: { kind: "metric_strip", metrics: [{ id: "m1", label: "M", value: 1 }] },
            binding: { source: "space_notes", spaceId: spaceB.id },
          },
        },
      },
      {
        label: "surfaceSpec.provenance.spaceId",
        silan: {
          surfaceSpec: {
            version: 1,
            id: "surf_b3_prov",
            title: "Forged Provenance",
            primitive: { kind: "metric_strip", metrics: [{ id: "m1", label: "M", value: 1 }] },
            provenance: { spaceId: spaceB.id },
          },
        },
      },
    ];

    for (const tc of b3Cases) {
      const createRes = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
        token: AGENT_A_TOKEN,
        body: {
          title: `Forged ${tc.label}`,
          nodes: [{ id: "n_forge_b3", type: "text", x: 0, y: 0, width: 200, height: 100, text: "x", silan: tc.silan }],
        },
      });
      assert.equal(createRes.status, 403, `Create with foreign ${tc.label} must return 403, got ${createRes.status}: ${createRes.text}`);

      const patchRes = await api("PATCH", `/api/spaces/${spaceA.id}/canvases/cnv_b2_base`, {
        token: AGENT_A_TOKEN,
        body: {
          baseRevision: 1,
          operations: [
            {
              op: "upsert_node",
              node: { id: "n_forge_patch", type: "text", x: 50, y: 50, width: 200, height: 100, text: "x", silan: tc.silan },
            },
          ],
        },
      });
      assert.equal(patchRes.status, 403, `Patch with foreign ${tc.label} must return 403, got ${patchRes.status}: ${patchRes.text}`);
    }

    // Mode A Shared Space .canvas import MUST strip foreign refSpaceId, binding.spaceId, provenance.spaceId
    const b3ImportShared = await api("POST", `/api/spaces/${sharedSpace.id}/canvases/import`, {
      body: {
        title: "Imported Into Shared Space",
        canvas: {
          nodes: [
            {
              id: "n_imp_shared",
              type: "text",
              x: 0,
              y: 0,
              width: 260,
              height: 160,
              text: "Shared import node",
              silan: {
                refSpaceId: spaceA.id,
                surfaceSpec: {
                  version: 1,
                  id: "surf_imp_shared",
                  title: "Shared Surface",
                  primitive: { kind: "metric_strip", metrics: [{ id: "m1", label: "Count", value: 4 }] },
                  binding: { source: "space_notes", spaceId: spaceA.id },
                  provenance: { spaceId: spaceA.id, sourceRef: "turn:orig" },
                },
              },
            },
          ],
          edges: [],
        },
      },
    });
    assert.equal(b3ImportShared.status, 201, `Shared import failed: ${b3ImportShared.text}`);
    const importedShared = CanvasDocumentSchema.parse(b3ImportShared.json?.canvas);
    const impSilan = importedShared.nodes[0].silan;
    assert.equal(impSilan?.refSpaceId, undefined, "Foreign refSpaceId must be stripped on import");
    assert.equal(impSilan?.surfaceSpec?.binding?.spaceId, undefined, "Foreign binding.spaceId must be stripped on import");
    assert.equal(impSilan?.surfaceSpec?.provenance?.spaceId, undefined, "Foreign provenance.spaceId must be stripped on import");
    assert.equal(impSilan?.surfaceSpec?.provenance?.sourceRef, "turn:orig", "Non-space provenance fields should be preserved");

    // ------------------------------------------------------------------
    // B4: Mounted personal_mountable note resolves in Personal Space A, NOT unmounted Space B or Mode A Shared Space
    // ------------------------------------------------------------------
    const personalMountable = daemon.noteStore.createNote({
      id: "note_personal_mountable_b4",
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
      compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      title: "Personal Cookbook Reference",
      ownershipMode: "personal_mountable",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_pm1", kind: "paragraph", content: "Reusable fermentation ratios" }],
    });
    const noteBExclusive = daemon.noteStore.createNote({
      id: "note_space_b_exclusive_b4",
      spaceId: spaceB.id,
      compartmentId: spaceB.compartmentId,
      title: "Space B Private Roadmap",
      ownershipMode: "space_exclusive",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_sb1", kind: "paragraph", content: "Confidential Space B plan" }],
    });

    const mountRes = await api("PUT", `/api/notes/${personalMountable.id}/mounts`, {
      body: { mounts: [{ spaceId: spaceA.id, mountScope: "page" }] },
    });
    assert.equal(mountRes.status, 200, `Mounting personal note into Space A failed: ${mountRes.text}`);

    const cnvB4Personal = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        id: "cnv_b4_personal",
        title: "Personal Space Canvas With Mounted Note",
        nodes: [
          { id: "n_m1", type: "text", x: 0, y: 0, width: 240, height: 120, text: "Mounted ref", silan: { refNoteId: personalMountable.id } },
          { id: "n_m2", type: "text", x: 280, y: 0, width: 240, height: 120, text: "Unmounted Space B ref", silan: { refNoteId: noteBExclusive.id } },
        ],
      },
    });
    assert.equal(cnvB4Personal.status, 201);

    const getB4Personal = await api("GET", `/api/spaces/${spaceA.id}/canvases/cnv_b4_personal`);
    assert.equal(getB4Personal.status, 200);
    const personalRefNotes = getB4Personal.json?.refNotes as Record<string, { title: string; spaceId: string }>;
    assert.equal(personalRefNotes[personalMountable.id]?.title, "Personal Cookbook Reference");
    assert.equal(personalRefNotes[noteBExclusive.id], undefined, "Unmounted Space B note must NOT resolve in Space A");

    const cnvB4Shared = await api("POST", `/api/spaces/${sharedSpace.id}/canvases`, {
      body: {
        id: "cnv_b4_shared",
        title: "Shared Space Canvas Ref Guard",
        nodes: [
          { id: "n_sm1", type: "text", x: 0, y: 0, width: 240, height: 120, text: "Attempt personal mount ref", silan: { refNoteId: personalMountable.id } },
        ],
      },
    });
    assert.equal(cnvB4Shared.status, 201);

    const getB4Shared = await api("GET", `/api/spaces/${sharedSpace.id}/canvases/cnv_b4_shared`);
    assert.equal(getB4Shared.status, 200);
    const sharedRefNotesB4 = getB4Shared.json?.refNotes as Record<string, unknown>;
    assert.equal(
      sharedRefNotesB4[personalMountable.id],
      undefined,
      "Mode A Shared Space MUST NOT resolve cross-compartment personal_mountable notes",
    );

    // ------------------------------------------------------------------
    // B1 + NB6: Post-send secret scrub across canvases, nodes, edges, surfaceSpec (values & keys),
    // canvas_fts, and note_fts (using extractBlockIndexText) -> 0 raw bytes & 0 trigrams on disk!
    // ------------------------------------------------------------------
    const accidentSecret = "ZQ94W7X8K2M5P1N6";
    const uniqueTrigrams = ["ZQ9", "94W", "W7X", "8K2", "M5P", "1N6"];

    const surfaceWithAccident = SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_b1_accident",
      title: `Quarterly Sheet ${accidentSecret}`,
      summary: `Leaked summary ${accidentSecret}`,
      primitive: {
        kind: "structured_table",
        columns: [
          { key: "vendor", label: "Vendor" },
          { key: `col_${accidentSecret}`, label: "Note" },
        ],
        rows: [{ vendor: `Acme ${accidentSecret}`, [`col_${accidentSecret}`]: "urgent" }],
      },
      state: { [`st_${accidentSecret}`]: `val_${accidentSecret}` },
    });

    // Also create a Dynamic Note `"surface"` block with the accidental secret to verify NB6 in scrubNotesInTx
    daemon.noteStore.createNote({
      id: "note_b1_surface_nb6",
      spaceId: spaceA.id,
      compartmentId: spaceA.compartmentId,
      title: `Brief ${accidentSecret}`,
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_b1_surf", kind: "surface", content: JSON.stringify(surfaceWithAccident) }],
    });

    const createAccidentCanvas = await api("POST", `/api/spaces/${spaceA.id}/canvases`, {
      body: {
        id: "cnv_b1_accident",
        title: `Board ${accidentSecret}`,
        tags: [`tag_${accidentSecret}`, "clean_tag"],
        nodes: [
          {
            id: "n_acc_text",
            type: "text",
            x: 0,
            y: 0,
            width: 280,
            height: 160,
            text: `Accidentally pasted ${accidentSecret} here`,
            silan: {
              sourceRef: `turn:${accidentSecret}`,
              surfaceSpec: surfaceWithAccident,
            },
          },
          {
            id: "n_acc_grp",
            type: "group",
            x: 320,
            y: 0,
            width: 260,
            height: 180,
            label: `Group ${accidentSecret}`,
          },
          {
            id: "n_acc_file",
            type: "file",
            x: 0,
            y: 220,
            width: 220,
            height: 100,
            file: `notes/${accidentSecret}.md`,
            subpath: `#sec-${accidentSecret}`,
          },
          {
            id: "n_acc_link",
            type: "link",
            x: 320,
            y: 220,
            width: 220,
            height: 100,
            url: `https://example.com/view?ref=${accidentSecret}`,
          },
        ],
        edges: [
          {
            id: "e_acc_1",
            fromNode: "n_acc_text",
            toNode: "n_acc_grp",
            label: `Edge ${accidentSecret}`,
            silan: { relationKind: `rel_${accidentSecret}` },
          },
        ],
      },
    });
    assert.equal(createAccidentCanvas.status, 201, `Create accident canvas failed: ${createAccidentCanvas.text}`);

    const scrubRes = await api("POST", "/api/secrets/scrub-accident", {
      body: { spaceId: spaceA.id, literalText: accidentSecret },
    });
    assert.equal(scrubRes.status, 200, `Scrub failed: ${scrubRes.text}`);
    const counts = scrubRes.json?.scrubbedCountByStore as Record<string, number>;
    assert.ok((counts.cognition_canvases ?? 0) >= 1, `Expected cognition_canvases >= 1, got ${JSON.stringify(counts)}`);
    assert.ok((counts.cognition_notes ?? 0) >= 1, `Expected cognition_notes >= 1, got ${JSON.stringify(counts)}`);

    // GET canvas & search return ZERO occurrences of the scrubbed secret
    const getScrubbed = await api("GET", `/api/spaces/${spaceA.id}/canvases/cnv_b1_accident`);
    assert.equal(getScrubbed.status, 200);
    assert.equal(getScrubbed.text.includes(accidentSecret), false, "Scrubbed canvas response must not contain accident secret");
    for (const tri of uniqueTrigrams) {
      assert.equal(getScrubbed.text.includes(tri), false, `Scrubbed canvas response must not contain trigram ${tri}`);
    }

    const searchScrubbed = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent(accidentSecret)}`);
    assert.equal(searchScrubbed.status, 200);
    assert.equal((searchScrubbed.json?.hits as unknown[]).length, 0);

    for (const tri of uniqueTrigrams) {
      const searchTri = await api("GET", `/api/spaces/${spaceA.id}/canvases?q=${encodeURIComponent(tri)}`);
      assert.equal(searchTri.status, 200);
      assert.equal((searchTri.json?.hits as unknown[]).length, 0, `canvas_fts must not match scrubbed trigram '${tri}'`);
    }

    // NB6: Rebuilt note_fts for the scrubbed `"surface"` note block uses extractBlockIndexText (zero raw JSON discriminator leak)
    const rawJsonInNoteFts = daemon.noteStore.searchNotes({ query: "structured_table", spaceId: spaceA.id });
    assert.equal(rawJsonInNoteFts.length, 0, "scrubNotesInTx must index surface blocks via extractBlockIndexText (zero raw JSON)");

    // Close daemon and binary-scan cognition.sqlite / -wal / -shm for 0 residual secret bytes & 0 trigrams!
    await daemon.close();

    assert.equal(
      scanDbFilesForMarker(dir, "cognition.sqlite", accidentSecret),
      0,
      "Post-send scrub must leave 0 raw secret bytes across cognition.sqlite/-wal/-shm",
    );
    for (const tri of uniqueTrigrams) {
      assert.equal(
        scanDbFilesForMarker(dir, "cognition.sqlite", tri),
        0,
        `Post-send scrub must leave 0 residual 3-char trigram '${tri}' bytes across cognition.sqlite/-wal/-shm`,
      );
    }
  } finally {
    await daemon.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
