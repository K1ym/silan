import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SurfaceSpecV1Schema, surfaceSpecToCleanMarkdown } from "../packages/contracts/src/index.ts";
import { HumanBlockProtectedError, NoteStore } from "../packages/notes/src/index.ts";

// Storage and calculation only. The fixture stands in for a proposed tool, not a model or Web UI.
test("A quote survives reopening, recalculates locally and protects the owner's edits", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-quote-"));
  const dbPath = path.join(dir, "notes.sqlite");
  let store = new NoteStore({ dbPath });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const spaceId = "spc_print";
  const agent = { author: "silan", actorId: "agent:silan", spaceId } as const;
  const owner = { author: "user", actorId: "human:owner", spaceId } as const;
  const spec = SurfaceSpecV1Schema.parse({
    version: 1, id: "print_quote", title: "印刷报价",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "price", label: "单价", value: 10, min: 1, max: 100 },
        { id: "qty", label: "数量", value: 20, min: 1, max: 1000 },
      ],
      derived: [{ id: "total", label: "合计", formula: "price * qty", unit: "元" }],
    },
  });
  const node = {
    id: "quote", type: "text", x: 0, y: 0, width: 360, height: 240, text: "报价",
    silan: { surfaceSpec: spec },
  } as const;
  const { id, revision } = store.createCanvas({
    ...agent, compartmentId: "cmp_print", title: "印刷", nodes: [node], edges: [],
  });
  const read = () => {
    const canvas = store.getCanvas(id, { spaceId });
    assert.ok(canvas);
    const saved = canvas.nodes.find((n) => n.id === node.id)?.silan?.surfaceSpec;
    assert.ok(saved);
    return { revision: canvas.revision, saved };
  };
  assert.match(surfaceSpecToCleanMarkdown(read().saved), /\*\*200 元\*\*/);
  const patch = (surfaceSpec: typeof spec) => ({
    op: "upsert_node" as const, node: { ...node, silan: { surfaceSpec } },
  });
  store.applyCanvasPatch(id, {
    ...owner, baseRevision: revision, operations: [patch({ ...spec, state: { price: 12 } })],
  });
  store.close();
  store = new NoteStore({ dbPath });
  const reopened = read();
  assert.equal(reopened.saved.state?.price, 12);
  assert.match(surfaceSpecToCleanMarkdown(reopened.saved), /\*\*240 元\*\*/);

  const next = { ...reopened.saved, state: { ...reopened.saved.state, qty: 30 } };
  store.applyCanvasPatch(id, {
    ...owner, baseRevision: reopened.revision, operations: [patch(next)],
  });
  const second = read();
  assert.match(surfaceSpecToCleanMarkdown(second.saved), /\*\*360 元\*\*/);
  assert.throws(() => store.applyCanvasPatch(id, {
    ...agent, baseRevision: second.revision, operations: [patch(spec)],
  }), HumanBlockProtectedError);
  assert.deepEqual(read(), second);
});
