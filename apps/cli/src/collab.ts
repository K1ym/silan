import { parseArgs } from "node:util";
import {
  EXPLICIT_TURN_SPEND_CAP_MAX_USD,
  EXPLICIT_TURN_SPEND_CAP_MIN_USD,
  type Bot,
  type CollaborationParticipant,
  type CollaborationRound,
  type CollaborationRun,
  type CollaborationSummary,
  type Space,
} from "../../../packages/contracts/src/index.ts";
import { CliUsageError } from "./argv.ts";
import { DaemonApiError, type DaemonClient } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const COLLAB_USAGE = [
  "Usage:",
  "  silan collab start <space> --goal \"...\" --agents <a1,a2> [--bots <a1,a2>] [--recipe <slug>] [--max-rounds 4] [--max-cost 0.50] [--allow-homogeneous]",
  "  silan collab status <runId>",
  "  silan collab list <space>",
  "  silan collab resume <runId>",
  "  silan collab cancel <runId>",
].join("\n");

async function resolveSpaceByIdOrName(client: DaemonClient, spaceRef: string): Promise<Space> {
  try {
    return (await client.getSpace(spaceRef)).space;
  } catch (err) {
    if (err instanceof DaemonApiError && err.status === 404) {
      const { spaces } = await client.listSpaces();
      const matched = spaces.filter((s) => s.name === spaceRef);
      if (matched.length === 1) return matched[0];
    }
    throw err;
  }
}

async function resolveAgentIds(client: DaemonClient, rawList: string): Promise<string[]> {
  const tokens = rawList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length < 2) {
    throw new CliUsageError("InvalidAgents: please provide at least 2 协作者 IDs or handles via --agents <a1,a2>");
  }
  const { bots } = await client.requestJson<{ bots: Bot[] }>("GET", "/api/bots");
  return tokens.map((tok) => {
    const clean = tok.startsWith("@") ? tok.slice(1) : tok;
    const byId = bots.find((b) => b.id === clean);
    if (byId) return byId.id;
    const byHandle = bots.find((b) => b.handle.toLowerCase() === clean.toLowerCase());
    if (byHandle) return byHandle.id;
    return clean;
  });
}

