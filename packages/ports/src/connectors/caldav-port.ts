import crypto from "node:crypto";
import ical from "ical-generator";
import * as nodeIcal from "node-ical";
import rrulePkg from "rrule";
import {
  createCalendarObject,
  deleteCalendarObject,
  fetchCalendarObjects,
  syncCollection,
  updateCalendarObject,
  type DAVCalendar,
} from "tsdav";
import type { CalendarDraftPayload } from "../../../contracts/src/index.ts";
import { createSsrfSafeFetch, type NetDnsLookupFn } from "../net/ssrf-dispatcher.ts";
import { assertStaticIcsSafe, assertStaticRruleTextSafe, expandCalDavObjectsIsolated } from "./caldav-rrule-worker.ts";
import { ConnectorPortError } from "./oauth-pkce.ts";

export const CALDAV_WRITE_PORT_ID = "caldav-write-port";
export const MAX_OCCURRENCES_PER_EVENT = 500;
export const MAX_BATCH_EXPANDED_INSTANCES = 5_000;
export const MAX_PRE_WINDOW_ITERATIONS = 10_000;
const DAY_MS = 86_400_000;
const SECONDLY_FREQ_RX = /\bFREQ=SECONDLY\b/i;

const { RRule, rrulestr } = rrulePkg;

function baseFreqStepMs(freq: number | undefined): number {
  if (freq === RRule.YEARLY) return 365 * DAY_MS;
  if (freq === RRule.MONTHLY) return 28 * DAY_MS;
  if (freq === RRule.WEEKLY) return 7 * DAY_MS;
  if (freq === RRule.DAILY) return DAY_MS;
  if (freq === RRule.HOURLY) return 3_600_000;
  if (freq === RRule.MINUTELY) return 60_000;
  return 1_000;
}

function collectRuleComponents(rule: unknown): Array<{
  options?: {
    freq?: number;
    interval?: number;
    count?: number | null;
    dtstart?: Date;
    byhour?: number[] | null;
    byminute?: number[] | null;
    bysecond?: number[] | null;
  };
}> {
  if (!rule || typeof rule !== "object") return [];
  const maybeSet = rule as { rrules?: () => unknown[]; exrules?: () => unknown[] };
  if (typeof maybeSet.rrules === "function" || typeof maybeSet.exrules === "function") {
    return [
      ...(typeof maybeSet.rrules === "function" ? maybeSet.rrules() : []),
      ...(typeof maybeSet.exrules === "function" ? maybeSet.exrules() : []),
    ] as Array<{ options?: { freq?: number; interval?: number; count?: number | null; dtstart?: Date } }>;
  }
  return [rule as { options?: { freq?: number; interval?: number; count?: number | null; dtstart?: Date } }];
}

function assertBoundedRecurrenceRule(parsedRule: unknown, startDate: Date, winStart: Date): void {
  const components = collectRuleComponents(parsedRule);
  for (const comp of components) {
    const opt = comp.options;
    if (!opt) continue;
    if (opt.freq === RRule.SECONDLY) {
      throw new ConnectorPortError(400, "UnsupportedRecurrenceFrequency", "RRULE/EXRULE FREQ=SECONDLY is rejected");
    }
    const ruleStart = opt.dtstart instanceof Date ? opt.dtstart : startDate;
    if (ruleStart.getTime() < winStart.getTime()) {
      const interval = Math.max(1, Number(opt.interval ?? 1));
      const stepMs = baseFreqStepMs(opt.freq) * interval;
      const subMul =
        Math.max(1, opt.byhour?.length ?? 1) *
        Math.max(1, opt.byminute?.length ?? 1) *
        Math.max(1, opt.bysecond?.length ?? 1);
      const estimatedSteps = ((winStart.getTime() - ruleStart.getTime()) / stepMs) * subMul;
      if (estimatedSteps > MAX_PRE_WINDOW_ITERATIONS) {
        throw new ConnectorPortError(
          400,
          "ExcessiveRecurrenceHorizon",
          `Recurrence rule requires ~${Math.ceil(estimatedSteps)} pre-window iterations (max ${MAX_PRE_WINDOW_ITERATIONS})`,
        );
      }
    }
  }
}

export interface CalDavPolicy {
  allowPrivateLan?: boolean;
  localAllowlist?: readonly string[];
  daemonHost?: string;
  daemonPort?: number;
  dnsLookup?: NetDnsLookupFn;
}

export interface CalDavAuthHeaders {
  username?: string;
  password?: string;
  accessToken?: string;
}

export interface ParsedCalendarOccurrence {
  uid: string;
  summary: string;
  description: string;
  location: string;
  startMs: number;
  endMs: number;
  recurrenceId: string | null;
  remoteUrl: string;
  remoteEtag: string | null;
  summaryText: string;
}

