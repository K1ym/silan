import type { Hono } from "hono";
import {
  exportPortableSpaceRecipe,
  importPortableSpaceRecipe,
  SpaceRecipeError,
  type PortableSpaceRecipeDeps,
  type ProactiveTriggerConfigWriter,
} from "../services/portable-space-recipes.ts";
import type { DaemonVariables } from "../types.ts";
import { readRawJsonBody } from "./helpers.ts";

export interface SpaceRecipeRouteOptions {
  readonly proactiveTriggerService?: ProactiveTriggerConfigWriter;
}

/**
 * Registers Portable Space Recipe export & import routes (`v0.7 BE-W5-C`, 0 raw SQL):
 * - `GET /api/spaces/:spaceId/recipe/export`
 * - `POST /api/spaces/recipes/import`
 */
export function registerSpaceRecipeRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: PortableSpaceRecipeDeps,
  opts?: SpaceRecipeRouteOptions,
): void {
  const effectiveDeps: PortableSpaceRecipeDeps = opts?.proactiveTriggerService
    ? { ...deps, proactiveTriggerService: opts.proactiveTriggerService }
    : deps;

  app.get("/api/spaces/:spaceId/recipe/export", (c) => {
    try {
      const result = exportPortableSpaceRecipe({
        deps: effectiveDeps,
        auth: c.get("auth"),
        spaceId: c.req.param("spaceId"),
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof SpaceRecipeError) {
        return c.json(
          {
            error: err.code,
            message: err.message,
            ...(err.findings ? { findings: err.findings } : {}),
          },
          err.status,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "SpaceRecipeExportFailed" }, 400);
    }
  });

  app.post("/api/spaces/recipes/import", async (c) => {
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    try {
      const result = importPortableSpaceRecipe({
        deps: effectiveDeps,
        auth: c.get("auth"),
        rawBody: rawRead.raw,
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof SpaceRecipeError) {
        return c.json(
          {
            error: err.code,
            message: err.message,
            ...(err.findings ? { findings: err.findings } : {}),
          },
          err.status,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "SpaceRecipeImportFailed" }, 400);
    }
  });
}

/** Conflict-free alias when wiring alongside legacy `./recipes.ts` in `routes/index.ts`. */
export const registerPortableSpaceRecipeRoutes = registerSpaceRecipeRoutes;
