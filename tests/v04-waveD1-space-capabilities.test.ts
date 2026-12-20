import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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

test("WAVE-D1-CAPS-1: Composable SpaceCapabilities, bidirectional isCodeSpace derivation, checklist & sandbox_command verification recipes, leak firewall diff block & Space Forget 0-byte wipe", async () => {
  const dataDir = makeTempDir("silan-d1-caps-");
  const folder = makeTempDir("silan-d1-caps-ws-");
  const token = "silan-d1-caps-token-0123456789";
  fs.writeFileSync(path.join(folder, "verify.mjs"), "console.log('RECIPE_VERIFIED_OK');\n");

  const daemon = await createDaemon({ dataDir, port: 0, authToken: token });
  try {
    // 1. Starter templates endpoint returns domain-neutral catalog
    const tplRes = await apiJson<{ templates: Array<{ id: string }> }>(daemon.url, token, "GET", "/api/recipes/templates");
    assert.equal(tplRes.status, 200);
    assert.deepEqual(
      tplRes.data.templates.map((t) => t.id).sort(),
      ["local-shop-ops", "ops-analyst", "software-repo", "writer-editorial"],
    );

    // 2. Legacy isCodeSpace: true derives capabilities.worktreeIsolation
    const legacySp = await apiJson<{ space: { isCodeSpace: boolean; capabilities?: { worktreeIsolation?: { enabled: boolean; strategy: string } } } }>(
      daemon.url, token, "POST", "/api/spaces",
      { name: "Legacy Code Space", isCodeSpace: true },
    );
    assert.equal(legacySp.status, 201);
    assert.equal(legacySp.data.space.isCodeSpace, true);
    assert.equal(legacySp.data.space.capabilities?.worktreeIsolation?.enabled, true);
    assert.equal(legacySp.data.space.capabilities?.worktreeIsolation?.strategy, "vcs_worktree");

    // 3. Default space without either sets isCodeSpace: false
    const plainSp = await apiJson<{ space: { isCodeSpace: boolean } }>(
      daemon.url, token, "POST", "/api/spaces",
      { name: "Plain Writer Space" },
    );
    assert.equal(plainSp.data.space.isCodeSpace, false);

    // 4. Composable capabilities with worktreeIsolation.enabled=true derives isCodeSpace=true
    const composedRes = await apiJson<{ space: { id: string; compartmentId: string; isCodeSpace: boolean } }>(
      daemon.url, token, "POST", "/api/spaces",
      {
        name: "Composable Verification Space",
        mountedFolders: [folder],
        capabilities: {
          verificationRecipes: [
            {
              id: "rec_check",
              label: "Editorial Checklist UNIQUE_RECIPE_SECRET_MARKER_88",
              kind: "checklist",
              assertions: ["Citations verified", "Tone calm"],
            },
            {
              id: "rec_sbx",
              label: "Run sandboxed verify",
              kind: "sandbox_command",
              commandArgv: ["node", "verify.mjs"],
              requireHardSandbox: true,
              timeoutMs: 10_000,
            },
          ],
          reviewRecipes: [
            {
              id: "rev_1",
              label: "Fresh Eyes",
              recipeTag: "fresh-eyes-reader",
              instructionTemplate: "Check clarity and factual grounding.",
            },
          ],
          worktreeIsolation: {
            enabled: true,
            strategy: "copy_on_write",
            requireCleanDiffBeforeMerge: true,
            requireOutboundLeakFirewall: true,
          },
        },
      },
    );
    assert.equal(composedRes.status, 201);
    assert.equal(composedRes.data.space.isCodeSpace, true);
    const space = composedRes.data.space;

    // 5. Checklist verification runs deterministically
    const chkFail = await apiJson<{ passed: boolean }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/recipes/verify/rec_check/run`,
      { checkedAssertions: ["Citations verified"] },
    );
    assert.equal(chkFail.status, 200);
    assert.equal(chkFail.data.passed, false);

    const chkPass = await apiJson<{ passed: boolean }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/recipes/verify/rec_check/run`,
      { checkedAssertions: ["Citations verified", "Tone calm"] },
    );
    assert.equal(chkPass.status, 200);
    assert.equal(chkPass.data.passed, true);

    // 6. sandbox_command runs inside hardened bwrap-minroot-unshare-all
    const sbxRun = await apiJson<{ passed: boolean; sandbox: { isolationMode: string; stdout: string } }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/recipes/verify/rec_sbx/run`,
      {},
    );
    assert.equal(sbxRun.status, 200);
    assert.equal(sbxRun.data.passed, true);
    assert.equal(sbxRun.data.sandbox.isolationMode, "bwrap-minroot-unshare-all");
    assert.equal(sbxRun.data.sandbox.stdout.trim(), "RECIPE_VERIFIED_OK");

    // 7. Worktree merge diff containing a secret is blocked by OutboundLeakFirewall (422)
    const leakBlock = await apiJson<{ error: string }>(
      daemon.url, token, "POST", `/api/spaces/${space.id}/recipes/verify/rec_sbx/run`,
      { diffText: "+ const key = 'ghp_1234567890abcdefghijklmnop';" },
    );
    assert.equal(leakBlock.status, 422);
    assert.match(leakBlock.data.error, /SecretLeakBlocked/);

    // 8. Space Forget clears capabilities_json = NULL & is_code_space = 0 -> 0 bytes in daemon.sqlite!
    const shred = await apiJson<{ status: string }>(
      daemon.url, token, "POST", `/api/compartments/${space.compartmentId}/shred`,
    );
    assert.equal(shred.data.status, "Shredded");
    const dbBytes = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    assert.equal(dbBytes.includes(Buffer.from("UNIQUE_RECIPE_SECRET_MARKER_88")), false);
    const spaceAfter = daemon.store.getSpace(space.id);
    assert.equal(spaceAfter?.isCodeSpace, false);
    assert.equal(spaceAfter?.capabilities, undefined);

    // 9. D1-B8: Bidirectional PATCH /api/spaces/:id sync & requireHardSandbox: false rejection
    const syncSp = (await apiJson<{ space: { id: string; isCodeSpace: boolean; capabilities?: unknown } }>(
      daemon.url, token, "POST", "/api/spaces", { name: "Sync Space", mountedFolders: [folder] },
    )).data.space;
    assert.equal(syncSp.isCodeSpace, false);

    // Flip isCodeSpace: false -> true without capabilities attaches DEFAULT_LEGACY_CODE_WORKTREE
    const p1 = await apiJson<{ space: { isCodeSpace: boolean; capabilities?: { worktreeIsolation?: { enabled: boolean; strategy: string } } } }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`, { isCodeSpace: true },
    );
    assert.equal(p1.status, 200);
    assert.equal(p1.data.space.isCodeSpace, true);
    assert.equal(p1.data.space.capabilities?.worktreeIsolation?.enabled, true);

    // Flip isCodeSpace: true -> false disables capabilities.worktreeIsolation.enabled
    const p2 = await apiJson<{ space: { isCodeSpace: boolean; capabilities?: { worktreeIsolation?: { enabled: boolean } } } }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`, { isCodeSpace: false },
    );
    assert.equal(p2.status, 200);
    assert.equal(p2.data.space.isCodeSpace, false);
    assert.equal(p2.data.space.capabilities?.worktreeIsolation?.enabled, false);

    // Enable via capabilities.worktreeIsolation.enabled = true -> derives isCodeSpace: true
    const p3 = await apiJson<{ space: { isCodeSpace: boolean } }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`,
      { capabilities: { verificationRecipes: [], reviewRecipes: [], remoteComputeGates: [], worktreeIsolation: { enabled: true } } },
    );
    assert.equal(p3.status, 200);
    assert.equal(p3.data.space.isCodeSpace, true);

    // Replace capabilities omitting worktreeIsolation -> derives isCodeSpace: false
    const p4 = await apiJson<{ space: { isCodeSpace: boolean } }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`,
      { capabilities: { verificationRecipes: [], reviewRecipes: [], remoteComputeGates: [] } },
    );
    assert.equal(p4.status, 200);
    assert.equal(p4.data.space.isCodeSpace, false);

    // Re-enable then set capabilities: null -> derives isCodeSpace: false & clears capabilities
    await apiJson(daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`, { isCodeSpace: true });
    const p5 = await apiJson<{ space: { isCodeSpace: boolean; capabilities?: unknown } }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`, { capabilities: null },
    );
    assert.equal(p5.status, 200);
    assert.equal(p5.data.space.isCodeSpace, false);
    assert.equal(p5.data.space.capabilities, undefined);

    // requireHardSandbox: false MUST be rejected 400!
    const badRecipe = await apiJson<{ error: string }>(
      daemon.url, token, "PATCH", `/api/spaces/${syncSp.id}`,
      {
        capabilities: {
          verificationRecipes: [{
            id: "rec_weak", label: "Weak", kind: "sandbox_command", commandArgv: ["echo", "hi"], requireHardSandbox: false,
          }],
        },
      },
    );
    assert.equal(badRecipe.status, 400);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
