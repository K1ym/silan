import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { subMonths } from "date-fns";
import ts from "typescript";
import { DEFAULT_TODAY_LAYOUT_PREFS, type TodayLayoutPrefs } from "../src/lib/v055Contracts.ts";
import type { ConnectorAccount, ConnectorItem } from "../src/lib/v04Contracts.ts";
import type { DaemonEffectSummary, DaemonNote } from "../src/api/silanTypes.ts";
import type { MemoryConflict, SpaceCommitment, SpaceDeliberation, SpaceItem, SpaceNote } from "../src/types/domain.ts";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const out = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
        fileName: filePath,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { TODAY_PREFS_STORAGE_KEY, createLocalTodayPrefsPort, normalizeTodayLayoutPrefs } = await import("../src/features/today/todayPrefsPort.ts");
const {
  appendLineToDailyNote, dailyTagForDate, ensureDailyNoteForDate, extractNoteActivityDates, findDailyNoteForDate,
  formatDailyDateKey, resetDailyNoteMutexForTest, selectDefaultPersonalSpace,
} = await import("../src/features/today/todayDailyNote.ts");
const { loadCaldavScheduleEvents } = await import("../src/features/today/todaySchedule.ts");
const { TodayCalendarPanel, shiftCalendarDate } = await import("../src/features/today/TodayCalendarPanel.tsx");
const { TodayLayoutDrawer } = await import("../src/features/today/TodayLayoutDrawer.tsx");
const { TodayWorkspace } = await import("../src/features/today/TodayWorkspace.tsx");

function createMemoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
}

function makeSpace(overrides: Partial<SpaceItem> & { id: string; name: string }): SpaceItem {
  return { monogram: overrides.name.slice(0, 1), mountedFolders: [], compartmentId: `comp-${overrides.id}`, lifecycleState: "active", spaceKind: "personal", updatedAtMs: 1_760_000_000_000, ...overrides };
}

function makeDaemonNote(id: string, spaceId: string, dateKey: string, text = ""): DaemonNote {
  return { id, spaceId, title: `${dateKey} 随手记`, revision: 1, tags: ["today-daily", dailyTagForDate(dateKey)], blocks: [{ id: "b1", kind: "paragraph", content: text, author: "user", updatedAtMs: 1_760_000_000_000 }], createdAtMs: 1_760_000_000_000, updatedAtMs: 1_760_000_000_000 };
}

test("W1-C-1: todayPrefsPort handles defaults, roundtrip, normalization, corrupt JSON & reset", () => {
  assert.deepEqual(createLocalTodayPrefsPort(null).load(), DEFAULT_TODAY_LAYOUT_PREFS);
  const mem = createMemoryStorage();
  const port = createLocalTodayPrefsPort(mem);
  assert.deepEqual(port.load(), DEFAULT_TODAY_LAYOUT_PREFS);

  const custom: TodayLayoutPrefs = { version: 1, order: ["daily_note", "calendar", "recent_spaces", "followups"], hidden: ["recent_spaces"], zoneLayout: "split", calendarMode: "month" };
  port.save(custom);
  assert.deepEqual(port.load(), custom);

  const normalized = normalizeTodayLayoutPrefs({ version: 1, order: ["followups", "followups", "invalid"], hidden: ["calendar", "calendar", "bad"], zoneLayout: "x", calendarMode: "y" });
  assert.deepEqual(normalized.order, ["followups", "calendar", "daily_note", "recent_spaces"]);
  assert.deepEqual(normalized.hidden, ["calendar"]);
  assert.equal(normalized.zoneLayout, DEFAULT_TODAY_LAYOUT_PREFS.zoneLayout);
  assert.equal(normalized.calendarMode, DEFAULT_TODAY_LAYOUT_PREFS.calendarMode);

  mem.setItem(TODAY_PREFS_STORAGE_KEY, "{corrupt-json");
  assert.deepEqual(port.load(), DEFAULT_TODAY_LAYOUT_PREFS);
  port.save(custom);
  assert.deepEqual(port.reset(), DEFAULT_TODAY_LAYOUT_PREFS);
  assert.equal(mem.getItem(TODAY_PREFS_STORAGE_KEY), null);
});

