import { useLayoutEffect, useRef } from "react";
import {
  ApprovalCard,
  ArtifactCard,
  AwayReturnPyramidBridge,
  C3RevokeConfirmationCard,
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
  FeedbackBar,
  HonestReceipt,
  Markdown,
  Message,
  ObserverDetachedBanner,
  PromptSuggestion,
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
  ScrollButton,
  SilanLogo,
  Source,
  SourceContent,
  SourceTrigger,
  Steps,
  StepsBar,
  StepsContent,
  StepsItem,
  StepsTrigger,
  ThinkingLoader,
  Tool,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
} from "@silan/ui";
import type { MessageThinkingStep, WorkbenchMessageItem, WorkbenchThreadItem } from "./types.ts";

export interface ConversationStreamProps {
  thread: WorkbenchThreadItem | null;
  activeRightTabId?: string | null;
  rightWorkbenchOpen?: boolean;
  isOfflineDemo: boolean;
  observerDisconnected: boolean;
  fiberDecisions: Readonly<Record<string, ApprovalDecisionState>>;
  onRetryConnection: () => void;
  onOpenRightTab: (tabId: string) => void;
  onUpdateApprovalPreset: (
    fiberId: string,
    preset: ApprovalTermOverridePreset,
    customExpiresAtMs?: number,
  ) => void;
  onDecideApproval: (
    fiberId: string,
    approved: boolean,
    opts?: { preset?: ApprovalTermOverridePreset; customExpiresAtMs?: number; isRevoke?: boolean; grantId?: string },
  ) => void;
  onQuickPrompt: (prompt: string) => void;
  onNotify?: (message: string) => void;
  onScrollStateChange: (scrolled: boolean) => void;
  bottomInsetPx?: number;
}

const STARTER_PROMPTS = [
  "梳理本周需要跟进的事项与优先级",
  "把几份本地参考资料汇总成一份结构化笔记",
  "规划一次步调舒缓的周末短途出行方案",
] as const;

function stripMarkdownExt(label: string): string {
  return label.replace(/\.md$/i, "").trim();
}

function mapToolState(
  step: MessageThinkingStep,
): "input-streaming" | "input-available" | "output-available" | "output-error" {
  if (step.status === "active") return "input-streaming";
  if (step.status === "error") return "output-error";
  if (step.status === "pending") return "input-available";
  return "output-available";
}

function renderQuietTrace(msg: WorkbenchMessageItem) {
  const steps = msg.thinkingSteps ?? [];
  const summary = msg.thinkingSummary?.trim();
  const isStreaming = msg.thinkingStatus === "thinking" || Boolean(msg.streaming);

  if (steps.length === 1) {
    const step = steps[0]!;
    const title = summary || step.title;
    const inputRecord: Record<string, unknown> = {};
    if (step.inputSummary) inputRecord["范围"] = step.inputSummary;
    else if (step.description) inputRecord["说明"] = step.description;
    const outputRecord: Record<string, unknown> = {};
    if (step.outputSummary) outputRecord["结果"] = step.outputSummary;
    if (step.durationLabel ?? msg.thinkingElapsed) {
      outputRecord["耗时"] = step.durationLabel ?? msg.thinkingElapsed;
    }

    return (
      <Tool
        defaultOpen={false}
        toolPart={{
          type: title,
          state: mapToolState(step),
          input: Object.keys(inputRecord).length > 0 ? inputRecord : undefined,
          output: Object.keys(outputRecord).length > 0 ? outputRecord : undefined,
        }}
      />
    );
  }

  if (steps.length > 1) {
    const triggerLabel = [summary || `已完成 ${steps.length} 项步骤`, msg.thinkingElapsed]
      .filter(Boolean)
      .join(" · ");
    return (
      <Steps defaultOpen={isStreaming}>
        <StepsTrigger>{triggerLabel}</StepsTrigger>
        <StepsContent bar={<StepsBar />}>
          {steps.map((step) => (
            <StepsItem key={step.id}>
              <span className="font-medium text-foreground/85">{step.title}</span>
              {step.description ? <span className="text-muted-foreground"> — {step.description}</span> : null}
              {step.outputSummary ? (
                <div className="mt-0.5 text-[12px] text-muted-foreground/80">{step.outputSummary}</div>
              ) : null}
            </StepsItem>
          ))}
        </StepsContent>
      </Steps>
    );
  }

  if (summary) {
    return (
      <Reasoning isStreaming={isStreaming}>
        <ReasoningTrigger>
          {msg.thinkingElapsed ? `${summary} · ${msg.thinkingElapsed}` : summary}
        </ReasoningTrigger>
        <ReasoningContent>{summary}</ReasoningContent>
      </Reasoning>
    );
  }

  return null;
}

