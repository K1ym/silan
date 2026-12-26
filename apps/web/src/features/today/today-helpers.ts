import type {
  DailyCalendarDaySummary,
  DailyCalendarMonthSummary,
  DailyDateKey,
  DailyMonthKey,
  DailySnapshot,
  LedgerCommitment,
} from "../../transport/w3a-types.ts";
import type { WorkbenchNoteItem } from "../../workbench/types.ts";

export type TodayCalendarGranularity = "day" | "week" | "month";

export const MAX_PINNED_WIDGETS = 4;

export interface TodayPinnedWidget {
  readonly id: string;
  readonly title: string;
  readonly valueLabel: string;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly targetTabId?: string;
}

export function toLocalDateKey(date: Date = new Date()): DailyDateKey {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function toMonthKey(dateKey: DailyDateKey): DailyMonthKey {
  return dateKey.slice(0, 7);
}

export function parseDateKeyLocal(dateKey: DailyDateKey): Date {
  const y = Number(dateKey.slice(0, 4));
  const m = Number(dateKey.slice(5, 7));
  const d = Number(dateKey.slice(8, 10));
  return new Date(y, m - 1, d);
}

export function shiftDateKey(dateKey: DailyDateKey, deltaDays: number): DailyDateKey {
  const dt = parseDateKeyLocal(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  return toLocalDateKey(dt);
}

export function shiftMonthKey(monthKey: DailyMonthKey, deltaMonths: number): DailyMonthKey {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
}

export function getSurroundingDates(centerDateKey: DailyDateKey): DailyDateKey[] {
  const out: DailyDateKey[] = [];
  for (let offset = -3; offset <= 3; offset += 1) {
    out.push(shiftDateKey(centerDateKey, offset));
  }
  return out;
}

export function getWeekDates(anchorDateKey: DailyDateKey): DailyDateKey[] {
  const dt = parseDateKeyLocal(anchorDateKey);
  const mondayOffset = (dt.getDay() + 6) % 7;
  const monday = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - mondayOffset);
  const out: DailyDateKey[] = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    out.push(toLocalDateKey(cur));
  }
  return out;
}

export function getMonthGridDates(monthKey: DailyMonthKey): Array<{ dateKey: DailyDateKey; inMonth: boolean }> {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const startDate = new Date(y, m - 1, 1 - startOffset);
  const cells: Array<{ dateKey: DailyDateKey; inMonth: boolean }> = [];
  for (let i = 0; i < 35; i += 1) {
    const cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
    const key = toLocalDateKey(cur);
    cells.push({ dateKey: key, inMonth: key.startsWith(monthKey) });
  }
  // Extend to 42 cells only when the month overflows 5 calendar rows
  const lastInMonth = new Date(y, m, 0).getDate();
  if (startOffset + lastInMonth > 35) {
    for (let i = 35; i < 42; i += 1) {
      const cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
      const key = toLocalDateKey(cur);
      cells.push({ dateKey: key, inMonth: key.startsWith(monthKey) });
    }
  }
  return cells;
}

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export function formatWeekdayShort(dateKey: DailyDateKey): string {
  const dt = parseDateKeyLocal(dateKey);
  return WEEKDAY_ZH[dt.getDay()] ?? "";
}

export function formatDateHeading(dateKey: DailyDateKey): string {
  const dt = parseDateKeyLocal(dateKey);
  return `${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月 ${dt.getDate()} 日 · ${WEEKDAY_ZH[dt.getDay()] ?? ""}`;
}

export function formatMonthHeading(monthKey: DailyMonthKey): string {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  return `${y} 年 ${m} 月`;
}

export function deriveLivePinnedWidgetsFromNotes(
  notes: Readonly<Record<string, WorkbenchNoteItem>>,
): TodayPinnedWidget[] {
  const widgets: TodayPinnedWidget[] = [];
  for (const note of Object.values(notes)) {
    for (const block of note.blocks) {
      if (block.kind === "surface" && block.surfaceMeta) {
        widgets.push({
          id: `w_${note.id}_${block.id}`,
          title: block.surfaceMeta.title,
          valueLabel: block.surfaceMeta.totalLabel || "模块就绪",
          summary: block.surfaceMeta.formulaSummary,
          sourceLabel: `来自笔记「${note.title}」`,
          targetTabId: `tab_note_${note.id}`,
        });
        if (widgets.length >= MAX_PINNED_WIDGETS) return widgets;
      }
    }
  }
  return widgets;
}

export function createDemoTodayCalendar(todayKey: DailyDateKey): DailyCalendarMonthSummary {
  const month = toMonthKey(todayKey);
  const prev1 = shiftDateKey(todayKey, -1);
  const prev2 = shiftDateKey(todayKey, -2);
  const days: DailyCalendarDaySummary[] = [
    {
      date: todayKey,
      noteId: `daily_${todayKey}`,
      hasNote: true,
      blockCount: 3,
      memoryCount: 2,
      wikiUpdateCount: 1,
      followupCount: 3,
    },
    ...(prev1.startsWith(month)
      ? [
          {
            date: prev1,
            noteId: `daily_${prev1}`,
            hasNote: true,
            blockCount: 2,
            memoryCount: 1,
            wikiUpdateCount: 0,
            followupCount: 1,
          },
        ]
      : []),
    ...(prev2.startsWith(month)
      ? [
          {
            date: prev2,
            noteId: `daily_${prev2}`,
            hasNote: true,
            blockCount: 1,
            memoryCount: 1,
            wikiUpdateCount: 1,
            followupCount: 0,
          },
        ]
      : []),
  ];
  return { month, days };
}

