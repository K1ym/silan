import { Worker } from "node:worker_threads";
import { ConnectorPortError } from "./oauth-pkce.ts";
import type { ParsedCalendarOccurrence } from "./caldav-port.ts";

export const MAX_ICS_BYTES = 2 * 1024 * 1024;
export const MAX_VEVENTS_PER_ICS = 500;
export const RRULE_EVENT_TIMEOUT_MS = 150;
export const RRULE_WORKER_BOOT_TIMEOUT_MS = 5_000;
export const RRULE_SYNC_DEADLINE_MS = 2_000;
export const RRULE_MAX_RESPAWNS = 10;

const MAX_DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const SECONDLY_RX = /\bFREQ=SECONDLY\b/i;

/** Layer 1 synchronous static guard rejecting oversize payloads, >500 VEVENTs, and impossible BYMONTH/BYMONTHDAY rules. */
export function assertStaticRruleTextSafe(ruleText: string): void {
  const unfolded = ruleText.replace(/\r?\n[ \t]/g, "");
  if (SECONDLY_RX.test(unfolded)) {
    throw new ConnectorPortError(400, "UnsupportedRecurrenceFrequency", "FREQ=SECONDLY is rejected");
  }
  const byMonthMatch = /\bBYMONTH=([0-9,+-]+)/i.exec(unfolded);
  const byMonthDayMatch = /\bBYMONTHDAY=([0-9,+-]+)/i.exec(unfolded);
  const months = byMonthMatch ? byMonthMatch[1].split(",").map((s) => Number(s)) : null;
  const days = byMonthDayMatch ? byMonthDayMatch[1].split(",").map((s) => Number(s)) : null;
  if (months && months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) {
    throw new ConnectorPortError(400, "InvalidRecurrenceRule", "RRULE BYMONTH must be 1..12");
  }
  if (days && days.some((d) => !Number.isInteger(d) || d === 0 || Math.abs(d) > 31)) {
    throw new ConnectorPortError(400, "InvalidRecurrenceRule", "RRULE BYMONTHDAY must be -31..31 (non-zero)");
  }
  if (months && days && months.every((m) => days.every((d) => Math.abs(d) > MAX_DAYS_IN_MONTH[m]))) {
    throw new ConnectorPortError(400, "ImpossibleRecurrenceRule", "RRULE BYMONTH/BYMONTHDAY matches no calendar date");
  }
}

export function assertStaticIcsSafe(icsText: string): void {
  if (Buffer.byteLength(icsText, "utf8") > MAX_ICS_BYTES) {
    throw new ConnectorPortError(400, "IcsPayloadTooLarge", `ICS payload exceeds ${MAX_ICS_BYTES} byte limit`);
  }
  const unfolded = icsText.replace(/\r?\n[ \t]/g, "");
  if (SECONDLY_RX.test(unfolded)) {
    throw new ConnectorPortError(400, "UnsupportedRecurrenceFrequency", "FREQ=SECONDLY is rejected");
  }
  const veventCount = (unfolded.match(/BEGIN:VEVENT/gi) ?? []).length;
  if (veventCount > MAX_VEVENTS_PER_ICS) {
    throw new ConnectorPortError(400, "TooManyCalendarEvents", `ICS payload contains ${veventCount} VEVENTs (max ${MAX_VEVENTS_PER_ICS})`);
  }
  for (const line of unfolded.split(/\r?\n/)) {
    if (/^(?:RRULE|EXRULE)\b/i.test(line)) assertStaticRruleTextSafe(line);
  }
}

