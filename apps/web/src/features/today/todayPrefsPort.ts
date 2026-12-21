import {
  DEFAULT_TODAY_LAYOUT_PREFS,
  type TodayCalendarMode,
  type TodayLayoutPrefs,
  type TodayModuleId,
  type TodayPrefsPort,
  type TodayZoneLayout,
} from "@/lib/v055Contracts";

export const TODAY_PREFS_STORAGE_KEY = "silan.today.layout.v1";

const CANONICAL_MODULES: readonly TodayModuleId[] = [
  "calendar",
  "daily_note",
  "followups",
  "recent_spaces",
];
const MODULE_SET = new Set<string>(CANONICAL_MODULES);

const isModuleId = (v: unknown): v is TodayModuleId => typeof v === "string" && MODULE_SET.has(v);
const isZoneLayout = (v: unknown): v is TodayZoneLayout => v === "full" || v === "split";
const isCalendarMode = (v: unknown): v is TodayCalendarMode => v === "day" || v === "week" || v === "month";

function cloneDefaults(): TodayLayoutPrefs {
  return {
    version: 1,
    order: [...DEFAULT_TODAY_LAYOUT_PREFS.order],
    hidden: [...DEFAULT_TODAY_LAYOUT_PREFS.hidden],
    zoneLayout: DEFAULT_TODAY_LAYOUT_PREFS.zoneLayout,
    calendarMode: DEFAULT_TODAY_LAYOUT_PREFS.calendarMode,
  };
}

/** Pure sanitizer for persisted Today layout preferences. */
export function normalizeTodayLayoutPrefs(raw: unknown): TodayLayoutPrefs {
  if (!raw || typeof raw !== "object") return cloneDefaults();
  const obj = raw as Record<string, unknown>;

  const seenOrder = new Set<TodayModuleId>();
  const order: TodayModuleId[] = [];
  if (Array.isArray(obj.order)) {
    for (const item of obj.order) {
      if (isModuleId(item) && !seenOrder.has(item)) {
        seenOrder.add(item);
        order.push(item);
      }
    }
  }
  for (const mod of CANONICAL_MODULES) {
    if (!seenOrder.has(mod)) {
      seenOrder.add(mod);
      order.push(mod);
    }
  }

  const seenHidden = new Set<TodayModuleId>();
  const hidden: TodayModuleId[] = [];
  if (Array.isArray(obj.hidden)) {
    for (const item of obj.hidden) {
      if (isModuleId(item) && !seenHidden.has(item)) {
        seenHidden.add(item);
        hidden.push(item);
      }
    }
  }

  return {
    version: 1,
    order,
    hidden,
    zoneLayout: isZoneLayout(obj.zoneLayout) ? obj.zoneLayout : DEFAULT_TODAY_LAYOUT_PREFS.zoneLayout,
    calendarMode: isCalendarMode(obj.calendarMode) ? obj.calendarMode : DEFAULT_TODAY_LAYOUT_PREFS.calendarMode,
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** SSR-safe localStorage adapter implementing `TodayPrefsPort`. */
export function createLocalTodayPrefsPort(storage?: StorageLike | null): TodayPrefsPort {
  return {
    load(): TodayLayoutPrefs {
      const store = resolveStorage(storage);
      if (!store) return cloneDefaults();
      try {
        const raw = store.getItem(TODAY_PREFS_STORAGE_KEY);
        return raw ? normalizeTodayLayoutPrefs(JSON.parse(raw)) : cloneDefaults();
      } catch {
        return cloneDefaults();
      }
    },
    save(prefs: TodayLayoutPrefs): void {
      const store = resolveStorage(storage);
      if (!store) return;
      try {
        store.setItem(TODAY_PREFS_STORAGE_KEY, JSON.stringify(normalizeTodayLayoutPrefs(prefs)));
      } catch {
        // Ignore storage quota or private-mode errors
      }
    },
    reset(): TodayLayoutPrefs {
      const store = resolveStorage(storage);
      try {
        store?.removeItem(TODAY_PREFS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      return cloneDefaults();
    },
  };
}
