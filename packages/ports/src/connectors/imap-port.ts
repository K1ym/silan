import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type { EmailDraftPayload } from "../../../contracts/src/index.ts";
import { resolveAndPinTcpTarget, type NetDnsLookupFn } from "../net/ssrf-dispatcher.ts";
import { ConnectorPortError } from "./oauth-pkce.ts";

export const EMAIL_SMTP_PORT_ID = "email-smtp-port";
export const MAX_EMAIL_MESSAGE_BYTES = 5 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENTS = 10;
export const MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES = 5 * 1024 * 1024;

export interface ConnectorTcpPolicy {
  allowPrivateLan?: boolean;
  localAllowlist?: readonly string[];
  daemonHost?: string;
  daemonPort?: number;
  dnsLookup?: NetDnsLookupFn;
}

export interface ImapAuthCredentials {
  user: string;
  pass?: string;
  accessToken?: string;
}

export interface SyncedEmailAttachment {
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

export interface SyncedEmailMessage {
  uid: number;
  messageId: string;
  subject: string;
  from: string;
  to: string[];
  dateMs: number;
  flags: string[];
  modseq: string | null;
  textBody: string;
  htmlBody: string | null;
  attachments: SyncedEmailAttachment[];
  summaryText: string;
}

export interface ImapSyncResult {
  mailbox: string;
  uidValidity: string;
  lastUid: number;
  highestModseq: string | null;
  uidValidityReset: boolean;
  changedFlagUids: number[];
  skippedOversizeUids: number[];
  messages: SyncedEmailMessage[];
}

function normalizeAddressText(val: unknown): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (Array.isArray(val)) return val.map(normalizeAddressText).filter(Boolean).join(", ");
  if (typeof val === "object" && "text" in val && typeof (val as { text?: unknown }).text === "string") {
    return (val as { text: string }).text;
  }
  return "";
}

/**
 * Syncs an IMAP mailbox using `imapflow` (`UIDVALIDITY` check with clean resync, `CONDSTORE` `changedSince`,
 * bounded `lastUid + 1:*` fetch with 5 MiB cap) + `mailparser` (`simpleParser`) over a single-lookup
 * `ipaddr.js` DNS-pinned raw TCP socket (`host: pinnedIp` + `tls.servername: originalHostname`).
 */
