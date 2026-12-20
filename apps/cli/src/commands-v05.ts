import { parseArgs } from "node:util";
import { CliUsageError } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";

function parseV05Args(
  rawArgs: readonly string[],
  options: Record<string, { type: "string" | "boolean"; short?: string; multiple?: boolean }>,
): { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] } {
  try {
    const res = parseArgs({
      args: [...rawArgs],
      options,
      allowPositionals: true,
      strict: false,
    });
    return {
      values: res.values as Record<string, string | boolean | string[] | undefined>,
      positionals: res.positionals,
    };
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid CLI arguments");
  }
}

function asStr(v: string | boolean | string[] | undefined): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

/**
 * Thin `silan playbook v2` CLI handler using built-in `node:util` `parseArgs` (`F-07.02`).
 * Subcommands: `list`, `runs`, `reflect`, `approve`.
 */
export async function handlePlaybookV2Command(
  ctx: CommandContext,
  rawArgs: readonly string[],
): Promise<CommandOutput> {
  const { values, positionals } = parseV05Args(rawArgs, {
    space: { type: "string", short: "s" },
    playbook: { type: "string" },
    proposal: { type: "string" },
    all: { type: "boolean" },
    url: { type: "string" },
    "data-dir": { type: "string" },
    "token-file": { type: "string" },
    json: { type: "boolean" },
  });
  const sub = positionals[0] ?? "list";
  const spaceId = asStr(values.space) ?? asStr(ctx.parsed.flags.get("space")?.[0]) ?? asStr(ctx.parsed.flags.get("s")?.[0]);
  if (!spaceId) throw new CliUsageError("Usage: silan playbook v2 <list|runs|reflect|approve> --space <spaceId>");

  if (sub === "list") {
    const qs = values.all ? "?allVersions=true" : "";
    const data = await ctx.getClient().requestJson<{ playbooks: Array<{ id: string; slug: string; name: string; version: number; status: string }> }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2${qs}`,
    );
    const lines =
      data.playbooks.length === 0
        ? ["No v2 playbooks in this Space."]
        : data.playbooks.map((p) => `- ${p.id} (${p.slug} v${p.version} [${p.status}]): ${p.name}`);
    return { data, text: lines.join("\n") };
  }

  if (sub === "runs") {
    const pbId = asStr(values.playbook) ?? positionals[1];
    if (!pbId) throw new CliUsageError("Usage: silan playbook v2 runs <playbookId> --space <spaceId>");
    const data = await ctx.getClient().requestJson<{ runs: Array<{ id: string; playbookVersion: number; status: string; humanActiveMs: number; interventionCount: number }> }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(pbId)}/runs`,
    );
    const lines = data.runs.map(
      (r) => `- ${r.id} (v${r.playbookVersion}) status=${r.status} humanMs=${r.humanActiveMs} interventions=${r.interventionCount}`,
    );
    return { data, text: lines.join("\n") || "No runs recorded." };
  }

  if (sub === "reflect") {
    const pbId = asStr(values.playbook) ?? positionals[1];
    if (!pbId) throw new CliUsageError("Usage: silan playbook v2 reflect <playbookId> --space <spaceId>");
    const data = await ctx.getClient().requestJson<{ proposal: { id: string; baseVersion: number; rationale: string; patchOps: unknown[] } | null }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(pbId)}/reflect`,
      {},
    );
    return {
      data,
      text: data.proposal
        ? `Created proposal ${data.proposal.id} (base v${data.proposal.baseVersion}, ${data.proposal.patchOps.length} patch op(s)): ${data.proposal.rationale}`
        : "No recurring friction threshold crossed; no proposal emitted.",
    };
  }

  if (sub === "approve") {
    const pbId = asStr(values.playbook) ?? positionals[1];
    const proposalId = asStr(values.proposal) ?? positionals[2];
    if (!pbId || !proposalId) {
      throw new CliUsageError("Usage: silan playbook v2 approve <playbookId> <proposalId> --space <spaceId>");
    }
    const data = await ctx.getClient().requestJson<{ publishedPlaybook?: { id: string; version: number }; proposal: { id: string; status: string } }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(pbId)}/proposals/${encodeURIComponent(proposalId)}/approve`,
      {},
    );
    return {
      data,
      text: data.publishedPlaybook
        ? `Published immutable Playbook ${data.publishedPlaybook.id} (v${data.publishedPlaybook.version})`
        : `Resolved proposal ${data.proposal.id} (${data.proposal.status})`,
    };
  }

  throw new CliUsageError(`Unknown 'playbook v2' subcommand '${sub}'. Use: list | runs | reflect | approve`);
}

/**
 * Thin `silan shared-space` CLI handler using built-in `node:util` `parseArgs` (`F-07.03`).
 * Subcommands: `list`, `create`, `show`, `invite`, `evict`, `promote-host`, `pull`, `forget`.
 */
