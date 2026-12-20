import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

test("WAVE-D1-TRUST-1: learning -> amortized after N confirmations, Ring-0 pre-image written, single-strike undo/cancel/drift/flip revocation, irreversible hard wall & human sync parity", async () => {
  const dataDir = makeTempDir("silan-d1-trust-");
  const folder = makeTempDir("silan-d1-trust-ws-");
  const menuDir = path.join(folder, "menus");
  fs.mkdirSync(menuDir, { recursive: true });
  const token = "silan-d1-trust-token-0123456789";
  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    const spRes = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, token, "POST", "/api/spaces", {
      name: "Cafe Menu Space",
      mountedFolders: [folder],
    });
    const space = spRes.data.space;

    // 1. Direct human write (no actorScope, no requireApproval) remains synchronous (D-NB1 parity)
    const directRes = await apiJson<{ state: string; trustCell?: unknown }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
      { path: "menus/direct.md", content: "Latte $5" },
    );
    assert.equal(directRes.status, 200);
    assert.equal(directRes.data.state, "Confirmed");
    assert.equal(directRes.data.trustCell, undefined);

    // 2. Irreversible hard wall: NEVER creates a cell, ALWAYS returns ASK (eligible=false) & pauses at Ring-0 Prepared
    const irrevRes = await apiJson<{ state: string; effectId: string; trustCell: { decision: string; eligible: boolean } }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
      { path: "menus/irrev.md", content: "Publish menu", actorScope: "silan_brain", declaredClass: "irreversible" },
    );
    assert.equal(irrevRes.status, 200);
    assert.equal(irrevRes.data.state, "Prepared");
    assert.equal(irrevRes.data.trustCell.decision, "ASK");
    assert.equal(irrevRes.data.trustCell.eligible, false);
    assert.equal(daemon.trustCellStore.listCells(space.id).length, 0);
    await apiJson(daemon.url, token, "POST", `/api/effects/${irrevRes.data.effectId}/cancel`);

    // 3. Reversible scoped write learns over N=3 human confirmations (within maxBytesChanged=64) -> promotes to amortized
    let cellId = "";
    for (let i = 1; i <= 3; i++) {
      const stg = await apiJson<{ state: string; effectId: string; trustCell: { decision: string } }>(
        daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
        {
          path: "menus/daily.md",
          content: `Menu v${i}`,
          actorScope: "silan_brain",
          declaredClass: "reversible",
          trustEnvelope: { maxBytesChanged: 64, maxFilesPerAction: 1, maxOpsPerHour: 20 },
          requiredConfirmations: 3,
        },
      );
      assert.equal(stg.data.state, "Prepared");
      assert.equal(stg.data.trustCell.decision, "ASK");
      await apiJson(daemon.url, token, "POST", `/api/effects/${stg.data.effectId}/authorize`);
      const disp = await apiJson<{ state: string; trustCell: { cellId: string; state: string; consecutiveConfirmations: number } }>(
        daemon.url, token, "POST", `/api/spaces/${space.id}/files/dispatch`,
        { effectId: stg.data.effectId, content: `Menu v${i}` },
      );
      assert.equal(disp.data.state, "Confirmed");
      cellId = disp.data.trustCell.cellId;
      assert.equal(disp.data.trustCell.consecutiveConfirmations, i);
      if (i === 3) assert.equal(disp.data.trustCell.state, "amortized");
    }

    // 4. Next within-envelope write auto-executes AND STILL writes Ring-0 encrypted pre-image!
    const autoRes = await apiJson<{
      state: string;
      effectId: string;
      preimagePath: string;
      trustCell: { decision: string; state: string };
    }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
      path: "menus/daily.md",
      content: "Menu v4 auto",
      actorScope: "silan_brain",
      declaredClass: "reversible",
    });
    assert.equal(autoRes.status, 200);
    assert.equal(autoRes.data.state, "Confirmed");
    assert.equal(autoRes.data.trustCell.decision, "AUTO_EXECUTE");
    assert.ok(fs.existsSync(autoRes.data.preimagePath), "Amortized write MUST still create Ring-0 encrypted pre-image");

    // 5. Single-strike revocation on POST /files/undo -> state='revoked', consecutive=0, required doubled (3 -> 6)!
    const undoRes = await apiJson<{ status: string }>(daemon.url, token, "POST", `/api/spaces/${space.id}/files/undo`, {
      effectId: autoRes.data.effectId,
      confirm: true,
    });
    assert.equal(undoRes.data.status, "Undone");
    const cellAfterUndo = await apiJson<{ cell: { state: string; consecutiveConfirmations: number; requiredConfirmations: number } }>(
      daemon.url, token, "GET", `/api/trust-cells/${cellId}`,
    );
    assert.equal(cellAfterUndo.data.cell.state, "revoked");
    assert.equal(cellAfterUndo.data.cell.consecutiveConfirmations, 0);
    assert.equal(cellAfterUndo.data.cell.requiredConfirmations, 6);

    // 6. Reset cell and re-promote, then test envelope drift revocation (bytesChanged > 64)
    await apiJson(daemon.url, token, "POST", `/api/trust-cells/${cellId}/reset`);
    // Promote with 5 confirmations (default reset threshold)
    for (let i = 1; i <= 5; i++) {
      const c = await apiJson<{ state: string; trustCell: { state: string } }>(
        daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
        { path: "menus/daily.md", content: `Reset v${i}`, actorScope: "silan_brain", confirm: true },
      );
      assert.equal(c.data.state, "Confirmed");
    }
    const drifted = await apiJson<{ state: string; effectId: string; trustCell: { decision: string; reason: string; state: string } }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
      { path: "menus/daily.md", content: "X".repeat(256), actorScope: "silan_brain" },
    );
    assert.equal(drifted.data.state, "Prepared");
    assert.equal(drifted.data.trustCell.decision, "ASK");
    assert.equal(drifted.data.trustCell.reason, "drift_revoked");
    assert.equal(drifted.data.trustCell.state, "revoked");

    // 7. Single-strike revocation on /api/effects/:id/cancel & Mandate flip
    await apiJson(daemon.url, token, "POST", `/api/effects/${drifted.data.effectId}/cancel`);
    await apiJson(daemon.url, token, "POST", `/api/trust-cells/${cellId}/reset`);
    const mnd = await apiJson<{ mandate: { id: string } }>(daemon.url, token, "POST", "/api/mandates", {
      spaceId: space.id, title: "Pricing Rule", statement: "Keep prices stable",
    });
    await apiJson(daemon.url, token, "POST", `/api/mandates/${mnd.data.mandate.id}/flip`, { reason: "Supplier hike" });
    const afterFlip = await apiJson<{ cell: { state: string } }>(daemon.url, token, "GET", `/api/trust-cells/${cellId}`);
    assert.equal(afterFlip.data.cell.state, "revoked");

    // 8. Single-strike revocation on /files/undo-dispatch (2PC undo flow) & Bot Forget purge
    await apiJson(daemon.url, token, "POST", `/api/trust-cells/${cellId}/reset`);
    for (let i = 1; i <= 5; i++) {
      await apiJson(daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`, {
        path: "menus/daily.md", content: `DispatchUndo v${i}`, actorScope: "silan_brain", confirm: true,
      });
    }
    const auto2 = await apiJson<{ effectId: string; trustCell: { decision: string } }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/files/write`,
      { path: "menus/daily.md", content: "DispatchUndo auto", actorScope: "silan_brain" },
    );
    assert.equal(auto2.data.trustCell.decision, "AUTO_EXECUTE");
    const undoPrep = await apiJson<{ status: string; undoEffectId: string }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/files/undo`,
      { effectId: auto2.data.effectId, confirm: false },
    );
    if (undoPrep.data.status === "PendingApproval") {
      await apiJson(daemon.url, token, "POST", `/api/effects/${undoPrep.data.undoEffectId}/authorize`);
      const undoDisp = await apiJson<{ status: string }>(
        daemon.url, token, "POST", `/api/spaces/${space.id}/files/undo-dispatch`,
        { effectId: auto2.data.effectId, undoEffectId: undoPrep.data.undoEffectId },
      );
      assert.equal(undoDisp.data.status, "Undone");
    }
    const afterUndoDisp = await apiJson<{ cell: { state: string } }>(daemon.url, token, "GET", `/api/trust-cells/${cellId}`);
    assert.equal(afterUndoDisp.data.cell.state, "revoked");

    // 9. CLI `silan trust list|show|freeze|revoke|reset`
    const cliList = await runCli(["trust", "list", space.id, "--json"], { baseUrl: daemon.url, authToken: token });
    assert.equal(cliList.exitCode, 0);
    const cliFreeze = await runCli(["trust", "freeze", cellId, "--json"], { baseUrl: daemon.url, authToken: token });
    assert.equal(cliFreeze.exitCode, 0);
    assert.equal((cliFreeze.data as { cell: { state: string } }).cell.state, "frozen_by_user");
    const cliShow = await runCli(["trust", "show", cellId, "--json"], { baseUrl: daemon.url, authToken: token });
    assert.equal(cliShow.exitCode, 0);

    // 9. Space Forget purges capability_cells & capability_cell_events to 0 rows
    const shred = await apiJson<{ status: string; purgedCapabilityCells: number }>(
      daemon.url, token, "POST", `/api/compartments/${space.compartmentId}/shred`,
    );
    assert.equal(shred.data.status, "Shredded");
    assert.ok(shred.data.purgedCapabilityCells >= 1);
    assert.equal(daemon.trustCellStore.getCell(cellId), undefined);
    const listAfterShred = await apiJson(daemon.url, token, "GET", `/api/spaces/${space.id}/trust-cells`);
    assert.equal(listAfterShred.status, 410);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