export function ConversationStream({
  thread,
  activeRightTabId = null,
  rightWorkbenchOpen = false,
  isOfflineDemo,
  observerDisconnected,
  fiberDecisions,
  onRetryConnection,
  onOpenRightTab,
  onUpdateApprovalPreset,
  onDecideApproval,
  onQuickPrompt,
  onNotify,
  onScrollStateChange,
  bottomInsetPx = 140,
}: ConversationStreamProps) {
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  const scrollBtnWrapRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const spacer = bottomSpacerRef.current;
    if (spacer) {
      spacer.style.setProperty("height", `${Math.max(96, Math.round(bottomInsetPx) + 16)}px`);
    }
    const btnWrap = scrollBtnWrapRef.current;
    if (btnWrap) {
      btnWrap.style.setProperty("bottom", `${Math.max(104, Math.round(bottomInsetPx) + 12)}px`);
    }
  }, [bottomInsetPx]);

  return (
    <main
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      aria-label="对话流"
      data-conversation-stream=""
    >
      <ChatContainerRoot
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-7"
        onScroll={(e) => onScrollStateChange(e.currentTarget.scrollTop > 4)}
      >
        <ChatContainerContent className="mx-auto flex w-full max-w-[680px] flex-col gap-4">
          {observerDisconnected ? (
            <ObserverDetachedBanner
              connectionState="reconnecting"
              backgroundStillRunning
              onRetryConnect={onRetryConnection}
            />
          ) : null}

          {!thread || thread.messages.length === 0 ? (
            <section
              className="mx-auto flex max-w-[520px] flex-col items-center justify-center gap-3.5 py-16 text-center"
              aria-label="空白对话引导"
            >
              <SilanLogo variant="cobalt" size={32} decorative />
              <h1 className="m-0 text-[20px] font-semibold tracking-tight text-foreground">
                今天想和 Silan 一起推进什么
              </h1>
              <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">
                轻问轻答直接落纸，复杂整理自动沉淀为右侧可编辑的动态笔记；所有外部发送与写入前都会先征询你的确认。
              </p>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <PromptSuggestion key={prompt} onClick={() => onQuickPrompt(prompt)}>
                    {prompt}
                  </PromptSuggestion>
                ))}
              </div>
            </section>
          ) : (
            thread.messages.map((msg) => {
              if (msg.kind === "separator") {
                return (
                  <div
                    key={msg.id}
                    role="separator"
                    aria-label={msg.timestampLabel}
                    className="flex items-center justify-center py-1 text-[11px] font-medium text-muted-foreground/75 select-none"
                  >
                    <span>{msg.timestampLabel}</span>
                  </div>
                );
              }

              if (msg.kind === "user_light" || msg.kind === "user_turn") {
                return (
                  <Message
                    key={msg.id}
                    className="justify-end"
                    data-turn-role="user"
                    data-turn-id={msg.id}
                  >
                    <div className="max-w-[min(460px,84%)] rounded-sheet rounded-br-md bg-surface-bubble px-4 py-2.5 text-[14.5px] leading-[1.65] whitespace-pre-wrap break-words text-foreground shadow-xs">
                      {msg.text}
                    </div>
                  </Message>
                );
              }

              const approval = msg.approval;
              const decisionState: ApprovalDecisionState = approval
                ? (fiberDecisions[approval.fiberId] ?? "pending")
                : "settled";
              const traceNode = renderQuietTrace(msg);
              const showFooter =
                !msg.streaming &&
                (Boolean(msg.text) || Boolean(msg.citations && msg.citations.length > 0));

              return (
                <Message
                  key={msg.id}
                  className="flex-col gap-2.5"
                  data-turn-role="assistant"
                  data-turn-id={msg.id}
                  data-streaming={msg.streaming ? "true" : undefined}
                >
                  {traceNode}

                  {msg.streaming && !msg.text && !traceNode ? (
                    <ThinkingLoader status="thinking" />
                  ) : null}

                  {msg.text ? (
                    <Markdown
                      isAnimating={Boolean(msg.streaming)}
                      className="text-[14.5px] leading-[1.7] text-foreground"
                    >
                      {msg.text}
                    </Markdown>
                  ) : null}

                  {msg.embedCard ? (
                    <ArtifactCard
                      title={msg.embedCard.title}
                      kind={msg.embedCard.kind ?? "document"}
                      statusLabel={msg.embedCard.statusLabel}
                      updatedLabel={msg.embedCard.metaLabel}
                      excerpt={msg.embedCard.summary}
                      active={rightWorkbenchOpen && activeRightTabId === msg.embedCard.targetTabId}
                      onOpen={() => onOpenRightTab(msg.embedCard!.targetTabId)}
                    />
                  ) : null}

                  {msg.awayReport ? (
                    <AwayReturnPyramidBridge
                      eyebrowMeta={{
                        label: msg.awayReport.eyebrowLabel,
                        elapsedLabel: msg.awayReport.elapsedLabel,
                      }}
                      headline={msg.awayReport.headline}
                      evidenceBullets={msg.awayReport.evidenceBullets}
                      immediateApprovalBypass={
                        Boolean(msg.awayReport.immediateApprovalBypass) && decisionState === "pending"
                      }
                      immediateApprovalTitle="有 1 项需要你现在确认"
                      immediateApprovalPrompt={msg.awayReport.immediateApprovalPrompt}
                      artifacts={msg.awayReport.artifacts.map((art) => ({
                        id: art.id,
                        kind: art.kind,
                        title: art.title,
                        metaLabel: art.metaLabel,
                        sourceIcon: art.sourceIcon,
                      }))}
                      onOpenArtifact={(artId) => {
                        const target = msg.awayReport!.artifacts.find((a) => a.id === artId);
                        if (target) onOpenRightTab(target.tabId);
                      }}
                      onJumpImmediateApproval={
                        approval
                          ? () => {
                              const el = document.querySelector(`[data-fiber-id="${approval.fiberId}"]`);
                              el?.scrollIntoView({ behavior: "smooth", block: "center" });
                            }
                          : undefined
                      }
                    />
                  ) : null}

                  {approval && approval.kind === "grant_or_action" ? (
                    <ApprovalCard
                      fiberId={approval.fiberId}
                      variant={approval.allowInPlaceTermOverride ? "card" : "slip"}
                      decisionState={decisionState}
                      horizon={approval.horizon}
                      allowInPlaceTermOverride={approval.allowInPlaceTermOverride}
                      allowedTermOverridePresets={approval.allowedTermOverridePresets}
                      proposedPreset={approval.proposedPreset}
                      selectedPreset={approval.selectedPreset}
                      customExpiresAtMs={approval.customExpiresAtMs}
                      isTermEdited={approval.isTermEdited}
                      sourceIcon={approval.sourceIcon}
                      question={approval.question}
                      boundarySummary={approval.boundarySummary}
                      referenceDateIso={isOfflineDemo ? "2026-12-25" : undefined}
                      detailsSlot={
                        <div className="flex flex-col gap-1">
                          {approval.detailsLines.map((line) => (
                            <div key={line}>{line}</div>
                          ))}
                        </div>
                      }
                      onTermOverrideChange={(preset, customMs) =>
                        onUpdateApprovalPreset(approval.fiberId, preset, customMs)
                      }
                      onApprove={() =>
                        onDecideApproval(approval.fiberId, true, {
                          preset: approval.selectedPreset,
                          customExpiresAtMs: approval.customExpiresAtMs,
                        })
                      }
                      onApproveOnceFallback={() =>
                        onDecideApproval(approval.fiberId, true, { preset: "once_this_turn" })
                      }
                      onReject={() => onDecideApproval(approval.fiberId, false)}
                    />
                  ) : null}

                  {approval && approval.kind === "c3_revoke" ? (
                    <C3RevokeConfirmationCard
                      fiberId={approval.fiberId}
                      decisionState={decisionState}
                      folderDisplayName={approval.folderDisplayName ?? "当前目录"}
                      currentTermSummary={approval.currentTermSummary ?? "持续有效 · 直到你撤销"}
                      activeRunCount={approval.activeRunCount ?? 0}
                      savedFilesPreservedHint="已保存的文件与历史版本完好保留，不会删除任何文件。"
                      onConfirmRevoke={() =>
                        onDecideApproval(approval.fiberId, true, {
                          isRevoke: true,
                          grantId: approval.grantId,
                        })
                      }
                      onKeepCurrent={() => onDecideApproval(approval.fiberId, false, { isRevoke: true })}
                    />
                  ) : null}

                  {msg.receipt ? (
                    <HonestReceipt
                      receiptKind={msg.receipt.receiptKind}
                      committedLine={msg.receipt.committedLine}
                      committedSourceIcon={msg.receipt.committedSourceIcon}
                      remainingLine={msg.receipt.remainingLine}
                      replayForbidden={msg.receipt.replayForbidden}
                      replayForbiddenReason={msg.receipt.replayForbiddenReason}
                      statusTag={msg.receipt.statusTag}
                      artifactAction={
                        msg.receipt.targetTabId
                          ? {
                              label: msg.receipt.artifactLabel ?? "打开原件 ›",
                              onOpen: () => onOpenRightTab(msg.receipt!.targetTabId!),
                            }
                          : undefined
                      }
                    />
                  ) : null}

                  {showFooter ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {msg.citations?.map((cit, idx) => {
                          const cleanTitle = stripMarkdownExt(cit.sourceTitle);
                          const cleanLabel = `${idx + 1} · ${cleanTitle}`;
                          return (
                            <span
                              key={cit.id}
                              onClick={(e) => {
                                if (cit.targetTabId) {
                                  e.preventDefault();
                                  onOpenRightTab(cit.targetTabId);
                                }
                              }}
                            >
                              <Source href={`#src-${cit.id}`}>
                                <SourceTrigger label={cleanLabel} showFavicon />
                                <SourceContent
                                  sourceLabel={cit.scopeLabel ?? "本地资料"}
                                  title={cleanTitle}
                                  description={cit.evidenceQuote}
                                />
                              </Source>
                            </span>
                          );
                        })}
                      </div>

                      <FeedbackBar
                        variant="inline"
                        onCopy={() => {
                          if (msg.text && typeof navigator !== "undefined" && navigator.clipboard) {
                            void navigator.clipboard.writeText(msg.text).catch(() => {});
                          }
                          onNotify?.("已复制回复内容");
                        }}
                        onHelpful={() => onNotify?.("已记录正向反馈")}
                        onNotHelpful={() => onNotify?.("已记录改进建议")}
                        onRetry={() => onNotify?.("可直接补充要求，Silan 将结合最新上下文重新整理")}
                      />
                    </div>
                  ) : null}
                </Message>
              );
            })
          )}

          <div
            ref={bottomSpacerRef}
            aria-hidden="true"
            data-dock-scroll-spacer=""
            className="h-36 w-full shrink-0"
          />

          <ChatContainerScrollAnchor />
        </ChatContainerContent>

        <span ref={scrollBtnWrapRef} className="absolute right-5 bottom-28 z-10 inline-flex">
          <ScrollButton
            aria-label="滚动至最新消息"
            className="silan-liquid-glass-pill size-8 border-0 text-foreground"
          />
        </span>
      </ChatContainerRoot>
    </main>
  );
}
