import {
  ApprovalCard,
  ArtifactCard,
  DecisionQueue,
  FeedbackBar,
  HumanEditCallout,
  InlineMergeStrip,
  ModelSelector,
  PromptBar,
  Tool,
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
      {/* Calm Conversation Context Pill */}
      <div className="mx-auto mb-6 flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-2.5">
          <SilanLogo variant="cobalt" size={20} decorative />
          <h1 className="m-0 text-[16px] font-semibold tracking-[-0.02em] text-foreground">
            冬季刊封面选纸与看样跟进
          </h1>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs">
          <Icon name="book-open" size="xs" />
          <span>冬季刊筹备</span>
        </span>
      </div>

      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6">
        {/* User Turn */}
        <div className="flex justify-end">
          <div className="max-w-[82%] rounded-[18px] bg-[var(--color-bg-user-bubble)] px-4 py-3 text-[15px] leading-relaxed text-foreground shadow-user-bubble">
            接着弄上次冬季刊的封面吧，印厂那边今天有新消息吗？
          </div>
        </div>

        {/* Assistant Turn (Zero Avatar, Quiet Single-Line Tool Trace, Inline Slip & Receipt) */}
        <div className="flex flex-col gap-4">
          <ToolGroup
            totalDurationLabel="0.4s"
            items={[
              {
                type: "调取上次 140g 雅致哑光纸选型记录",
                state: "output-available",
                durationLabel: "0.2s",
                output: { 封面选纸: "140g 雅致哑光特种纸 · 零展厅反光" },
              },
              {
                type: "核对印厂林工今日来信与下周一机台排期",
                state: "output-available",
                durationLabel: "0.2s",
                output: { 可锁机位: "下周一 10:00 · 一号打样机位" },
              },
            ]}
          />

          <div className="flex flex-col gap-2.5 text-[15px] leading-[1.7] text-foreground">
            <p className="m-0">
              上次你定下了 <strong>140g 雅致哑光纸</strong>，避免展厅射灯下刺眼反光。印厂林工今天上午来信说这批纸通关顺延了三天，原定周五的打样赶不上。
            </p>
            <p className="m-0">
              我按你之前的手改排期顺延至<strong>下周一 10:00</strong>，并起草了给林工的改期确认邮件，等你过目后决定是否发出：
            </p>
          </div>

          <ArtifactCard
            kind="document"
            title="冬季刊封面选纸与打样排期"
            updatedLabel="刚刚更新 · 保留手改周一打样"
            excerpt="含 140g 雅致哑光纸主选方案、135g 竹尾微涂备选及下周一 10:00 一号机位"
            actionLabel="打开"
            onOpen={() => toastManager.add({ title: "已打开《冬季刊封面选纸与打样排期》", type: "info" })}
          />

          <ApprovalCard
            variant="slip"
            fiberId="g1-mail-slip"
            decisionState={slipState}
            horizon={{ kind: "once_this_turn" }}
            question="发送打样顺延确认邮件给印厂林工"
            boundarySummary="收件人：lin@artprint.example.com · 不会自动外发"
            cancelLabel="存为草稿"
            confirmLabel="确认发送"
            settledSummary="已发送改期确认邮件并归档回执"
            onApprove={() => setSlipState("settled")}
            onReject={() =>
              toastManager.add({ title: "已保留在本地草稿箱供你随时编辑", type: "info" })
            }
            onUndo={() => setSlipState("pending")}
          />

          {!receiptUndone ? (
            <div className="flex items-center justify-between gap-2 px-1 text-[13px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Icon name="check" size="xs" className="text-success-foreground" />
                <span>已同步记录：排期说明已按你的手改更新为下周一，邮件尚未自动发出</span>
              </span>
              <button
                type="button"
                onClick={() => setReceiptUndone(true)}
                className="shrink-0 cursor-pointer text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                撤回
              </button>
            </div>
          ) : (
            <div className="px-1 text-xs text-muted-foreground">
              已撤回对排期说明的同步更新。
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

      {/* Floating Apple Liquid Glass PromptBar Capsule */}
      <div className="mx-auto mt-6 w-full max-w-2xl">
        <PromptBar
          value={prompt}
          onValueChange={setPrompt}
          onSubmit={({ value }) => handleSend(value)}
        >
          <PromptBar.Input placeholder="向 Silan 提问，或直接交代下一步…" />
          <PromptBar.Toolbar
            leadingSlot={
              <>
                <IconButton size="sm" variant="ghost" aria-label="附加本机文档">
                  <Icon name="paperclip" size="xs" />
                </IconButton>
                <ModelSelector value={modelId} onValueChange={setModelId} />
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

function KyotoAtmosphericHeroCover() {
  return (
    <div className="relative h-36 w-full overflow-hidden silan-cover-sage">
      <svg
        viewBox="0 0 800 210"
        preserveAspectRatio="xMidYMid slice"
        className="size-full text-success-foreground/34 dark:text-warning-foreground/38"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="kyoto-sunbeam" cx="56%" cy="18%" r="64%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.46" />
            <stop offset="52%" stopColor="currentColor" stopOpacity="0.16" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="kyoto-mist-left" cx="24%" cy="54%" r="48%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.38" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* Warm morning mist & distant Arashiyama mountain ridge silhouettes */}
        <rect x="0" y="0" width="800" height="210" fill="url(#kyoto-sunbeam)" />
        <ellipse cx="210" cy="112" rx="260" ry="86" fill="url(#kyoto-mist-left)" />
        <path
          d="M0 132 C128 84, 244 108, 376 74 C498 42, 636 78, 800 48 L800 210 L0 210 Z"
          fill="currentColor"
          opacity="0.18"
        />
        <path
          d="M0 162 C164 122, 318 148, 488 112 C612 86, 712 108, 800 94 L800 210 L0 210 Z"
          fill="currentColor"
          opacity="0.24"
        />
        {/* Delicate diagonal sunbeams & fine organic maple/bamboo foliage whispers */}
        <path
          d="M448 0 L312 210 M496 0 L382 210 M548 0 L464 210"
          stroke="currentColor"
          strokeWidth="18"
          opacity="0.06"
        />
        <path
          d="M118 178 C196 146, 286 138, 392 154 C484 168, 594 152, 706 132"
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          opacity="0.34"
        />
        <path
          d="M612 32 C578 58, 548 82, 514 96 M646 44 C618 68, 588 86, 558 98"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeLinecap="round"
          opacity="0.32"
        />
      </svg>
      {/* Seamless dissolve into the solid sculpted paper sheet */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-card via-card/55 to-transparent"
      />
    </div>
  );
}

export function ShowcaseG2LivingDocView() {
  const [rightMode, setRightMode] = useState<"companion" | "inspector">("companion");
  const [inspectorTab, setInspectorTab] = useState<"style" | "outline">("style");
  const [backdropId, setBackdropId] = useState("pearl");
  const [typoId, setTypoId] = useState<InspectorTypographyId>("sans");
  const [activeHeading, setActiveHeading] = useState("s3");
  const [activeFormats, setActiveFormats] = useState<string[]>(["bold"]);
  const [slipState, setSlipState] = useState<ApprovalDecisionState>("pending");
  const [companionPrompt, setCompanionPrompt] = useState("");
  const [companionTurns, setCompanionTurns] = useState([
    {
      id: "ct-1",
      user: "帮我核对天龙寺周一的开门时间，顺便在寺院内加一顿清静些的午餐。",
      tool: "已核对周一营业时间",
      duration: "0.4s",
      reply:
        "天龙寺周一照常于 08:30 开放曹源池庭园。我已将院内的精进料理「筛月」排入 12:30 午餐时段，并完整保留了你刚手改的哲学之道红叶散步，本地文件同步待你签收。",
    },
  ]);

  const toggleFormat = (id: string) => {
    setActiveFormats((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div
      data-showcase="g2-living-doc"
      className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-5 sm:px-8 sm:py-7"
    >
      {/* Top Quiet Context & Right-Pane Liquid Glass Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Icon name="book-open" size="xs" className="text-brand" />
          <span>京都秋日行</span>
          <span>/</span>
          <span className="text-foreground">文稿同屏共创</span>
        </div>

        <div
          role="tablist"
          aria-label="右侧协同面板切换"
          className="silan-liquid-glass-pill inline-flex items-center gap-1 rounded-full p-1"
        >
          {[
            { id: "companion", label: "伴随共创对话" },
            { id: "inspector", label: "纸面样式与决策" },
          ].map((item) => {
            const active = rightMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setRightMode(item.id as "companion" | "inspector")}
                className={`h-7.5 cursor-pointer rounded-full px-3.5 text-xs font-medium transition-all ${
                  active
                    ? "silan-liquid-active-pill font-semibold text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.45fr_0.85fr]">
        {/* Center Column: Single Cohesive Frameless Sculpted Solid Paper Sheet + Bottom Floating Liquid Glass Slip */}
        <div className="flex min-w-0 flex-col gap-4">
          <article
            aria-label="京都秋日五日慢行手册"
            className={`flex min-w-0 flex-col overflow-hidden rounded-3xl text-foreground shadow-card ${
              PAPER_BACKDROP_MAP[backdropId] ?? "bg-card"
            } ${TYPO_CLASS_MAP[typoId]}`}
          >
            {/* Full-Bleed Concentric Atmospheric Cover Dissolving Into Solid Paper */}
            <KyotoAtmosphericHeroCover />

            <div className="flex flex-col gap-5 px-6 pt-2.5 pb-6 sm:px-10 sm:pb-7">
              {/* Document Title & Metadata */}
              <div className="flex flex-col gap-1.5">
                <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-foreground sm:text-[28px]">
                  京都秋日五日慢行手册
                </h1>
                <span className="font-mono text-[13px] tabular-nums text-muted-foreground">
                  11 月 14 日 – 18 日 · 岚山与东山晨间慢行 · 刚刚更新
                </span>
              </div>

              {/* Day 1 Structured Co-Writing Timeline (0px Vertical Plumb-Line Alignment!) */}
              <div className="flex flex-col gap-3">
                <div className="flex items-baseline justify-between border-b border-border pb-2.5">
                  <h2 className="m-0 text-[15.5px] font-semibold tracking-[-0.015em] text-foreground">
                    第一日 — 岚山晨雾与东山红叶
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    11 月 14 日 · 周一
                  </span>
                </div>

                {/* 07:30 Row */}
                <div className="flex items-baseline justify-between gap-4 py-2">
                  <div className="flex min-w-0 items-baseline gap-5">
                    <span className="w-12 shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                      07:30
                    </span>
                    <span className="text-[14.5px] leading-relaxed text-foreground">
                      <strong>岚山竹林小径</strong> — 避开人流清晨慢走，沿野宫神社至大河内山庄
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                    免费
                  </span>
                </div>

                {/* 10:00 Row */}
                <div className="flex items-baseline justify-between gap-4 py-2">
                  <div className="flex min-w-0 items-baseline gap-5">
                    <span className="w-12 shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                      10:00
                    </span>
                    <span className="text-[14.5px] leading-relaxed text-foreground">
                      <strong>天龙寺曹源池庭园</strong> — 周一照常开放 · 借景岚山层林秋色
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                    ¥800
                  </span>
                </div>

                {/* Floating Liquid Glass Selection Format Bubble Above Human-Edited Block */}
                <div className="pl-17 pt-0.5">
                  <FloatingFormatToolbar
                    activeIds={activeFormats}
                    onAction={toggleFormat}
                    onAskSilan={() =>
                      toastManager.add({ title: "已针对划选段落唤起伴随润色", type: "info" })
                    }
                  />
                </div>

                {/* 11:30 HumanEditCallout — Negative Bleed Aligns 11:30 to 0.00px With 07:30 & 10:00! */}
                <HumanEditCallout statusLabel="你刚手改 · 已保留" timestampLabel="刚刚保存">
                  <div className="flex items-baseline justify-between gap-4">
                    <div className="flex min-w-0 items-baseline gap-5">
                      <span className="w-12 shrink-0 font-mono text-[13px] font-medium tabular-nums text-brand-text">
                        11:30
                      </span>
                      <span className="text-[14.5px] leading-relaxed text-foreground">
                        <strong>哲学之道红叶漫步</strong> — 由银阁寺桥头向南缓行，顺路拜访两家独立手作陶器铺
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                      免费
                    </span>
                  </div>
                </HumanEditCallout>

                {/* 12:30 Silan Newly Inserted Stop */}
                <div className="flex items-baseline justify-between gap-4 py-2">
                  <div className="flex min-w-0 items-baseline gap-5">
                    <span className="w-12 shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                      12:30
                    </span>
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-semibold text-foreground">
                          天龙寺「筛月」精进料理
                        </span>
                        <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[11px] font-semibold text-brand-text">
                          Silan 刚补入
                        </span>
                      </div>
                      <span className="text-[13px] text-muted-foreground">
                        寺院庭园内季节胡麻豆腐与山蔬午膳，已避开团队预约高峰
                      </span>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                    ¥3,800
                  </span>
                </div>

                {/* 15:00 Row */}
                <div className="flex items-baseline justify-between gap-4 py-2">
                  <div className="flex min-w-0 items-baseline gap-5">
                    <span className="w-12 shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                      15:00
                    </span>
                    <span className="text-[14.5px] leading-relaxed text-foreground">
                      <strong>爱宕念佛寺</strong> — 山麓千二百罗汉青苔石像与静谧古杉
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[13px] tabular-nums text-muted-foreground">
                    ¥400
                  </span>
                </div>

                {/* Paper-Internal Calm Single-Row Prose Merge Strip (Zero Red/Green Diff, Zero Subcard Box) */}
                <InlineMergeStrip
                  variant="inline"
                  title="傍晚行程补充建议"
                  agentText="Silan 建议补充 17:10 岚山渡月桥夕照散步与岚电返程"
                />
              </div>
            </div>
          </article>

          {/* Bottom Floating Apple Liquid Glass Confirmation Slip */}
          <ApprovalCard
            variant="slip"
            floating
            fiberId="g2-sync-slip"
            decisionState={slipState}
            horizon={{ kind: "once_this_turn" }}
            question="将更新后的行程写入本地京都文件夹"
            cancelLabel="暂不"
            confirmLabel="允许本次写入"
            settledSummary="已将更新后的行程写入本地京都文件夹"
            onApprove={() => setSlipState("settled")}
            onReject={() => setSlipState("rejected")}
            onUndo={() => setSlipState("pending")}
          />
        </div>

        {/* Right Column: Quiet Companion Co-Creation Stream (Default) OR On-Demand Liquid Glass Inspector */}
        {rightMode === "companion" ? (
          <aside
            aria-label="伴随共创对话流"
            className="flex min-h-144 flex-col justify-between gap-6 lg:sticky lg:top-6"
          >
            <div className="flex flex-col gap-5">
              {companionTurns.map((turn) => (
                <div key={turn.id} className="flex flex-col gap-3.5">
                  <div className="flex justify-end">
                    <div className="max-w-[90%] rounded-2xl bg-[var(--color-bg-user-bubble)] px-4 py-3 text-[14.5px] leading-relaxed text-foreground shadow-user-bubble">
                      {turn.user}
                    </div>
                  </div>
                  <Tool
                    toolPart={{
                      type: turn.tool,
                      state: "output-available",
                      durationLabel: turn.duration,
                    }}
                  />
                  <p className="m-0 text-[14.5px] leading-[1.72] text-foreground/92">
                    {turn.reply}
                  </p>
                </div>
              ))}
            </div>

            <PromptBar
              variant="pill"
              value={companionPrompt}
              onValueChange={setCompanionPrompt}
              onSubmit={({ value }) => {
                const trimmed = value.trim();
                if (!trimmed) return;
                setCompanionPrompt("");
                setCompanionTurns((prev) => [
                  ...prev,
                  {
                    id: `ct-${prev.length + 1}`,
                    user: trimmed,
                    tool: "已结合当前手册段落核对",
                    duration: "0.3s",
                    reply: "已按你的意思调整右侧备注，你手改的哲学之道段落保持原样不动。",
                  },
                ]);
              }}
            >
              <PromptBar.Input placeholder="向 Silan 提问..." />
              <div className="flex shrink-0 items-center gap-1">
                <IconButton size="sm" variant="ghost" shape="circle" aria-label="附加资料">
                  <Icon name="paperclip" size="xs" />
                </IconButton>
                <IconButton size="sm" variant="ghost" shape="circle" aria-label="语音输入">
                  <Icon name="mic" size="xs" />
                </IconButton>
                <PromptBar.SubmitOrStopButton sendLabel="发送共创指令" />
              </div>
            </PromptBar>
          </aside>
        ) : (
          <div className="flex flex-col gap-4 lg:sticky lg:top-6">
            <RightInspector variant="floating" widthClassName="w-full" className="p-1">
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
                      { id: "s1", label: "07:30 岚山竹林小径", level: 1 },
                      { id: "s2", label: "10:00 天龙寺曹源池庭园", level: 2 },
                      { id: "s3", label: "11:30 哲学之道手改路线", level: 2 },
                      { id: "s4", label: "12:30 筛月精进料理", level: 2 },
                      { id: "s5", label: "15:00 爱宕念佛寺", level: 3 },
                    ]}
                  />
                </RightInspectorSection>
              </RightInspectorBody>
            </RightInspector>

            <DecisionQueue
              items={[
                {
                  id: "tea",
                  question: "午后茶室停靠点",
                  context: "一保堂茶铺与东山茶寮步行均在 12 分钟内。",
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
          </div>
        )}
      </div>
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
    title: "京都秋日五日慢行手册",
    meta: "京都秋日行 · 刚刚更新",
    preview: "岚山晨雾、天龙寺精进料理与哲学之道手改路线…",
  },
  {
    id: "d2",
    category: "writing",
    cover: "warm-topography",
    title: "冬季刊封面选纸与印厂比价",
    meta: "冬季刊筹备 · 2 小时前 · 待确认 1 项",
    preview: "140g 雅致哑光特种纸打样顺延方案与三家印厂报价单…",
  },
  {
    id: "d3",
    category: "reading",
    cover: "twilight-ink",
    title: "小店十一月咖啡豆进货与烘焙排期",
    meta: "工作室手记 · 昨天",
    preview: "埃塞俄比亚水洗批次到港核对、单品豆成本测算表…",
  },
  {
    id: "d4",
    category: "travel",
    cover: "mist-wash",
    title: "周末家庭露营装备与采购清单",
    meta: "家庭生活账本 · 3 天前",
    preview: "天幕防风绳检查、儿童保暖睡袋与周六早市食材…",
  },
];

export function ShowcaseG3DocsTodayView() {
  const [filter, setFilter] = useState<"all" | "travel" | "writing" | "reading">("all");
  const [quickAsk, setQuickAsk] = useState("");
  const [todayTasks, setTodayTasks] = useState([
    { id: "t1", label: "核对天龙寺周一午餐预约确认函", tag: "京都秋日行", done: false },
    { id: "t2", label: "审阅 Silan 起草的印厂改期回信", tag: "待确认", done: false },
    { id: "t3", label: "更新十一月生豆入库单价", tag: "工作室手记", done: false },
    { id: "t4", label: "整理岚山竹林清晨步行路线", tag: "已完成", done: true },
  ]);

  const visibleDocs =
    filter === "all" ? GALLERY_DOCS : GALLERY_DOCS.filter((d) => d.category === filter);

  return (
    <div
      data-showcase="g3-docs-today"
      className="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-8 px-5 py-8 sm:px-8 lg:grid-cols-[1.45fr_0.95fr]"
    >
      {/* Left: Frameless Watercolor & Botanical Document Gallery */}
      <section aria-label="全部文档画廊" className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] text-foreground">
            全部文档
          </h1>

          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="文档分类">
            {[
              { id: "all", label: "全部" },
              { id: "travel", label: "行程与生活" },
              { id: "writing", label: "刊物与工作" },
              { id: "reading", label: "手记与测算" },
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
                      : "bg-card text-muted-foreground shadow-xs hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          {visibleDocs.map((doc) => (
            <ContentCard
              key={doc.id}
              cover={doc.cover}
              coverHeightClassName="h-28"
              title={doc.title}
              preview={doc.preview}
              footer={<span className="font-mono text-[11.5px] tabular-nums">{doc.meta}</span>}
              onClick={() =>
                toastManager.add({ title: `已打开《${doc.title}》`, type: "info" })
              }
            />
          ))}
        </div>
      </section>

      {/* Right: Calm Today Overview (Soft Warm Mist Schedule Strip + Frameless Todos + Immediate Floating Ask Pill) */}
      <aside aria-label="今日概览" className="flex flex-col gap-4">
        <div className="flex flex-col gap-4 overflow-hidden rounded-3xl bg-card p-6 shadow-card">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
              <h2 className="m-0 text-lg font-semibold tracking-[-0.02em] text-foreground">
                今日
              </h2>
            </div>
            <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
              11 月 12 日 · 星期四
            </span>
          </div>

          {/* Soft Warm-Mist Pure Tint Schedule Block (Flush Unrounded Band = Zero Nested Card & Zero Dark Groove) */}
          <div className="-mx-6 flex flex-col gap-1.5 bg-surface-subtle/85 px-6 py-3 text-[13px]">
            <div className="flex items-baseline gap-3">
              <span className="w-11 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                10:00
              </span>
              <span className="text-foreground">与印厂林工确认哑光纸到货批次</span>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="w-11 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                15:30
              </span>
              <span className="text-foreground">冬季刊封面终稿色彩校样</span>
            </div>
          </div>

          <div className="flex flex-col divide-y divide-border">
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
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                <span
                  className={`shrink-0 text-xs ${
                    task.tag === "待确认" ? "font-medium text-brand-text" : "text-muted-foreground"
                  }`}
                >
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
              { id: `t-${prev.length + 1}`, label: trimmed, tag: "刚刚添加", done: false },
              ...prev,
            ]);
          }}
        >
          <PromptBar.Input placeholder="向 Silan 提问，或快速添加今日事项..." />
          <div className="flex shrink-0 items-center gap-1">
            <IconButton size="sm" variant="ghost" shape="circle" aria-label="语音输入">
              <Icon name="mic" size="xs" />
            </IconButton>
            <PromptBar.SubmitOrStopButton sendLabel="添加或提问" />
          </div>
        </PromptBar>
      </aside>
    </div>
  );
}
