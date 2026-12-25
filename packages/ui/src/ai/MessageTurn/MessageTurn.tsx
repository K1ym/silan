import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import { Icon, type IconName } from "../../components/index.ts";
import styles from "./MessageTurn.module.css";

export type MessageTurnRole = "user" | "assistant";

export interface MessageTurnProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  role: MessageTurnRole;
  turnId: string;
  timestampLabel?: string;
  streaming?: boolean;
  /** Screen-reader speaker prefix; defaults to "你：" or "Silan：". */
  speakerPrefix?: string;
  children?: ReactNode;
}

export interface MessageTurnUserBubbleProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  attachmentsSlot?: ReactNode;
  /** Max width in px (combined with 72% container cap). Defaults to 480. */
  maxWidth?: number;
  children: ReactNode;
}

export interface MessageTurnAssistantBodyProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  thinkingSlot?: ReactNode;
  proseSlot?: ReactNode;
  receiptSlot?: ReactNode;
  actionsSlot?: ReactNode;
  children?: ReactNode;
}

export interface MessageTurnActionsProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface MessageTurnActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  ref?: Ref<HTMLButtonElement>;
  icon?: IconName;
  copied?: boolean;
  type?: "button" | "submit" | "reset";
  children: ReactNode;
}

function MessageTurnRoot({
  ref,
  role,
  turnId,
  timestampLabel,
  streaming = false,
  speakerPrefix,
  className,
  children,
  ...rest
}: MessageTurnProps) {
  const prefix = speakerPrefix ?? (role === "user" ? "你：" : "Silan：");
  const defaultAriaLabel = role === "user" ? "你的消息" : "Silan 回复";

  return (
    <article
      ref={ref}
      data-turn-id={turnId}
      data-turn-role={role}
      data-streaming={streaming ? "true" : undefined}
      aria-label={rest["aria-label"] ?? (timestampLabel ? `${defaultAriaLabel} · ${timestampLabel}` : defaultAriaLabel)}
      className={cx(styles.turn, role === "user" ? styles.turnUser : styles.turnAssistant, className)}
      {...rest}
    >
      <span className={styles.srOnly}>{prefix}</span>
      {children}
    </article>
  );
}

function MessageTurnUserBubble({
  ref,
  attachmentsSlot,
  maxWidth = 480,
  className,
  style,
  children,
  ...rest
}: MessageTurnUserBubbleProps) {
  return (
    <div className={styles.userBubbleWrap}>
      {attachmentsSlot ? <div className={styles.userAttachments}>{attachmentsSlot}</div> : null}
      <div
        ref={ref}
        data-user-bubble=""
        className={cx(styles.userBubble, className)}
        style={maxWidth !== 480 ? { maxWidth: `min(72%, ${maxWidth}px)`, ...style } : style}
        {...rest}
      >
        {children}
      </div>
    </div>
  );
}

function MessageTurnAssistantBody({
  ref,
  thinkingSlot,
  proseSlot,
  receiptSlot,
  actionsSlot,
  className,
  children,
  ...rest
}: MessageTurnAssistantBodyProps) {
  return (
    <div ref={ref} data-assistant-body="" className={cx(styles.assistantBody, className)} {...rest}>
      {thinkingSlot ? <div className={styles.slotSection}>{thinkingSlot}</div> : null}
      {proseSlot ? <div className={styles.slotSection}>{proseSlot}</div> : null}
      {children}
      {receiptSlot ? <div className={styles.slotSection}>{receiptSlot}</div> : null}
      {actionsSlot ? <div className={styles.slotSection}>{actionsSlot}</div> : null}
    </div>
  );
}

function MessageTurnActions({ ref, className, children, ...rest }: MessageTurnActionsProps) {
  return (
    <div ref={ref} role="toolbar" aria-label="回复操作" className={cx(styles.actions, className)} {...rest}>
      {children}
    </div>
  );
}

function MessageTurnActionButton({
  ref,
  icon,
  copied = false,
  type = "button",
  className,
  children,
  ...rest
}: MessageTurnActionButtonProps) {
  const effectiveIcon = copied ? "check" : icon;
  return (
    <button
      ref={ref}
      type={type}
      data-copied={copied ? "true" : undefined}
      className={cx(styles.actionBtn, copied && styles.copied, className)}
      {...rest}
    >
      {effectiveIcon ? <Icon name={effectiveIcon} size="xs" /> : null}
      <span>{children}</span>
    </button>
  );
}

export const MessageTurn = Object.assign(MessageTurnRoot, {
  Root: MessageTurnRoot,
  UserBubble: MessageTurnUserBubble,
  AssistantBody: MessageTurnAssistantBody,
  Actions: MessageTurnActions,
  ActionButton: MessageTurnActionButton,
});
