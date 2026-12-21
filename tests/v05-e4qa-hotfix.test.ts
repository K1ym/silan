import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { derivePersonalSpaceCompartmentId, isSafeCompartmentPathSegment } from "../apps/daemon/src/types.ts";

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function mcpRpc(
  baseUrl: string,
  bearerToken: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp/memory`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

test("E4QA-H1: GET /api/privacy/audit defaults to DESC so >520 history rows never truncate newest /mcp/memory audit entries", async () => {
  const dataDir = makeTempDir("silan-e4qa-h1-");
  const tok = "tok_e4qa_h1_audit_secret_1234";
  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authToken: tok });

  try {
    const spRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Audit Overflow Space" });
    assert.equal(spRes.status, 201);
    const space = spRes.json.space as { id: string; compartmentId: string };

    const memRes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      spaceId: space.id,
      scope: "space",
      layer: "L1",
      title: "Audit Signal",
      content: "MCP real-time audit must remain visible after 520+ access rows.",
      evidenceQuote: "MCP real-time audit must remain visible",
    });
    assert.equal(memRes.status, 201);

    const clientRes = await apiJson(daemon.url, tok, "POST", "/api/mcp-memory/clients", {
      name: "LiveAuditClient",
      allowedSpaceIds: [space.id],
    });
    assert.equal(clientRes.status, 201);
    const client = clientRes.json.client as { id: string };
    const clientToken = String(clientRes.json.token);

    // Seed 530 older normal memory_access_log entries (> 500 hard audit ceiling)
    const cogDb = daemon.memoryStore.getDatabase();
    const ins = cogDb.prepare(
      `INSERT INTO memory_access_log (
         ts_ms, actor_id, operation, layer, caller_space_id, caller_conversation_id,
         target_memory_id, target_space_id, target_compartment_id, cross_space, allowed, result_count
       ) VALUES (?, ?, 'search_memory', 'L2', ?, NULL, NULL, ?, ?, 0, 1, 1)`,
    );
    const baseTs = Date.now() - 10_000;
    cogDb.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 530; i++) {
      ins.run(baseTs + i, "human:lev", space.id, space.id, space.compartmentId);
    }
    cogDb.exec("COMMIT");

    // Verify default MemoryProjectionStore.queryAccessLog stays backward-compatible ASC
    const defaultAsc = daemon.memoryStore.queryAccessLog({ limit: 5 });
    assert.equal(defaultAsc.length, 5);
    assert.ok(defaultAsc[0]!.id < defaultAsc[4]!.id, "queryAccessLog default order must stay ASC");

    // Now execute a live /mcp/memory query AFTER the 530 historical rows
    const rpcRes = await mcpRpc(daemon.url, clientToken, "tools/call", {
      name: "memory_search",
      arguments: { spaceId: space.id, query: "real-time audit" },
    });
    assert.equal(rpcRes.status, 200);
    assert.notEqual((rpcRes.json.result as { isError?: boolean })?.isError, true);

    // Both ?limit=40 and ?limit=500 must immediately surface the newest MCP audit record first (DESC)
    for (const limit of [40, 500]) {
      const auditRes = await apiJson(daemon.url, tok, "GET", `/api/privacy/audit?limit=${limit}`);
      assert.equal(auditRes.status, 200);
      const rows = auditRes.json.memoryAccessLog as Array<{ id: number; clientId?: string | null; toolName?: string | null }>;
      assert.equal(rows.length, limit);
      assert.ok(rows[0]!.id > rows[rows.length - 1]!.id, `GET /api/privacy/audit?limit=${limit} must return DESC order`);
      assert.equal(rows[0]!.clientId, client.id, `Newest /mcp/memory row must be first at limit=${limit}`);
      assert.equal(rows[0]!.toolName, "memory_search");
    }

    // Explicit ?order=asc remains supported; invalid ?order= fails closed 400
    const ascRes = await apiJson(daemon.url, tok, "GET", "/api/privacy/audit?limit=10&order=asc");
    assert.equal(ascRes.status, 200);
    const ascRows = ascRes.json.memoryAccessLog as Array<{ id: number; clientId?: string | null }>;
    assert.equal(ascRows.length, 10);
    assert.ok(ascRows[0]!.id < ascRows[9]!.id);
    assert.equal(ascRows.some((r) => r.clientId === client.id), false);

    const badOrder = await apiJson(daemon.url, tok, "GET", "/api/privacy/audit?order=sideways");
    assert.equal(badOrder.status, 400);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E4QA-H2: Non-ASCII / Chinese Space ID derives safe pure-ASCII compartmentId for S2 batches & Forget; invalid explicit compartmentId returns 400", async () => {
  const dataDir = makeTempDir("silan-e4qa-h2-");
  const mountDir = makeTempDir("silan-e4qa-h2-mount-");
  const tok = "tok_e4qa_h2_space_secret_5678";
  fs.writeFileSync(path.join(mountDir, "draft.md"), "# Initial Draft\n", "utf8");
  const daemon = await createDaemon({ dataDir, host: "127.0.0.1", port: 0, authToken: tok });

  try {
    // 1. Explicit non-ASCII or traversal compartmentId MUST fail closed with 400 InvalidCompartmentId
    for (const badCmp of ["cmp_中文", "cmp_.._evil", "..", ".", "cmp_bad/path", "cmp_has space"]) {
      const badRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
        name: "Bad Cmp",
        compartmentId: badCmp,
      });
      assert.equal(badRes.status, 400, `Explicit compartmentId '${badCmp}' must return 400`);
      assert.ok(String(badRes.json.error).includes("InvalidCompartmentId"));
    }

    // Reserved ASCII compartmentIds still return 403 ReservedCompartmentId
    for (const reservedCmp of ["cmp_global", "system:audit", "cmp_shared_blocked"]) {
      const resv = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
        name: "Reserved Cmp",
        compartmentId: reservedCmp,
      });
      assert.equal(resv.status, 403, `Reserved compartmentId '${reservedCmp}' must remain 403`);
    }

    // 2. Chinese space ID (no explicit compartmentId) -> 201 with deterministic pure-ASCII cmp_u_<24hex>
    const zhId = "项目-测试";
    const expectedCmp = derivePersonalSpaceCompartmentId(zhId);
    assert.match(expectedCmp, /^cmp_u_[a-f0-9]{24}$/);
    assert.equal(isSafeCompartmentPathSegment(expectedCmp), true);

    const createZh = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: zhId,
      name: "中文项目空间",
      mountedFolders: [mountDir],
    });
    assert.equal(createZh.status, 201, `Chinese ID POST /api/spaces failed: ${JSON.stringify(createZh.json)}`);
    const zhSpace = createZh.json.space as { id: string; compartmentId: string };
    assert.equal(zhSpace.id, zhId);
    assert.equal(zhSpace.compartmentId, expectedCmp);

    // 3. S2 batch co-edit on Chinese Space ID succeeds cleanly (no 400 InvalidCompartmentId from CompartmentEnvelopeStore)
    const preSha = crypto.createHash("sha256").update("# Initial Draft\n", "utf8").digest("hex");
    const stageRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${encodeURIComponent(zhId)}/s2/batches`, {
      summary: "Update Chinese space draft",
      files: [{ path: "draft.md", newContent: "# Updated Draft\n", expectedPreState: { existed: true, sha256: preSha } }],
    });
    assert.equal(
      stageRes.status,
      202,
      `S2 batch on Chinese Space ID must stage (202), got ${stageRes.status}: ${JSON.stringify(stageRes.json)}`,
    );
    const fiberId = String(stageRes.json.fiberId);
    const resumeRes = await apiJson(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${encodeURIComponent(zhId)}/s2/fibers/${encodeURIComponent(fiberId)}/resume`,
      { approved: true },
    );
    assert.equal(resumeRes.status, 200, `S2 fiber resume on Chinese Space ID failed: ${JSON.stringify(resumeRes.json)}`);
    assert.equal(fs.readFileSync(path.join(mountDir, "draft.md"), "utf8"), "# Updated Draft\n");

    // 4. Compartment crypto-shred (彻底遗忘) on Chinese Space succeeds cleanly (no 500 from assertArtifactsDirIntegrity)
    const shredRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent(zhSpace.compartmentId)}/shred`, {});
    assert.equal(shredRes.status, 200, `Shred on Chinese Space failed: ${JSON.stringify(shredRes.json)}`);
    assert.equal(shredRes.json.status, "Shredded");

    // 5. Attempting to re-create the same Chinese Space ID hits 409 CompartmentAlreadyShredded (routes.ts & store.ts derive identically!)
    const recreateZh = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: zhId,
      name: "Reused Chinese Space",
    });
    assert.equal(recreateZh.status, 409, "Re-creating shredded Chinese Space ID must fail closed 409 CompartmentAlreadyShredded");

    // 6. Verify POST /api/shared-spaces with Chinese spaceId also derives pure-ASCII cmp_shared_h_* and shreds cleanly
    const zhSharedId = "共享空间-测试";
    const shRes = await apiJson(daemon.url, tok, "POST", "/api/shared-spaces", {
      spaceId: zhSharedId,
      name: "中文共享空间",
      displayName: "测试成员",
    });
    assert.equal(shRes.status, 201);
    const shMeta = shRes.json.sharedSpace as { spaceId: string; compartmentId: string };
    assert.match(shMeta.compartmentId, /^cmp_shared_h_[a-f0-9]{24}$/);
    const shForget = await apiJson(daemon.url, tok, "POST", `/api/shared-spaces/${encodeURIComponent(zhSharedId)}/forget`, {});
    assert.equal(shForget.status, 200);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
