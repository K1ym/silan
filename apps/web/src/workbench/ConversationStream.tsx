import {
  AgentProse,
  AiSourceIcon,
  ApprovalCard,
  AwayReturnPyramidBridge,
  Button,
  C3RevokeConfirmationCard,
  HonestReceipt,
  MessageTurn,
  ObserverDetachedBanner,
  SilanLogo,
  ThinkingChain,
  ToolProgress,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
} from "@silan/ui";
import type { WorkbenchThreadItem } from "./types.ts";

export interface ConversationStreamProps {
  thread: WorkbenchThreadItem | null;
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
  onScrollStateChange: (scrolled: boolean) => void;
}

const STARTER_PROMPTS = [
  "帮我整理今天需要跟进的事项与优先级",
  "把几份参考资料汇总成一份清晰的对比笔记",
  "提醒我明天上午的重要日程并列出准备清单",
] as const;

export function ConversationStream({
  thread,
  isOfflineDemo,
  observerDisconnected,
  fiberDecisions,
  onRetryConnection,
  onOpenRightTab,
  onUpdateApprovalPreset,
  onDecideApproval,
  onQuickPrompt,
  onScrollStateChange,
}: ConversationStreamProps) {
  return (
    <main
      className="wb-stream-scroll"
      aria-label="对话流"
      data-conversation-stream=""
      onScroll={(e) => onScrollStateChange(e.currentTarget.scrollTop > 4)}
    >
      <div className="wb-stream-inner">
        {observerDisconnected ? (
          <ObserverDetachedBanner
            connectionState="reconnecting"
            backgroundStillRunning
            onRetryConnect={onRetryConnection}
          />
        ) : null}

        {!thread || thread.messages.length === 0 ? (
          <section className="wb-empty-thread" aria-label="空白对话引导">
            <SilanLogo variant="cobalt" size={32} decorative />
            <h1 className="wb-empty-title">告诉 Silan 今天想推进什么</h1>
            <p className="wb-empty-sub">
              轻问轻答直接落纸，复杂整理自动衔接步骤进展与原件协同；任何外发与写入都会先请你确认。
            </p>
            <div className="wb-empty-prompts">
              {STARTER_PROMPTS.map((prompt) => (
                <Button
                  key={prompt}
                  size="sm"
                  variant="secondary"
                  shape="pill"
                  onClick={() => onQuickPrompt(prompt)}
                >
                  {prompt}
                </Button>
              ))}
            </div>
          </section>
        ) : (
          thread.messages.map((msg) => {
            if (msg.kind === "separator") {
              return (
                <div key={msg.id} className="wb-time-sep" role="separator" aria-label={msg.timestampLabel}>
                  {msg.timestampLabel}
                </div>
              );
            }

            if (msg.kind === "user_light") {
              return (
                <div key={msg.id} className="wb-muse-user" data-density="light" data-turn-id={msg.id}>
                  {msg.text}
                </div>
              );
            }

            if (msg.kind === "assistant_light") {
              return (
                <div key={msg.id} className="wb-muse-assistant" data-density="light" data-turn-id={msg.id}>
                  <p className="wb-muse-assistant-text">{msg.text}</p>
                  {msg.embedCard ? (
                    <div className="wb-muse-embed">
                      <div className="wb-muse-embed-body">
                        <div className="wb-muse-embed-title">
                          <AiSourceIcon spec={msg.embedCard.sourceIcon} size={16} />
                          <span>{msg.embedCard.title}</span>
                        </div>
                        <div className="wb-muse-embed-summary">{msg.embedCard.summary}</div>
                      </div>
                      <div className="wb-muse-embed-foot">
                        <span>{msg.embedCard.metaLabel}</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onOpenRightTab(msg.embedCard!.targetTabId)}
                        >
                          打开原件
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            }

            if (msg.kind === "user_turn") {
              return (
                <MessageTurn key={msg.id} role="user" turnId={msg.id} timestampLabel={msg.timestampLabel}>
                  <MessageTurn.UserBubble>{msg.text}</MessageTurn.UserBubble>
                </MessageTurn>
              );
            }

            // Deep Delegated Assistant Turn
            const approval = msg.approval;
            const decisionState: ApprovalDecisionState = approval
              ? (fiberDecisions[approval.fiberId] ?? "pending")
              : "settled";

            const thinkingSlot =
              msg.thinkingSummary && msg.thinkingSteps && msg.thinkingSteps.length > 0 ? (
                <ThinkingChain
                  status={msg.thinkingStatus ?? "done"}
                  summaryLabel={msg.thinkingSummary}
                  elapsedLabel={msg.thinkingElapsed}
                >
                  <ThinkingChain.Trigger />
                  <ThinkingChain.Timeline>
                    <ToolProgress>
                      {msg.thinkingSteps.map((step, idx) => (
                        <ToolProgress.Step
                          key={step.id}
                          status={step.status}
                          title={step.title}
                          description={step.description}
                          durationLabel={step.durationLabel}
                          sourceIcon={step.sourceIcon}
                          sourceChips={step.sourceChips}
                          detail={
                            step.inputSummary || step.outputSummary
                              ? { inputSummary: step.inputSummary, outputSummary: step.outputSummary }
                              : undefined
                          }
                          isLast={idx === msg.thinkingSteps!.length - 1}
                        />
                      ))}
                    </ToolProgress>
                  </ThinkingChain.Timeline>
                </ThinkingChain>
              ) : undefined;

            const proseSlot = msg.text ? (
              <AgentProse streaming={msg.streaming}>
                <p>
                  {msg.text}
                  {msg.citations?.map((cit) => (
                    <AgentProse.Citation
                      key={cit.id}
                      label={cit.label}
                      sourceTitle={cit.sourceTitle}
                      evidenceQuote={cit.evidenceQuote}
                      scopeLabel={cit.scopeLabel}
                      onOpenSource={cit.targetTabId ? () => onOpenRightTab(cit.targetTabId!) : undefined}
                    />
                  ))}
                </p>
              </AgentProse>
            ) : undefined;

            const receiptSlot = msg.receipt ? (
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
            ) : undefined;

            return (
              <MessageTurn
                key={msg.id}
                role="assistant"
                turnId={msg.id}
                timestampLabel={msg.timestampLabel}
                streaming={msg.streaming}
              >
                <MessageTurn.AssistantBody
                  thinkingSlot={thinkingSlot}
                  proseSlot={proseSlot}
                  receiptSlot={receiptSlot}
                >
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
                        <div>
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

                  <MessageTurn.Actions compactIcons>
                    <MessageTurn.ActionButton
                      icon="copy"
                      onClick={() => {
                        if (msg.text && typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard.writeText(msg.text).catch(() => {});
                        }
                      }}
                    >
                      复制内容
                    </MessageTurn.ActionButton>
                    {msg.receipt?.targetTabId ? (
                      <MessageTurn.ActionButton
                        icon="file-text"
                        onClick={() => onOpenRightTab(msg.receipt!.targetTabId!)}
                      >
                        打开关联原件
                      </MessageTurn.ActionButton>
                    ) : null}
                  </MessageTurn.Actions>
                </MessageTurn.AssistantBody>
              </MessageTurn>
            );
          })
        )}
      </div>
    </main>
  );
}
