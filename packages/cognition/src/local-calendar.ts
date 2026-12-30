// ============================================================================
// Pure Zero-Dep Local / IANA TimeZone Calendar Arithmetic (Ring-1.5)
// ============================================================================

const LOCAL_CALENDAR_DATE_RX = /^(\d{4})-(\d{2})-(\d{2})$/;
const IANA_TIMEZONE_FORMAT_RX = /^[A-Za-z0-9_+./-]{1,64}$/;
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

export interface ParsedLocalCalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly utcDayNumber: number;
  readonly startMidnightMs: number;
  readonly nextMidnightMs: number;
}

export interface CalendarInstantParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly weekday: number;
  readonly utcDayNumber: number;
  readonly utcOffsetMinutes: number;
}

export function normalizeIanaTimeZone(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !IANA_TIMEZONE_FORMAT_RX.test(trimmed)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function isValidIanaTimeZone(raw: string): boolean {
  return normalizeIanaTimeZone(raw) !== null;
}

function getZonedFormatter(canonicalTimeZone: string): Intl.DateTimeFormat {
  let fmt = zonedFormatterCache.get(canonicalTimeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: canonicalTimeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (zonedFormatterCache.size >= 64) zonedFormatterCache.clear();
    zonedFormatterCache.set(canonicalTimeZone, fmt);
  }
  return fmt;
}

export function getCalendarPartsAtInstant(ms: number, timeZone?: string | null): CalendarInstantParts {
  const canonicalTz = timeZone !== undefined && timeZone !== null ? normalizeIanaTimeZone(timeZone) : null;
  if (timeZone !== undefined && timeZone !== null && canonicalTz === null) {
    throw new RangeError(`InvalidTimeZone: '${timeZone}'`);
  }
  if (!canonicalTz) {
    const d = new Date(ms);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    return {
      year,
      month,
      day,
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      weekday: d.getDay(),
      utcDayNumber: Math.round(Date.UTC(year, month - 1, day) / 86_400_000),
      utcOffsetMinutes: -d.getTimezoneOffset(),
    };
  }
  const parts = getZonedFormatter(canonicalTz).formatToParts(new Date(ms));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
  }
  const utcDayMs = Date.UTC(year, month - 1, day);
  const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const secTruncMs = Math.floor(ms / 1000) * 1000;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: new Date(utcDayMs).getUTCDay(),
    utcDayNumber: Math.round(utcDayMs / 86_400_000),
    utcOffsetMinutes: Math.round((wallUtcMs - secTruncMs) / 60_000),
  };
}

export function resolveCalendarDayStartMs(
  year: number,
  month: number,
  day: number,
  timeZone?: string | null,
): number {
  const canonicalTz = timeZone !== undefined && timeZone !== null ? normalizeIanaTimeZone(timeZone) : null;
  if (timeZone !== undefined && timeZone !== null && canonicalTz === null) {
    throw new RangeError(`InvalidTimeZone: '${timeZone}'`);
  }
  const rolled = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  const y = rolled.getUTCFullYear();
  const m = rolled.getUTCMonth() + 1;
  const d = rolled.getUTCDate();
  if (!canonicalTz) {
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  }
  const targetWallUtc = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const targetDayNum = Math.round(targetWallUtc / 86_400_000);
  let guess = targetWallUtc;
  for (let i = 0; i < 4; i += 1) {
    const p = getCalendarPartsAtInstant(guess, canonicalTz);
    const actualWallUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetWallUtc - actualWallUtc;
    if (diff === 0) return guess;
    guess += diff;
  }
  const finalParts = getCalendarPartsAtInstant(guess, canonicalTz);
  if (finalParts.utcDayNumber < targetDayNum) {
    for (let stepMin = 15; stepMin <= 120; stepMin += 15) {
      const cand = guess + stepMin * 60_000;
      if (getCalendarPartsAtInstant(cand, canonicalTz).utcDayNumber >= targetDayNum) return cand;
    }
  }
  return guess;
}

export function resolveNextLocalDayStartMs(nowMs: number, timeZone?: string | null): number {
  const cur = getCalendarPartsAtInstant(nowMs, timeZone);
  return resolveCalendarDayStartMs(cur.year, cur.month, cur.day + 1, timeZone);
}

export function parseLocalCalendarDateParts(
  value: string,
  timeZone?: string | null,
): ParsedLocalCalendarDate | null {
  const m = LOCAL_CALENDAR_DATE_RX.exec(value);
  if (!m) return null;
  if (timeZone !== undefined && timeZone !== null && normalizeIanaTimeZone(timeZone) === null) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isSafeInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const checkUtc = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  if (
    !Number.isFinite(checkUtc.getTime()) ||
    checkUtc.getUTCFullYear() !== year ||
    checkUtc.getUTCMonth() !== month - 1 ||
    checkUtc.getUTCDate() !== day
  ) {
    return null;
  }
  const startMs = resolveCalendarDayStartMs(year, month, day, timeZone);
  const nextMidnightMs = resolveCalendarDayStartMs(year, month, day + 1, timeZone);
  if (!Number.isFinite(startMs) || !Number.isFinite(nextMidnightMs) || nextMidnightMs <= startMs) {
    return null;
  }
  const utcDayNumber = Math.round(checkUtc.getTime() / 86_400_000);
  return { year, month, day, utcDayNumber, startMidnightMs: startMs, nextMidnightMs };
}

const LOCAL_WALL_CLOCK_ISO_RX = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const EXPLICIT_ISO_OFFSET_RX = /[Zz]|[+-]\d{2}(?::?\d{2})?$/;

/**
 * Resolves a `validAtIso` string into epoch ms in `timeZone` (or process local time when omitted):
 * - Bare `YYYY-MM-DD` resolves to `nextMidnightMs - 1` (end of that local calendar day) so both
 *   full-day `[startMidnightMs, nextMidnightMs)` windows and facts recorded earlier on that same day match.
 * - Explicit offset timestamps (`Z` / `±HH:MM`) preserve their exact instant.
 * - Offset-less wall-clock timestamps (`YYYY-MM-DDTHH:mm[:ss[.sss]]`) resolve in `timeZone`.
 */
export function resolveValidAtIsoMs(value: string, timeZone?: string | null): number | null {
  const trimmed = value.trim();
  const date = parseLocalCalendarDateParts(trimmed.slice(0, 10), timeZone);
  if (!date) return null;
  if (trimmed.length === 10) return date.nextMidnightMs - 1;
  if (EXPLICIT_ISO_OFFSET_RX.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const tm = LOCAL_WALL_CLOCK_ISO_RX.exec(trimmed);
  if (!tm) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const hour = Number(tm[4]);
  const minute = Number(tm[5]);
  const second = tm[6] !== undefined ? Number(tm[6]) : 0;
  const milli = tm[7] !== undefined ? Number(tm[7].padEnd(3, "0")) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const canonicalTz = timeZone !== undefined && timeZone !== null ? normalizeIanaTimeZone(timeZone) : null;
  if (!canonicalTz) {
    return new Date(date.year, date.month - 1, date.day, hour, minute, second, milli).getTime();
  }
  const targetWallUtc = Date.UTC(date.year, date.month - 1, date.day, hour, minute, second);
  let guess = targetWallUtc;
  for (let i = 0; i < 4; i += 1) {
    const p = getCalendarPartsAtInstant(guess, canonicalTz);
    const actualWallUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetWallUtc - actualWallUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess + milli;
}
