import { parseArgs } from "node:util";
import { CliUsageError } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";

export interface RemoteGateReceiptDto {
  readonly receiptId: string;
  readonly spaceId: string;
  readonly repoPath: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly headSha: string;
  readonly targetHeadShaAtVerify: string;
  readonly commandDigest: string;
  readonly passed: boolean;
  readonly verifiedAtMs: number;
  readonly executorKind: "remote_node" | "local_bwrap";
  readonly nodeId: string | null;
  readonly receiptDigestSha256: string;
  readonly summary?: string;
}

export interface RemoteGateCommandResponse {
  readonly ok: boolean;
  readonly receipt: RemoteGateReceiptDto;
  readonly delivery: string;
}

export interface RecipeMergeCommandResponse {
  readonly ok: boolean;
  readonly merged: boolean;
  readonly mergeId: string;
  readonly spaceId: string;
  readonly repoPath: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly previousTargetSha: string;
  readonly headSha: string;
  readonly receiptId: string;
  readonly executorKind: "remote_node" | "local_bwrap";
  readonly nodeId: string | null;
  readonly mergedAtMs: number;
}

type ParseOptMap = Record<string, { type: "string" | "boolean"; short?: string; multiple?: boolean }>;
const COMMON_OPTS: ParseOptMap = {
  space: { type: "string", short: "s" },
  repo: { type: "string" },
  source: { type: "string" },
  target: { type: "string" },
  url: { type: "string" },
  "data-dir": { type: "string" },
  "token-file": { type: "string" },
  json: { type: "boolean" },
};

function parseRemoteGateArgs(rawArgs: readonly string[], extra: ParseOptMap) {
  try {
    const res = parseArgs({ args: [...rawArgs], options: { ...COMMON_OPTS, ...extra }, allowPositionals: true, strict: false });
    return { values: res.values as Record<string, string | boolean | string[] | undefined>, positionals: res.positionals };
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid CLI arguments");
  }
}

const asStr = (v: string | boolean | string[] | undefined): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;

const resolveSpaceId = (ctx: CommandContext, v: string | boolean | string[] | undefined): string | undefined =>
  asStr(v) ?? asStr(ctx.parsed.flags.get("space")?.[0]) ?? asStr(ctx.parsed.flags.get("s")?.[0]);

/** CLI handler for `silan remote-gate` -> `POST /api/spaces/:spaceId/recipes/remote-gate` (`--json` supported). */
export async function runRemoteGateCommand(ctx: CommandContext, rawArgs: readonly string[]): Promise<CommandOutput> {
  const { values, positionals } = parseRemoteGateArgs(rawArgs, {
    gate: { type: "string" },
    node: { type: "string" },
    recipe: { type: "string" },
    cmd: { type: "string", multiple: true },
    executor: { type: "string" },
    "allow-local-fallback": { type: "boolean" },
    "timeout-ms": { type: "string" },
  });

  const spaceId = resolveSpaceId(ctx, values.space);
  const sourceBranch = asStr(values.source) ?? positionals[0];
  const targetBranch = asStr(values.target) ?? "main";
  if (!spaceId || !sourceBranch) {
    throw new CliUsageError(
      "Usage: silan remote-gate --space <spaceId> --source <branch> [--target <main>] [--repo <dir>] [--gate <id>|--node <id>] [--recipe <id>|--cmd <tok>...] [--executor remote_node|local_bwrap] [--allow-local-fallback] [--json]",
    );
  }
  const executorKind = asStr(values.executor);
  if (executorKind && executorKind !== "remote_node" && executorKind !== "local_bwrap") {
    throw new CliUsageError("InvalidExecutorKind: --executor must be 'remote_node' or 'local_bwrap'");
  }
  const cmdTokens = Array.isArray(values.cmd) ? values.cmd.filter((s) => s.length > 0) : [];
  const rawTimeout = asStr(values["timeout-ms"]);
  if (rawTimeout !== undefined && !/^\d+$/.test(rawTimeout)) {
    throw new CliUsageError("InvalidTimeoutMs: --timeout-ms must be an integer");
  }

  const body: Record<string, unknown> = {
    sourceBranch,
    targetBranch,
    ...(asStr(values.repo) ? { repoPath: asStr(values.repo) } : {}),
    ...(asStr(values.gate) ? { gateId: asStr(values.gate) } : {}),
    ...(asStr(values.node) ? { nodeId: asStr(values.node) } : {}),
    ...(asStr(values.recipe) ? { recipeId: asStr(values.recipe) } : {}),
    ...(cmdTokens.length > 0 ? { commandArgv: cmdTokens } : {}),
    ...(executorKind ? { executorKind } : {}),
    ...(values["allow-local-fallback"] === true ? { allowLocalFallback: true } : {}),
    ...(rawTimeout !== undefined ? { timeoutMs: Number(rawTimeout) } : {}),
  };

  const data = await ctx.getClient().requestJson<RemoteGateCommandResponse>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/recipes/remote-gate`,
    body,
  );
  const r = data.receipt;
  const text = `Remote gate ${r.passed ? "PASSED" : "FAILED"} (${r.receiptId})\n  space=${r.spaceId} executor=${r.executorKind}${r.nodeId ? ` node=${r.nodeId}` : ""}\n  branches=${r.sourceBranch} -> ${r.targetBranch} headSha=${r.headSha}\n`;
  return { data, text };
}

/** CLI handler for `silan recipe-merge` -> `POST /api/spaces/:spaceId/recipes/merge` (`--json` supported). */
export async function runRecipeMergeCommand(ctx: CommandContext, rawArgs: readonly string[]): Promise<CommandOutput> {
  const { values, positionals } = parseRemoteGateArgs(rawArgs, {
    receipt: { type: "string" },
    "head-sha": { type: "string" },
  });

  const spaceId = resolveSpaceId(ctx, values.space);
  const receiptId = asStr(values.receipt) ?? positionals[0];
  if (!spaceId || !receiptId) {
    throw new CliUsageError(
      "Usage: silan recipe-merge --space <spaceId> --receipt <receiptId> [--repo <dir>] [--source <branch>] [--target <branch>] [--head-sha <sha>] [--json]",
    );
  }
  const body: Record<string, unknown> = {
    receiptId,
    ...(asStr(values.repo) ? { repoPath: asStr(values.repo) } : {}),
    ...(asStr(values.source) ? { sourceBranch: asStr(values.source) } : {}),
    ...(asStr(values.target) ? { targetBranch: asStr(values.target) } : {}),
    ...(asStr(values["head-sha"]) ? { headSha: asStr(values["head-sha"]) } : {}),
  };

  const data = await ctx.getClient().requestJson<RecipeMergeCommandResponse>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/recipes/merge`,
    body,
  );
  const text = `Merged ${data.sourceBranch} -> ${data.targetBranch} (--ff-only) [${data.mergeId}]\n  headSha=${data.headSha} receipt=${data.receiptId} executor=${data.executorKind}\n`;
  return { data, text };
}
