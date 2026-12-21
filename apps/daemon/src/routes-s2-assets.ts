import type { Hono } from "hono";
import { S2SoftHarnessPolicySchema } from "../../../packages/contracts/src/index.ts";
import { scrubSecretPatterns } from "../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman, readRawJsonBody } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./types.ts";

/**
 * Registers human-gated S2 externalized Prompt & Harness Policy hot-reload endpoints
 * (delegated from `registerS2Routes` in `routes-s2.ts` so `routes.ts` stays untouched at 599 LOC):
 * - `GET /api/settings/s2-assets`
 * - `POST /api/settings/s2-assets/reload`
 * - `PUT /api/settings/s2-policy`
 */
export function registerS2AssetRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/settings/s2-assets", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading S2 harness assets requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const snap = deps.s2AssetRegistry.getSnapshot();
    return c.json({
      versionSeq: snap.versionSeq,
      loadedAtMs: snap.loadedAtMs,
      promptBundleHash: snap.promptBundleHash,
      policyHash: snap.policyHash,
      policy: snap.policy,
      slotSources: snap.slotSources,
      lastReloadError: snap.lastReloadError,
      promptSlots: {
        toolPromptNames: Object.keys(snap.prompts.toolPrompts),
        templateNames: Object.keys(snap.prompts.templates),
      },
    });
  });

  app.post("/api/settings/s2-assets/reload", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reloading S2 harness assets requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const outcome = await deps.s2AssetRegistry.reloadNow();
    return c.json(outcome, outcome.ok ? 200 : 422);
  });

  app.put("/api/settings/s2-policy", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: updating S2 harness policy requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const scrubMsg = (raw: string): string => {
      const r1 = deps.redactor.size() > 0 ? deps.redactor.redactText(raw) : raw;
      return scrubSecretPatterns(scrubSecretPatterns(r1, deps.scanner));
    };
    const rawRes = await readRawJsonBody(c.req.raw);
    if (!rawRes.ok) {
      return c.json({ error: "InvalidJsonBody: expected S2SoftHarnessPolicy JSON object" }, 400);
    }
    const parsed = S2SoftHarnessPolicySchema.safeParse(rawRes.raw);
    if (!parsed.success) {
      return c.json(
        {
          error: "InvalidS2HarnessPolicy",
          issues: parsed.error.issues.map((i) => ({ path: scrubMsg(i.path.join(".")), message: scrubMsg(i.message) })),
        },
        400,
      );
    }
    try {
      const outcome = await deps.s2AssetRegistry.writeAndReloadPolicy(parsed.data);
      if (!outcome.ok) {
        return c.json(outcome, 422);
      }
      const snap = deps.s2AssetRegistry.getSnapshot();
      return c.json({
        ...outcome,
        policy: snap.policy,
      });
    } catch (err) {
      const msg = scrubMsg(err instanceof Error ? err.message : String(err));
      return c.json({ error: msg }, 400);
    }
  });
}