export interface CalDavSyncResult {
  calendarUrl: string;
  syncToken: string | null;
  ctag: string | null;
  syncTokenReset: boolean;
  events: ParsedCalendarOccurrence[];
  expandedInstanceCount: number;
  skippedAdversarialUids: string[];
  partialTimeout?: boolean;
}

export function buildCalDavAuthHeaders(auth: CalDavAuthHeaders): Record<string, string> {
  if (auth.accessToken) return { authorization: `Bearer ${auth.accessToken}` };
  if (auth.username !== undefined) {
    const basic = Buffer.from(`${auth.username}:${auth.password ?? ""}`, "utf8").toString("base64");
    return { authorization: `Basic ${basic}` };
  }
  return {};
}

/**
 * Strictly offline `.ics` parser (`node-ical.sync.parseICS` ONLY — NEVER `fromURL`) with
 * bounded `rrule` expansion inside `[now - 30d, now + 180d]`, `<= 500` occurrences/event,
 * `FREQ=SECONDLY` rejection, and `5,000`-instance per-sync batch cap.
 */
export function parseAndExpandIcsOffline(
  icsText: string,
  opts: {
    remoteUrl: string;
    remoteEtag: string | null;
    nowMs?: number;
    windowPastDays?: number;
    windowFutureDays?: number;
    remainingBatchBudget?: number;
  },
): ParsedCalendarOccurrence[] {
  assertStaticIcsSafe(icsText);
  const parsed = nodeIcal.sync.parseICS(icsText);
  const now = opts.nowMs ?? Date.now();
  const winStart = new Date(now - (opts.windowPastDays ?? 30) * DAY_MS);
  const winEnd = new Date(now + (opts.windowFutureDays ?? 180) * DAY_MS);
  const budget = Math.max(0, Math.min(MAX_BATCH_EXPANDED_INSTANCES, opts.remainingBatchBudget ?? MAX_BATCH_EXPANDED_INSTANCES));
  const out: ParsedCalendarOccurrence[] = [];

  for (const raw of Object.values(parsed)) {
    if (!raw || typeof raw !== "object" || (raw as { type?: string }).type !== "VEVENT") continue;
    const ev = raw as unknown as {
      uid?: string;
      summary?: string | { val?: string };
      description?: string | { val?: string };
      location?: string | { val?: string };
      start?: Date;
      end?: Date;
      rrule?: { toString(): string; options?: { freq?: number } };
    };
    const uid = String(ev.uid ?? crypto.randomUUID());
    const summary = typeof ev.summary === "string" ? ev.summary : String(ev.summary?.val ?? "(untitled event)");
    const description = typeof ev.description === "string" ? ev.description : String(ev.description?.val ?? "");
    const location = typeof ev.location === "string" ? ev.location : String(ev.location?.val ?? "");
    const startDate = ev.start instanceof Date ? ev.start : new Date(now);
    const endDate = ev.end instanceof Date ? ev.end : new Date(startDate.getTime() + 3_600_000);
    const durationMs = Math.max(0, endDate.getTime() - startDate.getTime());

    if (ev.rrule) {
      if (ev.rrule.options?.freq === RRule.SECONDLY) {
        throw new ConnectorPortError(400, "UnsupportedRecurrenceFrequency", "RRULE FREQ=SECONDLY is rejected");
      }
      const ruleText = ev.rrule
        .toString()
        .replace(/DTSTART;TZID=(?:Etc\/)?(?:UTC|GMT):(\d{8}T\d{6})\b/gi, "DTSTART:$1Z");
      assertStaticRruleTextSafe(ruleText);
      const parsedRule = rrulestr(ruleText, { dtstart: startDate });
      assertBoundedRecurrenceRule(parsedRule, startDate, winStart);
      const dates = parsedRule.between(winStart, winEnd, true, (_d, count) => count < MAX_OCCURRENCES_PER_EVENT);
      for (const occ of dates) {
        if (out.length >= budget) return out;
        const startMs = occ.getTime();
        const occId = occ.toISOString();
        out.push({
          uid: `${uid}#${occId}`,
          summary,
          description,
          location,
          startMs,
          endMs: startMs + durationMs,
          recurrenceId: occId,
          remoteUrl: opts.remoteUrl,
          remoteEtag: opts.remoteEtag,
          summaryText: `${summary} @ ${occId}`.slice(0, 500),
        });
      }
    } else {
      if (out.length >= budget) return out;
      const startMs = startDate.getTime();
      out.push({
        uid,
        summary,
        description,
        location,
        startMs,
        endMs: startMs + durationMs,
        recurrenceId: null,
        remoteUrl: opts.remoteUrl,
        remoteEtag: opts.remoteEtag,
        summaryText: `${summary} @ ${startDate.toISOString()}`.slice(0, 500),
      });
    }
  }
  return out;
}

