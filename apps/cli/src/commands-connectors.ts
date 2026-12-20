import { parseArgs } from "node:util";
import type { ConnectorAccount, ConnectorDraft, ConnectorItem } from "../../../packages/contracts/src/index.ts";
import { CliUsageError } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const MAIL_USAGE = [
  "Usage:",
  "  silan mail accounts [--space <id>]",
  "  silan mail sync <spaceId> <accountId> [--mailbox <name>] [--max <n>]",
  "  silan mail list <spaceId> <accountId> [--limit <n>]",
  "  silan mail draft <spaceId> <accountId> --to <a,b> --subject <s> --text <t> [--draft-id <id>]",
  "  silan mail stage <spaceId> <accountId> --to <a,b> --subject <s> --text <t> [--draft-id <id>]",
  "  silan mail dispatch <spaceId> <accountId> --draft <draftId> --effect <effectId>",
].join("\n");

const CAL_USAGE = [
  "Usage:",
  "  silan cal accounts [--space <id>]",
  "  silan cal sync <spaceId> <accountId> [--calendar-url <url>]",
  "  silan cal list <spaceId> <accountId> [--limit <n>]",
  "  silan cal draft <spaceId> <accountId> --kind <calendar_create|calendar_update|calendar_delete> [--summary <s>] [--start <iso>] [--end <iso>] [--object-url <url>] [--etag <e>]",
  "  silan cal stage <spaceId> <accountId> --kind <calendar_create|calendar_update|calendar_delete> [--summary <s>] [--start <iso>] [--end <iso>] [--object-url <url>] [--etag <e>]",
  "  silan cal dispatch <spaceId> <accountId> --draft <draftId> --effect <effectId>",
].join("\n");

const GLOBAL_OPTS = {
  url: { type: "string" as const },
  "data-dir": { type: "string" as const },
  "token-file": { type: "string" as const },
  "allow-insecure-http": { type: "boolean" as const },
  json: { type: "boolean" as const },
  help: { type: "boolean" as const, short: "h" as const },
};

