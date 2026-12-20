import { parseArgs } from "node:util";
import type { CapabilityCell, PlanRun, PlanStep, Space } from "../../../packages/contracts/src/index.ts";
import { CliUsageError } from "./argv.ts";
import { DaemonApiError, type DaemonClient } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const PLAN_USAGE = [
  "Usage:",
  "  silan plan create <space> --goal \"...\" [--steps '<json>'] [--assumptions '<json>'] [--edges '<json>'] [--max-replans 5]",
  "  silan plan list <space>",
  "  silan plan show <runId>",
  "  silan plan falsify <runId> <assumptionId> --reason \"...\"",
  "  silan plan replan <runId> --steps '<json>' [--edges '<json>'] [--assumptions '<json>']",
  "  silan plan reground <runId> [--reason \"...\"] [--confirm-compensating]",
].join("\n");

const TRUST_USAGE = [
  "Usage:",
  "  silan trust list <space>",
  "  silan trust show <cellId>",
  "  silan trust freeze <cellId> [--unfreeze]",
  "  silan trust revoke <cellId> [--reason \"...\"]",
  "  silan trust reset <cellId>",
].join("\n");

async function resolveSpaceRef(client: DaemonClient, spaceRef: string): Promise<Space> {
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

function parseJsonFlag<T>(raw: string | undefined, flagName: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new CliUsageError(`InvalidJsonFlag: --${flagName} must be valid JSON`);
  }
}