export async function handleSharedSpaceCommand(
  ctx: CommandContext,
  rawArgs: readonly string[],
): Promise<CommandOutput> {
  const { values, positionals } = parseV05Args(rawArgs, {
    id: { type: "string" },
    name: { type: "string" },
    "display-name": { type: "string" },
    relay: { type: "string" },
    "pub-id": { type: "string" },
    reason: { type: "string" },
    ttl: { type: "string" },
    url: { type: "string" },
    "data-dir": { type: "string" },
    "token-file": { type: "string" },
    json: { type: "boolean" },
  });
  const sub = positionals[0] ?? "list";

  if (sub === "list") {
    const data = await ctx.getClient().requestJson<{ sharedSpaces: Array<{ spaceId: string; name: string; keyEpoch: number; status: string; members: unknown[] }> }>(
      "GET",
      "/api/shared-spaces",
    );
    const lines =
      data.sharedSpaces.length === 0
        ? ["No Shared Spaces configured."]
        : data.sharedSpaces.map((s) => `- ${s.spaceId} (${s.name}) epoch=${s.keyEpoch} members=${s.members.length} status=${s.status}`);
    return { data, text: lines.join("\n") };
  }

  if (sub === "create") {
    const name = asStr(values.name) ?? positionals[1];
    if (!name) throw new CliUsageError("Usage: silan shared-space create <name> [--id <spaceId>] [--relay <url>]");
    const data = await ctx.getClient().requestJson<{ sharedSpace: { spaceId: string; compartmentId: string; keyEpoch: number } }>(
      "POST",
      "/api/shared-spaces",
      {
        ...(asStr(values.id) ? { spaceId: asStr(values.id) } : {}),
        name,
        displayName: asStr(values["display-name"]) ?? "Host",
        ...(asStr(values.relay) ? { relayUrl: asStr(values.relay) } : {}),
      },
    );
    return {
      data,
      text: `Created Shared Space ${data.sharedSpace.spaceId} (${data.sharedSpace.compartmentId}, epoch ${data.sharedSpace.keyEpoch})`,
    };
  }

  if (sub === "show") {
    const id = asStr(values.id) ?? positionals[1];
    if (!id) throw new CliUsageError("Usage: silan shared-space show <spaceId>");
    const data = await ctx.getClient().requestJson<{ sharedSpace: { spaceId: string; name: string; hostPubId: string; keyEpoch: number; members: unknown[] }; records: unknown[] }>(
      "GET",
      `/api/shared-spaces/${encodeURIComponent(id)}`,
    );
    return {
      data,
      text: `${data.sharedSpace.spaceId} (${data.sharedSpace.name}) host=${data.sharedSpace.hostPubId} epoch=${data.sharedSpace.keyEpoch} members=${data.sharedSpace.members.length} records=${data.records.length}`,
    };
  }

  if (sub === "invite") {
    const id = asStr(values.id) ?? positionals[1];
    if (!id) throw new CliUsageError("Usage: silan shared-space invite <spaceId> [--ttl <seconds>]");
    const ttl = asStr(values.ttl) ? Number(asStr(values.ttl)) : 300;
    const data = await ctx.getClient().requestJson<{ inviteId: string; inviteToken: string; expiresAtMs: number }>(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(id)}/invites`,
      { ttlSeconds: Number.isFinite(ttl) ? ttl : 300 },
    );
    return { data, text: `Invite ${data.inviteId}: token=${data.inviteToken}` };
  }

  if (sub === "evict") {
    const id = asStr(values.id) ?? positionals[1];
    const pubId = asStr(values["pub-id"]) ?? positionals[2];
    if (!id || !pubId) throw new CliUsageError("Usage: silan shared-space evict <spaceId> <memberPubId>");
    const data = await ctx.getClient().requestJson<{ keyEpoch: number; honestEvictionDisclosure: string }>(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(id)}/evict`,
      { pubId, ...(asStr(values.reason) ? { reason: asStr(values.reason) } : {}) },
    );
    return { data, text: `Evicted ${pubId}; rotated keyEpoch=${data.keyEpoch}. ${data.honestEvictionDisclosure}` };
  }

  if (sub === "promote-host") {
    const id = asStr(values.id) ?? positionals[1];
    if (!id) throw new CliUsageError("Usage: silan shared-space promote-host <spaceId> [--pub-id <newHostPubId>]");
    const data = await ctx.getClient().requestJson<{ sharedSpace: { hostPubId: string; keyEpoch: number } }>(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(id)}/promote-host`,
      { ...(asStr(values["pub-id"]) ? { newHostPubId: asStr(values["pub-id"]) } : {}), ...(asStr(values.reason) ? { reason: asStr(values.reason) } : {}) },
    );
    return { data, text: `Host promoted to ${data.sharedSpace.hostPubId} (keyEpoch=${data.sharedSpace.keyEpoch})` };
  }

  if (sub === "pull") {
    const id = asStr(values.id) ?? positionals[1];
    if (!id) throw new CliUsageError("Usage: silan shared-space pull <spaceId>");
    const data = await ctx.getClient().requestJson<{ pulled: number; ingested: number; resumeStatus: string }>(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(id)}/sync/pull`,
      {},
    );
    return { data, text: `Pulled ${data.pulled} envelope(s), ingested ${data.ingested}, resume=${data.resumeStatus}` };
  }

  if (sub === "forget") {
    const id = asStr(values.id) ?? positionals[1];
    if (!id) throw new CliUsageError("Usage: silan shared-space forget <spaceId>");
    const data = await ctx.getClient().requestJson<{ receipt: { localPurgeStatus: string; acknowledgedPeerPurges: string[]; pendingOfflinePeers: string[]; honestForgetDisclosure: string } }>(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(id)}/forget`,
      {},
    );
    return {
      data,
      text: `Forget ${id}: local=${data.receipt.localPurgeStatus} acked=${data.receipt.acknowledgedPeerPurges.length} pending=${data.receipt.pendingOfflinePeers.length}. ${data.receipt.honestForgetDisclosure}`,
    };
  }

  throw new CliUsageError(`Unknown 'shared-space' subcommand '${sub}'. Use: list|create|show|invite|evict|promote-host|pull|forget`);
}
