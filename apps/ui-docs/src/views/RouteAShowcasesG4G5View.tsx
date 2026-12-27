import { HumanEditCallout, Tool } from "@silan/ui/ai";
import {
  Button,
  ContentCard,
  Icon,
  MemoryPlainRow,
  MobileBottomThumbDock,
  MobileCleanHeader,
  ModelKeySetupCard,
  SegmentedControl,
  Switch,
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";

export function ShowcaseG4CanvasAndSettingsView() {
  const [stageTab, setStageTab] = useState<"both" | "canvas" | "settings">("both");
  const [tripDays, setTripDays] = useState(5);
  const [lodgingPerNight, setLodgingPerNight] = useState(1180);
  const [canvasTool, setCanvasTool] = useState("select");
  const [teaStops, setTeaStops] = useState([
    { id: "c1", name: "寺町通 · 一保堂茶铺嘉木", done: true },
    { id: "c2", name: "一乘寺 · 惠文社独立书店", done: true },
    { id: "c3", name: "哲学之道 · 法然院苔庭茶席", done: false },
  ]);

  const [settingsSection, setSettingsSection] = useState("models");
  const [offlineVault, setOfflineVault] = useState(true);
  const [newMemory, setNewMemory] = useState("");
  const [memories, setMemories] = useState([
    {
      id: "m1",
      content: "旅行日程倾向预留清晨错峰步行与午后安静茶歇，不安排密集打卡。",
      meta: "来自京都秋行 · 12 月 24 日",
    },
    {
      id: "m2",
      content: "文稿与印制计划默认采用简明中文标题与等宽数字金额，不使用花哨修辞。",
      meta: "来自工作室随笔 · 12 月 20 日",
    },
    {
      id: "m3",
      content: "对外发送邮件前一律先展示收件人与正文摘要，经单次确认后再发出。",
      meta: "全局协作偏好 · 12 月 15 日",
    },
  ]);

  const totalBudget = tripDays * lodgingPerNight + tripDays * 460 + 1800;

  return (
    <div
      data-showcase="g4-canvas-settings"
      className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-5 py-8 sm:px-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="m-0 text-[24px] font-semibold tracking-tight text-foreground">
            无边空间画布 &amp; 极简模型密钥/纯行记忆
          </h1>
          <span className="text-xs text-muted-foreground">
            对标 B3 v3 动态计算卡片画布 + B2 / C2 零徽章清爽设置中心
          </span>
        </div>

        <SegmentedControl
          size="sm"
          aria-label="G4 场景视图切换"
          value={stageTab}
          onValueChange={(v) =>
            setStageTab(v === "canvas" ? "canvas" : v === "settings" ? "settings" : "both")
          }
        >
          <SegmentedControl.Item value="both">同屏全览</SegmentedControl.Item>
          <SegmentedControl.Item value="canvas">无边画布 (B3)</SegmentedControl.Item>
          <SegmentedControl.Item value="settings">模型与记忆 (B2/C2)</SegmentedControl.Item>
        </SegmentedControl>
      </div>

      {/* Part A: B3 v3 Infinite Dot-Grid Space Canvas with Live Connected Cards */}
      {stageTab === "both" || stageTab === "canvas" ? (
        <section
          aria-label="京都秋行无边空间画布"
          data-space-canvas=""
          className="relative flex flex-col gap-6 py-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-xs">
              <Icon name="layers" size="xs" className="text-brand" />
              <span>京都秋行 · 空间画布</span>
            </div>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              3 张关联动态卡片 · 实时联动测算
            </span>
          </div>

          {/* Subtle SVG association curve behind live cards on desktop */}
          <svg
            viewBox="0 0 900 220"
            fill="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-10 top-28 hidden h-48 w-[calc(100%-5rem)] text-border-strong lg:block"
          >
            <path
              d="M 270 95 C 340 95, 350 65, 420 65"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
            <path
              d="M 580 110 C 640 110, 650 135, 710 135"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
          </svg>

          <div className="relative grid grid-cols-1 gap-5 lg:grid-cols-3">
            {/* Live Card 1: Interactive Trip Budget Calculator */}
            <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14.5px] font-semibold text-foreground">
                  行程预算测算器
                </span>
                <span className="rounded-md bg-brand-soft px-2 py-0.5 font-mono text-xs font-semibold text-brand-text">
                  实时计算
                </span>
              </div>

              <div className="flex flex-col gap-2.5 text-[13.5px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">停留天数</span>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="减少天数"
                      onClick={() => setTripDays((d) => Math.max(2, d - 1))}
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface-subtle text-foreground hover:bg-accent"
                    >
                      −
                    </button>
                    <span className="w-10 text-center font-mono font-semibold tabular-nums">
                      {tripDays} 天
                    </span>
                    <button
                      type="button"
                      aria-label="增加天数"
                      onClick={() => setTripDays((d) => Math.min(12, d + 1))}
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface-subtle text-foreground hover:bg-accent"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">町屋每晚预算</span>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="降低住宿单价"
                      onClick={() => setLodgingPerNight((p) => Math.max(680, p - 200))}
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface-subtle text-foreground hover:bg-accent"
                    >
                      −
                    </button>
                    <span className="w-16 text-center font-mono font-semibold tabular-nums">
                      ¥{lodgingPerNight}
                    </span>
                    <button
                      type="button"
                      aria-label="提高住宿单价"
                      onClick={() => setLodgingPerNight((p) => Math.min(2680, p + 200))}
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface-subtle text-foreground hover:bg-accent"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-baseline justify-between border-t border-border/65 pt-3">
                <span className="text-xs text-muted-foreground">含往返交通与餐食预估</span>
                <span className="font-mono text-lg font-semibold tabular-nums text-foreground">
                  ¥{totalBudget.toLocaleString("en-US")}
                </span>
              </div>
            </div>

            {/* Live Card 2: Tea Houses & Bookstores Checklist */}
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14.5px] font-semibold text-foreground">
                  茶室与独立书店清单
                </span>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {teaStops.filter((s) => s.done).length} / {teaStops.length}
                </span>
              </div>

              <div className="flex flex-col divide-y divide-border/60">
                {teaStops.map((stop) => (
                  <button
                    key={stop.id}
                    type="button"
                    role="checkbox"
                    aria-checked={stop.done}
                    onClick={() =>
                      setTeaStops((prev) =>
                        prev.map((x) => (x.id === stop.id ? { ...x, done: !x.done } : x)),
                      )
                    }
                    className="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 py-2 text-left text-[13.5px]"
                  >
                    <span
                      aria-hidden="true"
                      className={`inline-flex size-4 shrink-0 items-center justify-center rounded-full border ${
                        stop.done
                          ? "border-brand bg-brand text-brand-foreground"
                          : "border-border-strong"
                      }`}
                    >
                      {stop.done ? <Icon name="check" size="xs" /> : null}
                    </span>
                    <span className={stop.done ? "text-muted-foreground line-through" : "text-foreground"}>
                      {stop.name}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Live Card 3: Transit Memo */}
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-5 shadow-card">
              <div className="flex flex-col gap-1.5">
                <span className="text-[14.5px] font-semibold text-foreground">
                  岚山清晨错峰备忘
                </span>
                <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">
                  07:20 在四条大宫乘岚电首班方向电车，07:45 前抵达竹林北口，光线最柔和且游人极少。
                </p>
              </div>
              <div className="flex items-center justify-between border-t border-border/65 pt-3 text-xs text-muted-foreground">
                <span>关联至《京都秋日慢逛指南》</span>
                <span className="font-medium text-brand-text">已同步</span>
              </div>
            </div>
          </div>

          {/* Floating Frosted Canvas Toolbar Pill */}
          <div className="flex justify-center pt-1">
            <div
              role="toolbar"
              aria-label="画布工具栏"
              className="silan-liquid-glass-pill inline-flex items-center gap-1 rounded-full p-1"
            >
              {[
                { id: "select", label: "选择" },
                { id: "card", label: "新建卡片" },
                { id: "connect", label: "连线" },
              ].map((tool) => {
                const active = canvasTool === tool.id;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCanvasTool(tool.id)}
                    className={`h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium transition-all ${
                      active
                        ? "silan-liquid-active-pill font-semibold text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tool.label}
                  </button>
                );
              })}
              <span className="px-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                100%
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {/* Part B: B2 / C2 Calm 2-Column Settings (Model Key Vault + Zero-Badge Plain Memory Rows) */}
      {stageTab === "both" || stageTab === "settings" ? (
        <section
          aria-label="模型密钥与纯行记忆设置"
          data-calm-settings=""
          className="grid grid-cols-1 gap-6 lg:grid-cols-[200px_1fr]"
        >
          {/* Left Calm Settings Navigation */}
          <nav aria-label="设置分区" className="flex flex-row flex-wrap gap-1 lg:flex-col">
            {[
              { id: "general", label: "通用" },
              { id: "models", label: "模型与密钥" },
              { id: "memory", label: "记忆" },
              { id: "privacy", label: "隐私与设备" },
              { id: "backup", label: "备份" },
            ].map((nav) => {
              const active = settingsSection === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => setSettingsSection(nav.id)}
                  className={`flex h-9 cursor-pointer items-center rounded-xl px-3 text-left text-[13.5px] transition-colors ${
                    active
                      ? "bg-card font-semibold text-foreground shadow-xs"
                      : "font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {nav.label}
                </button>
              );
            })}
          </nav>

          {/* Right Settings Content: ModelKeySetupCard + Plain Memory List */}
          <div className="flex flex-col gap-6">
            <ModelKeySetupCard
              onSaveKey={({ provider, model }) =>
                toastManager.add({
                  title: "密钥已加密保存",
                  description: `${provider} · ${model}`,
                  type: "success",
                })
              }
            />

            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/65 pb-3.5">
                <div className="flex flex-col gap-0.5">
                  <h2 className="m-0 text-[15.5px] font-semibold text-foreground">
                    Silan 记住的日常偏好
                  </h2>
                  <span className="text-xs text-muted-foreground">
                    纯自然语言保存于本机，随时可逐条删除，不打任何复杂标签。
                  </span>
                </div>
                <Switch
                  size="sm"
                  checked={offlineVault}
                  onCheckedChange={setOfflineVault}
                  label="仅限本机读取"
                />
              </div>

              <div className="flex flex-col">
                {memories.map((mem) => (
                  <MemoryPlainRow
                    key={mem.id}
                    content={mem.content}
                    meta={mem.meta}
                    onDelete={() =>
                      setMemories((prev) => prev.filter((item) => item.id !== mem.id))
                    }
                  />
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = newMemory.trim();
                  if (!trimmed) return;
                  setMemories((prev) => [
                    { id: `m-${Date.now()}`, content: trimmed, meta: "刚刚手动添加" },
                    ...prev,
                  ]);
                  setNewMemory("");
                }}
                className="flex items-center gap-2 pt-1"
              >
                <input
                  type="text"
                  value={newMemory}
                  onChange={(e) => setNewMemory(e.target.value)}
                  placeholder="补充一条希望 Silan 记住的习惯或偏好…"
                  aria-label="新增一条记忆"
                  className="h-9 min-w-0 flex-1 rounded-xl border border-border-strong/75 bg-background px-3 text-[13.5px] text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring"
                />
                <Button size="sm" variant="secondary" type="submit">
                  添加
                </Button>
              </form>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function MobileThumbDeviceStage({
  deviceLabel,
  widthClassName,
  initialTab = "chat",
  frameless = false,
  onMoreClick,
  onSettingsClick,
}: {
  deviceLabel?: string;
  widthClassName?: string;
  initialTab?: string;
  frameless?: boolean;
  onMoreClick?: () => void;
  onSettingsClick?: () => void;
}) {
  const [tab, setTab] = useState<string>(initialTab);
  const [messages, setMessages] = useState([
    {
      id: "msg-1",
      user: "帮我查一下东山三家茶室上午开门时间，并更新到京都指南。",
      reply: "一保堂与茶寮都路里均在 10:00 开门，我已把早茶停靠点加入你的东山上午行程。",
    },
  ]);
  const [tasks, setTasks] = useState([
    { id: "mt-1", label: "07:30 岚山竹林北口晨步", done: true },
    { id: "mt-2", label: "10:00 天龙寺曹源池庭院", done: false },
    { id: "mt-3", label: "12:30 筛月料理窗边席", done: false },
  ]);

  return (
    <div className={`flex flex-col gap-2 ${frameless ? "h-full flex-1" : ""} ${widthClassName ?? "w-full"}`}>
      {deviceLabel ? (
        <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">{deviceLabel}</span>
          <span>顶部 0 横向页签 · 底部双层磨砂拇指坞</span>
        </div>
      ) : null}

      <div
        data-mobile-device-frame={deviceLabel ?? "responsive"}
        className={
          frameless
            ? "flex h-full min-h-[100dvh] w-full flex-1 flex-col justify-between bg-background"
            : "flex min-h-148 w-full flex-col justify-between border border-dashed border-border-strong/75 bg-background"
        }
      >
        <MobileCleanHeader
          spaceName="京都秋行"
          onSpaceClick={() =>
            onMoreClick
              ? onMoreClick()
              : toastManager.add({ title: "切换空间：京都秋行 / 工作室随笔", type: "info" })
          }
          onMoreClick={() =>
            onMoreClick
              ? onMoreClick()
              : toastManager.add({ title: "空间更多操作菜单", type: "info" })
          }
        />

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
          {tab === "chat" ? (
            <>
              {messages.map((m) => (
                <div key={m.id} className="flex flex-col gap-3">
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl bg-[var(--color-bg-user-bubble)] px-3.5 py-2.5 text-[14.5px] leading-relaxed text-foreground shadow-user-bubble">
                      {m.user}
                    </div>
                  </div>
                  <Tool
                    toolPart={{
                      type: "已核对 3 家茶室营业时间",
                      state: "output-available",
                      durationLabel: "0.5s",
                    }}
                  />
                  <p className="m-0 text-[14.5px] leading-[1.68] text-foreground">{m.reply}</p>
                </div>
              ))}

              <button
                type="button"
                onClick={() => setTab("note")}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 text-left shadow-card transition-colors hover:border-border-strong"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="size-10 shrink-0 rounded-xl border border-border/60 silan-cover-sage"
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[14px] font-semibold text-foreground">
                      京都秋日慢逛指南
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      刚刚更新 · 3 处早茶停靠点
                    </span>
                  </div>
                </div>
                <span className="shrink-0 text-xs font-semibold text-brand-text">打开 →</span>
              </button>
            </>
          ) : null}

          {tab === "note" ? (
            <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 shadow-card">
              <div className="h-24 w-full rounded-xl silan-cover-sage" />
              <div className="flex flex-col gap-1">
                <h3 className="m-0 text-lg font-semibold text-foreground">京都秋日慢逛指南</h3>
                <span className="text-xs text-muted-foreground">11 月 14 日 – 17 日 · 岚山与东山</span>
              </div>
              <HumanEditCallout>
                11:30 哲学之道 — 沿红叶水岸慢步至法然院，预留 40 分钟茶歇。
              </HumanEditCallout>
              <p className="m-0 text-[14px] leading-relaxed text-muted-foreground">
                12:30 天龙寺北门筛月料理午餐，已备注预约庭院窗边席。
              </p>
            </div>
          ) : null}

          {tab === "docs" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <ContentCard
                cover="sage-wash"
                coverHeightClassName="h-20"
                title="京都秋日慢逛指南"
                meta="刚刚更新 · 4 日路线"
                onClick={() => setTab("note")}
              />
              <ContentCard
                cover="warm-topography"
                coverHeightClassName="h-20"
                title="东山茶室与书店地图"
                meta="昨日 · 8 处收藏"
              />
            </div>
          ) : null}

          {tab === "today" ? (
            <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 shadow-card">
              <div className="flex items-center justify-between pb-1">
                <span className="text-[15px] font-semibold text-foreground">今日待办</span>
                <span className="text-xs text-muted-foreground">12 月 27 日</span>
              </div>
              {tasks.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="checkbox"
                  aria-checked={t.done}
                  onClick={() =>
                    setTasks((prev) =>
                      prev.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)),
                    )
                  }
                  className="flex min-h-11 w-full cursor-pointer items-center gap-3 border-t border-border/60 py-2 text-left text-[14px]"
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border ${
                      t.done
                        ? "border-brand bg-brand text-brand-foreground"
                        : "border-border-strong"
                    }`}
                  >
                    {t.done ? <Icon name="check" size="xs" /> : null}
                  </span>
                  <span className={t.done ? "text-muted-foreground line-through" : "text-foreground"}>
                    {t.label}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <MobileBottomThumbDock
          activeTab={tab}
          onTabChange={setTab}
          onPromptSubmit={(val) => {
            setTab("chat");
            setMessages((prev) => [
              ...prev,
              {
                id: `msg-${prev.length + 1}`,
                user: val,
                reply: "已记录你的补充并同步至《京都秋日慢逛指南》。",
              },
            ]);
          }}
          onSettingsClick={() =>
            onSettingsClick
              ? onSettingsClick()
              : toastManager.add({ title: "已打开移动端偏好与密钥设置", type: "info" })
          }
        />
      </div>
    </div>
  );
}

export function ShowcaseG5MobileThumbView({
  onOpenCommand,
  onThemeToggle,
}: {
  onOpenCommand?: () => void;
  onThemeToggle?: () => void;
} = {}) {
  return (
    <>
      {/* On real mobile / foldable viewports (<= 767px), render 100% full-bleed frameless native screen (1:1 C6)! */}
      <div data-showcase="g5-mobile-thumb-native" className="flex h-full min-h-[100dvh] w-full flex-col md:hidden">
        <MobileThumbDeviceStage
          frameless
          initialTab="chat"
          onMoreClick={onOpenCommand}
          onSettingsClick={onThemeToggle}
        />
      </div>

      {/* On desktop (>= 768px), show Phone 390px + Foldable 700px orthographic viewport stages side-by-side */}
      <div
        data-showcase="g5-mobile-thumb"
        className="mx-auto hidden w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8 md:flex"
      >
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[24px] font-semibold tracking-tight text-foreground">
            折叠屏 700px / 手机 390px 底部拇指横栏实机沙盒（C6）
          </h1>
          <p className="m-0 text-[13.5px] text-muted-foreground">
            彻底告别够不到的顶部横向标签栏与旧无字 5 图标底栏：大拇指自然覆盖底部 `[ 文稿 | 对话 | 文档 | 今日 ]` 与悬浮提问胶囊。
          </p>
        </div>

        <div className="grid items-start gap-8 lg:grid-cols-[390px_1fr]">
          <MobileThumbDeviceStage
            deviceLabel="手机视口 · 390 × 844"
            widthClassName="w-full max-w-[390px]"
            initialTab="chat"
            onSettingsClick={onThemeToggle}
          />
          <MobileThumbDeviceStage
            deviceLabel="折叠屏展开视口 · 700 × 1120"
            widthClassName="w-full max-w-[700px]"
            initialTab="docs"
            onSettingsClick={onThemeToggle}
          />
        </div>
      </div>
    </>
  );
}
