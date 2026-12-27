import { ArtifactCard, HumanEditCallout, Tool } from "@silan/ui/ai";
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
  const [printCopies, setPrintCopies] = useState(1500);
  const [paperStock, setPaperStock] = useState("matte-140");
  const [flatBinding, setFlatBinding] = useState(true);
  const [canvasTool, setCanvasTool] = useState("select");

  const [settingsSection, setSettingsSection] = useState("models");
  const [offlineVault, setOfflineVault] = useState(true);
  const [newMemory, setNewMemory] = useState("");
  const [memories, setMemories] = useState([
    {
      id: "m1",
      content: "刊物封面倾向选用不反光的哑光特种纸，避免铜版纸在展厅射灯下刺眼。",
      meta: "来自冬季刊筹备 · 12 月 24 日",
    },
    {
      id: "m2",
      content: "京都旅行日程习惯把清晨第一站排在 07:30 左右，避开九点后的游客高峰。",
      meta: "来自京都秋日行 · 12 月 20 日",
    },
    {
      id: "m3",
      content: "对外发给印厂或合作方的正式邮件，必须先生成草稿经本人确认后再发送。",
      meta: "全局协作偏好 · 12 月 15 日",
    },
  ]);

  const perCopyCost = (paperStock === "matte-140" ? 22.2 : 20.6) + (flatBinding ? 2.4 : 0);
  const totalPrintCost = Math.round(printCopies * perCopyCost);
  const budgetCap = 40000;
  const budgetRemain = budgetCap - totalPrintCost;

  return (
    <div
      data-showcase="g4-canvas-settings"
      className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-5 py-8 sm:px-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] text-foreground">
            空间画布与模型设置
          </h1>
          <span className="text-xs text-muted-foreground">
            点阵无边画布动态测算卡片 + 极简模型密钥保险库与零徽章纯行记忆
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
          <SegmentedControl.Item value="canvas">无边画布</SegmentedControl.Item>
          <SegmentedControl.Item value="settings">模型与记忆</SegmentedControl.Item>
        </SegmentedControl>
      </div>

      {/* Part A: Infinite Dot-Grid Space Canvas with Bézier Connectors & Edge Anchor Port Dots */}
      {stageTab === "both" || stageTab === "canvas" ? (
        <section
          aria-label="冬季刊筹备无边空间画布"
          data-space-canvas=""
          className="silan-dot-canvas relative flex flex-col gap-6 py-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="inline-flex items-center gap-2 rounded-full bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-card">
              <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
              <span>冬季刊筹备 · 空间画布</span>
            </div>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              100% · 卡片参数实时联动测算
            </span>
          </div>

          {/* Delicate Cubic Bézier Connector Curves Linking Card Anchor Ports on Desktop */}
          <svg
            viewBox="0 0 1000 360"
            fill="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-18 hidden h-84 w-full text-border-strong lg:block"
          >
            <path
              d="M 412 108 C 488 108, 492 148, 568 148"
              stroke="currentColor"
              strokeWidth="1.35"
            />
            <path
              d="M 412 288 C 492 288, 496 226, 568 226"
              stroke="currentColor"
              strokeWidth="1.35"
            />
            <line
              x1="210"
              y1="208"
              x2="210"
              y2="246"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
          </svg>

          <div className="relative grid grid-cols-1 items-start gap-6 lg:grid-cols-[0.92fr_1.08fr] lg:gap-20">
            {/* Left Stack: Paper Swatch Note Card + Press Schedule Memo Card */}
            <div className="flex flex-col gap-5">
              <div className="relative flex flex-col gap-3 rounded-2xl bg-card p-5 shadow-card">
                {/* Right Edge Circular Anchor Port Dot */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 -right-1.5 hidden size-3 -translate-y-1/2 rounded-full border-2 border-border-strong bg-card lg:block"
                />
                <div className="h-24 w-full rounded-xl silan-cover-warm" />
                <div className="flex flex-col gap-1.5">
                  <h2 className="m-0 text-[16px] font-semibold tracking-tight text-foreground">
                    封面纸张小样对比
                  </h2>
                  <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[13.5px] leading-relaxed text-muted-foreground">
                    <li>
                      <strong className="text-foreground">140g 雅致哑光纸</strong>：展厅射灯下零反光（首选），通关顺延 3 天
                    </li>
                    <li>
                      <strong className="text-foreground">135g 竹尾微涂纸</strong>：现货充足，周四可上机打样
                    </li>
                  </ul>
                </div>
                <div className="border-t border-border pt-2.5 text-xs font-medium text-brand-text">
                  • 你昨日批注：优先保住哑光质感
                </div>
              </div>

              <div className="relative flex flex-col gap-2 rounded-2xl bg-card p-5 shadow-card">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 -right-1.5 hidden size-3 -translate-y-1/2 rounded-full border-2 border-border-strong bg-card lg:block"
                />
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                  <span>动态笔记 · 已与主对话同步</span>
                </span>
                <h2 className="m-0 text-[16px] font-semibold tracking-tight text-foreground">
                  给印厂林工的排期备忘
                </h2>
                <p className="m-0 font-mono text-[13.5px] leading-relaxed tabular-nums text-muted-foreground">
                  下周一 10:00 一号机现场看样，内页 96P 锁线胶装保持不变。
                </p>
              </div>
            </div>

            {/* Right Interactive Live Widget Card: Print Budget Calculator */}
            <div className="relative flex flex-col gap-4 rounded-2xl bg-card p-6 shadow-card lg:mt-4">
              {/* Left Edge Circular Anchor Port Dots */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-24 -left-1.5 hidden size-3 rounded-full border-2 border-border-strong bg-card lg:block"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-44 -left-1.5 hidden size-3 rounded-full border-2 border-border-strong bg-card lg:block"
              />

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon name="sliders" size="xs" className="text-muted-foreground" />
                  <h2 className="m-0 text-[16.5px] font-semibold tracking-tight text-foreground">
                    冬季刊印制预算测算
                  </h2>
                </div>
                <span className="rounded-full bg-surface-subtle px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                  可离线运行
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium text-foreground">首印册数</span>
                <div className="inline-flex items-center gap-2 rounded-full bg-surface-subtle px-2 py-1">
                  <button
                    type="button"
                    aria-label="减少首印册数"
                    onClick={() => setPrintCopies((c) => Math.max(500, c - 250))}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-card text-foreground shadow-xs hover:bg-accent"
                  >
                    −
                  </button>
                  <span className="w-20 text-center font-mono text-[13.5px] font-semibold tabular-nums text-foreground">
                    {printCopies.toLocaleString("en-US")} 册
                  </span>
                  <button
                    type="button"
                    aria-label="增加首印册数"
                    onClick={() => setPrintCopies((c) => Math.min(2500, c + 250))}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-card text-foreground shadow-xs hover:bg-accent"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">封面与内页纸张</span>
                <SegmentedControl
                  fullWidth
                  size="sm"
                  aria-label="封面纸张方案"
                  value={paperStock}
                  onValueChange={setPaperStock}
                >
                  <SegmentedControl.Item value="matte-140">140g 雅致哑光</SegmentedControl.Item>
                  <SegmentedControl.Item value="takeo-135">135g 竹尾微涂</SegmentedControl.Item>
                </SegmentedControl>
              </div>

              <div className="flex items-center justify-between gap-3 py-0.5">
                <div className="flex flex-col">
                  <span className="text-[13.5px] font-medium text-foreground">裸脊锁线平摊装</span>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    +¥2.40 / 册
                  </span>
                </div>
                <Switch
                  size="sm"
                  checked={flatBinding}
                  onCheckedChange={setFlatBinding}
                  aria-label="启用裸脊锁线平摊装"
                />
              </div>

              <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-4">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">预计总印制费</span>
                  <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                    ¥{totalPrintCost.toLocaleString("en-US")}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    单册成本 ¥{perCopyCost.toFixed(2)}
                  </span>
                </div>

                <div className="flex flex-col items-end gap-1.5">
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    空间预算上限 ¥{budgetCap.toLocaleString("en-US")}
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      budgetRemain >= 0 ? "text-brand-text" : "text-destructive-foreground"
                    }`}
                  >
                    {budgetRemain >= 0
                      ? `余量 ¥${budgetRemain.toLocaleString("en-US")}（安全范围内）`
                      : `超出预算 ¥${Math.abs(budgetRemain).toLocaleString("en-US")}`}
                  </span>
                  <div className="h-1.5 w-36 overflow-hidden rounded-full bg-surface-recessed">
                    <div
                      className={`h-full rounded-full bg-brand transition-all ${
                        totalPrintCost >= budgetCap
                          ? "w-full"
                          : totalPrintCost >= 32000
                            ? "w-11/12"
                            : totalPrintCost >= 24000
                              ? "w-3/4"
                              : "w-1/2"
                      }`}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => toastManager.add({ title: "已保存当前测算方案", type: "success" })}
                >
                  保存当前方案
                </Button>
                <button
                  type="button"
                  onClick={() =>
                    toastManager.add({ title: "已将测算结果写回选纸报告", type: "info" })
                  }
                  className="cursor-pointer text-xs font-semibold text-brand-text hover:opacity-80"
                >
                  写回选纸报告 →
                </button>
              </div>
            </div>
          </div>

          {/* Floating Apple Liquid Glass Canvas Toolbar Pill */}
          <div className="flex justify-center pt-2">
            <div
              role="toolbar"
              aria-label="画布工具栏"
              className="silan-liquid-glass-pill inline-flex flex-wrap items-center gap-1 rounded-full p-1"
            >
              {[
                { id: "select", label: "选择" },
                { id: "note", label: "便签" },
                { id: "card", label: "文档卡" },
                { id: "widget", label: "小工具" },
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
            </div>
          </div>
        </section>
      ) : null}

      {/* Part B: Calm 2-Column Settings (Frameless Model Key Vault + Zero-Badge Plain Memory Rows) */}
      {stageTab === "both" || stageTab === "settings" ? (
        <section
          aria-label="模型密钥与纯行记忆设置"
          data-calm-settings=""
          className="grid grid-cols-1 gap-6 lg:grid-cols-[196px_1fr]"
        >
          <nav aria-label="设置分区" className="flex flex-row flex-wrap gap-1 lg:flex-col">
            {[
              { id: "models", label: "模型与密钥" },
              { id: "memory", label: "记忆" },
              { id: "privacy", label: "隐私与权限" },
              { id: "appearance", label: "外观" },
            ].map((nav) => {
              const active = settingsSection === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => setSettingsSection(nav.id)}
                  className={`flex h-9 cursor-pointer items-center rounded-xl px-3 text-left text-[13.5px] transition-colors ${
                    active
                      ? "bg-card font-semibold text-foreground shadow-card"
                      : "font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {nav.label}
                </button>
              );
            })}
          </nav>

          <div className="flex flex-col gap-6">
            <ModelKeySetupCard
              defaultApiKey="sk-ant-api03-9xK2mP7vQ4nL8f2a"
              vaultStatusText="已加密保存在本机保险库"
              onSaveKey={({ provider, model }) =>
                toastManager.add({
                  title: "密钥已加密保存",
                  description: `${provider} · ${model}`,
                  type: "success",
                })
              }
            />

            <div className="flex flex-col gap-3 rounded-2xl bg-card p-5 shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
                <div className="flex flex-col gap-0.5">
                  <h2 className="m-0 text-[15.5px] font-semibold text-foreground">
                    记忆
                  </h2>
                  <span className="text-xs text-muted-foreground">
                    纯自然语言保存于本机，随时可逐条删除，不打任何工程标签。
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
      user: "接着弄上次的封面吧，印厂那边今天怎么说？",
      tool: "已核对上次选纸记录与印厂来信",
      duration: "0.4s",
      reply:
        "上次你选了 140g 雅致哑光纸，因为上一期在展厅射灯下反光。印厂今天说这批纸要晚到三天，周五打样赶不上。我已按你改定的下周一 10:00 备好回信草稿。",
    },
    {
      id: "msg-2",
      user: "顺便帮我把京都第一天东山茶室的开门时间也核对进手册。",
      tool: "已核对 3 家茶室营业时间",
      duration: "0.5s",
      reply:
        "一保堂与东山茶寮均在 10:00 开门，我已把早茶停靠点加入你的东山上午路线，同时保留了你手改的 11:30 哲学之道陶瓷铺慢步。",
    },
  ]);
  const [tasks, setTasks] = useState([
    { id: "mt-1", label: "07:30 岚山竹林北口晨步", done: true },
    { id: "mt-2", label: "10:00 天龙寺曹源池庭园", done: false },
    { id: "mt-3", label: "11:30 哲学之道红叶与陶器铺", done: false },
    { id: "mt-4", label: "12:30 天龙寺「筛月」精进料理", done: false },
    { id: "mt-5", label: "15:00 爱宕念佛寺青苔罗汉径", done: false },
  ]);

  return (
    <div
      className={`flex flex-col gap-2 ${frameless ? "h-full flex-1" : ""} ${widthClassName ?? "w-full"}`}
    >
      {deviceLabel ? (
        <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">{deviceLabel}</span>
          <span>顶部 0 横向页签 · 底部液态玻璃悬浮透射</span>
        </div>
      ) : null}

      <div
        data-mobile-device-frame={deviceLabel ?? "responsive"}
        className={
          frameless
            ? "relative flex h-full w-full flex-1 flex-col overflow-hidden bg-background"
            : "relative flex h-204 w-full flex-col overflow-hidden border border-dashed border-border-strong/75 bg-background"
        }
      >
        <MobileCleanHeader
          spaceName="京都秋日行"
          onSpaceClick={() =>
            onMoreClick
              ? onMoreClick()
              : toastManager.add({ title: "切换空间：京都秋日行 / 冬季刊筹备", type: "info" })
          }
          onMoreClick={() =>
            onMoreClick
              ? onMoreClick()
              : toastManager.add({ title: "空间更多操作菜单", type: "info" })
          }
        />

        {/* Scrollable Content Stream With Generous Bottom Padding So Content Glides Directly Behind Floating Liquid Glass Dock */}
        <div
          data-mobile-scroll-stage=""
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-3 pb-44 *:shrink-0"
        >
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
                      type: m.tool,
                      state: "output-available",
                      durationLabel: m.duration,
                    }}
                  />
                  <p className="m-0 text-[14.5px] leading-[1.68] text-foreground">{m.reply}</p>
                </div>
              ))}

              <ArtifactCard
                kind="document"
                title="京都秋日五日慢行手册"
                updatedLabel="刚刚更新 · 保留哲学之道手改路线"
                excerpt="07:30 岚山竹林晨步 · 11:30 哲学之道陶器铺 · 12:30 筛月精进料理"
                actionLabel="打开"
                onOpen={() => setTab("note")}
              />

              <div
                data-mobile-itinerary-card=""
                className="flex flex-col gap-2.5 overflow-hidden rounded-2xl bg-card p-4 shadow-card"
              >
                <div className="h-36 w-full rounded-xl silan-cover-sage" />
                <span className="pt-1 text-xs font-semibold text-brand-text">
                  第一日行程速览（向下滚动透过底部液态玻璃）
                </span>
                {tasks.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between border-t border-border py-2 font-mono text-[13px] tabular-nums text-foreground"
                  >
                    <span>{t.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {t.done ? "已就绪" : "待出发"}
                    </span>
                  </div>
                ))}
              </div>

              <div
                data-mobile-watercolor-strip=""
                aria-hidden="true"
                className="h-36 w-full rounded-2xl silan-cover-mist shadow-card"
              />
            </>
          ) : null}

          {tab === "note" ? (
            <div className="flex flex-col gap-4 rounded-2xl bg-card p-5 shadow-card">
              <div className="h-28 w-full rounded-xl silan-cover-sage" />
              <div className="flex flex-col gap-1">
                <h2 className="m-0 text-lg font-semibold tracking-[-0.02em] text-foreground">
                  京都秋日五日慢行手册
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  11 月 14 日 – 18 日 · 刚刚更新
                </span>
              </div>
              <div className="pl-3.5">
                <HumanEditCallout>
                  <span className="font-mono tabular-nums">11:30</span> 哲学之道红叶漫步 — 由银阁寺桥头向南缓行，顺路拜访两家陶器铺。
                </HumanEditCallout>
              </div>
              {tasks.map((t) => (
                <p
                  key={t.id}
                  className="m-0 border-t border-border pt-2.5 font-mono text-[13.5px] leading-relaxed tabular-nums text-muted-foreground"
                >
                  {t.label}
                </p>
              ))}
            </div>
          ) : null}

          {tab === "docs" ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <ContentCard
                cover="sage-wash"
                coverHeightClassName="h-24"
                title="京都秋日五日慢行手册"
                meta="刚刚更新 · 5 日路线"
                preview="岚山晨雾、天龙寺精进料理与哲学之道手改路线…"
                onClick={() => setTab("note")}
              />
              <ContentCard
                cover="warm-topography"
                coverHeightClassName="h-24"
                title="冬季刊封面选纸与比价"
                meta="2 小时前 · 待确认 1 项"
                preview="140g 雅致哑光特种纸打样顺延方案与三家印厂报价单…"
              />
              <ContentCard
                cover="twilight-ink"
                coverHeightClassName="h-24"
                title="小店十一月咖啡豆烘焙排期"
                meta="昨天 · 工作室手记"
                preview="埃塞俄比亚水洗批次到港核对与成本测算表…"
              />
              <ContentCard
                cover="mist-wash"
                coverHeightClassName="h-24"
                title="周末家庭露营装备清单"
                meta="3 天前 · 家庭生活账本"
                preview="天幕防风绳检查、儿童保暖睡袋与周六早市食材…"
              />
            </div>
          ) : null}

          {tab === "today" ? (
            <div className="flex flex-col gap-2 rounded-2xl bg-card p-5 shadow-card">
              <div className="flex items-center justify-between pb-1">
                <h2 className="m-0 text-[16px] font-semibold text-foreground">今日待办</h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  11 月 12 日
                </span>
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
                  className="flex min-h-11 w-full cursor-pointer items-center gap-3 border-t border-border py-2.5 text-left font-mono text-[13.5px] tabular-nums"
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

        {/* Floating Apple Liquid Glass Bottom Thumb Dock — Overlays Scrolling Content For True Translucency */}
        <MobileBottomThumbDock
          activeTab={tab}
          onTabChange={setTab}
          className="absolute inset-x-0 bottom-0 z-20"
          onPromptSubmit={(val) => {
            setTab("chat");
            setMessages((prev) => [
              ...prev,
              {
                id: `msg-${prev.length + 1}`,
                user: val,
                tool: "已同步更新本地文稿",
                duration: "0.3s",
                reply: "已记录你的补充并同步至《京都秋日五日慢行手册》。",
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
      {/* On real mobile / foldable viewports (<= 767px), render 100% full-bleed frameless native screen */}
      <div data-showcase="g5-mobile-thumb-native" className="flex h-full w-full flex-1 flex-col md:hidden">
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
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] text-foreground">
            折叠屏 700px / 手机 390px 底部拇指横栏实机沙盒
          </h1>
          <p className="m-0 text-[13.5px] text-muted-foreground">
            顶部仅留清爽空间切换；底部双层液态玻璃拇指坞悬浮叠压于内容流之上，大拇指自然覆盖「文稿 / 对话 / 文档 / 今日」与快捷提问。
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
