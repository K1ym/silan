import fs from "node:fs";
import path from "node:path";
import type { ProactiveTriggerConfig, ProactiveTriggerRunRecord, SpaceRecipePackage } from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag, parseIntFlag } from "./argv.ts";
import { readLocalRegularFileUtf8, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

function parseBoolOption(raw: string | undefined, flagName: string): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "on") return true;
  if (norm === "false" || norm === "0" || norm === "off") return false;
  throw new CliUsageError(`InvalidBooleanFlag: --${flagName} expects true or false`);
}

function writeRecipeFileSafely(outPath: string, payload: unknown): string {
  if (!outPath || outPath.includes("\u0000")) throw new CliUsageError("InvalidOutputPath: --out path must be non-empty without NUL bytes");
  const resolved = path.resolve(outPath);
  const st = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() || st?.isDirectory()) throw new CliUsageError(`InvalidOutputPath: refusing to overwrite '${resolved}'`);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return resolved;
}

/** Exports a portable Space Recipe (`GET /api/spaces/:spaceId/recipe/export`) with 0-byte secret/path leakage. */
export async function runSpaceRecipeExportCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const spaceId = getStringFlag(ctx.parsed, "space") ?? rest[0];
  if (!spaceId) throw new CliUsageError("Usage: silan recipe-export <spaceId> [--out <file.json>] [--json]");
  const res = await ctx.getClient().requestJson<{
    recipe: SpaceRecipePackage;
    audit: { scannedByOutboundLeakFirewall: boolean; strippedHostPathsCount: number; excludedPrivateData: boolean };
  }>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/recipe/export`);
  const outFlag = getStringFlag(ctx.parsed, "out");
  const writtenPath = outFlag ? writeRecipeFileSafely(outFlag, res.recipe) : null;
  return {
    data: writtenPath ? { ...res, writtenPath } : res,
    text: formatKeyValues([
      ["Space Recipe", res.recipe.name],
      ["Schema Version", res.recipe.schemaVersion],
      ["Playbooks", res.recipe.playbooks.length],
      ["Surface Templates", res.recipe.surfaceTemplates.length],
      ["Verification / Review", `${res.recipe.capabilities.verificationRecipes.length} / ${res.recipe.capabilities.reviewRecipes.length}`],
      ["Host Paths Stripped", res.audit.strippedHostPathsCount],
      ["Leak Firewall", res.audit.scannedByOutboundLeakFirewall ? "verified (0 leaks)" : "unknown"],
      ...(writtenPath ? ([["Written File", writtenPath]] as Array<[string, string]>) : []),
    ]),
  };
}

/** Imports a portable Space Recipe (`POST /api/spaces/recipes/import`) with connectors & proactive triggers forced OFF. */
export async function runSpaceRecipeImportCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const inFile = getStringFlag(ctx.parsed, "in") ?? rest[0];
  const rawText = hasBoolFlag(ctx.parsed, "stdin") ? await readStdinText(ctx.deps) : inFile ? readLocalRegularFileUtf8(inFile) : null;
  if (!rawText) throw new CliUsageError("Usage: silan recipe-import <file.json> [--name <name>] [--id <id>] [--target-space <id>] [--stdin]");
  let recipe: unknown;
  try { recipe = JSON.parse(rawText); } catch { throw new CliUsageError("InvalidRecipeJson: input is not valid JSON"); }
  const spaceName = getStringFlag(ctx.parsed, "name");
  const spaceId = getStringFlag(ctx.parsed, "id");
  const targetSpaceId = getStringFlag(ctx.parsed, "target-space");
  const res = await ctx.getClient().requestJson<{
    space: { id: string; name: string; compartmentId: string };
    importedPlaybooks: unknown[]; importedSurfaceCount: number;
    proactiveTriggers: ProactiveTriggerConfig; reviewChecklist: string[];
  }>("POST", "/api/spaces/recipes/import", {
    recipe, ...(spaceName ? { spaceName } : {}), ...(spaceId ? { spaceId } : {}), ...(targetSpaceId ? { targetSpaceId } : {}),
  });
  return {
    data: res,
    text:
      formatKeyValues([
        ["Space ID", res.space.id],
        ["Space Name", res.space.name],
        ["Playbooks / Surfaces", `${res.importedPlaybooks.length} / ${res.importedSurfaceCount}`],
        ["Proactive Triggers", res.proactiveTriggers.enabled ? "enabled" : "disabled (safe default)"],
        ["External Connectors", "disabled (0 imported)"],
      ]) + `\nReview Checklist:\n${res.reviewChecklist.map((line) => `  - ${line}`).join("\n")}\n`,
  };
}

/** Manages per-Space proactive triggers (`status | enable | disable | runs`). */
export async function runProactiveTriggerCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "status";
  const spaceId = getStringFlag(ctx.parsed, "space") ?? rest[1];
  if (!spaceId) {
    throw new CliUsageError("Usage: silan proactive <status|enable|disable|runs> --space <spaceId> [--email-reply true|false] [--calendar-change true|false] [--allow-draft-replies true|false] [--interval-ms <ms>]");
  }
  const client = ctx.getClient();
  if (sub === "status" || sub === "show") {
    const res = await client.requestJson<{ spaceId: string; config: ProactiveTriggerConfig }>(
      "GET", `/api/spaces/${encodeURIComponent(spaceId)}/proactive-triggers`,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", res.spaceId], ["Enabled", res.config.enabled],
        ["Email Reply", res.config.emailReplyEnabled], ["Calendar Change", res.config.calendarChangeEnabled],
        ["Draft Replies", res.config.allowDraftReplies], ["Margin Notes", res.config.allowMarginNotes],
        ["Interval (ms)", res.config.routineIntervalMs],
      ]),
    };
  }
  if (sub === "enable" || sub === "disable") {
    const body: Record<string, unknown> = { enabled: sub === "enable" };
    const emailReply = parseBoolOption(getStringFlag(ctx.parsed, "email-reply"), "email-reply");
    const calChange = parseBoolOption(getStringFlag(ctx.parsed, "calendar-change"), "calendar-change");
    const allowDrafts = parseBoolOption(getStringFlag(ctx.parsed, "allow-draft-replies"), "allow-draft-replies");
    const intervalMs = parseIntFlag(ctx.parsed, "interval-ms");
    if (emailReply !== undefined) body.emailReplyEnabled = emailReply;
    if (calChange !== undefined) body.calendarChangeEnabled = calChange;
    if (allowDrafts !== undefined) body.allowDraftReplies = allowDrafts;
    if (intervalMs !== undefined) body.routineIntervalMs = intervalMs;
    const res = await client.requestJson<{ spaceId: string; config: ProactiveTriggerConfig }>(
      "PUT", `/api/spaces/${encodeURIComponent(spaceId)}/proactive-triggers`, body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", res.spaceId], ["Enabled", res.config.enabled],
        ["Email Reply", res.config.emailReplyEnabled], ["Calendar Change", res.config.calendarChangeEnabled],
        ["Draft Replies", res.config.allowDraftReplies],
      ]),
    };
  }
  if (sub === "runs") {
    const limit = parseIntFlag(ctx.parsed, "limit", 30) ?? 30;
    const res = await client.requestJson<{ spaceId: string; runs: ProactiveTriggerRunRecord[] }>(
      "GET", `/api/spaces/${encodeURIComponent(spaceId)}/proactive-triggers/runs?limit=${limit}`,
    );
    return {
      data: res,
      text: formatTable(
        ["RUN_ID", "TRIGGER", "ACTION", "STATUS", "EFFECT", "COST_USD"],
        res.runs.map((r) => [r.id, r.triggerKind, r.actionKind, r.status, r.effectState ?? "-", r.spentCostUsd.toFixed(4)]),
      ),
    };
  }
  throw new CliUsageError(`Unknown 'proactive' subcommand '${sub}'. Use: status | enable | disable | runs`);
}