export async function syncImapMailbox(params: {
  host: string;
  port: number;
  secure: boolean;
  auth: ImapAuthCredentials;
  mailbox?: string;
  prevUidValidity?: string | null;
  prevLastUid?: number | null;
  prevHighestModseq?: string | null;
  maxItems?: number;
  tlsRejectUnauthorized?: boolean;
  signal?: AbortSignal;
  policy: ConnectorTcpPolicy;
}): Promise<ImapSyncResult> {
  if (params.signal?.aborted) throw new ConnectorPortError(499, "SyncAborted", "IMAP sync aborted");
  const pinned = await resolveAndPinTcpTarget({
    hostname: params.host,
    port: params.port,
    ...params.policy,
  });

  const mailboxPath = params.mailbox?.trim() || "INBOX";
  const maxItems = Math.max(1, Math.min(200, Math.floor(params.maxItems ?? 50)));
  const client = new ImapFlow({
    host: pinned.pinnedIp,
    port: params.port,
    secure: params.secure,
    servername: params.host,
    tls: {
      servername: params.host,
      ...(params.tlsRejectUnauthorized === false ? { rejectUnauthorized: false } : {}),
    },
    auth: params.auth.accessToken
      ? { user: params.auth.user, accessToken: params.auth.accessToken }
      : { user: params.auth.user, pass: params.auth.pass ?? "" },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });

  const onAbort = () => {
    try {
      client.close();
    } catch {
      // Ignore abort close error
    }
  };
  params.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailboxPath);
    try {
      const mb = client.mailbox;
      if (!mb) throw new ConnectorPortError(502, "MailboxUnavailable", `Failed to select mailbox '${mailboxPath}'`);
      const curUidValidity = mb.uidValidity !== undefined ? String(mb.uidValidity) : "0";
      const uidValidityReset = Boolean(params.prevUidValidity && params.prevUidValidity !== curUidValidity);
      const effectiveLastUid = uidValidityReset ? 0 : Math.max(0, params.prevLastUid ?? 0);
      const effectiveModseq = uidValidityReset ? null : (params.prevHighestModseq ?? null);

      const changedFlagUids: number[] = [];
      const modseqBig = effectiveModseq && /^\d+$/.test(effectiveModseq) ? BigInt(effectiveModseq) : null;
      if (modseqBig !== null && modseqBig > 0n && effectiveLastUid > 0 && mb.highestModseq) {
        try {
          for await (const delta of client.fetch(`1:${effectiveLastUid}`, { uid: true, flags: true }, { uid: true, changedSince: modseqBig })) {
            if (typeof delta.uid === "number") changedFlagUids.push(delta.uid);
          }
        } catch {
          // Server may not support CONDSTORE on this mailbox; proceed with UID fetch.
        }
      }

      const startUid = effectiveLastUid + 1;
      const messages: SyncedEmailMessage[] = [];
      const skippedOversizeUids: number[] = [];
      let maxSeenUid = effectiveLastUid;
      let maxModseq: bigint = mb.highestModseq ?? (modseqBig ?? 0n);

      if ((mb.exists ?? 0) > 0) {
        const range = `${startUid}:*`;
        for await (const msg of client.fetch(range, { uid: true, size: true, flags: true, source: true }, { uid: true })) {
          if (params.signal?.aborted) break;
          const uid = Number(msg.uid);
          if (!Number.isFinite(uid) || uid < startUid) continue;
          if (uid > maxSeenUid) maxSeenUid = uid;
          if (msg.modseq && msg.modseq > maxModseq) maxModseq = msg.modseq;
          const msgSize = Number(msg.size ?? msg.source?.byteLength ?? 0);
          if (msgSize > MAX_EMAIL_MESSAGE_BYTES || (msg.source && msg.source.byteLength > MAX_EMAIL_MESSAGE_BYTES)) {
            skippedOversizeUids.push(uid);
            continue;
          }
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const attachments: SyncedEmailAttachment[] = [];
          let totalAttBytes = 0;
          for (const att of (parsed.attachments ?? []).slice(0, MAX_EMAIL_ATTACHMENTS)) {
            const size = att.size ?? att.content?.byteLength ?? 0;
            if (totalAttBytes + size > MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES) break;
            totalAttBytes += size;
            attachments.push({
              filename: att.filename || "attachment.bin",
              contentType: att.contentType || "application/octet-stream",
              sizeBytes: size,
              sha256: crypto.createHash("sha256").update(att.content ?? Buffer.alloc(0)).digest("hex"),
            });
          }
          const subject = (parsed.subject ?? "(no subject)").trim() || "(no subject)";
          const from = normalizeAddressText(parsed.from);
          const toStr = normalizeAddressText(parsed.to);
          const to = toStr ? toStr.split(",").map((s) => s.trim()).filter(Boolean) : [];
          const dateMs = parsed.date ? parsed.date.getTime() : Date.now();
          const summaryText = `${subject} | From: ${from || "unknown"}`.slice(0, 500);
          messages.push({
            uid,
            messageId: parsed.messageId ?? `uid-${curUidValidity}-${uid}`,
            subject,
            from,
            to,
            dateMs: Number.isFinite(dateMs) && dateMs >= 0 ? dateMs : Date.now(),
            flags: msg.flags ? [...msg.flags] : [],
            modseq: msg.modseq ? String(msg.modseq) : null,
            textBody: parsed.text ?? "",
            htmlBody: typeof parsed.html === "string" ? parsed.html : null,
            attachments,
            summaryText,
          });
          if (messages.length >= maxItems) break;
        }
      }

      return {
        mailbox: mailboxPath,
        uidValidity: curUidValidity,
        lastUid: maxSeenUid,
        highestModseq: maxModseq > 0n ? String(maxModseq) : (mb.highestModseq ? String(mb.highestModseq) : null),
        uidValidityReset,
        changedFlagUids,
        skippedOversizeUids,
        messages,
      };
    } finally {
      lock.release();
    }
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

/** Optional `IDLE` push listener over DNS-pinned IMAP socket with clean `AbortSignal` teardown. */
export async function watchImapIdle(params: {
  host: string;
  port: number;
  secure: boolean;
  auth: ImapAuthCredentials;
  mailbox?: string;
  signal: AbortSignal;
  onExists: (count: number) => void;
  policy: ConnectorTcpPolicy;
}): Promise<void> {
  if (params.signal.aborted) return;
  const pinned = await resolveAndPinTcpTarget({ hostname: params.host, port: params.port, ...params.policy });
  const client = new ImapFlow({
    host: pinned.pinnedIp,
    port: params.port,
    secure: params.secure,
    servername: params.host,
    tls: { servername: params.host },
    auth: params.auth.accessToken
      ? { user: params.auth.user, accessToken: params.auth.accessToken }
      : { user: params.auth.user, pass: params.auth.pass ?? "" },
    logger: false,
  });
  client.on("exists", (ev: { count: number }) => params.onExists(ev.count));
  const stop = () => {
    try {
      client.close();
    } catch {
      // Ignore close error
    }
  };
  params.signal.addEventListener("abort", stop, { once: true });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(params.mailbox?.trim() || "INBOX");
    try {
      while (!params.signal.aborted) {
        await client.idle();
      }
    } finally {
      lock.release();
    }
  } catch {
    if (!params.signal.aborted) throw new ConnectorPortError(502, "ImapIdleFailed", "IMAP IDLE connection terminated");
  } finally {
    params.signal.removeEventListener("abort", stop);
    stop();
  }
}