test("W1-C-2: todayDailyNote strictly excludes archived/shared spaces & deduplicates concurrent creates", async () => {
  resetDailyNoteMutexForTest();
  const archived = makeSpace({ id: "sp-arch", name: "已归档", lifecycleState: "archived", spaceKind: "personal" });
  const shared = makeSpace({ id: "sp-shared", name: "共享协作", lifecycleState: "active", spaceKind: "shared" });
  const personal = makeSpace({ id: "sp-me", name: "日常手记", lifecycleState: "active", spaceKind: "personal" });

  assert.equal(selectDefaultPersonalSpace([archived, shared]), null);
  assert.equal(selectDefaultPersonalSpace([archived, shared, personal])?.id, "sp-me");

  const sharedNote: SpaceNote = { id: "n-shared", spaceId: "sp-shared", title: "2026-12-21 随手记", summary: "", revision: 1, updatedAt: "刚刚", wordCount: "0 字", blocks: [], tags: ["daily:2026-12-21"] };
  const personalNote: SpaceNote = { id: "n-me", spaceId: "sp-me", title: "2026-12-20 随手记", summary: "", revision: 1, updatedAt: "刚刚", wordCount: "0 字", blocks: [], tags: ["daily:2026-12-20"] };
  const notesMap = { "sp-shared": [sharedNote], "sp-me": [personalNote] };
  assert.equal(findDailyNoteForDate(notesMap, [archived, shared, personal], "2026-12-21"), null);
  assert.equal(findDailyNoteForDate(notesMap, [archived, shared, personal], "2026-12-20")?.note.id, "n-me");
  assert.deepEqual([...extractNoteActivityDates(notesMap, [archived, shared, personal])], ["2026-12-20"]);

  let createCalls = 0;
  const deduped = await ensureDailyNoteForDate({
    spaceId: "sp-me", dateKey: "2026-12-21", initialText: "重复触发",
    client: {
      listNotes: async () => ({ notes: [makeDaemonNote("n-live", "sp-me", "2026-12-21", "已有内容")] }),
      createNote: async () => { createCalls += 1; return { note: makeDaemonNote("n-dup", "sp-me", "2026-12-21") }; },
    },
  });
  assert.equal(deduped.id, "n-live");
  assert.equal(createCalls, 0);

  let concurrentCreates = 0;
  let releaseList!: () => void;
  const listGate = new Promise<void>((resolve) => { releaseList = resolve; });
  const slowClient = {
    listNotes: async () => { await listGate; return { notes: [] }; },
    createNote: async () => { concurrentCreates += 1; return { note: makeDaemonNote("n-created", "sp-me", "2026-12-22", "首次写入") }; },
  };
  const p1 = ensureDailyNoteForDate({ spaceId: "sp-me", dateKey: "2026-12-22", initialText: "首次写入", client: slowClient });
  const p2 = ensureDailyNoteForDate({ spaceId: "sp-me", dateKey: "2026-12-22", initialText: "首次写入", client: slowClient });
  releaseList();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.id, "n-created");
  assert.equal(r2.id, "n-created");
  assert.equal(concurrentCreates, 1);

  // R1-B2 & R1-B3: ensureDailyNoteForDate appends initialText when liveMatch exists (never silently drops),
  // and concurrent appendLineToDailyNote calls serialize revisions & scrub secrets
  let rev = 1;
  const blocks: DaemonNote["blocks"] = [{ id: "b1", kind: "paragraph", content: "已有内容", author: "user", updatedAtMs: 1 }];
  const fullClient = {
    listNotes: async () => ({ notes: [{ ...makeDaemonNote("n-live", "sp-me", "2026-12-23"), revision: rev, blocks: [...blocks] }] }),
    createNote: async () => { throw new Error("should not create duplicate"); },
    getNote: async () => ({ note: { ...makeDaemonNote("n-live", "sp-me", "2026-12-23"), revision: rev, blocks: [...blocks] } }),
    editNote: async (_sp: string, _id: string, payload: { baseRevision: number; operations: Array<{ op: string; content?: string }> }) => {
      assert.equal(payload.baseRevision, rev, "concurrent daily note edits must serialize revisions without 409");
      rev += 1;
      for (const op of payload.operations) {
        if (op.op === "insert" && op.content) blocks.push({ id: `b${rev}`, kind: "paragraph", content: op.content, author: "user", updatedAtMs: rev });
      }
      return { note: { ...makeDaemonNote("n-live", "sp-me", "2026-12-23"), revision: rev, blocks: [...blocks] } };
    },
  };
  const appended = await ensureDailyNoteForDate({ spaceId: "sp-me", dateKey: "2026-12-23", initialText: "冷启动输入不丢", client: fullClient });
  assert.ok(appended.blocks.some((b) => b.content.includes("冷启动输入不丢")));

  const [a1, a2] = await Promise.all([
    appendLineToDailyNote({ spaceId: "sp-me", dateKey: "2026-12-23", line: "- 10:00 对稿 sk-1234567890abcdef1234567890", client: fullClient }),
    appendLineToDailyNote({ spaceId: "sp-me", dateKey: "2026-12-23", line: "- 15:30 复核", client: fullClient }),
  ]);
  assert.equal(a1.revision, 3);
  assert.equal(a2.revision, 4);
  assert.ok(a2.blocks.every((b) => !b.content.includes("sk-1234567890abcdef1234567890")), "CalDAV event secrets must be scrubbed before write");
  assert.ok(a2.blocks.some((b) => b.content.includes("- 15:30 复核")));

  // R2-B1: failed serialized daily-note op must never leak unhandledRejection and must let subsequent ops succeed
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    let failFirst = true;
    const flakyClient = {
      ...fullClient,
      editNote: async (sp: string, id: string, payload: { baseRevision: number; operations: Array<{ op: string; content?: string }> }) => {
        if (failFirst) { failFirst = false; throw new Error("HTTP 500 transient"); }
        return fullClient.editNote(sp, id, payload);
      },
    };
    await assert.rejects(
      () => appendLineToDailyNote({ spaceId: "sp-me", dateKey: "2026-12-23", line: "- 16:00 失败测试", client: flakyClient }),
      /HTTP 500 transient/,
    );
    const recovered = await appendLineToDailyNote({ spaceId: "sp-me", dateKey: "2026-12-23", line: "- 17:00 恢复写入", client: flakyClient });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandled.length, 0, "serializeDailyNoteOp must never emit unhandledRejection");
    assert.ok(recovered.blocks.some((b) => b.content.includes("- 17:00 恢复写入")));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("W1-C-3: todaySchedule returns empty when disconnected & filters/sorts real CalDAV calendar_event items", async () => {
  let itemsCalled = 0;
  const mailOnly: ConnectorAccount = { id: "acc-mail", spaceId: "sp-1", compartmentId: "c1", kind: "email_imap_smtp", label: "邮箱", accountAddress: "a@example.com", config: {}, authMode: "app_password", allowPrivateLan: false, status: "active", createdAtMs: 1, updatedAtMs: 1 };
  const emptyRes = await loadCaldavScheduleEvents({
    listAccounts: async () => ({ accounts: [mailOnly] }),
    listItems: async () => { itemsCalled += 1; return { items: [] }; },
  });
  assert.deepEqual(emptyRes, { connectedCount: 0, events: [] });
  assert.equal(itemsCalled, 0);

  const calAccount: ConnectorAccount = { ...mailOnly, id: "acc-cal", kind: "calendar_caldav", label: "工作日程", accountAddress: "cal@example.com" };
  const tLate = new Date(2026, 11, 21, 15, 30).getTime();
  const tEarly = new Date(2026, 11, 21, 9, 0).getTime();
  const rawItems: ConnectorItem[] = [
    { id: "e-late", accountId: "acc-cal", spaceId: "sp-1", compartmentId: "c1", itemKind: "calendar_event", remoteUid: "u2", remoteEtag: null, summaryText: "下午对稿", bodyArtifactRel: null, occurredAtMs: tLate, updatedAtMs: tLate },
    { id: "m-skip", accountId: "acc-cal", spaceId: "sp-1", compartmentId: "c1", itemKind: "email_message", remoteUid: "u3", remoteEtag: null, summaryText: "非日程邮件", bodyArtifactRel: null, occurredAtMs: tEarly, updatedAtMs: tEarly },
    { id: "e-early", accountId: "acc-cal", spaceId: "sp-1", compartmentId: "c1", itemKind: "calendar_event", remoteUid: "u1", remoteEtag: null, summaryText: "晨会同步", bodyArtifactRel: null, occurredAtMs: tEarly, updatedAtMs: tEarly },
  ];
  const res = await loadCaldavScheduleEvents({ listAccounts: async () => ({ accounts: [calAccount] }), listItems: async () => ({ items: rawItems }) });
  assert.equal(res.connectedCount, 1);
  assert.deepEqual(res.events.map((e) => [e.id, e.timeLabel]), [["e-early", "09:00"], ["e-late", "15:30"]]);
});