export async function handlePlanCommand(ctx: CommandContext, rawAfterPlan: readonly string[]): Promise<CommandOutput> {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: [...rawAfterPlan],
      allowPositionals: true,
      strict: true,
      options: {
        goal: { type: "string" },
        steps: { type: "string" },
        assumptions: { type: "string" },
        edges: { type: "string" },
        reason: { type: "string" },
        "max-replans": { type: "string" },
        "confirm-compensating": { type: "boolean", default: false },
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
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid plan arguments");
  }

  const { values, positionals } = parsedArgs;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: PLAN_USAGE }, text: `${PLAN_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "create") {
    const spaceRef = positionals[1] ?? values.space;
    const goal = values.goal?.trim();
    if (!spaceRef || !goal) throw new CliUsageError(PLAN_USAGE);
    const space = await resolveSpaceRef(client, spaceRef);
    const steps = parseJsonFlag<Array<Record<string, unknown>>>(values.steps, "steps", [
      { id: "step_1", title: goal, actionKind: "inspect", effectClass: "pure_read", assumptionIds: [] },
    ]);
    const assumptions = parseJsonFlag<Array<Record<string, unknown>>>(values.assumptions, "assumptions", []);
    const edges = parseJsonFlag<Array<Record<string, unknown>>>(values.edges, "edges", []);
    const maxReplans = values["max-replans"] ? Number(values["max-replans"]) : 5;
    const res = await client.requestJson<{ run: PlanRun; steps: PlanStep[] }>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/plans`,
      { goal, steps, assumptions, edges, maxReplans },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Plan ID", res.run.id],
        ["Space", `${space.name} (${space.id})`],
        ["Status", res.run.status],
        ["Steps", String(res.steps.length)],
        ["Goal", res.run.goal],
      ]),
    };
  }

  if (sub === "list") {
    const spaceRef = positionals[1] ?? values.space;
    if (!spaceRef) throw new CliUsageError("Usage: silan plan list <space>");
    const space = await resolveSpaceRef(client, spaceRef);
    const res = await client.requestJson<{ plans: PlanRun[] }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/plans`);
    return {
      data: res,
      text: formatTable(
        ["ID", "Status", "Replans", "Epoch", "Goal"],
        res.plans.map((p) => [p.id, p.status, `${p.replanCount}/${p.maxReplans}`, String(p.authorityEpoch), p.goal]),
      ),
    };
  }

  if (sub === "show") {
    const runId = positionals[1];
    if (!runId) throw new CliUsageError("Usage: silan plan show <runId>");
    const res = await client.requestJson<{ run: PlanRun; steps: PlanStep[] }>("GET", `/api/plans/${encodeURIComponent(runId)}`);
    return {
      data: res,
      text:
        formatKeyValues([
          ["Plan ID", res.run.id],
          ["Status", res.run.status],
          ["Epoch", String(res.run.authorityEpoch)],
          ["Replans", `${res.run.replanCount}/${res.run.maxReplans}`],
          ["Goal", res.run.goal],
        ]) +
        "\n" +
        formatTable(
          ["Step", "Status", "Rev", "Runs", "Class", "Title"],
          res.steps.map((s) => [s.id, s.status, String(s.revision), String(s.executionCount), s.effectClass, s.title]),
        ),
    };
  }

  if (sub === "falsify") {
    const runId = positionals[1];
    const assumptionId = positionals[2];
    const reason = values.reason?.trim();
    if (!runId || !assumptionId || !reason) throw new CliUsageError("Usage: silan plan falsify <runId> <assumptionId> --reason \"...\"");
    const res = await client.requestJson<Record<string, unknown>>(
      "POST",
      `/api/plans/${encodeURIComponent(runId)}/assumptions/${encodeURIComponent(assumptionId)}/falsify`,
      { reason },
    );
    return { data: res, text: `Falsified assumption ${assumptionId} in plan ${runId}\n` };
  }

  if (sub === "replan") {
    const runId = positionals[1];
    if (!runId || !values.steps) throw new CliUsageError("Usage: silan plan replan <runId> --steps '<json>' [--edges '<json>']");
    const replacementSteps = parseJsonFlag<Array<Record<string, unknown>>>(values.steps, "steps", []);
    const edges = parseJsonFlag<Array<Record<string, unknown>>>(values.edges, "edges", []);
    const newAssumptions = parseJsonFlag<Array<Record<string, unknown>>>(values.assumptions, "assumptions", []);
    const res = await client.requestJson<{ run: PlanRun }>("POST", `/api/plans/${encodeURIComponent(runId)}/replan`, {
      replacementSteps,
      edges,
      newAssumptions,
    });
    return { data: res, text: `Replanned ${runId} (replanCount=${res.run.replanCount}, status=${res.run.status})\n` };
  }

  if (sub === "reground") {
    const runId = positionals[1];
    if (!runId) throw new CliUsageError("Usage: silan plan reground <runId> [--reason \"...\"] [--confirm-compensating]");
    const res = await client.requestJson<{ run: PlanRun; authorityEpoch: number }>(
      "POST",
      `/api/plans/${encodeURIComponent(runId)}/reground`,
      { ...(values.reason ? { reason: values.reason } : {}), confirmCompensatingAction: values["confirm-compensating"] === true },
    );
    return { data: res, text: `Re-grounded plan ${runId} at authorityEpoch=${res.authorityEpoch} (status=${res.run.status})\n` };
  }

  throw new CliUsageError(PLAN_USAGE);
}

export async function handleTrustCommand(ctx: CommandContext, rawAfterTrust: readonly string[]): Promise<CommandOutput> {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: [...rawAfterTrust],
      allowPositionals: true,
      strict: true,
      options: {
        unfreeze: { type: "boolean", default: false },
        reason: { type: "string" },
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
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid trust arguments");
  }

  const { values, positionals } = parsedArgs;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: TRUST_USAGE }, text: `${TRUST_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "list") {
    const spaceRef = positionals[1] ?? values.space;
    if (!spaceRef) throw new CliUsageError("Usage: silan trust list <space>");
    const space = await resolveSpaceRef(client, spaceRef);
    const res = await client.requestJson<{ cells: CapabilityCell[] }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/trust-cells`);
    return {
      data: res,
      text: formatTable(
        ["Cell ID", "State", "Progress", "Actor", "Action", "Scope"],
        res.cells.map((c) => [c.id, c.state, `${c.consecutiveConfirmations}/${c.requiredConfirmations}`, c.actorScope, c.actionClass, c.targetScope]),
      ),
    };
  }

  if (sub === "show") {
    const cellId = positionals[1];
    if (!cellId) throw new CliUsageError("Usage: silan trust show <cellId>");
    const res = await client.requestJson<{ cell: CapabilityCell }>("GET", `/api/trust-cells/${encodeURIComponent(cellId)}`);
    return {
      data: res,
      text: formatKeyValues([
        ["Cell ID", res.cell.id],
        ["State", res.cell.state],
        ["Confirmations", `${res.cell.consecutiveConfirmations}/${res.cell.requiredConfirmations}`],
        ["Overturns", String(res.cell.totalOverturns)],
        ["Action", res.cell.actionClass],
        ["Scope", res.cell.targetScope],
        ["Epoch", String(res.cell.authorityEpoch)],
      ]),
    };
  }

  if (sub === "freeze" || sub === "revoke" || sub === "reset") {
    const cellId = positionals[1];
    if (!cellId) throw new CliUsageError(`Usage: silan trust ${sub} <cellId>`);
    const body =
      sub === "freeze"
        ? { unfreeze: values.unfreeze === true }
        : sub === "revoke" && values.reason
          ? { reason: values.reason }
          : undefined;
    const res = await client.requestJson<{ cell: CapabilityCell }>(
      "POST",
      `/api/trust-cells/${encodeURIComponent(cellId)}/${sub}`,
      body,
    );
    return { data: res, text: `Trust cell ${cellId} -> ${res.cell.state}\n` };
  }

  throw new CliUsageError(TRUST_USAGE);
}
