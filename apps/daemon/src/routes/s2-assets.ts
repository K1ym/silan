import type { Hono } from "hono";
import { z } from "zod";
import { S2SoftHarnessPolicySchema } from "../../../../packages/contracts/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { isUnrestrictedHuman, readRawJsonBody } from "./helpers.ts";

const RollbackPolicyBodySchema = z
  .object({
    snapshotId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

/**
 * Registers S2 Harness asset & policy management routes (unrestricted human sovereign auth, 0 raw SQL):
 * - `GET /api/settings/s2-assets`
 * - `POST /api/settings/s2-assets/reload`
 * - `PUT /api/settings/s2-policy`
 * - `GET /api/s2/policy/snapshots`
 * - `POST /api/s2/policy/rollback`
 */
export function registerS2AssetRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  const scrubMsg = (raw: string): string => {
    const r1 = deps.redactor.size() > 0 ? deps.redactor.redactText(raw) : raw;
    return scrubSecretPatterns(scrubSecretPatterns(r1, deps.scanner));
  };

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
      if (!outcome.ok) return c.json(outcome, 422);
      const snap = deps.s2AssetRegistry.getSnapshot();
      return c.json({ ...outcome, policy: snap.policy });
    } catch (err) {
      const msg = scrubMsg(err instanceof Error ? err.message : String(err));
      return c.json({ error: msg }, 400);
    }
  });

  app.get("/api/s2/policy/snapshots", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing S2 policy snapshots requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    try {
      const snapshots = deps.s2AssetRegistry.listPolicySnapshots();
      const snap = deps.s2AssetRegistry.getSnapshot();
      return c.json({
        snapshots,
        activePolicyHash: snap.policyHash,
        versionSeq: snap.versionSeq,
      });
    } catch (err) {
      return c.json({ error: scrubMsg(err instanceof Error ? err.message : String(err)) }, 400);
    }
  });

  app.post("/api/s2/policy/rollback", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: rolling back S2 harness policy requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);

    const rawText = await c.req.raw.text();
    let snapshotId: string | undefined;
    if (rawText.trim().length > 0) {
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const parsed = RollbackPolicyBodySchema.safeParse(rawJson);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json(
          { error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` },
          400,
        );
      }
      snapshotId = parsed.data.snapshotId;
    }

    try {
      const outcome = await deps.s2AssetRegistry.rollbackPolicySnapshot(snapshotId);
      if (!outcome.ok) {
        const errText = outcome.error ?? "";
        const status = errText.includes("InvalidPolicySnapshotId")
          ? 400
          : errText.includes("PolicySnapshotNotFound")
            ? 404
            : errText.includes("PolicySnapshotUnavailable")
              ? 409
              : 422;
        return c.json(outcome, status);
      }
      const snap = deps.s2AssetRegistry.getSnapshot();
      return c.json({ ...outcome, policy: snap.policy });
    } catch (err) {
      return c.json({ error: scrubMsg(err instanceof Error ? err.message : String(err)) }, 400);
    }
  });
}