function parseCollabArgs(rawSubArgv: readonly string[]) {
  try {
    return parseArgs({
      args: [...rawSubArgv],
      allowPositionals: true,
      strict: true,
      options: {
        goal: { type: "string" },
        agents: { type: "string" },
        bots: { type: "string" },
        recipe: { type: "string" },
        "max-rounds": { type: "string" },
        "max-cost": { type: "string" },
        "allow-homogeneous": { type: "boolean", default: false },
        "auto-start": { type: "boolean", default: false },
        space: { type: "string" },
        url: { type: "string" },
        "data-dir": { type: "string" },
        "token-file": { type: "string" },
        "allow-insecure-http": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid collab arguments");
  }
}

/**
 * Handles `silan collab start|status|list|resume|cancel` strictly via Node.js built-in `node:util` `parseArgs`.
 */
export async function handleCollabCommand(
  ctx: CommandContext,
  rawAfterCollab: readonly string[],
): Promise<CommandOutput> {
  const { values, positionals } = parseCollabArgs(rawAfterCollab);
  const sub = positionals[0];
  if (!sub || values.help) {
    return { data: { usage: COLLAB_USAGE }, text: `${COLLAB_USAGE}\n` };
  }

  const client = ctx.getClient();

  if (sub === "start") {
    const spaceRef = positionals[1] ?? values.space;
    const goal = values.goal?.trim();
    const agentsRaw = values.agents ?? values.bots;
    if (!spaceRef || !goal || !agentsRaw) {
      throw new CliUsageError(COLLAB_USAGE);
    }
    const space = await resolveSpaceByIdOrName(client, spaceRef);
    const botIds = await resolveAgentIds(client, agentsRaw);

    const maxRounds = values["max-rounds"] !== undefined ? Number(values["max-rounds"]) : 4;
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 12) {
      throw new CliUsageError("InvalidFlag: --max-rounds must be an integer between 1 and 12");
    }
    const maxCostUsd = values["max-cost"] !== undefined ? Number(values["max-cost"]) : undefined;
    if (
      maxCostUsd !== undefined &&
      (!Number.isFinite(maxCostUsd) ||
        maxCostUsd < EXPLICIT_TURN_SPEND_CAP_MIN_USD ||
        maxCostUsd > EXPLICIT_TURN_SPEND_CAP_MAX_USD)
    ) {
      throw new CliUsageError(
        `InvalidFlag: --max-cost must be a positive number between ${EXPLICIT_TURN_SPEND_CAP_MIN_USD} and ${EXPLICIT_TURN_SPEND_CAP_MAX_USD}`,
      );
    }

    const res = await client.requestJson<{
      run: CollaborationRun;
      participants: CollaborationParticipant[];
      summary: CollaborationSummary;
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/collaborations`, {
      goal,
      ...(values.recipe ? { recipeTag: values.recipe } : {}),
      participants: botIds.map((botId) => ({ botId })),
      allowHomogeneousOverride: values["allow-homogeneous"] === true,
      maxRounds,
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
      autoStart: values["auto-start"] === true,
    });

    return {
      data: res,
      text: formatKeyValues([
        ["协作 ID", res.run.id],
        ["Space", `${space.name} (${space.id})`],
        ["状态", `${res.run.displayStatus} (${res.run.status})`],
        ["目标", res.run.goal],
        ["流程标签", res.run.recipeTag ?? "-"],
        ["协作者", res.participants.map((p) => `${p.roleLabel} (${p.harness}:${p.provider}/${p.modelId})`).join(", ")],
        ["预算上限", `$${res.run.maxCostUsd.toFixed(2)} / ${res.run.maxRounds} 轮`],
      ]),
    };
  }

  if (sub === "list") {
    const spaceRef = positionals[1] ?? values.space;
    if (!spaceRef) throw new CliUsageError("Usage: silan collab list <space>");
    const space = await resolveSpaceByIdOrName(client, spaceRef);
    const res = await client.requestJson<{
      collaborations: Array<{ run: CollaborationRun; participants: CollaborationParticipant[]; summary: CollaborationSummary }>;
    }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/collaborations`);

    if (res.collaborations.length === 0) {
      return { data: res, text: "当前 Space 暂无协作记录。\n" };
    }
    return {
      data: res,
      text: formatTable(
        ["RUN_ID", "状态", "轮次", "证据", "花费", "目标"],
        res.collaborations.map((c) => [
          c.run.id,
          `${c.run.displayStatus} (${c.run.status})`,
          `${c.run.currentRound}/${c.run.maxRounds}`,
          String(c.summary.acceptedEvidenceCount),
          `$${c.run.spentUsd.toFixed(4)}`,
          c.run.goal.slice(0, 60),
        ]),
      ),
    };
  }

  if (sub === "status") {
    const runId = positionals[1];
    if (!runId) throw new CliUsageError("Usage: silan collab status <runId>");
    const res = await client.requestJson<{
      run: CollaborationRun;
      participants: CollaborationParticipant[];
      rounds: CollaborationRound[];
      summary: CollaborationSummary;
    }>("GET", `/api/collaborations/${encodeURIComponent(runId)}`);

    const header = formatKeyValues([
      ["协作 ID", res.run.id],
      ["状态", `${res.run.displayStatus} (${res.run.status})`],
      ["轮次 / 预算", `${res.run.currentRound}/${res.run.maxRounds} | $${res.run.spentUsd.toFixed(4)}/$${res.run.maxCostUsd.toFixed(2)}`],
      ["已验证证据数", res.summary.acceptedEvidenceCount],
      ["共识摘要", res.summary.consensusSummary ?? "-"],
      ["待确认提示", res.summary.nextHumanDecision ?? "-"],
    ]);
    if (res.rounds.length === 0) return { data: res, text: header };
    const table = formatTable(
      ["轮次", "协作者", "立场", "证据门禁", "摘要"],
      res.rounds.map((r) => [
        String(r.roundIndex),
        r.speaker.botName ?? r.botId,
        r.position,
        r.evidenceAccepted ? "已验证" : `拒绝(${r.rejectionReason ?? "unknown"})`,
        r.summary.slice(0, 60),
      ]),
    );
    return { data: res, text: `${header}\n${table}` };
  }

  if (sub === "resume") {
    const runId = positionals[1];
    if (!runId) throw new CliUsageError("Usage: silan collab resume <runId>");
    const res = await client.requestJson<{ run: CollaborationRun; summary: CollaborationSummary }>(
      "POST",
      `/api/collaborations/${encodeURIComponent(runId)}/resume`,
      {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["协作 ID", res.run.id],
        ["状态", `${res.run.displayStatus} (${res.run.status})`],
        ["已恢复轮次", `${res.run.currentRound}/${res.run.maxRounds}`],
      ]),
    };
  }

  if (sub === "cancel") {
    const runId = positionals[1];
    if (!runId) throw new CliUsageError("Usage: silan collab cancel <runId>");
    const res = await client.requestJson<{ run: CollaborationRun; summary: CollaborationSummary }>(
      "POST",
      `/api/collaborations/${encodeURIComponent(runId)}/cancel`,
      {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["协作 ID", res.run.id],
        ["状态", `${res.run.displayStatus} (${res.run.status})`],
      ]),
    };
  }

  throw new CliUsageError(`UnknownCollabSubcommand: '${sub}'\n${COLLAB_USAGE}`);
}

/** Fetches calm collaboration summary lines for `silan brief <space>` (active, paused_recoverable, or stalled). */
export async function collectBriefCollaborationSummaries(
  client: DaemonClient,
  spaceId: string,
): Promise<{ summaries: CollaborationSummary[]; lines: string[] }> {
  try {
    const res = await client.requestJson<{
      collaborations: Array<{ run: CollaborationRun; summary: CollaborationSummary }>;
    }>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/collaborations`);
    const relevant = res.collaborations
      .filter((c) =>
        c.run.status === "planned" ||
        c.run.status === "running" ||
        c.run.status === "paused_recoverable" ||
        c.run.status === "stalled_no_new_evidence",
      )
      .map((c) => c.summary);
    const lines = relevant.map(
      (s) =>
        `${s.runId} [${s.displayStatus}/${s.status}] ${s.currentRound}/${s.maxRounds}轮 (证据=${s.acceptedEvidenceCount}): ${s.goal.slice(0, 72)}${s.nextHumanDecision ? ` — ${s.nextHumanDecision}` : ""}`,
    );
    return { summaries: relevant, lines };
  } catch (err) {
    if (err instanceof DaemonApiError && (err.status === 404 || err.status === 410)) {
      return { summaries: [], lines: [] };
    }
    throw err;
  }
}
