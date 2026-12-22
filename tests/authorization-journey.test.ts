import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { CoEditStageOutcome } from "../packages/cognition/src/index.ts";

// Exercise the shipped HTTP path without seeding trust cells or widening their limits.
// Count suspensions before answering them. This measures decisions, not browser clicks.
test("F-01.07: fresh folder approvals and conflict-safe undo", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "silan-approval-"));
  const startup = createDaemon({ dataDir: path.join(root, "data"), port: 0 });
  t.after(async () => {
    try {
      await (await startup).close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const daemon = await startup;
  async function post<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(daemon.url + route, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.ok(response.ok, `${route} returned ${response.status}: ${JSON.stringify(data)}`);
    return data as T;
  }

  for (const count of [1, 2]) {
    const folder = path.join(root, `drafts-${count}`);
    fs.mkdirSync(folder);
    const names = ["intro.md", "summary.md"].slice(0, count);
    const read = () => names.map((name) => fs.readFileSync(path.join(folder, name), "utf8"));
    const draft = (version: number) => names.map((name) => `${name} draft ${version}`);
    names.forEach((name, i) => fs.writeFileSync(path.join(folder, name), draft(0)[i]!));
    const { space } = await post<{ space: { id: string } }>("/api/spaces", {
      name: `Drafts ${count}`, mountedFolders: [folder],
    });
    const base = `/api/spaces/${space.id}/s2`;
    let prompts = 0;
    let lastBatchId = "";
    for (let round = 1; round <= 6; round++) {
      const before = draft(round - 1);
      const after = draft(round);
      const staged = await post<CoEditStageOutcome>(base + "/batches", {
        summary: "Revise drafts",
        files: names.map((name, i) => ({
          path: name, newContent: after[i],
          expectedPreState: { existed: true, sha256: createHash("sha256").update(before[i]!).digest("hex") },
        })),
      });
      if (round <= 2) {
        assert.equal(staged.status, "suspended", "Neither mounting nor one approval grants ongoing access");
      }
      if (staged.status === "suspended") {
        prompts++;
        assert.deepEqual(read(), before);
        assert.ok(staged.fiberId);
        const resumed = await post<CoEditStageOutcome>(`${base}/fibers/${staged.fiberId}/resume`, { approved: true });
        assert.equal(resumed.status, "committed");
        assert.equal(resumed.batchId, staged.batchId);
      } else {
        assert.equal(staged.status, "committed");
      }
      assert.deepEqual(read(), after);
      lastBatchId = staged.batchId;
    }
    t.diagnostic(`${count} file(s) per batch: ${prompts}/6 batches required a decision`);
    if (count === 2) fs.writeFileSync(path.join(folder, names[1]!), "edited by hand");
    const undo = await post<{ status: string }>(`${base}/batches/${lastBatchId}/undo`);
    assert.equal(undo.status, count === 1 ? "undone" : "undo_partial_conflict");
    assert.deepEqual(read(), count === 1 ? draft(5) : [draft(5)[0], "edited by hand"]);
  }
});

test("F-01.07: delivery evidence still lacks explicit grant and revocation coverage", () => {
  // Replace this status guard with the explicit grant/revoke journey at promotion.
  // Fewer prompts in the ungranted control above cannot prove scoped consent.
  const map = fs.readFileSync(new URL("../docs/architecture/FEATURE_MAP.md", import.meta.url), "utf8");
  const rows = map.split("\n").filter((line) => line.startsWith("| `F-01.07` |"));
  assert.equal(rows.length, 1);
  const status = rows[0]!.split("|")[7]?.trim();
  assert.ok(status?.startsWith("`[~]`"), "Keep F-01.07 partial until a scoped grant and its revocation are tested.");
});