function extractXmlTag(xml: string, localName: string): string | null {
  const rx = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}[^>]*>([^<]+)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`, "i");
  const m = rx.exec(xml);
  return m?.[1]?.trim() ?? null;
}

/**
 * Syncs a CalDAV calendar via `tsdav` routed through Wave C2 `createSsrfSafeFetch`,
 * supporting RFC 6578 `sync-token` (with `403 valid-sync-token` clean resync) + `CTag` fallback
 * and strictly offline `node-ical.sync.parseICS` + bounded `rrule` expansion.
 */
export async function syncCalDavCalendar(params: {
  calendarUrl: string;
  auth: CalDavAuthHeaders;
  prevSyncToken?: string | null;
  prevCtag?: string | null;
  nowMs?: number;
  windowPastDays?: number;
  windowFutureDays?: number;
  signal?: AbortSignal;
  eventTimeoutMs?: number;
  totalDeadlineMs?: number;
  maxRespawns?: number;
  policy: CalDavPolicy;
}): Promise<CalDavSyncResult> {
  const ssrfFetch = createSsrfSafeFetch(params.policy);
  const headers = buildCalDavAuthHeaders(params.auth);
  const calendar: DAVCalendar = {
    url: params.calendarUrl,
    syncToken: params.prevSyncToken ?? undefined,
    ctag: params.prevCtag ?? undefined,
  };

  let syncTokenReset = false;
  let nextSyncToken: string | null = params.prevSyncToken ?? null;
  let nextCtag: string | null = params.prevCtag ?? null;
  let objects: Array<{ url: string; etag?: string; data?: unknown }> = [];

  // Probe CTag & sync-token via PROPFIND Depth: 0
  const propRes = await ssrfFetch(params.calendarUrl, {
    method: "PROPFIND",
    headers: { ...headers, depth: "0", "content-type": "application/xml; charset=utf-8" },
    body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><d:sync-token/><cs:getctag/></d:prop></d:propfind>`,
  });
  if (propRes.ok || propRes.status === 207) {
    const xml = await propRes.text();
    const probedToken = extractXmlTag(xml, "sync-token");
    const probedCtag = extractXmlTag(xml, "getctag");
    if (probedToken) nextSyncToken = probedToken;
    if (probedCtag) nextCtag = probedCtag;
  }

  let didSyncCollection = false;
  if (params.prevSyncToken) {
    try {
      const scRes = await syncCollection({
        url: params.calendarUrl,
        props: { getetag: {}, "calendar-data": {} },
        syncLevel: 1,
        syncToken: params.prevSyncToken,
        headers,
        fetch: ssrfFetch as unknown as typeof fetch,
      });
      const first = scRes[0];
      if (first && first.status === 403 && String(first.raw ?? "").includes("valid-sync-token")) {
        syncTokenReset = true;
      } else if (scRes.every((r) => r.ok || r.status === 207)) {
        didSyncCollection = true;
        for (const r of scRes) {
          const rawXml = typeof r.raw === "string" ? r.raw : "";
          const tok = extractXmlTag(rawXml, "sync-token");
          if (tok) nextSyncToken = tok;
          if (r.props && r.href && typeof r.props.calendarData === "string") {
            const absUrl = new URL(r.href, params.calendarUrl).toString();
            objects.push({ url: absUrl, etag: typeof r.props.getetag === "string" ? r.props.getetag : undefined, data: r.props.calendarData });
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("403") || msg.includes("valid-sync-token")) {
        syncTokenReset = true;
      }
    }
  }

  // Full fetch on first sync, sync-token 403 reset, or CTag change fallback
  if (!didSyncCollection) {
    const ctagUnchanged = Boolean(!syncTokenReset && params.prevCtag && nextCtag && params.prevCtag === nextCtag && !params.prevSyncToken);
    if (!ctagUnchanged) {
      const fetched = await fetchCalendarObjects({
        calendar,
        headers,
        fetch: ssrfFetch as unknown as typeof fetch,
      });
      objects = fetched.map((o) => ({ url: o.url, etag: o.etag, data: o.data }));
    }
  }

  const isolated = await expandCalDavObjectsIsolated(objects, {
    nowMs: params.nowMs,
    windowPastDays: params.windowPastDays,
    windowFutureDays: params.windowFutureDays,
    eventTimeoutMs: params.eventTimeoutMs,
    totalDeadlineMs: params.totalDeadlineMs,
    maxRespawns: params.maxRespawns,
    signal: params.signal,
  });

  // Never advance remote sync-token / CTag when total deadline or respawn cap cut expansion short!
  return {
    calendarUrl: params.calendarUrl,
    syncToken: isolated.partialTimeout ? (params.prevSyncToken ?? null) : nextSyncToken,
    ctag: isolated.partialTimeout ? (params.prevCtag ?? null) : nextCtag,
    syncTokenReset,
    events: isolated.events,
    expandedInstanceCount: isolated.events.length,
    skippedAdversarialUids: isolated.skippedAdversarialUids,
    ...(isolated.partialTimeout ? { partialTimeout: true } : {}),
  };
}

/** Builds RFC 5545 `.ics` payload via `ical-generator` BEFORE leak scanning & Ring-0 staging. */
export function buildCalendarIcs(draft: CalendarDraftPayload): { icsString: string; uid: string; filename: string } {
  const uid = draft.uid?.trim() || `silan-${crypto.randomUUID()}@silan.local`;
  const filename = draft.filename?.trim() || `${uid.replace(/[^A-Za-z0-9._-]/g, "_")}.ics`;
  const start = draft.startIso ? new Date(draft.startIso) : new Date();
  const end = draft.endIso ? new Date(draft.endIso) : new Date(start.getTime() + 3_600_000);
  const cal = ical({ name: "Silan Calendar" });
  cal.createEvent({
    id: uid,
    start,
    end,
    summary: draft.summary ?? "Untitled Event",
    ...(draft.description ? { description: draft.description } : {}),
    ...(draft.location ? { location: draft.location } : {}),
  });
  return { icsString: cal.toString(), uid, filename };
}

/** Pre-flight remote ETag re-fetch strictly BEFORE `kernel.dispatchExternalEffect`. */
export async function fetchRemoteCalendarEtag(params: {
  objectUrl: string;
  auth: CalDavAuthHeaders;
  policy: CalDavPolicy;
}): Promise<{ exists: boolean; etag: string | null; statusCode: number }> {
  const ssrfFetch = createSsrfSafeFetch(params.policy);
  const headers = buildCalDavAuthHeaders(params.auth);
  let res = await ssrfFetch(params.objectUrl, { method: "HEAD", headers });
  if (res.status === 405) {
    res = await ssrfFetch(params.objectUrl, { method: "GET", headers });
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 404) return { exists: false, etag: null, statusCode: 404 };
  return { exists: res.ok, etag: res.headers.get("etag"), statusCode: res.status };
}

/**
 * Executes CalDAV create/update/delete via `tsdav` + `ssrfSafeFetch` with `If-Match` concurrency protection.
 * Must run strictly inside `kernel.dispatchExternalEffect`. Returns ONLY opaque hashes & status codes.
 */
export async function executeCalDavWrite(params: {
  kind: "calendar_create" | "calendar_update" | "calendar_delete";
  calendarUrl: string;
  objectUrl?: string;
  filename?: string;
  icsString?: string;
  targetEtag?: string | null;
  auth: CalDavAuthHeaders;
  policy: CalDavPolicy;
}): Promise<{ ok: boolean; statusCode: number; preconditionFailed: boolean; etagSha256: string | null }> {
  const ssrfFetch = createSsrfSafeFetch(params.policy);
  const headers = buildCalDavAuthHeaders(params.auth);
  let res: Response;

  if (params.kind === "calendar_create") {
    res = await createCalendarObject({
      calendar: { url: params.calendarUrl },
      filename: params.filename || `silan-${crypto.randomUUID()}.ics`,
      iCalString: params.icsString || "",
      headers,
      fetch: ssrfFetch as unknown as typeof fetch,
    });
  } else if (params.kind === "calendar_update") {
    if (!params.objectUrl) throw new ConnectorPortError(400, "MissingObjectUrl", "calendar_update requires objectUrl");
    res = await updateCalendarObject({
      calendarObject: {
        url: params.objectUrl,
        data: params.icsString || "",
        etag: params.targetEtag ?? undefined,
      },
      headers: params.targetEtag ? { ...headers, "If-Match": params.targetEtag } : headers,
      fetch: ssrfFetch as unknown as typeof fetch,
    });
  } else {
    if (!params.objectUrl) throw new ConnectorPortError(400, "MissingObjectUrl", "calendar_delete requires objectUrl");
    res = await deleteCalendarObject({
      calendarObject: {
        url: params.objectUrl,
        etag: params.targetEtag ?? undefined,
      },
      headers: params.targetEtag ? { ...headers, "If-Match": params.targetEtag } : headers,
      fetch: ssrfFetch as unknown as typeof fetch,
    });
  }

  await res.body?.cancel().catch(() => {});
  const newEtag = res.headers.get("etag");
  return {
    ok: res.ok,
    statusCode: res.status,
    preconditionFailed: res.status === 412,
    etagSha256: newEtag ? crypto.createHash("sha256").update(newEtag, "utf8").digest("hex") : null,
  };
}