/** Builds deterministic final RFC 822 MIME buffer using `nodemailer` BEFORE leak scanning & Ring-0 staging. */
export async function buildEmailMime(params: {
  fromAddress: string;
  draft: EmailDraftPayload;
}): Promise<{ mimeBuffer: Buffer; messageId: string; from: string; recipients: string[] }> {
  const from = params.draft.from?.trim() || params.fromAddress;
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info = await transport.sendMail({
    from,
    to: params.draft.to.join(", "),
    ...(params.draft.cc.length > 0 ? { cc: params.draft.cc.join(", ") } : {}),
    ...(params.draft.bcc.length > 0 ? { bcc: params.draft.bcc.join(", ") } : {}),
    subject: params.draft.subject,
    text: params.draft.text,
    ...(params.draft.html ? { html: params.draft.html } : {}),
    ...(params.draft.attachments.length > 0
      ? {
          attachments: params.draft.attachments.map((a) => ({
            filename: a.filename,
            content: Buffer.from(a.content, a.encoding),
            ...(a.contentType ? { contentType: a.contentType } : {}),
          })),
        }
      : {}),
  });
  const mimeBuffer = Buffer.isBuffer(info.message) ? info.message : Buffer.from(String(info.message), "utf8");
  const recipients = [...new Set([...params.draft.to, ...params.draft.cc, ...params.draft.bcc])];
  return {
    mimeBuffer,
    messageId: info.messageId || `<${crypto.randomUUID()}@silan.local>`,
    from,
    recipients,
  };
}

/**
 * Dispatches a pre-staged RFC 822 MIME buffer via `nodemailer` over a single-lookup `ipaddr.js`
 * DNS-pinned raw TCP socket (`host: pinnedIp` + `tls.servername: originalHostname`).
 * Returns ONLY opaque SHA-256 digests and coarse counts (zero recipients/bodies into Ring-0).
 */
export async function sendStagedEmailSmtp(params: {
  host: string;
  port: number;
  secure: boolean;
  auth: ImapAuthCredentials;
  from: string;
  recipients: readonly string[];
  mimeBuffer: Buffer;
  tlsRejectUnauthorized?: boolean;
  policy: ConnectorTcpPolicy;
}): Promise<{ ok: boolean; messageIdSha256: string; acceptedCount: number; rejectedCount: number; responseCode: number }> {
  const pinned = await resolveAndPinTcpTarget({
    hostname: params.host,
    port: params.port,
    ...params.policy,
  });

  const transporter = nodemailer.createTransport({
    host: pinned.pinnedIp,
    port: params.port,
    secure: params.secure,
    ignoreTLS: !params.secure && pinned.isAllowlistedLocal,
    requireTLS: !params.secure && !pinned.isAllowlistedLocal,
    name: params.host,
    tls: {
      servername: params.host,
      ...(params.tlsRejectUnauthorized === false ? { rejectUnauthorized: false } : {}),
    },
    auth: params.auth.accessToken
      ? { type: "OAuth2", user: params.auth.user, accessToken: params.auth.accessToken }
      : { user: params.auth.user, pass: params.auth.pass ?? "" },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });

  try {
    const info = await transporter.sendMail({
      envelope: { from: params.from, to: [...params.recipients] },
      raw: params.mimeBuffer,
    });
    const acceptedCount = Array.isArray(info.accepted) ? info.accepted.length : 0;
    const rejectedCount = Array.isArray(info.rejected) ? info.rejected.length : 0;
    const codeMatch = /^(\d{3})/.exec(String(info.response ?? ""));
    const responseCode = codeMatch ? Number(codeMatch[1]) : acceptedCount > 0 ? 250 : 500;
    return {
      ok: acceptedCount > 0 && rejectedCount === 0,
      messageIdSha256: crypto.createHash("sha256").update(String(info.messageId ?? ""), "utf8").digest("hex"),
      acceptedCount,
      rejectedCount,
      responseCode,
    };
  } finally {
    transporter.close();
  }
}
