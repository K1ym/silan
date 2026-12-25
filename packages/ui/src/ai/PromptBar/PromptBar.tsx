import type {
  HTMLAttributes,
  KeyboardEvent,
  ReactNode,
  Ref,
  TextareaHTMLAttributes,
} from "react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon, IconButton } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import { AiSourceIcon, type AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx";
import styles from "./PromptBar.module.css";

export type PromptBarPhase = "idle" | "ready" | "streaming" | "stopping" | "disabled";
export type PromptBarSubmitKey = "enter" | "mod-enter";

export interface PromptBarAttachmentItem {
  readonly id: string;
  readonly kind: "file" | "note" | "image" | "link";
  readonly label: string;
  readonly metaLabel?: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface PromptBarSlashCommand {
  readonly id: string;
  readonly command: string;
  readonly label: string;
  readonly description?: string;
}

export interface PromptBarSubmitPayload {
  readonly value: string;
}

interface PromptBarCtx {
  phase: PromptBarPhase;
  value: string;
  setValue: (next: string) => void;
  submit: () => void;
  stop: () => void;
  focusInput: () => void;
  registerTextarea: (el: HTMLTextAreaElement | null) => void;
  slashCommands: readonly PromptBarSlashCommand[];
  slashOpen: boolean;
  slashActiveIndex: number;
  setSlashActiveIndex: (idx: number) => void;
  closeSlash: (restoreFocus?: boolean) => void;
  selectSlashCommand: (cmd: PromptBarSlashCommand) => void;
  slashListId: string;
}

const PromptBarContext = createContext<PromptBarCtx | null>(null);

export interface PromptBarProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSubmit"> {
  ref?: Ref<HTMLDivElement>;
  phase?: PromptBarPhase;
  /** Signals seamless docking under LiveActivityBar. */
  dockedTop?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onSubmit?: (payload: PromptBarSubmitPayload) => void;
  onStop?: () => void;
  /** Optional slash commands triggered when input starts with "/". */
  slashCommands?: readonly PromptBarSlashCommand[];
  slashOpen?: boolean;
  onSlashOpenChange?: (open: boolean) => void;
  onSlashCommandSelect?: (command: PromptBarSlashCommand) => void;
  /** Optional override for whether submission is allowed even when text is empty (e.g. attachments present). */
  canSubmit?: boolean;
  children?: ReactNode;
}

export interface PromptBarAttachmentsProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  items: readonly PromptBarAttachmentItem[];
  onRemove?: (id: string) => void;
}

export interface PromptBarInputProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "defaultValue" | "onChange"> {
  ref?: Ref<HTMLTextAreaElement>;
  maxRows?: number;
  submitKey?: PromptBarSubmitKey;
}

export interface PromptBarToolbarProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  leadingSlot?: ReactNode;
  trailingSlot?: ReactNode;
  children?: ReactNode;
}

export interface PromptBarSubmitOrStopButtonProps {
  ref?: Ref<HTMLButtonElement>;
  sendLabel?: string;
  stopLabel?: string;
  stoppingLabel?: string;
  className?: string;
}

