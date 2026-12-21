import { format } from "date-fns";
import { listConnectorAccounts, listConnectorItems } from "@/api/connectorsNodesApi";
import type { ConnectorAccount, ConnectorItem } from "@/lib/v04Contracts";
import { formatDailyDateKey } from "@/features/today/todayDailyNote";

export interface TodayScheduleEvent {
  id: string;
  accountId: string;
  accountLabel: string;
  spaceId: string;
  title: string;
  occurredAtMs: number;
  dateKey: string;
  timeLabel: string;
}

function normalizeCalendarEvent(account: ConnectorAccount, item: ConnectorItem): TodayScheduleEvent {
  const when = new Date(item.occurredAtMs);
  const validDate = Number.isFinite(when.getTime()) ? when : new Date(0);
  const rawTitle = item.summaryText.trim();
  return {
    id: item.id,
    accountId: account.id,
    accountLabel: account.label.trim() || "日程",
    spaceId: item.spaceId || account.spaceId,
    title: rawTitle || "未命名日程",
    occurredAtMs: item.occurredAtMs,
    dateKey: formatDailyDateKey(validDate),
    timeLabel: format(validDate, "HH:mm"),
  };
}

/**
 * Loads real CalDAV schedule events via `listConnectorAccounts` + `listConnectorItems`.
 * Zero mock data: returns `{ connectedCount: 0, events: [] }` when no active CalDAV account exists.
 */
export async function loadCaldavScheduleEvents(opts?: {
  enabled?: boolean;
  listAccounts?: typeof listConnectorAccounts;
  listItems?: typeof listConnectorItems;
}): Promise<{ connectedCount: number; events: TodayScheduleEvent[] }> {
  if (opts?.enabled === false) {
    return { connectedCount: 0, events: [] };
  }
  const fetchAccounts = opts?.listAccounts ?? listConnectorAccounts;
  const fetchItems = opts?.listItems ?? listConnectorItems;

  let accounts: ConnectorAccount[];
  try {
    const res = await fetchAccounts();
    accounts = Array.isArray(res?.accounts) ? res.accounts : [];
  } catch {
    return { connectedCount: 0, events: [] };
  }

  const activeCaldav = accounts.filter(
    (acc) => acc.kind === "calendar_caldav" && acc.status === "active",
  );
  if (activeCaldav.length === 0) {
    return { connectedCount: 0, events: [] };
  }

  const perAccountResults = await Promise.all(
    activeCaldav.map(async (account) => {
      try {
        const res = await fetchItems(account.spaceId, account.id, { limit: 120 });
        const items = Array.isArray(res?.items) ? res.items : [];
        return items
          .filter((item) => item.itemKind === "calendar_event")
          .map((item) => normalizeCalendarEvent(account, item));
      } catch {
        return [] as TodayScheduleEvent[];
      }
    }),
  );

  const events = perAccountResults
    .flat()
    .sort((a, b) => a.occurredAtMs - b.occurredAtMs || a.id.localeCompare(b.id));

  return { connectedCount: activeCaldav.length, events };
}

export function extractScheduleActivityDates(events: readonly TodayScheduleEvent[]): Set<string> {
  const dates = new Set<string>();
  for (const ev of events) {
    if (ev.dateKey) dates.add(ev.dateKey);
  }
  return dates;
}

export function eventsForDate(
  events: readonly TodayScheduleEvent[],
  dateKey: string,
): TodayScheduleEvent[] {
  return events.filter((ev) => ev.dateKey === dateKey);
}