/** Splits an ICS payload into individual VEVENT-only ICS chunks preserving VCALENDAR header for per-event worker isolation. */
function splitIcsIntoSingleEvents(icsText: string): Array<{ uidHint: string; singleIcs: string }> {
  const unfolded = icsText.replace(/\r?\n[ \t]/g, "");
  const rx = /BEGIN:VEVENT[\s\S]*?END:VEVENT/gi;
  const out: Array<{ uidHint: string; singleIcs: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = rx.exec(unfolded)) !== null) {
    const block = m[0];
    const uidMatch = /^UID(?:;[^:]*)?:([^\r\n]+)/im.exec(block);
    const uidHint = uidMatch?.[1]?.trim() || `vevent_${out.length + 1}`;
    out.push({ uidHint, singleIcs: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${block}\r\nEND:VCALENDAR\r\n` });
  }
  return out;
}

const INLINE_RRULE_WORKER_JS = `
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import crypto from "node:crypto";
const req = createRequire(workerData.baseUrl);
const nodeIcal = req("node-ical");
const rrulePkg = req("rrule");
const { RRule, rrulestr } = rrulePkg;
const DAY_MS = 86_400_000;
const MAX_OCC = 500;
const MAX_PRE = 10_000;
const freqMs = (f) => f === RRule.YEARLY ? 365 * DAY_MS : f === RRule.MONTHLY ? 28 * DAY_MS : f === RRule.WEEKLY ? 7 * DAY_MS : f === RRule.DAILY ? DAY_MS : f === RRule.HOURLY ? 3_600_000 : f === RRule.MINUTELY ? 60_000 : 1_000;
const collect = (r) => !r || typeof r !== "object" ? [] : (typeof r.rrules === "function" || typeof r.exrules === "function") ? [...(r.rrules?.() ?? []), ...(r.exrules?.() ?? [])] : [r];
const normalizeUtcRrule = (s) => s.replace(/DTSTART;TZID=(?:Etc\\/)?(?:UTC|GMT):(\\d{8}T\\d{6})\\b/gi, "DTSTART:$1Z");
parentPort.on("message", (msg) => {
  try {
    const parsed = nodeIcal.sync.parseICS(msg.icsText);
    const winStart = new Date(msg.winStartMs);
    const winEnd = new Date(msg.winEndMs);
    const budget = msg.budget;
    const out = [];
    for (const raw of Object.values(parsed)) {
      if (!raw || typeof raw !== "object" || raw.type !== "VEVENT") continue;
      const uid = String(raw.uid ?? crypto.randomUUID());
      const summary = typeof raw.summary === "string" ? raw.summary : String(raw.summary?.val ?? "(untitled event)");
      const description = typeof raw.description === "string" ? raw.description : String(raw.description?.val ?? "");
      const location = typeof raw.location === "string" ? raw.location : String(raw.location?.val ?? "");
      const startDate = raw.start instanceof Date ? raw.start : new Date(msg.nowMs);
      const endDate = raw.end instanceof Date ? raw.end : new Date(startDate.getTime() + 3_600_000);
      const durationMs = Math.max(0, endDate.getTime() - startDate.getTime());
      if (raw.rrule) {
        const ruleText = normalizeUtcRrule(raw.rrule.toString());
        const parsedRule = rrulestr(ruleText, { dtstart: startDate });
        for (const comp of collect(parsedRule)) {
          const opt = comp.options;
          if (!opt) continue;
          if (opt.freq === RRule.SECONDLY) throw Object.assign(new Error("RRULE FREQ=SECONDLY is rejected"), { code: "UnsupportedRecurrenceFrequency" });
          const rs = opt.dtstart instanceof Date ? opt.dtstart : startDate;
          if (rs.getTime() < winStart.getTime()) {
            const step = freqMs(opt.freq) * Math.max(1, Number(opt.interval ?? 1));
            const sub = Math.max(1, opt.byhour?.length ?? 1) * Math.max(1, opt.byminute?.length ?? 1) * Math.max(1, opt.bysecond?.length ?? 1);
            if (((winStart.getTime() - rs.getTime()) / step) * sub > MAX_PRE) {
              throw Object.assign(new Error("ExcessiveRecurrenceHorizon"), { code: "ExcessiveRecurrenceHorizon" });
            }
          }
        }
        const dates = parsedRule.between(winStart, winEnd, true, (_d, c) => c < MAX_OCC);
        for (const occ of dates) {
          if (out.length >= budget) break;
          const sMs = occ.getTime();
          const occId = occ.toISOString();
          out.push({ uid: uid + "#" + occId, summary, description, location, startMs: sMs, endMs: sMs + durationMs, recurrenceId: occId, remoteUrl: msg.remoteUrl, remoteEtag: msg.remoteEtag, summaryText: (summary + " @ " + occId).slice(0, 500) });
        }
      } else if (out.length < budget) {
        const sMs = startDate.getTime();
        out.push({ uid, summary, description, location, startMs: sMs, endMs: sMs + durationMs, recurrenceId: null, remoteUrl: msg.remoteUrl, remoteEtag: msg.remoteEtag, summaryText: (summary + " @ " + startDate.toISOString()).slice(0, 500) });
      }
    }
    parentPort.postMessage({ id: msg.id, ok: true, events: out });
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, code: err?.code || "IcsParseError", message: err instanceof Error ? err.message : String(err) });
  }
});
try {
  const warmUtc = "BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nBEGIN:VEVENT\\r\\nUID:w1\\r\\nDTSTART:20261220T090000Z\\r\\nDTEND:20261220T100000Z\\r\\nRRULE:FREQ=DAILY;COUNT=400\\r\\nSUMMARY:W\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR";
  const warmTz = "BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nBEGIN:VEVENT\\r\\nUID:w2\\r\\nDTSTART;TZID=America/New_York:20261220T090000\\r\\nDTEND;TZID=America/New_York:20261220T100000\\r\\nRRULE:FREQ=DAILY;COUNT=30\\r\\nSUMMARY:W2\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR";
  const ws = new Date("2026-12-01T00:00:00Z");
  const we = new Date("2027-06-01T00:00:00Z");
  for (let i = 0; i < 3; i++) {
    for (const ics of [warmUtc, warmTz]) {
      const p = nodeIcal.sync.parseICS(ics);
      for (const raw of Object.values(p)) {
        if (raw && typeof raw === "object" && raw.type === "VEVENT" && raw.rrule) {
          rrulestr(normalizeUtcRrule(raw.rrule.toString()), { dtstart: raw.start }).between(ws, we, true, (_d, c) => c < 200);
        }
      }
    }
  }
} catch {}
parentPort.postMessage({ type: "ready" });
`;

class InlineRruleWorkerRunner {
  private worker: Worker | null = null;
  private readyPromise: Promise<Worker> | null = null;
  private seq = 0;

  async ensureReady(signal?: AbortSignal): Promise<Worker> {
    if (signal?.aborted) {
      throw new ConnectorPortError(499, "SyncAborted", "CalDAV recurrence expansion aborted");
    }
    if (!this.worker || !this.readyPromise) {
      const w = new Worker(INLINE_RRULE_WORKER_JS, {
        eval: true,
        workerData: { baseUrl: import.meta.url },
        resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
      });
      this.worker = w;
      this.readyPromise = new Promise<Worker>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          clearTimeout(bootTimer);
          w.off("message", onMsg);
          w.off("error", onErr);
          w.off("exit", onExit);
        };
        const fail = (err: ConnectorPortError) => {
          if (settled) return;
          settled = true;
          cleanup();
          void this.terminate().finally(() => reject(err));
        };
        const onMsg = (msg: { type?: string }) => {
          if (settled || msg?.type !== "ready") return;
          settled = true;
          cleanup();
          resolve(w);
        };
        const onErr = (err: Error) => fail(new ConnectorPortError(503, "RecurrenceWorkerStartupError", err.message));
        const onExit = (code: number) => fail(new ConnectorPortError(503, "RecurrenceWorkerStartupError", `Worker exited during startup (${code})`));
        const bootTimer = setTimeout(
          () => fail(new ConnectorPortError(503, "RecurrenceWorkerStartupError", `RRULE worker startup exceeded ${RRULE_WORKER_BOOT_TIMEOUT_MS}ms`)),
          RRULE_WORKER_BOOT_TIMEOUT_MS,
        );
        bootTimer.unref?.();
        w.on("message", onMsg);
        w.on("error", onErr);
        w.on("exit", onExit);
      });
    }
    if (!signal) return await this.readyPromise;
    return await new Promise<Worker>((resolve, reject) => {
      const onAbort = () => {
        void this.terminate().finally(() =>
          reject(new ConnectorPortError(499, "SyncAborted", "CalDAV recurrence expansion aborted")),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      this.readyPromise!.then(
        (w) => {
          signal.removeEventListener("abort", onAbort);
          if (!signal.aborted) resolve(w);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          if (!signal.aborted) reject(err);
        },
      );
    });
  }

  async terminate(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    this.readyPromise = null;
    if (w) await w.terminate().catch(() => {});
  }

  async expandSingle(payload: {
    icsText: string; remoteUrl: string; remoteEtag: string | null;
    nowMs: number; winStartMs: number; winEndMs: number; budget: number;
    timeoutMs: number; signal?: AbortSignal;
  }): Promise<ParsedCalendarOccurrence[]> {
    const w = await this.ensureReady(payload.signal);
    if (payload.signal?.aborted) throw new ConnectorPortError(499, "SyncAborted", "CalDAV recurrence expansion aborted");
    const id = ++this.seq;
    return await new Promise<ParsedCalendarOccurrence[]>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        w.off("message", onMsg);
        w.off("error", onErr);
        w.off("exit", onExit);
        payload.signal?.removeEventListener("abort", onAbort);
      };
      const failAndKill = (err: ConnectorPortError) => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.terminate().finally(() => reject(err));
      };
      const onMsg = (msg: { id?: number; ok?: boolean; events?: ParsedCalendarOccurrence[]; code?: string; message?: string }) => {
        if (typeof msg?.id !== "number" || msg.id !== id || settled) return;
        settled = true;
        cleanup();
        if (msg.ok) resolve(msg.events ?? []);
        else reject(new ConnectorPortError(400, msg.code ?? "IcsParseError", msg.message ?? "ICS parse error"));
      };
      const onErr = (err: Error) => failAndKill(new ConnectorPortError(400, "RecurrenceWorkerError", err.message));
      const onExit = (code: number) => failAndKill(new ConnectorPortError(400, "RecurrenceExpansionTimeout", `Worker exited (${code})`));
      const onAbort = () => failAndKill(new ConnectorPortError(499, "SyncAborted", "CalDAV recurrence expansion aborted"));
      const timer = setTimeout(() => failAndKill(new ConnectorPortError(400, "RecurrenceExpansionTimeout", `RRULE expansion exceeded ${payload.timeoutMs}ms`)), payload.timeoutMs);
      timer.unref?.();
      w.on("message", onMsg);
      w.on("error", onErr);
      w.on("exit", onExit);
      payload.signal?.addEventListener("abort", onAbort, { once: true });
      w.postMessage({ id, ...payload });
    });
  }
}

/** Direct isolated `.ics` expansion: fails closed with `400 RecurrenceExpansionTimeout` on adversarial RRULEs. */
export async function parseAndExpandIcsIsolated(
  icsText: string,
  opts: {
    remoteUrl: string; remoteEtag: string | null; nowMs?: number;
    windowPastDays?: number; windowFutureDays?: number; remainingBatchBudget?: number;
    eventTimeoutMs?: number; totalDeadlineMs?: number; signal?: AbortSignal;
  },
): Promise<ParsedCalendarOccurrence[]> {
  assertStaticIcsSafe(icsText);
  const items = splitIcsIntoSingleEvents(icsText);
  const nowMs = opts.nowMs ?? Date.now();
  const winStartMs = nowMs - (opts.windowPastDays ?? 30) * 86_400_000;
  const winEndMs = nowMs + (opts.windowFutureDays ?? 180) * 86_400_000;
  const budget = Math.max(0, Math.min(5_000, opts.remainingBatchBudget ?? 5_000));
  const eventTimeoutMs = Math.max(10, opts.eventTimeoutMs ?? RRULE_EVENT_TIMEOUT_MS);
  const totalBudgetMs = Math.max(eventTimeoutMs, opts.totalDeadlineMs ?? RRULE_SYNC_DEADLINE_MS);
  const runner = new InlineRruleWorkerRunner();
  const out: ParsedCalendarOccurrence[] = [];
  try {
    if (items.length === 0) return out;
    await runner.ensureReady(opts.signal);
    const deadlineMs = Date.now() + totalBudgetMs;
    for (const item of items) {
      if (out.length >= budget) break;
      const rem = deadlineMs - Date.now();
      if (rem <= 0) throw new ConnectorPortError(400, "RecurrenceExpansionTimeout", "Total ICS expansion deadline exceeded");
      const evs = await runner.expandSingle({
        icsText: item.singleIcs, remoteUrl: opts.remoteUrl, remoteEtag: opts.remoteEtag,
        nowMs, winStartMs, winEndMs, budget: budget - out.length,
        timeoutMs: Math.min(eventTimeoutMs, rem), signal: opts.signal,
      });
      out.push(...evs);
    }
    return out;
  } finally {
    await runner.terminate();
  }
}

/** Multi-event Option A expansion for `syncCalDavCalendar`: skips single offending VEVENTs, caps respawns & deadline. */
export async function expandCalDavObjectsIsolated(
  objects: ReadonlyArray<{ url: string; etag?: string; data?: unknown }>,
  opts: {
    nowMs?: number; windowPastDays?: number; windowFutureDays?: number;
    eventTimeoutMs?: number; totalDeadlineMs?: number; maxRespawns?: number; signal?: AbortSignal;
  },
): Promise<{ events: ParsedCalendarOccurrence[]; skippedAdversarialUids: string[]; partialTimeout: boolean }> {
  const nowMs = opts.nowMs ?? Date.now();
  const winStartMs = nowMs - (opts.windowPastDays ?? 30) * 86_400_000;
  const winEndMs = nowMs + (opts.windowFutureDays ?? 180) * 86_400_000;
  const eventTimeoutMs = Math.max(10, opts.eventTimeoutMs ?? RRULE_EVENT_TIMEOUT_MS);
  const totalBudgetMs = Math.max(eventTimeoutMs, opts.totalDeadlineMs ?? RRULE_SYNC_DEADLINE_MS);
  const maxRespawns = Math.max(1, opts.maxRespawns ?? RRULE_MAX_RESPAWNS);
  const runner = new InlineRruleWorkerRunner();
  const events: ParsedCalendarOccurrence[] = [];
  const skippedAdversarialUids: string[] = [];
  let respawns = 0;
  let partialTimeout = false;
  let deadlineMs: number | null = null;

  try {
    outer: for (const obj of objects) {
      if (events.length >= 5_000) break;
      if (typeof obj.data !== "string" || !obj.data.trim()) continue;
      if (Buffer.byteLength(obj.data, "utf8") > MAX_ICS_BYTES) {
        skippedAdversarialUids.push(obj.url);
        continue;
      }
      const items = splitIcsIntoSingleEvents(obj.data);
      if (items.length > MAX_VEVENTS_PER_ICS) {
        skippedAdversarialUids.push(obj.url);
        continue;
      }
      for (const item of items) {
        if (events.length >= 5_000) break outer;
        if (opts.signal?.aborted) {
          throw new ConnectorPortError(499, "RecurrenceExpansionAborted", "CalDAV recurrence expansion aborted");
        }
        try {
          assertStaticIcsSafe(item.singleIcs);
          await runner.ensureReady(opts.signal);
          if (deadlineMs === null) deadlineMs = Date.now() + totalBudgetMs;
          const rem = deadlineMs - Date.now();
          if (rem <= 0) { partialTimeout = true; break outer; }
          const evs = await runner.expandSingle({
            icsText: item.singleIcs, remoteUrl: obj.url, remoteEtag: obj.etag ?? null,
            nowMs, winStartMs, winEndMs, budget: 5_000 - events.length,
            timeoutMs: Math.min(eventTimeoutMs, rem), signal: opts.signal,
          });
          events.push(...evs);
        } catch (err) {
          if (opts.signal?.aborted) {
            throw new ConnectorPortError(499, "RecurrenceExpansionAborted", "CalDAV recurrence expansion aborted");
          }
          const code = err instanceof ConnectorPortError ? err.code : "";
          if (code === "RecurrenceWorkerStartupError") {
            partialTimeout = true;
            break outer;
          }
          skippedAdversarialUids.push(item.uidHint);
          if (code === "RecurrenceExpansionTimeout" || code === "RecurrenceWorkerError") {
            respawns += 1;
            if (respawns > maxRespawns) { partialTimeout = true; break outer; }
          }
        }
      }
    }
    return { events, skippedAdversarialUids, partialTimeout };
  } finally {
    await runner.terminate();
  }
}
