import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { listStarterSpaceRecipes } from "../../../../packages/ports/src/index.ts";
import { runSandboxedScriptAsync } from "../../../../packages/sandbox/src/index.ts";
import { getPatternOnlyLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  executeRecipeFastForwardMerge,
  RecipeMergeBodySchema,
  RemoteGateRunBodySchema,
  runRemoteComputeGate,
  type RemoteGateServiceDeps,
} from "../services/remote-gate-merge.ts";
import type { DaemonVariables } from "../types.ts";

type RecipeRouteDeps = RemoteGateServiceDeps;

const RunVerificationRecipeBodySchema = z
  .object({
    checkedAssertions: z.array(z.string().trim().min(1).max(500)).max(32).optional(),
    artifactText: z.string().max(500_000).optional(),
    worktreeDir: z.string().trim().min(1).max(4096).optional(),
    diffText: z.string().max(500_000).optional(),
    timeoutMs: z.number().int().min(100).max(300_000).optional(),
  })
  .strict();

function resolveAllowedWorkspaceDir(mountedFolders: readonly string[], requestedDir?: string): string | null {
  if (mountedFolders.length === 0) return null;
  const canonicalMounts = mountedFolders.map((m) => {
    try { return fs.realpathSync(m); } catch { return path.resolve(m); }
  });
  if (!requestedDir) return canonicalMounts[0];
  let targetReal: string;
  try { targetReal = fs.realpathSync(requestedDir); } catch { return null; }
  for (const mount of canonicalMounts) {
    const prefix = mount.endsWith(path.sep) ? mount : `${mount}${path.sep}`;
    if (targetReal === mount || targetReal.startsWith(prefix)) return targetReal;
  }
  return null;
}

export function registerSpaceRecipeRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: RecipeRouteDeps): void {
  app.get("/api/recipes/templates", (c) => {
    return c.json({ templates: listStarterSpaceRecipes() });
  });

  app.post("/api/spaces/:id/recipes/verify/:recipeId/run", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const recipeId = c.req.param("recipeId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const recipe = space.capabilities?.verificationRecipes.find((r) => r.id === recipeId);
    if (!recipe) return c.json({ error: `RecipeNotFound: '${recipeId}'` }, 404);

    const rawText = await c.req.text();
    const parsed = rawText.trim()
      ? await parseJsonBody(new Request(c.req.url, { method: "POST", body: rawText }), RunVerificationRecipeBodySchema)
      : { ok: true as const, data: {} as z.infer<typeof RunVerificationRecipeBodySchema> };
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const firewall = isUnrestrictedHuman(auth) ? deps.leakFirewall : getPatternOnlyLeakFirewall();
    const worktreeIso = space.capabilities?.worktreeIsolation;
    if (parsed.data.diffText && worktreeIso?.enabled && worktreeIso.requireOutboundLeakFirewall) {
      const verdict = firewall.inspect(parsed.data.diffText);
      if (verdict.action === "block") {
        return c.json(
          { error: "SecretLeakBlocked: worktree merge diff blocked by OutboundLeakFirewall", findings: verdict.findings },
          422,
        );
      }
    }

    if (recipe.kind === "checklist") {
      const assertions = recipe.assertions ?? [];
      const checkedSet = new Set(parsed.data.checkedAssertions ?? []);
      const leakCheck = parsed.data.artifactText ? firewall.inspect(parsed.data.artifactText) : null;
      if (leakCheck?.action === "block") {
        return c.json(
          { error: "SecretLeakBlocked: checklist artifact blocked by OutboundLeakFirewall", findings: leakCheck.findings },
          422,
        );
      }
      const results = assertions.map((item) => ({ assertion: item, passed: checkedSet.has(item) }));
      const passed = results.every((r) => r.passed);
      return c.json({
        spaceId: space.id,
        recipeId: recipe.id,
        kind: recipe.kind,
        passed,
        results,
      });
    }

    if (recipe.kind === "sandbox_command") {
      if (!recipe.commandArgv || recipe.commandArgv.length === 0) {
        return c.json({ error: "InvalidRecipe: sandbox_command requires commandArgv" }, 400);
      }
      const workspaceDir = resolveAllowedWorkspaceDir(space.mountedFolders, parsed.data.worktreeDir);
      if (!workspaceDir) {
        return c.json({ error: "NoAllowedWorkspaceDir: space has no mounted folder matching requested workspace" }, 400);
      }
      const sbx = await runSandboxedScriptAsync({
        workspaceDir,
        commandArgv: recipe.commandArgv,
        timeoutMs: parsed.data.timeoutMs ?? recipe.timeoutMs,
        requireHardIsolation: true,
        silanDataDir: deps.dataDir,
      });
      const redactor = deps.getRedactorForAuth(auth);
      return c.json({
        spaceId: space.id,
        recipeId: recipe.id,
        kind: recipe.kind,
        passed: sbx.verdict === "accept",
        sandbox: {
          ...sbx,
          stdout: redactor.redactText(sbx.stdout),
          stderr: redactor.redactText(sbx.stderr),
        },
      });
    }

    return c.json({
      spaceId: space.id,
      recipeId: recipe.id,
      kind: recipe.kind,
      passed: true,
      note: "Declarative verification recipe acknowledged",
    });
  });

  app.post("/api/spaces/:spaceId/recipes/remote-gate", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);

    const parsed = await parseJsonBody(c.req.raw, RemoteGateRunBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const res = await runRemoteComputeGate({ deps, auth, space, body: parsed.data });
    if (!res.ok) return c.json({ error: res.error, ...(res.details ?? {}) }, res.status);
    return c.json({ ok: true, receipt: res.receipt, delivery: res.delivery });
  });

  app.post("/api/spaces/:spaceId/recipes/merge", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);

    const parsed = await parseJsonBody(c.req.raw, RecipeMergeBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const res = await executeRecipeFastForwardMerge({ deps, auth, space, body: parsed.data });
    if (!res.ok) return c.json({ error: res.error, ...(res.details ?? {}) }, res.status);
    return c.json(res);
  });
}
