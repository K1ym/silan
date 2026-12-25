import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import { WebSocketServer, type WebSocket } from "ws";
import {
  E2eeEnvelopeV1Schema,
  RelaySessionControlSchema,
  RelaySessionRoleSchema,
  type E2eeEnvelopeV1,
  type RelaySessionControl,
  type RelaySessionRole,
} from "../../../contracts/src/index.ts";
import {
  extractRelayAuthFromRequest,
  RELAY_HDR_ED25519,
  RELAY_HDR_X25519,
  verifyRelayAuthProof,
  verifyRelayEnvelopeSender,
} from "./relay-auth.ts";

export const RELAY_CLOSE_CODE_REPLACED = 4001;
export const RELAY_HDR_SESSION_TOKEN = "x-silan-relay-token";

export interface RelaySessionControlFrame {
  type: "session_control";
  control: RelaySessionControl;
}

export interface OpaqueRelayRecord {
  envelopeId: string;
  recipientPubKeyId: string;
  senderPubKeyId: string;
  cursorSeq: number;
  expiresAtMs: number;
  aadHeader: {
    msgType: string;
    leaseId: string | null;
    fencingToken: number;
    authorityEpoch: number;
    seqNo: number;
  };
  ciphertextB64: string;
  envelope: E2eeEnvelopeV1;
  storedBytes: number;
}

export interface StandbyRelayOptions {
  host?: string;
  port?: number;
  defaultTtlMs?: number;
  maxEnvelopesPerRecipient?: number;
  maxBytesPerRecipient?: number;
  maxMailboxes?: number;
  maxTotalBytes?: number;
  nowMs?: () => number;
}

export interface StandbyRelayHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  getStatus(): {
    ok: true;
    mode: "blind_e2ee_standby_relay";
    mailboxCount: number;
    queuedEnvelopeCount: number;
    queuedBytes: number;
    connectedSubscribers: number;
    activePrimaryHosts: number;
    replacedTakeoverCount: number;
  };
  /** Exposes opaque mailbox queues strictly for blind-relay zero-plaintext verification. */
  inspectOpaqueQueues(): Record<string, OpaqueRelayRecord[]>;
  close(): Promise<void>;
}

interface PrimaryHostSlot {
  ws: WebSocket;
  sessionId: string;
  fencingToken: number;
  authorityEpoch: number;
  tokenHash: string | null;
  connectedAtMs: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_PER_RECIPIENT = 500;
const DEFAULT_MAX_BYTES_PER_RECIPIENT = 16 * 1024 * 1024;
const DEFAULT_MAX_MAILBOXES = 1024;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ENVELOPE_BYTES = 2 * 1024 * 1024;

function hashOpaqueToken(rawToken: string | null | undefined): string | null {
  if (!rawToken) return null;
  const trimmed = rawToken.trim();
  if (!trimmed) return null;
  return crypto.createHash("sha256").update(trimmed, "utf8").digest("hex");
}

function parsePositiveIntParam(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER) return undefined;
  return n;
}

function sanitizeDeviceLabel(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 160);
}

/**
 * Account-free zero-disk `hono` + `ws` Blind Encrypted Standby Relay (`F-04.06`, `C-5`).
 * Holds ONLY opaque in-memory mailbox queues (`aadHeader` + `XChaCha20-Poly1305` `ciphertextB64`),
 * SHA-256 token hashes, and strict single-active `primary_host` session slots (Alma PM-266 `replaced`
 * takeover control frame + close code `4001`); zero plaintext bytes ever touch relay RAM or disk.
 */