export function createDemoTodaySnapshot(dateKey: DailyDateKey, todayKey: DailyDateKey): DailySnapshot {
  const now = Date.now();
  if (dateKey !== todayKey) {
    return {
      date: dateKey,
      note: {
        id: `daily_${dateKey}`,
        spaceId: "personal",
        compartmentId: "cmp_daily",
        title: `${dateKey} 日常记录`,
        revision: 1,
        tags: ["daily"],
        createdAtMs: now - 86_400_000,
        updatedAtMs: now - 86_400_000,
        sections: [],
        blocks: [
          {
            id: `blk_hist_${dateKey}`,
            noteId: `daily_${dateKey}`,
            sectionId: null,
            position: 0,
            kind: "paragraph",
            headingLevel: null,
            content: "已回溯当日行程整理与阅读复盘备忘，所有记录均保存在本机。",
            contentHash: "a1b2c3d4",
            author: "user",
            attribution: {
              author: "user",
              actorId: "human:local",
              createdAtMs: now - 86_400_000,
              updatedAtMs: now - 86_400_000,
              revision: 1,
            },
          },
        ],
      },
      distilledMemories: [],
      wikiUpdates: [],
      followups: { owedByMe: [], owedToMe: [] },
      lastCompileReceipt: null,
    };
  }

  return {
    date: dateKey,
    note: {
      id: `daily_${dateKey}`,
      spaceId: "personal",
      compartmentId: "cmp_daily",
      title: `${dateKey} 今日随手记`,
      revision: 2,
      tags: ["daily"],
      createdAtMs: now - 3_600_000,
      updatedAtMs: now - 600_000,
      sections: [],
      blocks: [
        {
          id: "blk_today_1",
          noteId: `daily_${dateKey}`,
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "09:10 核对京都 5 日慢逛手册：确定 11 月 14 日早班直飞，岚山与东山安排在清晨 07:30 错峰步行。",
          contentHash: "c1d2e3f4",
          author: "user",
          attribution: {
            author: "user",
            actorId: "human:local",
            createdAtMs: now - 3_600_000,
            updatedAtMs: now - 3_600_000,
            revision: 1,
          },
        },
        {
          id: "blk_today_2",
          noteId: `daily_${dateKey}`,
          sectionId: null,
          position: 1,
          kind: "paragraph",
          headingLevel: null,
          content: "下午梳理认知科学第 4 讲阅读卡片，并同林溪确认四条河原町酒店的含早房型与取消政策。",
          contentHash: "d4e5f6a7",
          author: "user",
          attribution: {
            author: "user",
            actorId: "human:local",
            createdAtMs: now - 1_200_000,
            updatedAtMs: now - 600_000,
            revision: 2,
          },
        },
      ],
    },
    distilledMemories: [
      {
        id: "mem_today_1",
        title: "旅行偏好舒缓步行节奏，早晨 07:30 错峰避开人流",
        content: "热门景点优先安排在清晨时段，午后保留至少 1.5 小时自由休憩与茶室阅读时间。",
        provenance: "stated",
        recordedAtMs: now - 1_800_000,
      },
    ],
    wikiUpdates: [
      {
        batchId: "wbatch_demo_01",
        createdNoteIds: [],
        updatedNoteIds: ["wiki_travel_pace"],
        receiptSummary: "已更新个人知识页《京都慢逛路线与错峰习惯》1 处最新行程记录",
        createdAtMs: now - 900_000,
      },
    ],
    followups: {
      owedByMe: [
        {
          id: "cmt_1",
          spaceId: "sp_travel_kyoto",
          title: "核对同行朋友的饮食偏好与酒店入住时间",
          direction: "owed_by_me",
          directionLabel: "我来跟进",
          status: "accepted",
        },
      ],
      owedToMe: [
        {
          id: "cmt_3",
          spaceId: "sp_travel_kyoto",
          title: "林溪周末前确认四条河原町酒店房型偏好",
          direction: "owed_to_me",
          directionLabel: "对方跟进",
          status: "accepted",
        },
      ],
    },
    lastCompileReceipt: null,
  };
}

export function createDemoPinnedWidgets(): TodayPinnedWidget[] {
  return [
    {
      id: "pin_calc_01",
      title: "5 日行程预算测算器",
      valueLabel: "¥8,600.00",
      summary: "日均 ¥1,600 × 5 天 × (1 + 7.5% 机动余量) · 离线可用",
      sourceLabel: "京都秋季 5 日慢逛手册",
      targetTabId: "tab_note_kyoto",
    },
    {
      id: "pin_arrival_02",
      title: "本周阅读与学习窗口",
      valueLabel: "08:00 – 09:30",
      summary: "认知科学第 4 讲精读与 3 条自测卡片复盘",
      sourceLabel: "个人日历",
    },
    {
      id: "pin_loss_03",
      title: "本月家庭弹性预算余量",
      valueLabel: "¥600 / ¥9,200",
      summary: "京都交通直接刷 IC 卡比周游券节省 ¥320",
      sourceLabel: "京都 5 日行程与费用对照表",
      targetTabId: "tab_art_matrix",
    },
  ];
}

export function isCommitmentCompleted(cm: Pick<LedgerCommitment, "status">): boolean {
  return cm.status === "fulfilled";
}

export function isCommitmentReleased(cm: Pick<LedgerCommitment, "status">): boolean {
  return cm.status === "released";
}
