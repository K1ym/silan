import {
  ApprovalCard,
  ArtifactCard,
  DecisionQueue,
  FeedbackBar,
  HumanEditCallout,
  InlineMergeStrip,
  ModelSelector,
  PromptBar,
  ToolGroup,
  type ApprovalDecisionState,
} from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import {
  ContentCard,
  FloatingFormatToolbar,
  Icon,
  IconButton,
  RightInspector,
  RightInspectorBackdropPicker,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorOutline,
  RightInspectorSection,
  RightInspectorTabs,
  RightInspectorTypographyPicker,
  toastManager,
  type ContentCardCoverPreset,
  type InspectorTypographyId,
} from "@silan/ui/components";
import { useState } from "react";

export function ShowcaseG1ChatView() {
  const [modelId, setModelId] = useState("claude-sonnet-4-5");
  const [prompt, setPrompt] = useState("");
  const [slipState, setSlipState] = useState<ApprovalDecisionState>("pending");
  const [receiptUndone, setReceiptUndone] = useState(false);
  const [replyVersion, setReplyVersion] = useState(2);
  const [extraTurns, setExtraTurns] = useState<
    Array<{ id: string; user: string; reply: string }>
  >([]);

  const handleSend = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) return;
    setPrompt("");
    setExtraTurns((prev) => [
      ...prev,
      {
        id: `turn-${prev.length + 1}`,
        user: trimmed,
        reply: "已按你的要求更新冬季刊印制计划，并在本机留存版本记录。",
      },
    ]);
  };

  return (
    <div
      data-showcase="g1-chat"
      className="flex min-h-165 w-full flex-col justify-between bg-background px-5 py-6 sm:px-10 sm:py-8"
    >
      {/* Calm ChatGPT / Codex Conversation Header */}
      <div className="mx-auto mb-6 flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 border-b border-border/65 pb-3.5">
        <div className="flex items-center gap-2.5">
          <SilanLogo variant="cobalt" size={20} decorative />
          <h1 className="m-0 text-[16px] font-semibold tracking-tight text-foreground">
            冬季刊印制与看样协同
          </h1>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="book-open" size="xs" />
          <span>空间：工作室随笔</span>
        </span>
      </div>

      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6">
        {/* User Turn */}
        <div className="flex justify-end">
          <div className="max-w-[82%] rounded-[18px] bg-[var(--color-bg-user-bubble)] px-4 py-3 text-[15px] leading-relaxed text-foreground shadow-user-bubble">
            帮我核对冬季刊印厂周五下午的看样时间，并把确认函草稿同步到工作室随笔。
          </div>
        </div>

        {/* Assistant Turn (Zero Avatar, Quiet Single-Line Tool Trace, Inline Slip & Receipt) */}
        <div className="flex flex-col gap-4">
          <ToolGroup
            totalDurationLabel="0.6s"
            items={[
              {
                type: "检索《冬季刊印制计划》内页纸张排期",
                state: "output-available",
                durationLabel: "0.2s",
                output: { 内页纸: "120g 象牙特种纸 · 周四入库" },
              },
              {
                type: "核对印厂周五午后空闲机台时段",
                state: "output-available",
                durationLabel: "0.2s",
                output: { 可选时段: "周五 14:30 – 16:00" },
              },
              {
                type: "生成看样确认函草稿并关联日程",
                state: "output-available",
                durationLabel: "0.2s",
              },
            ]}
          />

          <div className="flex flex-col gap-2.5 text-[15px] leading-[1.7] text-foreground">
            <p className="m-0">
              冬季刊选用的 120g 象牙特种纸将于周四下午入库，周五{" "}
              <strong>14:30 – 16:00</strong> 二号机台可安排现场看样与色彩微调。
            </p>
            <p className="m-0">
              我已更新印制排期表，并拟好了发往印厂印务主管的看样确认函草稿。
            </p>
          </div>

          <ArtifactCard
            kind="document"
            title="冬季刊印制计划"
            updatedLabel="刚刚更新"
            excerpt="含封面 240g 棉质压纹纸与周五 14:30 看样排期"
            actionLabel="打开 →"
            onOpen={() => toastManager.add({ title: "已打开《冬季刊印制计划》", type: "info" })}
          />

          <ApprovalCard
            variant="slip"
            fiberId="g1-mail-slip"
            decisionState={slipState}
            horizon={{ kind: "once_this_turn" }}
            question="发送看样确认邮件至印厂印务联系人"
            boundarySummary="收件人：lin.press@example.com · 附图纸色标 1 份"
            cancelLabel="编辑草稿"
            confirmLabel="允许本次"
            settledSummary="已发送看样确认邮件并归档回执"
            onApprove={() => setSlipState("settled")}
            onReject={() =>
              toastManager.add({ title: "已打开邮件草稿供你手改", type: "info" })
            }
            onUndo={() => setSlipState("pending")}
          />

          {!receiptUndone ? (
            <div className="flex items-center justify-between gap-2 px-1 text-[13px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Icon name="check" size="xs" className="text-success-foreground" />
                <span>已保存 2 处排期修改至《工作室随笔》</span>
              </span>
              <button
                type="button"
                onClick={() => setReceiptUndone(true)}
                className="cursor-pointer text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                撤回
              </button>
            </div>
          ) : (
            <div className="px-1 text-xs text-muted-foreground">
              已撤回对《工作室随笔》的排期修改。
            </div>
          )}

          <FeedbackBar
            version={replyVersion}
            totalVersions={3}
            onVersionChange={setReplyVersion}
            onCopy={() => toastManager.add({ title: "已复制回复内容", type: "success" })}
            onRetry={() => toastManager.add({ title: "正在重新整理回复", type: "info" })}
            onFeedbackSubmit={(reason) =>
              toastManager.add({ title: `感谢反馈：${reason}`, type: "info" })
            }
          />
        </div>

        {extraTurns.map((turn) => (
          <div key={turn.id} className="flex flex-col gap-4">
            <div className="flex justify-end">
              <div className="max-w-[82%] rounded-[18px] bg-[var(--color-bg-user-bubble)] px-4 py-3 text-[15px] leading-relaxed text-foreground shadow-user-bubble">
                {turn.user}
              </div>
            </div>
            <p className="m-0 text-[15px] leading-[1.7] text-foreground">{turn.reply}</p>
          </div>
        ))}
      </div>

      {/* Floating Restrained Frosted PromptBar Capsule */}
      <div className="mx-auto mt-6 w-full max-w-2xl">
        <PromptBar
          value={prompt}
          onValueChange={setPrompt}
          onSubmit={({ value }) => handleSend(value)}
        >
          <PromptBar.Input placeholder="继续向 Silan 提问，或输入下一步安排…" />
          <PromptBar.Toolbar
            leadingSlot={
              <>
                <ModelSelector value={modelId} onValueChange={setModelId} />
                <IconButton size="sm" variant="ghost" aria-label="附加本机文档">
                  <Icon name="paperclip" size="xs" />
                </IconButton>
              </>
            }
            trailingSlot={
              <>
                <IconButton size="sm" variant="ghost" aria-label="语音输入">
                  <Icon name="mic" size="xs" />
                </IconButton>
                <PromptBar.SubmitOrStopButton />
              </>
            }
          />
        </PromptBar>
      </div>
    </div>
  );
}