function PromptBarRoot({
  ref,
  phase: phaseProp,
  dockedTop = false,
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  onSubmit,
  onStop,
  slashCommands = [],
  slashOpen: controlledSlashOpen,
  onSlashOpenChange,
  onSlashCommandSelect,
  canSubmit,
  className,
  children,
  ...rest
}: PromptBarProps) {
  const slashListId = useId();
  const isValueControlled = controlledValue !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const value = isValueControlled ? controlledValue : uncontrolledValue;

  const isSlashControlled = controlledSlashOpen !== undefined;
  const [uncontrolledSlashOpen, setUncontrolledSlashOpen] = useState(false);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const filteredCommands = useMemo(() => {
    if (slashCommands.length === 0) return [];
    if (!value.startsWith("/")) return slashCommands;
    const query = value.slice(1).trim().toLowerCase();
    if (!query) return slashCommands;
    return slashCommands.filter(
      (cmd) =>
        cmd.command.toLowerCase().includes(query) ||
        cmd.label.toLowerCase().includes(query) ||
        (cmd.description?.toLowerCase().includes(query) ?? false),
    );
  }, [slashCommands, value]);

  const slashOpen =
    filteredCommands.length > 0 && (isSlashControlled ? controlledSlashOpen : uncontrolledSlashOpen);

  const setSlashOpen = useCallback(
    (next: boolean) => {
      if (!isSlashControlled) setUncontrolledSlashOpen(next);
      onSlashOpenChange?.(next);
      if (next) setSlashActiveIndex(0);
    },
    [isSlashControlled, onSlashOpenChange],
  );

  const focusInput = useCallback(() => {
    textareaRef.current?.focus();
  }, []);

  const closeSlash = useCallback(
    (restoreFocus = true) => {
      setSlashOpen(false);
      if (restoreFocus) focusInput();
    },
    [setSlashOpen, focusInput],
  );

  const setValue = useCallback(
    (next: string) => {
      if (!isValueControlled) setUncontrolledValue(next);
      onValueChange?.(next);
      if (slashCommands.length > 0) {
        const shouldOpen = next.startsWith("/") && !next.includes("\n");
        if (shouldOpen !== uncontrolledSlashOpen && !isSlashControlled) {
          setUncontrolledSlashOpen(shouldOpen);
          onSlashOpenChange?.(shouldOpen);
          if (shouldOpen) setSlashActiveIndex(0);
        }
      }
    },
    [isValueControlled, onValueChange, slashCommands.length, uncontrolledSlashOpen, isSlashControlled, onSlashOpenChange],
  );

  const derivedPhase: PromptBarPhase =
    phaseProp ?? (value.trim().length > 0 || canSubmit ? "ready" : "idle");

  const submit = useCallback(() => {
    if (derivedPhase === "disabled" || derivedPhase === "streaming" || derivedPhase === "stopping") return;
    if (value.trim().length === 0 && !canSubmit) return;
    setSlashOpen(false);
    onSubmit?.({ value });
  }, [derivedPhase, value, canSubmit, setSlashOpen, onSubmit]);

  const stop = useCallback(() => {
    if (derivedPhase !== "streaming") return;
    onStop?.();
  }, [derivedPhase, onStop]);

  const selectSlashCommand = useCallback(
    (cmd: PromptBarSlashCommand) => {
      setSlashOpen(false);
      onSlashCommandSelect?.(cmd);
      if (!onSlashCommandSelect) {
        setValue(`${cmd.command} `);
      }
      focusInput();
    },
    [setSlashOpen, onSlashCommandSelect, setValue, focusInput],
  );

  const registerTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    textareaRef.current = el;
  }, []);

  const ctx = useMemo<PromptBarCtx>(
    () => ({
      phase: derivedPhase,
      value,
      setValue,
      submit,
      stop,
      focusInput,
      registerTextarea,
      slashCommands: filteredCommands,
      slashOpen,
      slashActiveIndex,
      setSlashActiveIndex,
      closeSlash,
      selectSlashCommand,
      slashListId,
    }),
    [
      derivedPhase,
      value,
      setValue,
      submit,
      stop,
      focusInput,
      registerTextarea,
      filteredCommands,
      slashOpen,
      slashActiveIndex,
      closeSlash,
      selectSlashCommand,
      slashListId,
    ],
  );

  return (
    <PromptBarContext.Provider value={ctx}>
      <div
        ref={ref}
        data-prompt-bar=""
        data-phase={derivedPhase}
        data-docked-top={dockedTop ? "true" : undefined}
        className={cx(styles.wrap, className)}
        {...rest}
      >
        {slashOpen ? (
          <div
            id={slashListId}
            role="listbox"
            aria-label="常用指令"
            data-slash-menu=""
            className={styles.slashPanel}
          >
            {filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === slashActiveIndex}
                data-highlighted={idx === slashActiveIndex ? "true" : undefined}
                className={styles.slashItem}
                onMouseEnter={() => setSlashActiveIndex(idx)}
                onClick={() => selectSlashCommand(cmd)}
              >
                <span className={styles.slashCmd}>{cmd.command}</span>
                <span className={styles.slashDesc}>{cmd.description ?? cmd.label}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className={styles.shell}>{children}</div>
      </div>
    </PromptBarContext.Provider>
  );
}

function PromptBarAttachments({ ref, items, onRemove, className, ...rest }: PromptBarAttachmentsProps) {
  const ctx = useContext(PromptBarContext);
  const removeBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  if (items.length === 0) return null;

  const handleRemove = (id: string, index: number) => {
    const remaining = items.filter((item) => item.id !== id);
    onRemove?.(id);
    if (remaining.length > 0) {
      const nextTarget = remaining[Math.min(index, remaining.length - 1)];
      if (nextTarget) {
        const nextBtn = removeBtnRefs.current.get(nextTarget.id);
        nextBtn?.focus();
        return;
      }
    }
    ctx?.focusInput();
  };

  return (
    <div
      ref={ref}
      role="list"
      aria-label="已附加文件与笔记"
      data-prompt-attachments=""
      className={cx(styles.attachments, className)}
      {...rest}
    >
      {items.map((item, idx) => (
        <span key={item.id} role="listitem" className={styles.attachChip}>
          <AiSourceIcon spec={item.sourceIcon} size={14} />
          <span className={styles.attachLabel}>{item.label}</span>
          {item.metaLabel ? <span className={styles.attachMeta}>{item.metaLabel}</span> : null}
          {onRemove ? (
            <button
              ref={(el) => {
                if (el) removeBtnRefs.current.set(item.id, el);
                else removeBtnRefs.current.delete(item.id);
              }}
              type="button"
              aria-label={`移除附件 ${item.label}`}
              className={styles.attachRemoveBtn}
              onClick={() => handleRemove(item.id, idx)}
            >
              <Icon name="x" size="xs" />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

function PromptBarInput({
  ref,
  maxRows = 8,
  submitKey = "enter",
  placeholder = "告诉 Silan 接下来做什么，输入 / 查看常用指令……",
  disabled,
  className,
  style,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  ...rest
}: PromptBarInputProps) {
  const ctx = useContext(PromptBarContext);
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  const assignRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      localRef.current = node;
      ctx?.registerTextarea(node);
      if (typeof ref === "function") ref(node);
      else if (ref && "current" in ref) ref.current = node;
    },
    [ctx, ref],
  );

  const value = ctx?.value ?? "";
  const isDisabled = disabled ?? ctx?.phase === "disabled";
  const maxHeightPx = maxRows * 22;

  useEffect(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, maxHeightPx)}px`;
    }
  }, [value, maxHeightPx]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;

    // Hard IME protection: never submit while composing CJK candidates
    const nativeComposing = Boolean((event.nativeEvent as { isComposing?: boolean })?.isComposing);
    const keyCode = (event.nativeEvent as { keyCode?: number })?.keyCode ?? event.keyCode;
    if (composingRef.current || nativeComposing || keyCode === 229) {
      return;
    }

    if (ctx?.slashOpen) {
      const len = ctx.slashCommands.length;
      if (event.key === "Escape") {
        event.preventDefault();
        ctx.closeSlash(true);
        return;
      }
      if (event.key === "ArrowDown" && len > 0) {
        event.preventDefault();
        ctx.setSlashActiveIndex((ctx.slashActiveIndex + 1) % len);
        return;
      }
      if (event.key === "ArrowUp" && len > 0) {
        event.preventDefault();
        ctx.setSlashActiveIndex((ctx.slashActiveIndex - 1 + len) % len);
        return;
      }
      if (event.key === "Home" && len > 0) {
        event.preventDefault();
        ctx.setSlashActiveIndex(0);
        return;
      }
      if (event.key === "End" && len > 0) {
        event.preventDefault();
        ctx.setSlashActiveIndex(len - 1);
        return;
      }
      if (event.key === "Enter" && len > 0) {
        event.preventDefault();
        const picked = ctx.slashCommands[ctx.slashActiveIndex];
        if (picked) ctx.selectSlashCommand(picked);
        return;
      }
    }

    if (event.key === "Escape" && ctx?.phase === "streaming") {
      event.preventDefault();
      ctx.stop();
      return;
    }

    if (event.key === "Enter") {
      if (submitKey === "enter" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        ctx?.submit();
      } else if (submitKey === "mod-enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        ctx?.submit();
      }
    }
  };

  return (
    <textarea
      ref={assignRef}
      rows={2}
      value={value}
      disabled={isDisabled}
      placeholder={placeholder}
      aria-label={rest["aria-label"] ?? "给 Silan 的指令输入"}
      aria-expanded={ctx?.slashOpen || undefined}
      aria-controls={ctx?.slashOpen ? ctx.slashListId : undefined}
      aria-autocomplete={ctx && ctx.slashCommands.length > 0 ? "list" : undefined}
      className={cx(styles.textarea, className)}
      style={{ maxHeight: maxHeightPx, ...style }}
      onChange={(event) => ctx?.setValue(event.target.value)}
      onCompositionStart={(event) => {
        composingRef.current = true;
        onCompositionStart?.(event);
      }}
      onCompositionEnd={(event) => {
        composingRef.current = false;
        onCompositionEnd?.(event);
      }}
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
}

function PromptBarToolbar({
  ref,
  leadingSlot,
  trailingSlot,
  className,
  children,
  ...rest
}: PromptBarToolbarProps) {
  return (
    <div ref={ref} className={cx(styles.toolbar, className)} {...rest}>
      {leadingSlot ? <div className={styles.toolbarGroup}>{leadingSlot}</div> : null}
      {children}
      {trailingSlot ? (
        <div className={cx(styles.toolbarGroup, styles.toolbarGroupRight)}>{trailingSlot}</div>
      ) : null}
    </div>
  );
}

function PromptBarSubmitOrStopButton({
  ref,
  sendLabel = "发送指令",
  stopLabel = "停止生成",
  stoppingLabel = "正在停止…",
  className,
}: PromptBarSubmitOrStopButtonProps) {
  const ctx = useContext(PromptBarContext);
  const phase = ctx?.phase ?? "idle";

  if (phase === "streaming") {
    return (
      <IconButton
        ref={ref}
        variant="primary"
        shape="circle"
        size="md"
        aria-label={stopLabel}
        data-prompt-action="stop"
        className={className}
        onClick={() => ctx?.stop()}
      >
        <Icon name="square" size="xs" weight="solid" />
      </IconButton>
    );
  }

  if (phase === "stopping") {
    return (
      <IconButton
        ref={ref}
        variant="primary"
        shape="circle"
        size="md"
        aria-label={stoppingLabel}
        aria-busy="true"
        aria-disabled="true"
        data-prompt-action="stopping"
        className={className}
      >
        <span className={styles.stoppingDot} aria-hidden="true" />
      </IconButton>
    );
  }

  const isDisabled = phase === "idle" || phase === "disabled";
  return (
    <IconButton
      ref={ref}
      variant={isDisabled ? "ghost" : "primary"}
      shape="circle"
      size="md"
      disabled={isDisabled}
      aria-label={sendLabel}
      data-prompt-action="send"
      className={cx(isDisabled && styles.submitBtnDisabled, className)}
      onClick={() => ctx?.submit()}
    >
      <Icon name="arrow-up" size="sm" />
    </IconButton>
  );
}

export const PromptBar = Object.assign(PromptBarRoot, {
  Root: PromptBarRoot,
  Attachments: PromptBarAttachments,
  Input: PromptBarInput,
  Toolbar: PromptBarToolbar,
  SubmitOrStopButton: PromptBarSubmitOrStopButton,
});
