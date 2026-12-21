import { memo, type ReactNode } from "react";
import { AgentTurnBody, type AgentTurnBodyProps } from "./AgentTurnBody";
import { EmptyReplyNotice, type EmptyReplyNoticeProps } from "./EmptyReplyNotice";
import { TurnActionBar, UserMessageBubble, type TurnActionBarProps, type UserMessageChip } from "./TurnChromeView";

export type ChatTurnUserFrameProps = {
  role: "user";
  text?: string;
  chips?: readonly UserMessageChip[];
  animate?: boolean;
  meta?: ReactNode;
  className?: string;
  children?: ReactNode;
};

export type ChatTurnAgentFrameProps = AgentTurnBodyProps & {
  role: "agent";
  actions?: TurnActionBarProps | null;
  emptyReply?: EmptyReplyNoticeProps | null;
  statusAnnouncement?: string;
};

export type ChatTurnFrameProps = ChatTurnUserFrameProps | ChatTurnAgentFrameProps;

/**
 * Composable conversation turn frame uniting user bubbles and full agent turns
 * (`AgentTurnHeader` + `AgentTurnBody` + optional `EmptyReplyNotice` + `TurnActionBar`).
 */
export const ChatTurnFrame = memo(function ChatTurnFrame(props: ChatTurnFrameProps) {
  if (props.role === "user") {
    const { text, chips, animate, meta, className, children } = props;
    return (
      <UserMessageBubble text={text} chips={chips} animate={animate} meta={meta} className={className}>
        {children}
      </UserMessageBubble>
    );
  }

  const {
    role: _role,
    actions = null,
    emptyReply = null,
    statusAnnouncement,
    children,
    ...bodyProps
  } = props;

  const isStreaming = Boolean(bodyProps.isStreaming);
  const hasAnswer = bodyProps.hasAnswerText ?? Boolean(bodyProps.answerText?.trim());
  const renderExplicitEmpty = Boolean(emptyReply && !bodyProps.showEmptyReply && !hasAnswer && !isStreaming);

  return (
    <>
      {statusAnnouncement && (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {statusAnnouncement}
        </span>
      )}
      <AgentTurnBody {...bodyProps}>
        {children}
        {renderExplicitEmpty && emptyReply && <EmptyReplyNotice {...emptyReply} />}
        {actions && !isStreaming && <TurnActionBar {...actions} />}
      </AgentTurnBody>
    </>
  );
});