test("W1-C-4: TodayCalendarPanel SSR renders month/week/day modes, Nov 2026 day 30, Dec 31 clamp, and 0px disconnected schedule", () => {
  assert.equal(formatDailyDateKey(subMonths(new Date(2026, 11, 31), 1)), "2026-11-30");
  assert.equal(formatDailyDateKey(shiftCalendarDate(new Date(2026, 11, 31), "month", -1)), "2026-11-30");

  const nov2026 = new Date(2026, 10, 15);
  const baseProps = {
    selectedDate: nov2026, todayDate: nov2026, noteDates: new Set(["2026-11-15"]),
    followupDates: new Set(["2026-11-20"]), scheduleDates: new Set<string>(),
    caldavConnectedCount: 0, selectedDayEvents: [], onSelectDate: () => {}, onChangeMode: () => {},
  };

  const monthHtml = renderToStaticMarkup(React.createElement(TodayCalendarPanel, { ...baseProps, mode: "month" }));
  assert.match(monthHtml, /role="tablist"/);
  assert.match(monthHtml, /role="tab"/);
  assert.match(monthHtml, /aria-selected="true"/);
  assert.match(monthHtml, /data-date-key="2026-11-30"/, "Nov 2026 month grid must include Nov 30");
  assert.doesNotMatch(monthHtml, /data-schedule-section="true"/);

  const weekHtml = renderToStaticMarkup(React.createElement(TodayCalendarPanel, { ...baseProps, mode: "week" }));
  assert.match(weekHtml, /data-date-key="2026-11-15"/);
  const dayHtml = renderToStaticMarkup(React.createElement(TodayCalendarPanel, { ...baseProps, mode: "day" }));
  assert.match(dayHtml, /2026年11月15日/);

  const connectedHtml = renderToStaticMarkup(React.createElement(TodayCalendarPanel, {
    ...baseProps, mode: "day", caldavConnectedCount: 1, onLogEventToNote: () => {},
    selectedDayEvents: [{ id: "ev-1", accountId: "acc-1", accountLabel: "个人日程", spaceId: "sp-1", title: "书展核对", occurredAtMs: nov2026.getTime(), dateKey: "2026-11-15", timeLabel: "10:00" }],
  }));
  assert.match(connectedHtml, /data-schedule-section="true"/);
  assert.match(connectedHtml, /书展核对/);
  assert.match(connectedHtml, /记入随手记/);
});