/** Handles `silan mail accounts|sync|list|draft|stage|dispatch` strictly via `node:util` `parseArgs`. */
export async function handleMailCommand(ctx: CommandContext, rawAfter: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfter],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_OPTS,
        space: { type: "string" },
        mailbox: { type: "string" },
        max: { type: "string" },
        limit: { type: "string" },
        to: { type: "string" },
        cc: { type: "string" },
        subject: { type: "string" },
        text: { type: "string" },
        "draft-id": { type: "string" },
        draft: { type: "string" },
        effect: { type: "string" },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid mail arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: MAIL_USAGE }, text: `${MAIL_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "accounts") {
    const qs = values.space ? `?spaceId=${encodeURIComponent(values.space)}` : "";
    const res = await client.requestJson<{ accounts: ConnectorAccount[] }>("GET", `/api/connectors/accounts${qs}`);
    const mailAccounts = res.accounts.filter((a) => a.kind === "email_imap_smtp");
    return {
      data: { accounts: mailAccounts },
      text: formatTable(
        ["ID", "Space", "名称", "邮箱地址", "认证", "状态"],
        mailAccounts.map((a) => [a.id, a.spaceId, a.label, a.accountAddress, a.authMode, a.status]),
      ),
    };
  }

  const spaceId = positionals[1] ?? values.space;
  const accountId = positionals[2];
  if (!spaceId || !accountId) throw new CliUsageError(MAIL_USAGE);

  if (sub === "sync") {
    const body: Record<string, unknown> = {};
    if (values.mailbox) body.resourceKey = values.mailbox;
    if (values.max) body.maxItems = Number(values.max);
    const res = await client.requestJson<{ items: ConnectorItem[]; uidValidityReset: boolean }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/sync`,
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["账号", accountId],
        ["同步邮件数", String(res.items.length)],
        ["UIDVALIDITY 重置", res.uidValidityReset ? "是" : "否"],
      ]),
    };
  }

  if (sub === "list") {
    const qs = values.limit ? `?limit=${encodeURIComponent(values.limit)}` : "";
    const res = await client.requestJson<{ items: ConnectorItem[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/items${qs}`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "UID", "摘要"],
        res.items.map((i) => [i.id, i.remoteUid, i.summaryText.slice(0, 72)]),
      ),
    };
  }

  if (sub === "draft" || sub === "stage") {
    if (!values.to || values.subject === undefined) throw new CliUsageError(MAIL_USAGE);
    const to = values.to.split(",").map((s) => s.trim()).filter(Boolean);
    const cc = values.cc ? values.cc.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const payload = {
      ...(values["draft-id"] ? { draftId: values["draft-id"] } : {}),
      draftKind: "email_send",
      email: { to, cc, subject: values.subject, text: values.text ?? "" },
    };
    const path = sub === "draft" ? "drafts" : "stage";
    const res = await client.requestJson<{ draft: ConnectorDraft; effectId?: string; state?: string }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/${path}`,
      payload,
    );
    return {
      data: res,
      text:
        sub === "stage"
          ? formatKeyValues([
              ["状态", "待确认 (Prepared)"],
              ["Draft ID", res.draft.id],
              ["Effect ID", res.effectId ?? "-"],
            ])
          : formatKeyValues([
              ["状态", "草稿已保存"],
              ["Draft ID", res.draft.id],
            ]),
    };
  }

  if (sub === "dispatch") {
    if (!values.draft || !values.effect) throw new CliUsageError(MAIL_USAGE);
    const res = await client.requestJson<{ dispatched: boolean; effectId: string; state: string }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/dispatch`,
      { draftId: values.draft, effectId: values.effect },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["状态", res.dispatched ? "已完成" : "未完成"],
        ["Effect ID", res.effectId],
        ["Ring-0 状态", res.state],
      ]),
    };
  }

  throw new CliUsageError(MAIL_USAGE);
}

/** Handles `silan cal accounts|sync|list|draft|stage|dispatch` strictly via `node:util` `parseArgs`. */
export async function handleCalCommand(ctx: CommandContext, rawAfter: readonly string[]): Promise<CommandOutput> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...rawAfter],
      allowPositionals: true,
      strict: true,
      options: {
        ...GLOBAL_OPTS,
        space: { type: "string" },
        "calendar-url": { type: "string" },
        limit: { type: "string" },
        kind: { type: "string" },
        summary: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        start: { type: "string" },
        end: { type: "string" },
        "object-url": { type: "string" },
        etag: { type: "string" },
        "draft-id": { type: "string" },
        draft: { type: "string" },
        effect: { type: "string" },
      },
    });
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : "Invalid cal arguments");
  }

  const { values, positionals } = parsed;
  const sub = positionals[0];
  if (!sub || values.help) return { data: { usage: CAL_USAGE }, text: `${CAL_USAGE}\n` };
  const client = ctx.getClient();

  if (sub === "accounts") {
    const qs = values.space ? `?spaceId=${encodeURIComponent(values.space)}` : "";
    const res = await client.requestJson<{ accounts: ConnectorAccount[] }>("GET", `/api/connectors/accounts${qs}`);
    const calAccounts = res.accounts.filter((a) => a.kind === "calendar_caldav");
    return {
      data: { accounts: calAccounts },
      text: formatTable(
        ["ID", "Space", "名称", "账号", "认证", "状态"],
        calAccounts.map((a) => [a.id, a.spaceId, a.label, a.accountAddress, a.authMode, a.status]),
      ),
    };
  }

  const spaceId = positionals[1] ?? values.space;
  const accountId = positionals[2];
  if (!spaceId || !accountId) throw new CliUsageError(CAL_USAGE);

  if (sub === "sync") {
    const body: Record<string, unknown> = {};
    if (values["calendar-url"]) body.resourceKey = values["calendar-url"];
    const res = await client.requestJson<{ items: ConnectorItem[]; expandedInstanceCount: number }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/sync`,
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["账号", accountId],
        ["同步日程数", String(res.items.length)],
        ["展开实例数", String(res.expandedInstanceCount)],
      ]),
    };
  }

  if (sub === "list") {
    const qs = values.limit ? `?limit=${encodeURIComponent(values.limit)}` : "";
    const res = await client.requestJson<{ items: ConnectorItem[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/items${qs}`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "ETag", "摘要"],
        res.items.map((i) => [i.id, i.remoteEtag ?? "-", i.summaryText.slice(0, 72)]),
      ),
    };
  }

  if (sub === "draft" || sub === "stage") {
    const kind = values.kind ?? "calendar_create";
    const payload = {
      ...(values["draft-id"] ? { draftId: values["draft-id"] } : {}),
      draftKind: kind,
      calendar: {
        ...(values["calendar-url"] ? { calendarUrl: values["calendar-url"] } : {}),
        ...(values["object-url"] ? { objectUrl: values["object-url"] } : {}),
        ...(values.summary ? { summary: values.summary } : {}),
        ...(values.description ? { description: values.description } : {}),
        ...(values.location ? { location: values.location } : {}),
        ...(values.start ? { startIso: values.start } : {}),
        ...(values.end ? { endIso: values.end } : {}),
        ...(values.etag ? { targetEtag: values.etag } : {}),
      },
    };
    const path = sub === "draft" ? "drafts" : "stage";
    const res = await client.requestJson<{ draft: ConnectorDraft; effectId?: string }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/${path}`,
      payload,
    );
    return {
      data: res,
      text:
        sub === "stage"
          ? formatKeyValues([
              ["状态", "待确认 (Prepared)"],
              ["Draft ID", res.draft.id],
              ["Effect ID", res.effectId ?? "-"],
            ])
          : formatKeyValues([
              ["状态", "日程草稿已保存"],
              ["Draft ID", res.draft.id],
            ]),
    };
  }

  if (sub === "dispatch") {
    if (!values.draft || !values.effect) throw new CliUsageError(CAL_USAGE);
    const res = await client.requestJson<{ dispatched: boolean; effectId: string; state: string }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/dispatch`,
      { draftId: values.draft, effectId: values.effect },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["状态", res.dispatched ? "已完成" : "未完成"],
        ["Effect ID", res.effectId],
        ["Ring-0 状态", res.state],
      ]),
    };
  }

  throw new CliUsageError(CAL_USAGE);
}