export async function createStandbyRelayServer(opts: StandbyRelayOptions = {}): Promise<StandbyRelayHandle> {
  const host = opts.host ?? "127.0.0.1";
  const requestedPort = opts.port ?? 0;
  const defaultTtlMs = opts.defaultTtlMs ?? DEFAULT_TTL_MS;
  const maxPerRecipient = opts.maxEnvelopesPerRecipient ?? DEFAULT_MAX_PER_RECIPIENT;
  const maxBytesPerRecipient = opts.maxBytesPerRecipient ?? DEFAULT_MAX_BYTES_PER_RECIPIENT;
  const maxMailboxes = opts.maxMailboxes ?? DEFAULT_MAX_MAILBOXES;
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const nowMs = opts.nowMs ?? (() => Date.now());

  const mailboxes = new Map<string, OpaqueRelayRecord[]>();
  const subscribers = new Map<string, Set<WebSocket>>();
  const primaryHostSlots = new Map<string, PrimaryHostSlot>();
  const primaryFencingByPubId = new Map<string, number>();
  const primaryEpochByPubId = new Map<string, number>();
  const MAX_TRACKED_PRIMARY_HISTORIES = 4_096;
  const evictPrimaryHistoryIfNeeded = () => {
    if (primaryFencingByPubId.size <= MAX_TRACKED_PRIMARY_HISTORIES) return;
    for (const candidatePubId of primaryFencingByPubId.keys()) {
      if (primaryFencingByPubId.size <= MAX_TRACKED_PRIMARY_HISTORIES) break;
      if (primaryHostSlots.has(candidatePubId)) continue;
      primaryFencingByPubId.delete(candidatePubId);
      primaryEpochByPubId.delete(candidatePubId);
    }
  };
  const subscriberTokenHashes = new WeakMap<WebSocket, string>();
  const replacedSockets = new WeakSet<WebSocket>();
  let globalCursor = 0;
  let replacedTakeoverCount = 0;

  const pruneRecipient = (pubId: string) => {
    const list = mailboxes.get(pubId);
    if (!list) return;
    const now = nowMs();
    const kept = list.filter((r) => r.expiresAtMs > now);
    if (kept.length === 0) mailboxes.delete(pubId);
    else mailboxes.set(pubId, kept);
  };

  const pruneAll = () => {
    for (const key of [...mailboxes.keys()]) pruneRecipient(key);
  };

  const computeTotalBytes = (): number => {
    let total = 0;
    for (const list of mailboxes.values()) {
      for (const r of list) total += r.storedBytes;
    }
    return total;
  };

  const enqueueEnvelope = (
    raw: unknown,
    senderAuth?: { ed25519PubB64?: string | null; x25519PubB64?: string | null },
  ): { ok: true; record: OpaqueRelayRecord } | { ok: false; status: 400 | 401 | 403 | 413 | 429; error: string } => {
    let candidateEnv: unknown = raw;
    let edPub = senderAuth?.ed25519PubB64 ?? null;
    let xPub = senderAuth?.x25519PubB64 ?? null;
    if (raw && typeof raw === "object" && "envelope" in raw) {
      const wrapped = raw as { envelope?: unknown; senderEd25519PubB64?: unknown; senderX25519PubB64?: unknown };
      candidateEnv = wrapped.envelope;
      if (typeof wrapped.senderEd25519PubB64 === "string") edPub = wrapped.senderEd25519PubB64;
      if (typeof wrapped.senderX25519PubB64 === "string") xPub = wrapped.senderX25519PubB64;
    }
    const parsed = E2eeEnvelopeV1Schema.safeParse(candidateEnv);
    if (!parsed.success) return { ok: false, status: 400, error: "InvalidOpaqueEnvelope" };
    const env = parsed.data;
    const senderCheck = verifyRelayEnvelopeSender(env, edPub, xPub);
    if (!senderCheck.ok) return { ok: false, status: senderCheck.status, error: senderCheck.error };

    const now = nowMs();
    if (env.expiresAtMs <= now) return { ok: false, status: 400, error: "EnvelopeAlreadyExpired" };
    const cappedExpiry = Math.min(env.expiresAtMs, now + defaultTtlMs);
    const storedBytes = Buffer.byteLength(JSON.stringify(env), "utf8");
    if (storedBytes > MAX_ENVELOPE_BYTES) return { ok: false, status: 413, error: "EnvelopeTooLarge" };

    pruneRecipient(env.recipientPubId);
    if (!mailboxes.has(env.recipientPubId) && mailboxes.size >= maxMailboxes) {
      pruneAll();
      if (mailboxes.size >= maxMailboxes) return { ok: false, status: 429, error: "RelayMailboxLimitExceeded" };
    }
    const queue = mailboxes.get(env.recipientPubId) ?? [];
    if (queue.length >= maxPerRecipient) return { ok: false, status: 429, error: "MailboxCountQuotaExceeded" };
    const currentBytes = queue.reduce((acc, r) => acc + r.storedBytes, 0);
    if (currentBytes + storedBytes > maxBytesPerRecipient) return { ok: false, status: 429, error: "MailboxByteQuotaExceeded" };
    if (computeTotalBytes() + storedBytes > maxTotalBytes) {
      pruneAll();
      if (computeTotalBytes() + storedBytes > maxTotalBytes) return { ok: false, status: 429, error: "RelayByteQuotaExceeded" };
    }

    globalCursor += 1;
    const record: OpaqueRelayRecord = {
      envelopeId: env.envelopeId,
      recipientPubKeyId: env.recipientPubId,
      senderPubKeyId: env.senderPubId,
      cursorSeq: globalCursor,
      expiresAtMs: cappedExpiry,
      aadHeader: {
        msgType: env.msgType,
        leaseId: env.leaseId,
        fencingToken: env.fencingToken,
        authorityEpoch: env.authorityEpoch,
        seqNo: env.seqNo,
      },
      ciphertextB64: env.ciphertextB64,
      envelope: env,
      storedBytes,
    };
    queue.push(record);
    mailboxes.set(env.recipientPubId, queue);

    const subs = subscribers.get(env.recipientPubId);
    if (subs) {
      const frame = JSON.stringify({ type: "envelope", cursorSeq: record.cursorSeq, envelope: record.envelope });
      for (const ws of subs) {
        if (!replacedSockets.has(ws) && ws.readyState === ws.OPEN) ws.send(frame);
      }
    }
    return { ok: true, record };
  };

  const getStatus = () => {
    pruneAll();
    let queuedEnvelopeCount = 0;
    let queuedBytes = 0;
    for (const list of mailboxes.values()) {
      queuedEnvelopeCount += list.length;
      queuedBytes += list.reduce((a, r) => a + r.storedBytes, 0);
    }
    let connectedSubscribers = 0;
    for (const set of subscribers.values()) connectedSubscribers += set.size;
    return {
      ok: true as const,
      mode: "blind_e2ee_standby_relay" as const,
      mailboxCount: mailboxes.size,
      queuedEnvelopeCount,
      queuedBytes,
      connectedSubscribers,
      activePrimaryHosts: primaryHostSlots.size,
      replacedTakeoverCount,
    };
  };

  const app = new Hono();
  app.get("/health", (c) => c.json(getStatus()));
  app.get("/status", (c) => c.json(getStatus()));
  app.post("/v1/envelopes", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "InvalidJson" }, 400);
    }
    const res = enqueueEnvelope(body, {
      ed25519PubB64: c.req.header(RELAY_HDR_ED25519) ?? null,
      x25519PubB64: c.req.header(RELAY_HDR_X25519) ?? null,
    });
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json({ queued: true, envelopeId: res.record.envelopeId, cursorSeq: res.record.cursorSeq }, 202);
  });
  app.get("/v1/mailbox/:pubId", (c) => {
    const pubId = c.req.param("pubId");
    const authRes = verifyRelayAuthProof(extractRelayAuthFromRequest(c.req.raw.headers), {
      action: "get",
      pubId,
      resource: pubId,
      nowMs: nowMs(),
    });
    if (!authRes.ok) return c.json({ error: authRes.error }, authRes.status);
    const afterCursor = Number(c.req.query("afterCursor") ?? "0") || 0;
    pruneRecipient(pubId);
    const items = (mailboxes.get(pubId) ?? []).filter((r) => r.cursorSeq > afterCursor);
    return c.json({
      recipientPubKeyId: pubId,
      cursor: items.length > 0 ? items[items.length - 1].cursorSeq : afterCursor,
      envelopes: items.map((r) => ({ cursorSeq: r.cursorSeq, envelope: r.envelope })),
    });
  });
  app.delete("/v1/mailbox/:pubId/:envelopeId", (c) => {
    const pubId = c.req.param("pubId");
    const envelopeId = c.req.param("envelopeId");
    const authRes = verifyRelayAuthProof(extractRelayAuthFromRequest(c.req.raw.headers), {
      action: "delete",
      pubId,
      resource: envelopeId,
      nowMs: nowMs(),
    });
    if (!authRes.ok) return c.json({ error: authRes.error }, authRes.status);
    const list = mailboxes.get(pubId);
    if (!list) return c.json({ deleted: false });
    const next = list.filter((r) => r.envelopeId !== envelopeId);
    if (next.length === 0) mailboxes.delete(pubId);
    else mailboxes.set(pubId, next);
    return c.json({ deleted: next.length !== list.length });
  });

  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://${req.headers.host ?? `${host}:${requestedPort}`}`;
      const url = new URL(req.url ?? "/", origin);
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += b.byteLength;
        if (total > MAX_ENVELOPE_BYTES + 65_536) {
          res.statusCode = 413;
          res.end(JSON.stringify({ error: "PayloadTooLarge" }));
          return;
        }
        chunks.push(b);
      }
      const method = req.method ?? "GET";
      const init: RequestInit = {
        method,
        headers: req.headers as Record<string, string>,
        ...(method !== "GET" && method !== "HEAD" && chunks.length > 0 ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
      };
      const resp = await app.fetch(new Request(url, init));
      res.statusCode = resp.status;
      resp.headers.forEach((val, key) => res.setHeader(key, val));
      const buf = Buffer.from(await resp.arrayBuffer());
      res.end(buf);
    } catch {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "RelayInternalError" }));
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_ENVELOPE_BYTES });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (url.pathname !== "/ws/relay") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const pubId = url.searchParams.get("pubId")?.trim();
    if (!pubId || pubId.length < 8 || pubId.length > 128) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const wsAuth = verifyRelayAuthProof(extractRelayAuthFromRequest(req.headers, url.searchParams), {
      action: "ws",
      pubId,
      resource: "/ws/relay",
      nowMs: nowMs(),
    });
    if (!wsAuth.ok) {
      const statusText = wsAuth.status === 401 ? "401 Unauthorized" : "403 Forbidden";
      socket.write(`HTTP/1.1 ${statusText}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    const rawRole = url.searchParams.get("role")?.trim();
    let role: RelaySessionRole | undefined;
    if (rawRole) {
      const parsedRole = RelaySessionRoleSchema.safeParse(rawRole);
      if (!parsedRole.success) {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      role = parsedRole.data;
    }
    const requestedFencingToken = parsePositiveIntParam(url.searchParams.get("fencingToken"));
    const requestedAuthorityEpoch = parsePositiveIntParam(url.searchParams.get("authorityEpoch"));
    const deviceLabel = sanitizeDeviceLabel(url.searchParams.get("deviceLabel"));
    const hdrTokenRaw = req.headers[RELAY_HDR_SESSION_TOKEN];
    const rawSessionToken =
      (Array.isArray(hdrTokenRaw) ? hdrTokenRaw[0] : hdrTokenRaw) ??
      url.searchParams.get("sessionToken") ??
      url.searchParams.get("pairToken");
    const tokenHash = hashOpaqueToken(rawSessionToken);
    const afterCursor = Number(url.searchParams.get("afterCursor") ?? "0") || 0;

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (tokenHash) subscriberTokenHashes.set(ws, tokenHash);
      const set = subscribers.get(pubId) ?? new Set<WebSocket>();

      if (role === "primary_host") {
        const prevFencing = primaryFencingByPubId.get(pubId) ?? 0;
        const newFencingToken = Math.max(prevFencing + 1, requestedFencingToken ?? 1);
        primaryFencingByPubId.delete(pubId);
        primaryFencingByPubId.set(pubId, newFencingToken);

        const prevEpoch = primaryEpochByPubId.get(pubId) ?? 1;
        const effectiveEpoch = Math.max(prevEpoch, requestedAuthorityEpoch ?? 1);
        primaryEpochByPubId.delete(pubId);
        primaryEpochByPubId.set(pubId, effectiveEpoch);
        evictPrimaryHistoryIfNeeded();

        const sessionId = `rsess_${crypto.randomBytes(10).toString("hex")}`;
        const issuedAtMs = nowMs();
        const newSlot: PrimaryHostSlot = {
          ws,
          sessionId,
          fencingToken: newFencingToken,
          authorityEpoch: effectiveEpoch,
          tokenHash,
          connectedAtMs: issuedAtMs,
        };

        const prevSlot = primaryHostSlots.get(pubId);
        // Install new active slot BEFORE evicting old slot so old close callbacks cannot clobber it.
        primaryHostSlots.set(pubId, newSlot);

        if (prevSlot && prevSlot.ws !== ws) {
          replacedSockets.add(prevSlot.ws);
          set.delete(prevSlot.ws);
          replacedTakeoverCount += 1;
          const replacedControl = RelaySessionControlSchema.parse({
            role: "primary_host",
            state: "replaced",
            fencingToken: prevSlot.fencingToken,
            authorityEpoch: effectiveEpoch,
            replacedByFencingToken: newFencingToken,
            ...(deviceLabel ? { replacedByDeviceLabel: deviceLabel } : {}),
            autoReconnectStopped: true,
            sessionId: prevSlot.sessionId,
            issuedAtMs,
          });
          const replacedFrame = JSON.stringify({ type: "session_control", control: replacedControl });
          const oldWs = prevSlot.ws;
          if (oldWs.readyState === oldWs.OPEN) {
            oldWs.send(replacedFrame, () => {
              try {
                if (oldWs.readyState === oldWs.OPEN || oldWs.readyState === oldWs.CONNECTING) {
                  oldWs.close(RELAY_CLOSE_CODE_REPLACED, "replaced");
                }
              } catch {
                oldWs.terminate();
              }
            });
          } else {
            try {
              oldWs.close(RELAY_CLOSE_CODE_REPLACED, "replaced");
            } catch {
              oldWs.terminate();
            }
          }
        }

        set.add(ws);
        subscribers.set(pubId, set);

        const activeControl = RelaySessionControlSchema.parse({
          role: "primary_host",
          state: "active",
          fencingToken: newFencingToken,
          authorityEpoch: effectiveEpoch,
          sessionId,
          issuedAtMs,
        });
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "session_control", control: activeControl }));
        }
      } else {
        set.add(ws);
        subscribers.set(pubId, set);
      }

      pruneRecipient(pubId);
      for (const rec of mailboxes.get(pubId) ?? []) {
        if (rec.cursorSeq > afterCursor && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "envelope", cursorSeq: rec.cursorSeq, envelope: rec.envelope }));
        }
      }

      ws.on("message", (raw) => {
        if (replacedSockets.has(ws)) {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: "error", error: "SessionReplaced" }));
          }
          return;
        }
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type?: string;
            envelope?: unknown;
            senderEd25519PubB64?: string;
            senderX25519PubB64?: string;
            envelopeId?: string;
            afterCursor?: number;
          };
          if (msg.type === "push" && msg.envelope) {
            const res = enqueueEnvelope(msg.envelope, {
              ed25519PubB64: msg.senderEd25519PubB64 ?? wsAuth.ed25519PubB64,
              x25519PubB64: msg.senderX25519PubB64 ?? wsAuth.x25519PubB64,
            });
            if (!res.ok && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "error", error: res.error }));
          } else if (msg.type === "ack" && typeof msg.envelopeId === "string") {
            const cur = mailboxes.get(pubId);
            if (cur) {
              const next = cur.filter((r) => r.envelopeId !== msg.envelopeId);
              if (next.length === 0) mailboxes.delete(pubId);
              else mailboxes.set(pubId, next);
            }
          } else if (msg.type === "pull") {
            pruneRecipient(pubId);
            const after = typeof msg.afterCursor === "number" ? msg.afterCursor : 0;
            for (const rec of mailboxes.get(pubId) ?? []) {
              if (rec.cursorSeq > after && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: "envelope", cursorSeq: rec.cursorSeq, envelope: rec.envelope }));
              }
            }
          }
        } catch {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "error", error: "InvalidRelayFrame" }));
        }
      });

      const cleanup = () => {
        const s = subscribers.get(pubId);
        if (s) {
          s.delete(ws);
          if (s.size === 0) subscribers.delete(pubId);
        }
        if (primaryHostSlots.get(pubId)?.ws === ws) {
          primaryHostSlots.delete(pubId);
        }
        subscriberTokenHashes.delete(ws);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const boundPort = (server.address() as AddressInfo).port;
  const urlHost = host.includes(":") ? `[${host}]` : host;
  return {
    host,
    port: boundPort,
    url: `http://${urlHost}:${boundPort}`,
    wsUrl: `ws://${urlHost}:${boundPort}/ws/relay`,
    getStatus,
    inspectOpaqueQueues() {
      pruneAll();
      const out: Record<string, OpaqueRelayRecord[]> = {};
      for (const [k, v] of mailboxes.entries()) out[k] = v.map((r) => ({ ...r }));
      return out;
    },
    async close(): Promise<void> {
      for (const set of subscribers.values()) {
        for (const ws of set) {
          try { ws.close(1001, "RelayShuttingDown"); } catch { ws.terminate(); }
        }
      }
      subscribers.clear();
      primaryHostSlots.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