test("W1-C-5: TodayWorkspace SSR enforces 0px calm day & canonical rich day with zero banned/legacy terms", () => {
  const personal = makeSpace({ id: "sp-me", name: "日常手记" });
  const today = new Date(2026, 11, 21, 9, 0);
  const noopOutcome = async () => ({ ok: true, message: "ok" });

  const calmHtml = renderToStaticMarkup(React.createElement(TodayWorkspace, {
    spaces: [personal], notesBySpace: {}, commitments: [], conflicts: [], effects: [], delibsBySpace: {},
    prefsPort: createLocalTodayPrefsPort(null), onToggleCommitment: noopOutcome, onResolveConflict: noopOutcome,
    onOpenSpace: () => {}, onNotify: () => {}, todayDate: today,
  }));
  assert.match(calmHtml, /今日随手记/);
  assert.doesNotMatch(calmHtml, /data-attention-section="true"/);
  assert.doesNotMatch(calmHtml, /data-schedule-section="true"/);
  assert.doesNotMatch(calmHtml, /data-module="followups"/);

  const effect: DaemonEffectSummary = { effectId: "eff-1", spaceId: "sp-me", portId: "email_smtp", sinkId: "reader-list", effectiveClass: "irreversible", state: "Prepared", updatedAtMs: today.getTime() };
  const delib: SpaceDeliberation = { id: "delib-1", spaceId: "sp-me", question: "展馆照明方案", chosen: "改用充电磁性书灯", rejected: "插电落地灯", flipCondition: "展馆公告仅提供基础照明", status: "flipped", attribution: "显式裁决", dateLabel: "刚刚" };
  const conflict: MemoryConflict = { id: "cf-1", topic: "咖啡豆补货周期", existingMemoryId: "m1", incomingMemoryId: "m2", existing: { text: "每月 10 号补货 6 公斤", source: "记事", space: "日常手记" }, incoming: { text: "每两周补货 4 公斤", source: "对话", space: "日常手记" } };
  const commitments: SpaceCommitment[] = [
    { id: "cm-1", spaceId: "sp-me", title: "把序言发给小乔", direction: "owed_by_me", posture: "drive", status: "accepted", done: false },
    { id: "cm-2", spaceId: "sp-me", title: "林澈发来咖啡豆报价", direction: "owed_to_me", posture: "watch", status: "accepted", done: false },
  ];

  const richHtml = renderToStaticMarkup(React.createElement(TodayWorkspace, {
    spaces: [personal], notesBySpace: {}, commitments, conflicts: [conflict], effects: [effect], delibsBySpace: { "sp-me": [delib] },
    prefsPort: createLocalTodayPrefsPort(null), onToggleCommitment: noopOutcome, onResolveConflict: noopOutcome,
    onDecideEffect: noopOutcome, onOpenSpace: () => {}, onNotify: () => {}, todayDate: today,
  }));
  for (const required of ["等待确认", "前提变更", "我来跟进", "对方跟进"]) {
    assert.ok(richHtml.includes(required), `Rich day must render "${required}"`);
  }
  assert.match(richHtml, /展开其余 1 项/);

  const conflictHtml = renderToStaticMarkup(React.createElement(TodayWorkspace, {
    spaces: [personal], notesBySpace: {}, commitments, conflicts: [conflict], effects: [], delibsBySpace: {},
    prefsPort: createLocalTodayPrefsPort(null), onToggleCommitment: noopOutcome, onResolveConflict: noopOutcome,
    onOpenSpace: () => {}, onNotify: () => {}, todayDate: today,
  }));
  assert.match(conflictHtml, /记忆冲突/);
  for (const banned of ["我承诺推进", "对方承诺待跟进", "拍板", "活笔记"]) {
    assert.ok(!richHtml.includes(banned) && !conflictHtml.includes(banned), `Banned/legacy copy "${banned}" leaked`);
  }
});

test("W1-C-6: TodayLayoutDrawer SSR renders all 4 module switches, layout modes, and reset button", () => {
  const html = renderToStaticMarkup(React.createElement(TodayLayoutDrawer, {
    open: true, prefs: DEFAULT_TODAY_LAYOUT_PREFS, onChangePrefs: () => {}, onReset: () => {}, onClose: () => {},
  }));
  assert.equal((html.match(/role="switch"/g) ?? []).length, 4);
  for (const label of ["日历与日程", "今日随手记", "我来跟进 / 对方跟进", "活跃空间", "单栏全宽", "双栏视图", "恢复默认"]) {
    assert.ok(html.includes(label), `TodayLayoutDrawer must include "${label}"`);
  }
});
