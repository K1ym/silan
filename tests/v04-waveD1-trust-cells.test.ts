import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { evaluateTrustCell, TrustCellStore } from "../packages/cognition/src/index.ts";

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

test("WAVE-D1-TRUST-R1: D1-B2 anti-spoofing, symlink mount undo, wildcard/traversal & drift confirm guard, D1-NB1/NB2/NB3/NB5", async () => {
  const dataDir = makeTempDir("silan-d1-trust-r1-");
  const realMount = makeTempDir("silan-d1-trust-real-");
  const symlinkParent = makeTempDir("silan-d1-trust-link-");
  const linkMount = path.join(symlinkParent, "mount-link");
  fs.symlinkSync(realMount, linkMount);

  const humanToken = "silan-d1-trust-r1-human-01234567";
  const workerToken = "silan-d1-trust-r1-worker-0123456";
  let spaceId = "";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const auth = req.authorization ?? "";
      if (auth === `Bearer ${humanToken}`) return { ok: true, principal: "human:local", isHuman: true };
      if (auth === `Bearer ${workerToken}` && spaceId) return { ok: true, principal: "untrusted_worker", isHuman: false, spaceId };
      return { ok: false };
    },
  });
  try {
    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, humanToken, "POST", "/api/spaces", {
      name: "Symlink Trust Space",
      mountedFolders: [linkMount],
    })).data.space;
    spaceId = sp.id;

    // Create & mount a trusted Bot
    const bot = (await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, humanToken, "POST", "/api/bots", {
      name: "Trusted Bot", handle: "trusted-bot-r1", personaPrompt: "Trusted writer.",
    })).data.bot;
    await apiJson(daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/bots`, { botId: bot.id });

    // Promote bot cell via 3 human confirmations using symlink mount path
    let cellId = "";
    for (let i = 1; i <= 3; i++) {
      const w = await apiJson<{ state: string; trustCell: { cellId: string; state: string } }>(
        daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/write`,
        {
          path: path.join(linkMount, "prices.md"),
          content: `Price v${i}`,
          botId: bot.id,
          confirm: true,
          trustEnvelope: { maxBytesChanged: 32, maxFilesPerAction: 1, maxOpsPerHour: 20 },
          requiredConfirmations: 3,
        },
      );
      assert.equal(w.status, 200);
      assert.equal(w.data.state, "Confirmed");
      cellId = w.data.trustCell.cellId;
    }

    // D1-B2(1): Non-human caller attempting to spoof actorScope, trustEnvelope, requiredConfirmations, or botId gets 403!
    for (const badBody of [
      { path: "prices.md", content: "Hijack", actorScope: `bot:${bot.id}` },
      { path: "prices.md", content: "Hijack", botId: bot.id },
      { path: "prices.md", content: "Hijack", trustEnvelope: { maxBytesChanged: 16 * 1024 * 1024 } },
      { path: "prices.md", content: "Hijack", requiredConfirmations: 3 },
    ]) {
      const spoof = await apiJson<{ error: string }>(daemon.url, workerToken, "POST", `/api/spaces/${sp.id}/files/write`, badBody);
      assert.equal(spoof.status, 403, `Expected 403 for ${JSON.stringify(badBody)}, got ${spoof.status}`);
    }

    // D1-B2(2): Symlink mount canonicalizes targetScope to realMount -> auto-exec + undo demotes cell!
    const cellBefore = (await apiJson<{ cell: { targetScope: string; state: string } }>(daemon.url, humanToken, "GET", `/api/trust-cells/${cellId}`)).data.cell;
    assert.equal(cellBefore.targetScope, fs.realpathSync(realMount));
    assert.equal(cellBefore.state, "amortized");

    const autoW = await apiJson<{ effectId: string; state: string; trustCell: { decision: string } }>(
      daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/write`,
      { path: path.join(linkMount, "prices.md"), content: "Auto v4", botId: bot.id },
    );
    assert.equal(autoW.data.trustCell.decision, "AUTO_EXECUTE");
    assert.equal(autoW.data.state, "Confirmed");

    // External user edit triggers ConflictPreservedUserEdit on undo -> STILL overturns/revokes the cell!
    fs.writeFileSync(path.join(realMount, "prices.md"), "Manual human override");
    const conflictUndo = await apiJson<{ status: string }>(daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/undo`, {
      effectId: autoW.data.effectId, confirm: true,
    });
    assert.equal(conflictUndo.data.status, "ConflictPreservedUserEdit");
    const cellAfterConflictUndo = (await apiJson<{ cell: { state: string; totalOverturns: number; requiredConfirmations: number } }>(
      daemon.url, humanToken, "GET", `/api/trust-cells/${cellId}`,
    )).data.cell;
    assert.equal(cellAfterConflictUndo.state, "revoked");
    assert.equal(cellAfterConflictUndo.totalOverturns, 1);
    assert.equal(cellAfterConflictUndo.requiredConfirmations, 6);

    // D1-B2(3): Drift outlier 2PC dispatch MUST NOT increment consecutiveConfirmations!
    await apiJson(daemon.url, humanToken, "POST", `/api/trust-cells/${cellId}/reset`);
    const driftStage = await apiJson<{ effectId: string; state: string; trustCell: { reason: string } }>(
      daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/write`,
      { path: "prices.md", content: "O".repeat(128), botId: bot.id },
    );
    assert.equal(driftStage.data.state, "Prepared");
    assert.equal(driftStage.data.trustCell.reason, "drift_revoked");
    await apiJson(daemon.url, humanToken, "POST", `/api/effects/${driftStage.data.effectId}/authorize`);
    await apiJson(daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/dispatch`, {
      effectId: driftStage.data.effectId, content: "O".repeat(128),
    });
    const cellAfterDriftDisp = (await apiJson<{ cell: { state: string; consecutiveConfirmations: number } }>(
      daemon.url, humanToken, "GET", `/api/trust-cells/${cellId}`,
    )).data.cell;
    assert.equal(cellAfterDriftDisp.consecutiveConfirmations, 0);
    assert.equal(cellAfterDriftDisp.state, "revoked");

    // D1-NB2: Malformed JSON on /freeze returns 400 (NEVER 500)
    const badFreeze = await fetch(`${daemon.url}/api/trust-cells/${cellId}/freeze`, {
      method: "POST",
      headers: { Authorization: `Bearer ${humanToken}`, "Content-Type": "application/json" },
      body: "{bad_json",
    });
    assert.equal(badFreeze.status, 400);

    // D1-NB3: /revoke doubles requiredConfirmations & increments totalOverturns; epoch/mandate flip escalates
    await apiJson(daemon.url, humanToken, "POST", `/api/trust-cells/${cellId}/reset`);
    const preRevoke = (await apiJson<{ cell: { requiredConfirmations: number; totalOverturns: number } }>(
      daemon.url, humanToken, "GET", `/api/trust-cells/${cellId}`,
    )).data.cell;
    const revokedRes = await apiJson<{ cell: { requiredConfirmations: number; totalOverturns: number; state: string } }>(
      daemon.url, humanToken, "POST", `/api/trust-cells/${cellId}/revoke`, { reason: "User rejected" },
    );
    assert.equal(revokedRes.status, 200);
    assert.equal(revokedRes.data.cell.requiredConfirmations, preRevoke.requiredConfirmations * 2);
    assert.equal(revokedRes.data.cell.totalOverturns, preRevoke.totalOverturns + 1);

    const epochEval = evaluateTrustCell({
      effectClass: "reversible",
      cell: daemon.trustCellStore.getCell(cellId)!,
      currentAuthorityEpoch: daemon.kernel.getAuthorityEpoch() + 1,
      currentMandateFingerprint: daemon.trustCellStore.getCell(cellId)!.mandateFingerprint,
      metrics: { bytesChanged: 1, filesCount: 1, costUsd: 0 },
      nowMs: Date.now(),
    });
    assert.equal(epochEval.transition?.escalateThreshold, true);

    // D1-NB1: ShredPending Bot hides cell from list & returns 410 on /api/trust-cells/:cellId* & /files/write
    const rec = (await apiJson<{ record: { id: string } }>(daemon.url, humanToken, "POST", `/api/compartments/${bot.compartmentId}/records`, {
      plaintext: "held bot cell",
    })).data.record;
    await apiJson(daemon.url, humanToken, "POST", "/api/holds", { recordId: rec.id, holder: "audit" });
    const shredBot = await apiJson<{ status: string }>(daemon.url, humanToken, "POST", `/api/compartments/${bot.compartmentId}/shred`);
    assert.equal(shredBot.data.status, "ShredPending");

    const listCells = await apiJson<{ cells: Array<{ id: string }> }>(daemon.url, humanToken, "GET", `/api/spaces/${sp.id}/trust-cells`);
    assert.equal(listCells.data.cells.some((c) => c.id === cellId), false);
    assert.equal((await apiJson(daemon.url, humanToken, "GET", `/api/trust-cells/${cellId}`)).status, 410);
    assert.equal((await apiJson(daemon.url, humanToken, "POST", `/api/trust-cells/${cellId}/reset`)).status, 410);
    const writeWithHeldBot = await apiJson(daemon.url, humanToken, "POST", `/api/spaces/${sp.id}/files/write`, {
      path: "prices.md", content: "Blocked", botId: bot.id,
    });
    assert.equal(writeWithHeldBot.status, 410);

    // D1-B2 wildcard/traversal + D1-NB5 standalone FK pragma
    const standaloneDb = new DatabaseSync(":memory:");
    const standaloneTrust = new TrustCellStore({ db: standaloneDb });
    assert.equal((standaloneDb.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
    const validFp = "a".repeat(64);
    for (const badScope of ["/mnt/*", "/mnt/a/../b", "../etc"]) {
      assert.throws(() =>
        standaloneTrust.recordHumanConfirm({
          spaceId: "sp_1", compartmentId: "cmp_1", actorScope: "bot:1", actionClass: "plain_folder.reversible_write",
          targetScope: badScope, effectClass: "reversible", authorityEpoch: 1, mandateFingerprint: validFp,
          metrics: { bytesChanged: 1, filesCount: 1, costUsd: 0, opsInWindow: 1 },
        }),
        /InvalidTargetScope/,
      );
    }
    standaloneTrust.recordHumanConfirm({
      spaceId: "sp_1", compartmentId: "cmp_1", actorScope: "bot:1", actionClass: "plain_folder.reversible_write",
      targetScope: "/tmp/safe", effectClass: "reversible", authorityEpoch: 1, mandateFingerprint: validFp,
      metrics: { bytesChanged: 1, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });
    standaloneTrust.purgeCompartment("cmp_1");
    assert.equal((standaloneDb.prepare("SELECT COUNT(*) AS c FROM capability_cell_events").get() as { c: number }).c, 0);
    standaloneDb.close();
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(realMount, { recursive: true, force: true });
    fs.rmSync(symlinkParent, { recursive: true, force: true });
  }
});