const PAPER_BACKDROP_MAP: Readonly<Record<string, string>> = {
  pearl: "bg-card",
  warm: "silan-paper-backdrop-warm",
  mist: "silan-paper-backdrop-mist",
  sage: "silan-cover-sage",
};

const TYPO_CLASS_MAP: Readonly<Record<InspectorTypographyId, string>> = {
  sans: "font-sans",
  serif: "font-serif",
  mono: "font-mono",
};

export function ShowcaseG2LivingDocView() {
  const [inspectorTab, setInspectorTab] = useState<"style" | "outline">("style");
  const [backdropId, setBackdropId] = useState("pearl");
  const [typoId, setTypoId] = useState<InspectorTypographyId>("sans");
  const [activeHeading, setActiveHeading] = useState("s1");
  const [activeFormats, setActiveFormats] = useState<string[]>(["bold"]);
  const [slipState, setSlipState] = useState<ApprovalDecisionState>("pending");

  const toggleFormat = (id: string) => {
    setActiveFormats((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div
      data-showcase="g2-living-doc"
      className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8 lg:flex-row lg:items-start"
    >
      {/* Left Column: Solid Sculpted Paper Sheet + Sibling Co-Writing Tray (Zero Card-in-Card) */}
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <article
          aria-label="京都秋日慢逛指南"
          className={`flex min-w-0 flex-col gap-6 rounded-3xl border border-border p-6 text-foreground shadow-card sm:p-10 ${
            PAPER_BACKDROP_MAP[backdropId] ?? "bg-card"
          } ${TYPO_CLASS_MAP[typoId]}`}
        >
          {/* Atmospheric Bamboo Grove Watercolor Cover */}
          <div className="relative h-36 w-full overflow-hidden rounded-2xl silan-cover-sage">
            <svg
              viewBox="0 0 640 180"
              preserveAspectRatio="none"
              className="size-full text-success-foreground/25 dark:text-success-foreground/32"
              aria-hidden="true"
            >
              {[48, 92, 146, 210, 430, 488, 542, 596].map((x, i) => (
                <rect
                  key={x}
                  x={x}
                  y="0"
                  width={i % 2 === 0 ? "10" : "7"}
                  height="180"
                  fill="currentColor"
                  opacity={0.32 + (i % 3) * 0.14}
                />
              ))}
              <path
                d="M0 142 Q180 112 320 136 T640 124 L640 180 L0 180 Z"
                fill="currentColor"
                opacity="0.48"
              />
            </svg>
          </div>

          {/* Title + Floating Selection Format Bubble */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-foreground sm:text-[28px]">
                京都秋日慢逛指南
              </h1>
              <span className="text-[13.5px] text-muted-foreground">
                11 月 14 日 – 17 日 · 岚山与东山清晨错峰步行路线
              </span>
            </div>

            <FloatingFormatToolbar
              activeIds={activeFormats}
              onAction={toggleFormat}
              onAskSilan={() =>
                toastManager.add({ title: "已唤起 Silan 针对划选段落润色", type: "info" })
              }
            />
          </div>

          {/* Clean Section Heading & Itinerary Rows */}
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-[16px] font-semibold tracking-tight text-foreground">
              首日 · 岚山与哲学之道错峰路线
            </h2>
            <div className="flex flex-col divide-y divide-border/65">
              {[
                { time: "07:30", title: "岚山竹林小径", note: "避开旅行团的安静晨步", cost: "免门票" },
                { time: "10:00", title: "天龙寺曹源池庭院", note: "借景岚山红叶倒影", cost: "¥800" },
              ].map((item) => (
                <div key={item.time} className="flex items-baseline justify-between gap-4 py-3.5">
                  <div className="flex items-baseline gap-4">
                    <span className="font-mono text-[13px] font-medium tabular-nums text-muted-foreground">
                      {item.time}
                    </span>
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[15px] font-semibold text-foreground">{item.title}</span>
                      <span className="text-[13px] text-muted-foreground">{item.note}</span>
                    </div>
                  </div>
                  <span className="font-mono text-[13px] tabular-nums text-muted-foreground">
                    {item.cost}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* B4 Human Edit Callout (3px Sapphire Cobalt Bar) */}
          <HumanEditCallout timestampLabel="刚刚保存">
            <strong>11:30 哲学之道</strong> — 沿红叶水岸向银阁寺慢步，途中在法然院石阶旁预留 40 分钟茶歇。
          </HumanEditCallout>
        </article>

        {/* B4 Zero-Red/Green Inline Prose Merge Strip */}
        <InlineMergeStrip
          title="12:30 午餐段落协同建议"
          humanText="12:30 岚山筛月料理 — 庭院精进素斋午餐。"
          agentText="12:30 岚山筛月料理（位于天龙寺北门内，周一 11:00–14:00 营业，建议预约雪月花窗边席 · ¥3,800）。"
        />

        {/* B4 Progressive Decision Queue */}
        <DecisionQueue
          items={[
            {
              id: "tea",
              question: "午后茶室停靠点",
              context: "一保堂茶铺与祇园辻利步行均在 12 分钟内。",
              options: [
                { id: "ippodo", label: "寺町通一保堂", recommended: true },
                { id: "tsujiri", label: "东山茶寮" },
              ],
            },
            {
              id: "evening",
              question: "傍晚返程方式",
              context: "17:00 后岚电直达四条大宫，或步行至嵯峨岚山站。",
              options: [
                { id: "randen", label: "岚电复古电车", recommended: true },
                { id: "jr", label: "JR 嵯峨野线" },
              ],
            },
          ]}
        />

        {/* Floating Frosted Inline Confirmation Slip */}
        <ApprovalCard
          variant="slip"
          floating
          fiberId="g2-sync-slip"
          decisionState={slipState}
          horizon={{ kind: "once_this_turn" }}
          question="将更新后的 4 段行程同步写入本地《京都秋行》目录"
          settledSummary="已同步写入本地《京都秋行》目录"
          onApprove={() => setSlipState("settled")}
          onReject={() => setSlipState("rejected")}
          onUndo={() => setSlipState("pending")}
        />
      </div>

      {/* C3 Floating Frosted RightInspector */}
      <RightInspector
        variant="floating"
        widthClassName="w-full lg:w-72"
        className="p-1"
      >
        <RightInspectorHeader>
          <RightInspectorTabs
            variant="segmented"
            value={inspectorTab}
            onValueChange={(v) => setInspectorTab(v === "outline" ? "outline" : "style")}
            items={[
              { id: "style", label: "样式" },
              { id: "outline", label: "大纲" },
            ]}
          />
        </RightInspectorHeader>

        <RightInspectorBody>
          {inspectorTab === "style" ? (
            <>
              <RightInspectorSection title="底纸色调">
                <RightInspectorBackdropPicker
                  value={backdropId}
                  onValueChange={setBackdropId}
                />
              </RightInspectorSection>

              <RightInspectorSection title="正文字体">
                <RightInspectorTypographyPicker
                  value={typoId}
                  onValueChange={setTypoId}
                />
              </RightInspectorSection>
            </>
          ) : null}

          <RightInspectorSection title="章节大纲">
            <RightInspectorOutline
              activeId={activeHeading}
              onSelect={setActiveHeading}
              items={[
                { id: "s1", label: "岚山竹林晨步", level: 1 },
                { id: "s2", label: "天龙寺曹源池庭院", level: 2 },
                { id: "s3", label: "哲学之道手改路线", level: 2 },
                { id: "s4", label: "筛月料理午市预约", level: 2 },
                { id: "s5", label: "傍晚岚电返程备忘", level: 3 },
              ]}
            />
          </RightInspectorSection>
        </RightInspectorBody>
      </RightInspector>
    </div>
  );
}

const GALLERY_DOCS: ReadonlyArray<{
  id: string;
  category: "travel" | "writing" | "reading";
  cover: ContentCardCoverPreset;
  title: string;
  meta: string;
  preview: string;
}> = [
  {
    id: "d1",
    category: "travel",
    cover: "sage-wash",
    title: "京都秋日慢逛指南",
    meta: "今日更新 · 岚山与东山 4 日路线",
    preview: "07:30 岚山竹林晨步，10:00 天龙寺庭院，午后哲学之道慢行与茶歇。",
  },
  {
    id: "d2",
    category: "writing",
    cover: "mist-wash",
    title: "冬季刊印制与装订计划",
    meta: "2 小时前 · 工作室随笔",
    preview: "封面采用 240g 棉质压纹纸，内页 120g 象牙纸，周五下午现场看样。",
  },
  {
    id: "d3",
    category: "reading",
    cover: "warm-topography",
    title: "建筑与日常器物读书札记",
    meta: "昨日 · 12 条摘录",
    preview: "好的日常工具应当像温润的陶器与白纸，在不使用时安静退入背景。",
  },
  {
    id: "d4",
    category: "writing",
    cover: "twilight-ink",
    title: "2026 年度个人创作意图",
    meta: "12 月 24 日 · 3 项长期重点",
    preview: "保持每周三次晨间长文写作，减少碎片信息流打断，沉淀可长期复用的手稿。",
  },
  {
    id: "d5",
    category: "travel",
    cover: "warm-topography",
    title: "东山独立书店与茶室地图",
    meta: "12 月 22 日 · 8 处收藏",
    preview: "惠文社一乘寺店、寺町通一保堂茶铺、鸭川畔旧书摊营业时段汇总。",
  },
  {
    id: "d6",
    category: "reading",
    cover: "mist-wash",
    title: "现代排印与中文阅读呼吸感",
    meta: "12 月 19 日 · 排版笔记",
    preview: "正文锁定 15px 与 1.68 行高，每行控制在 34 至 40 字之间最为舒展。",
  },
];

export function ShowcaseG3DocsTodayView() {
  const [filter, setFilter] = useState<"all" | "travel" | "writing" | "reading">("all");
  const [quickAsk, setQuickAsk] = useState("");
  const [todayTasks, setTodayTasks] = useState([
    { id: "t1", label: "确认周五 14:30 冬季刊现场看样", tag: "工作室", done: true },
    { id: "t2", label: "预约岚山筛月料理周一窗边席", tag: "京都秋行", done: false },
    { id: "t3", label: "整理《器物与光线》第三章读书摘录", tag: "阅读", done: false },
    { id: "t4", label: "备份 12 月本机文稿归档快照", tag: "周常", done: false },
  ]);

  const visibleDocs =
    filter === "all" ? GALLERY_DOCS : GALLERY_DOCS.filter((d) => d.category === filter);

  return (
    <div
      data-showcase="g3-docs-today"
      className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-8 px-5 py-8 sm:px-8 lg:grid-cols-[1.5fr_0.9fr]"
    >
      {/* Left: A3 / C1 Watercolor Document Gallery */}
      <section aria-label="全部文档画廊" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="m-0 text-[24px] font-semibold tracking-tight text-foreground">
              全部文档
            </h1>
            <span className="text-xs text-muted-foreground">
              无外框雕塑纸面卡 · 4 套内置水彩与等高线意境封面
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="文档分类">
            {[
              { id: "all", label: "全部" },
              { id: "travel", label: "行程" },
              { id: "writing", label: "写作" },
              { id: "reading", label: "读书" },
            ].map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.id as typeof filter)}
                  className={`h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-brand text-brand-foreground shadow-accent-button"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {visibleDocs.map((doc) => (
            <ContentCard
              key={doc.id}
              cover={doc.cover}
              title={doc.title}
              meta={doc.meta}
              preview={doc.preview}
              onClick={() =>
                toastManager.add({ title: `已打开《${doc.title}》`, type: "info" })
              }
            />
          ))}
        </div>
      </section>

      {/* Right: Things 3 Calm Today Overview + Floating Ask Pill */}
      <aside aria-label="今日概览" className="flex flex-col justify-between gap-6">
        <div className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-6 shadow-card">
          <div className="flex items-baseline justify-between gap-2 border-b border-border/65 pb-3.5">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
              <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">今日</h2>
            </div>
            <span className="text-xs font-medium text-muted-foreground">12 月 27 日 · 周日</span>
          </div>

          <div className="flex flex-col divide-y divide-border/60">
            {todayTasks.map((task) => (
              <button
                key={task.id}
                type="button"
                role="checkbox"
                aria-checked={task.done}
                onClick={() =>
                  setTodayTasks((prev) =>
                    prev.map((t) => (t.id === task.id ? { ...t, done: !t.done } : t)),
                  )
                }
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      task.done
                        ? "border-brand bg-brand text-brand-foreground"
                        : "border-border-strong bg-transparent"
                    }`}
                  >
                    {task.done ? <Icon name="check" size="xs" /> : null}
                  </span>
                  <span
                    className={`text-[14px] leading-snug ${
                      task.done ? "text-muted-foreground line-through" : "text-foreground"
                    }`}
                  >
                    {task.label}
                  </span>
                </span>
                <span className="shrink-0 rounded-md bg-surface-subtle px-2 py-0.5 text-xs text-muted-foreground">
                  {task.tag}
                </span>
              </button>
            ))}
          </div>
        </div>

        <PromptBar
          variant="pill"
          value={quickAsk}
          onValueChange={setQuickAsk}
          onSubmit={({ value }) => {
            const trimmed = value.trim();
            if (!trimmed) return;
            setQuickAsk("");
            setTodayTasks((prev) => [
              ...prev,
              { id: `t-${prev.length + 1}`, label: trimmed, tag: "新增", done: false },
            ]);
          }}
        >
          <PromptBar.Input placeholder="添加今日安排，或向 Silan 提问..." />
          <PromptBar.SubmitOrStopButton sendLabel="添加或提问" />
        </PromptBar>
      </aside>
    </div>
  );
}
