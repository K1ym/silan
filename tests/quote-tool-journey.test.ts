import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SurfaceSpecV1Schema, surfaceSpecToCleanMarkdown } from "../packages/contracts/src/index.ts";
import {
  SurfaceRuleEvolutionProposalSchema,
} from "../packages/contracts/src/v056-personal-software.ts";
import { HumanBlockProtectedError, NoteStore, NoteValidationError } from "../packages/notes/src/index.ts";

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

test("C1 three-layer quote evolution keeps frozen 240 record, preserves manual price=12, rejects/adopts shipping fee with zero privilege escalation", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-quote-c1-"));
  const dbPath = path.join(dir, "notes.sqlite");
  let clockMs = 1_766_500_000_000;
  let store = new NoteStore({ dbPath, nowMs: () => (clockMs += 1000) });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const spaceId = "spc_print_c1";
  const compartmentId = "cmp_print_c1";
  const agent = { author: "silan", actorId: "agent:silan", spaceId } as const;
  const owner = { author: "user", actorId: "human:owner", spaceId } as const;

  const specV1 = SurfaceSpecV1Schema.parse({
    version: 1,
    id: "print_quote_c1",
    title: "印刷报价工具",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "price", label: "单价", value: 10, min: 1, max: 100, unit: "元" },
        { id: "qty", label: "数量", value: 20, min: 1, max: 1000, unit: "份" },
      ],
      derived: [{ id: "total", label: "合计", formula: "price * qty", unit: "元" }],
    },
  });
  const baseNode = {
    id: "quote_node", type: "text", x: 0, y: 0, width: 360, height: 240, text: "报价",
    silan: { surfaceSpec: specV1 },
  } as const;

  const created = store.createCanvas({ ...agent, compartmentId, title: "报价工作板", nodes: [baseNode], edges: [] });
  const upsertSpec = (s: typeof specV1) => ({ op: "upsert_node" as const, node: { ...baseNode, silan: { surfaceSpec: s } } });

  // Owner manually edits unit price=12 -> 240元 -> close & reopen offline -> freeze Record #1 (240元)
  const p1 = store.applyCanvasPatch(created.id, {
    ...owner, baseRevision: created.revision, operations: [upsertSpec({ ...specV1, state: { price: 12 } })],
  });
  store.close();
  store = new NoteStore({ dbPath, nowMs: () => (clockMs += 1000) });

  const rec1 = store.savePersonalAppRecord({
    canvasId: created.id, nodeId: baseNode.id, spaceId, label: "第一份报价（20份）", actorId: owner.actorId, isHuman: true,
  });
  assert.equal(rec1.ruleVersionUsed, 1);
  assert.equal(rec1.inputsSnapshot.price, 12);
  assert.equal(rec1.inputsSnapshot.qty, 20);
  assert.equal(rec1.derivedOutputs.total, 240);

  // Second active quote: qty=30 -> 360元
  const p2 = store.applyCanvasPatch(created.id, {
    ...owner, baseRevision: p1.canvas.revision, operations: [upsertSpec({ ...specV1, state: { price: 12, qty: 30 } })],
  });
  const shippingProposal = SurfaceRuleEvolutionProposalSchema.parse({
    summary: "增加 15 元运费并更新合计公式",
    addInputs: [{ id: "shipping_fee", label: "运费", value: 15, min: 0, max: 500, unit: "元" }],
    updateDerived: [{ id: "total", label: "合计", formula: "price * qty + shipping_fee", unit: "元" }],
    privilegeDelta: "none",
    grantedNewCapabilities: [],
  });

  // Preview does NOT mutate disk, shows 360 -> 375, preserves price=12 & Record #1
  const preview = store.previewRuleEvolutionProposal({
    canvasId: created.id, nodeId: baseNode.id, spaceId, proposal: shippingProposal,
  });
  assert.equal(preview.persistedToDisk, false);
  assert.equal(preview.activeBeforeOutputs.total, 360);
  assert.equal(preview.activeAfterOutputs.total, 375);
  assert.equal(preview.preservedHumanOverrides.price, 12);
  assert.deepStrictEqual(preview.untouchedHistoricalRecordIds, [rec1.recordId]);
  assert.equal(store.getCanvas(created.id, { spaceId })?.revision, p2.canvas.revision);

  // Non-human cannot resolve rule evolution
  assert.throws(
    () => store.resolveRuleEvolutionProposal({
      canvasId: created.id, nodeId: baseNode.id, spaceId, decision: "adopt",
      proposal: shippingProposal, actorId: agent.actorId, isHuman: false,
    }),
    HumanBlockProtectedError,
  );

  // Proposal that would clamp away human-locked price=12 must fail closed
  assert.throws(
    () => store.previewRuleEvolutionProposal({
      canvasId: created.id, nodeId: baseNode.id, spaceId,
      proposal: {
        ...shippingProposal,
        addInputs: [{ id: "price", label: "单价", value: 8, min: 1, max: 10, unit: "元" }],
      },
    }),
    NoteValidationError,
  );

  // Reject keeps active=360, rule v1, and frozen Record #1=240
  const rejected = store.resolveRuleEvolutionProposal({
    canvasId: created.id, nodeId: baseNode.id, spaceId, decision: "reject",
    proposal: shippingProposal, actorId: owner.actorId, isHuman: true,
  });
  assert.equal(rejected.applied, false);
  assert.equal(rejected.ruleVersion, 1);
  assert.equal(rejected.activeOutputs.total, 360);

  // Adopt upgrades rule to v2, active=375, preserves price=12 & frozen Record #1=240, 0 new privileges
  const adopted = store.resolveRuleEvolutionProposal({
    canvasId: created.id, nodeId: baseNode.id, spaceId, decision: "adopt",
    proposal: shippingProposal, applyToActiveRecord: true, activeRecordLabel: "第二份报价（含运费）",
    actorId: owner.actorId, isHuman: true,
  });
  assert.equal(adopted.applied, true);
  assert.equal(adopted.ruleVersion, 2);
  assert.equal(adopted.privilegeDelta, "none");
  assert.deepStrictEqual(adopted.grantedNewCapabilities, []);
  assert.equal(adopted.activeOutputs.total, 375);
  assert.equal(adopted.preservedHumanOverrides.price, 12);
  assert.equal(adopted.savedActiveRecord?.derivedOutputs.total, 375);

  // Close & reopen DB: verify 3-layer durability & lossless clean Markdown degradation
  store.close();
  store = new NoteStore({ dbPath, nowMs: () => (clockMs += 1000) });
  const layers = store.getPersonalAppLayers(created.id, baseNode.id, { spaceId });
  assert.equal(layers.ruleLayer.ruleVersion, 2);
  assert.equal(layers.humanOverrideLayer.manualOverrides.price, 12);
  assert.equal(layers.historicalRecordsLayer.records.length, 2);
  assert.equal(layers.historicalRecordsLayer.records[0]!.derivedOutputs.total, 240);
  assert.equal(layers.historicalRecordsLayer.records[0]!.ruleVersionUsed, 1);
  assert.equal(layers.historicalRecordsLayer.records[1]!.derivedOutputs.total, 375);
  assert.equal(layers.historicalRecordsLayer.records[1]!.ruleVersionUsed, 2);

  const md = store.exportPersonalAppMarkdown(created.id, baseNode.id, { spaceId });
  assert.match(md, /v2/);
  assert.match(md, /\*\*375 元\*\*/);
  assert.match(md, /第一份报价（20份）/);
  assert.match(md, /total=240/);
  assert.equal(md.includes('"primitive"'), false);
});
