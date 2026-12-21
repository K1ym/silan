import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ArrowUp, CaretDown, FileText, PaperPlaneTilt, Plus, Stop } from "../icons";
import { cn } from "../lib/cn";
import { Tooltip } from "../primitives/Tooltip";
import { AttachedChipRow, type AttachedChipItem } from "./AttachedChipRow";
import { ComposerChinView } from "./ComposerChinView";
import { buildMaskedSecretPreview, formatRedactedPasteInsertion, PasteSecretCardView, redactAllSecrets, type PasteSecretCardLabels, type PendingSecretMeta, type SaveVaultSecretPayload, type VaultKeySummary } from "./PasteSecretCardView";
import { PersonaMenu, PROMPT_TEMPLATES, TokenPopover, type PromptMentionItem, type PromptPersonaOption, type PromptSpaceOption, type PromptTemplateItem } from "./PromptMenusView";
import { ThinkingEffortPopover, type ThinkingCapability, type ThinkingEffort } from "./ThinkingEffortPopover";

export interface PromptTokenMatch { kind: "at" | "slash"; query: string; start: number; end: number; }
export interface PromptBarSubmitPayload { text: string; chips: AttachedChipItem[]; thinkingEffort?: ThinkingEffort; }
export interface PromptSteerResult { queued: boolean; unsupported?: boolean; detail?: string; }

export interface PromptBarViewProps {
  mode?: "hero" | "docked";
  /** Controlled draft value; omit to run uncontrolled with internal 60fps draft state. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  chips?: readonly AttachedChipItem[];
  defaultChips?: readonly AttachedChipItem[];
  onChipsChange?: (chips: AttachedChipItem[]) => void;
  onRemoveChip?: (chip: AttachedChipItem) => void;
  secretHintCount?: number;
  persona?: PromptPersonaOption;
  personas?: readonly PromptPersonaOption[];
  defaultPersona?: PromptPersonaOption;
  onSelectPersona?: (persona: PromptPersonaOption) => void;
  spaces?: readonly PromptSpaceOption[];
  activeSpaceId?: string | null;
  onSelectSpace?: (spaceId: string | null) => void;
  noteCount?: number;
  mountedFolderCount?: number;
  onOpenDocuments?: () => void;
  mentions?: readonly PromptMentionItem[];
  commands?: readonly PromptTemplateItem[];
  onPickMention?: (item: PromptMentionItem) => boolean | void;
  onPickSlash?: (insert: string) => boolean | void;
  thinkingCapability?: ThinkingCapability | null;
  supportedThinkingEfforts?: readonly ThinkingEffort[] | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  busy?: boolean;
  activeRunId?: string | null;
  steeringBusy?: boolean;
  onSteerRun?: (message: string) => Promise<PromptSteerResult | void> | PromptSteerResult | void;
  onStop?: () => void;
  onStopGeneration?: () => void;
  onSubmit?: (payload: PromptBarSubmitPayload) => Promise<boolean | void> | boolean | void;
  clearOnSubmit?: boolean;
  onAttachFile?: () => void;
  vaultKeys?: readonly (VaultKeySummary | string)[];
  pasteSecretLabels?: PasteSecretCardLabels;
  onPasteDetectedSecret?: (meta: PendingSecretMeta) => void;
  onSaveSecretToVault?: (payload: SaveVaultSecretPayload) => Promise<boolean | void> | boolean | void;
  disableSecretGuard?: boolean;
  focusTrigger?: number;
  dismissOverlaySignal?: number;
  onOverlayChange?: (open: boolean) => void;
  onNotify?: (message: string) => void;
  placeholder?: string;
  textareaAriaLabel?: string;
  listboxId?: string;
  shortcutHint?: ReactNode;
  statusCopy?: string;
  hideChin?: boolean;
  pasteSecretSlot?: ReactNode;
  attachedChipsSlot?: ReactNode;
  chinSlot?: ReactNode;
  toolbarLeftExtra?: ReactNode;
  className?: string;
}

type OverlayKind = "at" | "slash" | "persona" | "space" | "thinking" | null;

const DEFAULT_PERSONA: PromptPersonaOption = { id: "silan", name: "Silan", handle: "@silan", roleLabel: "个人主脑总管", isRole: false };
const EMPTY_SPACES: readonly PromptSpaceOption[] = [];
const EMPTY_MENTIONS: readonly PromptMentionItem[] = [];
const EMPTY_CHIPS: readonly AttachedChipItem[] = [];
const SUPPORTS_FIELD_SIZING =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

export function parseTokenAtCaret(value: string, caret: number): PromptTokenMatch | null {
  if (caret <= 0) return null;
  const before = value.slice(0, caret);
  if (before.indexOf("@") === -1 && before.indexOf("/") === -1) return null;
  const match = /(^|\s)([@/])([\w\u4e00-\u9fa5-]*)$/.exec(before);
  if (!match) return null;
  return { kind: match[2] === "@" ? "at" : "slash", query: match[3].toLowerCase(), start: match.index + match[1].length, end: caret };
}

function scrubMessageFixpoint(raw: string): { cleaned: string; redactedCount: number } {
  let cleaned = raw;
  let redactedCount = 0;
  for (let pass = 0; pass < 5; pass += 1) {
    const res = redactAllSecrets(cleaned);
    if (res.redactedCount === 0) break;
    cleaned = res.cleaned;
    redactedCount += res.redactedCount;
  }
  return { cleaned, redactedCount };
}

function scheduleRaf(fn: () => void): void {
  if (typeof window !== "undefined") window.requestAnimationFrame(fn);
}

/**
 * Pure Props-Only Silan Porcelain Composer (`mat-composer`).
 * Keeps 60fps local UI state (popovers, active option index, auto-resize, uncontrolled draft fallback)
 * while emitting clean intent callbacks and enforcing paste-boundary secret protection.
 */
export function PromptBarView(props: PromptBarViewProps) {
  const {
    mode = "docked", value, defaultValue = "", onChange,
    chips: controlledChips, defaultChips = EMPTY_CHIPS, onChipsChange, onRemoveChip,
    secretHintCount: controlledSecretHintCount,
    persona = DEFAULT_PERSONA, personas, defaultPersona = DEFAULT_PERSONA, onSelectPersona,
    spaces = EMPTY_SPACES, activeSpaceId = null, onSelectSpace, noteCount = 0, mountedFolderCount, onOpenDocuments,
    mentions = EMPTY_MENTIONS, commands = PROMPT_TEMPLATES, onPickMention, onPickSlash,
    thinkingCapability = null, supportedThinkingEfforts, thinkingEffort, onChangeThinkingEffort,
    busy = false, activeRunId = null, steeringBusy = false, onSteerRun, onStop, onStopGeneration, onSubmit, clearOnSubmit,
    onAttachFile, vaultKeys, pasteSecretLabels, onPasteDetectedSecret, onSaveSecretToVault, disableSecretGuard = false,
    focusTrigger, dismissOverlaySignal, onOverlayChange, onNotify,
    placeholder, textareaAriaLabel = "输入给 Silan 的消息", listboxId = "silan-token-listbox",
    shortcutHint, statusCopy, hideChin = false, pasteSecretSlot, attachedChipsSlot, chinSlot, toolbarLeftExtra, className,
  } = props;

  const isValueControlled = value !== undefined;
  const isChipsControlled = controlledChips !== undefined;
  const [localDraft, setLocalDraft] = useState(defaultValue);
  const [localChips, setLocalChips] = useState<AttachedChipItem[]>(() => [...defaultChips]);
  const [localSecretHintCount, setLocalSecretHintCount] = useState(0);

  const draft = isValueControlled ? value : localDraft;
  const chips = isChipsControlled ? controlledChips : localChips;
  const secretHintCount = controlledSecretHintCount ?? localSecretHintCount;

  const [caret, setCaret] = useState(draft.length);
  const [overlay, setOverlay] = useState<OverlayKind>(null);
  const [tokenDismissed, setTokenDismissed] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pendingSecret, setPendingSecret] = useState<PendingSecretMeta | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const personaBtnRef = useRef<HTMLButtonElement>(null);
  const spaceBtnRef = useRef<HTMLButtonElement>(null);
  const thinkingBtnRef = useRef<HTMLButtonElement>(null);
  const pendingSecretRawRef = useRef("");
  const submittingRef = useRef(false);
  const heightRafRef = useRef(0);

  const updateDraft = useCallback((next: string) => {
    if (!isValueControlled) setLocalDraft(next);
    onChange?.(next);
  }, [isValueControlled, onChange]);

  const updateChips = useCallback((updater: (cur: readonly AttachedChipItem[]) => AttachedChipItem[]) => {
    const next = updater(chips);
    if (!isChipsControlled) setLocalChips(next);
    onChipsChange?.(next);
  }, [chips, isChipsControlled, onChipsChange]);

  const clearPendingSecret = useCallback(() => { pendingSecretRawRef.current = ""; setPendingSecret(null); }, []);
  const consumeRawSecret = useCallback(() => { const raw = pendingSecretRawRef.current; pendingSecretRawRef.current = ""; return raw; }, []);

  useEffect(() => () => { pendingSecretRawRef.current = ""; }, []);
  useEffect(() => { clearPendingSecret(); }, [activeSpaceId, clearPendingSecret]);

  const syncTextareaHeight = useCallback(() => {
    if (SUPPORTS_FIELD_SIZING || typeof window === "undefined") return;
    const el = textareaRef.current;
    if (!el) return;
    if (heightRafRef.current) window.cancelAnimationFrame(heightRafRef.current);
    if (!el.value) { el.style.height = ""; return; }
    heightRafRef.current = window.requestAnimationFrame(() => {
      heightRafRef.current = 0;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
    });
  }, []);

  useEffect(() => {
    if (SUPPORTS_FIELD_SIZING || typeof ResizeObserver === "undefined") return;
    const el = textareaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => syncTextareaHeight());
    ro.observe(el);
    return () => { ro.disconnect(); if (heightRafRef.current) window.cancelAnimationFrame(heightRafRef.current); };
  }, [syncTextareaHeight]);

  useEffect(() => { syncTextareaHeight(); }, [draft, mode, syncTextareaHeight]);
  useEffect(() => { if (focusTrigger && focusTrigger > 0) textareaRef.current?.focus(); }, [focusTrigger]);

  const effectiveThinkingSupported = useMemo(() => {
    if (supportedThinkingEfforts !== undefined) return Boolean(supportedThinkingEfforts?.some((e) => e !== "off"));
    return Boolean(thinkingCapability?.supportsThinking && thinkingCapability.availableEfforts.some((e) => e !== "off"));
  }, [supportedThinkingEfforts, thinkingCapability]);

  const activeSpace = useMemo(() => spaces.find((s) => s.id === activeSpaceId) ?? null, [spaces, activeSpaceId]);
  const personaList = useMemo<readonly PromptPersonaOption[]>(() => (personas?.length ? personas : [persona]), [persona, personas]);

  const placement: "below" | "above" = mode === "hero" ? "below" : "above";
  const token = overlay === null && !tokenDismissed ? parseTokenAtCaret(draft, caret) : null;
  const tokenKind: "at" | "slash" | null = overlay === "at" || overlay === "slash" ? overlay : (token?.kind ?? null);
  const tokenQuery = overlay === "at" || overlay === "slash" ? "" : (token?.query ?? "");

  const mentionRows = useMemo(
    () => (tokenKind === "at"
      ? mentions.filter((m) => !tokenQuery || m.label.toLowerCase().includes(tokenQuery) || m.hint.toLowerCase().includes(tokenQuery))
      : EMPTY_MENTIONS),
    [mentions, tokenKind, tokenQuery],
  );
  const slashRows = useMemo(
    () => (tokenKind === "slash"
      ? commands.filter((c) => !tokenQuery || c.cmd.toLowerCase().includes(tokenQuery) || c.hint.toLowerCase().includes(tokenQuery))
      : []),
    [commands, tokenKind, tokenQuery],
  );
  const tokenCount = tokenKind === "at" ? mentionRows.length : slashRows.length;
  const hasOverlay = overlay !== null || tokenKind !== null;

  useEffect(() => { onOverlayChange?.(hasOverlay); }, [hasOverlay, onOverlayChange]);
  useEffect(() => { if (dismissOverlaySignal && dismissOverlaySignal > 0) { setOverlay(null); setTokenDismissed(true); } }, [dismissOverlaySignal]);
  useEffect(() => { setActiveIdx(0); }, [tokenKind, tokenQuery]);

  const dismissOverlay = useCallback((restoreTo?: "persona" | "space" | "thinking" | "textarea") => {
    setOverlay(null);
    if (token) setTokenDismissed(true);
    if (restoreTo === "persona") personaBtnRef.current?.focus();
    else if (restoreTo === "space") spaceBtnRef.current?.focus();
    else if (restoreTo === "thinking") thinkingBtnRef.current?.focus();
    else if (restoreTo === "textarea") textareaRef.current?.focus();
  }, [token]);

  useEffect(() => {
    if (!hasOverlay || typeof document === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismissOverlay("textarea"); }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [hasOverlay, dismissOverlay]);

  const markSecretRedacted = useCallback((count: number) => {
    setLocalSecretHintCount((c) => c + count);
    updateChips((cur) =>
      cur.some((c) => c.secret) ? [...cur] : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", kind: "mention", secret: true }],
    );
  }, [updateChips]);

  const handleRemoveChip = useCallback((chip: AttachedChipItem) => {
    onRemoveChip?.(chip);
    if (!isChipsControlled) setLocalChips((cur) => cur.filter((x) => x.id !== chip.id));
    else if (!onRemoveChip && onChipsChange) onChipsChange(chips.filter((x) => x.id !== chip.id));
    if (chip.secret) setLocalSecretHintCount(0);
  }, [chips, isChipsControlled, onChipsChange, onRemoveChip]);

  const spliceToken = useCallback((replacement: string) => {
    if (token) {
      const next = `${draft.slice(0, token.start)}${replacement}${draft.slice(token.end)}`;
      const nextCaret = token.start + replacement.length;
      updateDraft(next);
      setCaret(nextCaret);
      scheduleRaf(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(nextCaret, nextCaret); });
    } else {
      const next = replacement ? `${draft}${draft && !draft.endsWith(" ") ? " " : ""}${replacement}` : draft;
      updateDraft(next);
      setCaret(next.length);
      scheduleRaf(() => textareaRef.current?.focus());
    }
    setOverlay(null);
    setTokenDismissed(false);
  }, [draft, token, updateDraft]);

  const handlePickMention = useCallback((item: PromptMentionItem) => {
    if (onPickMention?.(item) === false) { setOverlay(null); setTokenDismissed(false); return; }
    if (item.insertText && activeSpaceId) { spliceToken(item.insertText); return; }
    if (item.persona) { onSelectPersona?.(item.persona); spliceToken(""); return; }
    const chipKind: AttachedChipItem["kind"] =
      item.kind === "space" ? "space" : item.kind === "file" ? "file" : item.noteId ? "note" : "mention";
    updateChips((cur) => (cur.some((c) => c.id === item.id) ? [...cur] : [...cur, { id: item.id, label: item.label, kind: chipKind, noteId: item.noteId }]));
    spliceToken("");
  }, [activeSpaceId, onPickMention, onSelectPersona, spliceToken, updateChips]);

  const handlePickSlash = useCallback((insert: string) => {
    if (onPickSlash?.(insert) === false) { setOverlay(null); setTokenDismissed(false); return; }
    spliceToken(insert);
  }, [onPickSlash, spliceToken]);

  const handlePaste = useCallback((e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (disableSecretGuard) return;
    const text = e.clipboardData.getData("text/plain");
    const { cleaned, redactedCount } = redactAllSecrets(text);
    if (redactedCount > 0) {
      e.preventDefault();
      const start = e.currentTarget.selectionStart ?? draft.length;
      const end = e.currentTarget.selectionEnd ?? draft.length;
      setTokenDismissed(false);
      pendingSecretRawRef.current = text;
      const meta: PendingSecretMeta = { maskedHint: buildMaskedSecretPreview(text, cleaned), redactedCount, cleanedText: cleaned, start, end, prevDraft: draft };
      setPendingSecret(meta);
      onPasteDetectedSecret?.(meta);
    }
  }, [disableSecretGuard, draft, onPasteDetectedSecret]);

  const handleChangeText = useCallback((rawVal: string, nextCaret: number) => {
    setTokenDismissed(false);
    if (!disableSecretGuard) {
      const { cleaned, redactedCount } = redactAllSecrets(rawVal);
      if (redactedCount > 0) {
        markSecretRedacted(redactedCount);
        onNotify?.("已自动拦截明文凭据并替换为占位符");
        updateDraft(cleaned);
        setCaret(cleaned.length);
        return;
      }
    }
    updateDraft(rawVal);
    setCaret(nextCaret);
  }, [disableSecretGuard, markSecretRedacted, onNotify, updateDraft]);

  const noteChips = chips.filter((c) => !c.secret);
  const canSend = (draft.trim().length > 0 || noteChips.length > 0) && !busy;
  const stopHandler = onStop ?? onStopGeneration;
  const canSteer = Boolean(busy && activeRunId && onSteerRun);
  const canSubmitSteer = canSteer && !steeringBusy && draft.trim().length > 0;
  const shouldClearOnSubmit = clearOnSubmit ?? !isValueControlled;

  const submitNow = useCallback(async () => {
    if (!canSend || submittingRef.current || !onSubmit) return;
    let textToSend = draft;
    if (!disableSecretGuard) {
      const { cleaned, redactedCount } = redactAllSecrets(draft);
      if (redactedCount > 0) {
        markSecretRedacted(redactedCount);
        onNotify?.("已自动拦截明文凭据并替换为占位符");
        updateDraft(cleaned);
        setCaret(cleaned.length);
        return;
      }
      textToSend = cleaned;
    }
    if (!textToSend.trim() && noteChips.length === 0) return;

    const frozenChips = [...chips];
    const effort = effectiveThinkingSupported ? thinkingEffort : undefined;
    submittingRef.current = true;
    try {
      const accepted = await onSubmit(effort ? { text: textToSend, chips: frozenChips, thinkingEffort: effort } : { text: textToSend, chips: frozenChips });
      if (accepted === false) return;
      setOverlay(null);
      setTokenDismissed(false);
      clearPendingSecret();
      setLocalSecretHintCount(0);
      if (shouldClearOnSubmit) {
        updateDraft("");
        if (!isChipsControlled) setLocalChips([]);
        setCaret(0);
      }
    } finally {
      submittingRef.current = false;
    }
  }, [canSend, chips, clearPendingSecret, disableSecretGuard, draft, effectiveThinkingSupported, isChipsControlled, markSecretRedacted, noteChips.length, onNotify, onSubmit, shouldClearOnSubmit, thinkingEffort, updateDraft]);

  const submitSteer = useCallback(async () => {
    if (!onSteerRun || !activeRunId || steeringBusy) return;
    const raw = draft.trim();
    if (!raw) return;
    const { cleaned, redactedCount } = disableSecretGuard ? { cleaned: raw, redactedCount: 0 } : scrubMessageFixpoint(raw);
    if (redactedCount > 0) markSecretRedacted(redactedCount);
    if (!cleaned.trim()) { onNotify?.("检测到疑似明文凭据，已拦截插话发送"); return; }
    try {
      const res = await onSteerRun(cleaned);
      if (res?.queued) {
        updateDraft("");
        setCaret(0);
        setOverlay(null);
        setTokenDismissed(false);
        clearPendingSecret();
        onNotify?.(res.detail || "已将插话加入当前执行队列");
      } else if (res?.detail) {
        onNotify?.(res.detail);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "运行中插话发送失败");
    }
  }, [activeRunId, clearPendingSecret, disableSecretGuard, draft, markSecretRedacted, onNotify, onSteerRun, steeringBusy, updateDraft]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (tokenKind) {
      if (e.key === "ArrowDown" && tokenCount > 0) { e.preventDefault(); setActiveIdx((i) => (i + 1) % tokenCount); return; }
      if (e.key === "ArrowUp" && tokenCount > 0) { e.preventDefault(); setActiveIdx((i) => (i - 1 + tokenCount) % tokenCount); return; }
      if ((e.key === "Enter" || e.key === "Tab") && tokenCount > 0) {
        e.preventDefault();
        if (tokenKind === "at") { const item = mentionRows[activeIdx]; if (item) handlePickMention(item); }
        else { const cmd = slashRows[activeIdx]; if (cmd) handlePickSlash(cmd.insert); }
        return;
      }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismissOverlay("textarea"); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (canSteer) void submitSteer(); else void submitNow(); }
  };

  const applyInterceptReplacement = (meta: PendingSecretMeta, replacement: string) => {
    const next = `${meta.prevDraft.slice(0, meta.start)}${replacement}${meta.prevDraft.slice(meta.end)}`;
    const nextCaret = meta.start + replacement.length;
    clearPendingSecret();
    updateDraft(next);
    setCaret(nextCaret);
    scheduleRaf(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(nextCaret, nextCaret); });
  };

  const compact = mode === "docked";
  const resolvedPlaceholder = placeholder ?? (
    persona.isRole ? `直接向 ${persona.name} 提问…`
      : activeSpace ? `在「${activeSpace.name}」里发问，输入 @ 召唤协作者，/ 调用指令…`
        : "直接提问，或输入 @ 选择专属协作者…"
  );
  const folderCount = mountedFolderCount ?? activeSpace?.mountedFolders?.length ?? 0;

  return (
    <div ref={rootRef} className={cn("relative w-full", className)}>
      {pasteSecretSlot ?? (
        <PasteSecretCardView
          intercept={pendingSecret} vaultKeys={vaultKeys} labels={pasteSecretLabels}
          consumeRawSecret={consumeRawSecret} onSaveToVault={onSaveSecretToVault} onNotify={onNotify}
          onInsertVaultRef={(name, meta) => applyInterceptReplacement(meta, `{{secret:${name}}}`)}
          onInsertRedacted={(meta) => {
            applyInterceptReplacement(meta, formatRedactedPasteInsertion(meta.cleanedText));
            markSecretRedacted(meta.redactedCount);
            onNotify?.("已于粘贴边界脱敏明文凭据并替换为占位符");
          }}
          onCancel={() => { clearPendingSecret(); scheduleRaf(() => textareaRef.current?.focus()); }}
        />
      )}

      <div className={cn("mat-composer relative z-10 flex flex-col", compact ? "px-3.5 pt-3 pb-2.5" : "px-4 pt-3.5 pb-2.5")}>
        {attachedChipsSlot ?? <AttachedChipRow chips={chips} secretHintCount={secretHintCount} onRemoveChip={handleRemoveChip} />}

        <textarea
          ref={textareaRef} rows={compact ? 1 : 2} value={draft} onPaste={handlePaste}
          onChange={(e) => handleChangeText(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onClick={(e) => { const next = e.currentTarget.selectionStart ?? draft.length; setCaret((cur) => (cur === next ? cur : next)); }}
          onKeyUp={(e) => { const next = e.currentTarget.selectionStart ?? draft.length; setCaret((cur) => (cur === next ? cur : next)); }}
          onKeyDown={handleKeyDown}
          role="combobox" aria-expanded={tokenKind !== null}
          aria-controls={tokenKind ? listboxId : undefined}
          aria-activedescendant={tokenKind && tokenCount > 0 ? `${listboxId}-opt-${activeIdx}` : undefined}
          aria-autocomplete="list" placeholder={resolvedPlaceholder} aria-label={textareaAriaLabel}
          className={cn("composer-textarea w-full resize-none bg-transparent text-read leading-6 text-ink placeholder:text-ink-3 max-sm:text-subhead", compact ? "min-h-[26px]" : "min-h-[54px]")}
        />

        <div className="mt-1.5 flex items-center justify-between gap-2">
          <div className="-ml-1.5 flex items-center gap-0.5">
            <Tooltip content="引用协作者或动态笔记 (@)">
              <button type="button" aria-label="引用协作者或动态笔记" aria-expanded={overlay === "at"} onClick={() => setOverlay((cur) => (cur === "at" ? null : "at"))} className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10 max-sm:min-w-10">
                <Plus size={16} />
              </button>
            </Tooltip>

            {onAttachFile && (
              <Tooltip content="附加本地文件">
                <button type="button" aria-label="附加本地文件" onClick={onAttachFile} className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10 max-sm:min-w-10">
                  <FileText size={15} />
                </button>
              </Tooltip>
            )}

            <div className="relative">
              <button ref={personaBtnRef} type="button" aria-haspopup="menu" aria-expanded={overlay === "persona"} onClick={() => setOverlay((cur) => (cur === "persona" ? null : "persona"))} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-ui font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10">
                {persona.blindReview && <span className="size-1.5 rounded-full bg-amber" />}
                <span>{persona.name}</span>
                <CaretDown size={11.5} className="text-ink-3" />
              </button>
              {overlay === "persona" && (
                <PersonaMenu placement={placement} personas={personaList} currentId={persona.id} onSelect={(p) => { onSelectPersona?.(p); dismissOverlay("persona"); }} onClose={() => dismissOverlay("persona")} />
              )}
            </div>

            <ThinkingEffortPopover
              capability={thinkingCapability} supportedEfforts={supportedThinkingEfforts} value={thinkingEffort} placement={placement} triggerRef={thinkingBtnRef}
              open={overlay === "thinking"} onChange={(next) => onChangeThinkingEffort?.(next)}
              onToggle={() => setOverlay((cur) => (cur === "thinking" ? null : "thinking"))} onClose={(restore) => dismissOverlay(restore ? "thinking" : undefined)}
            />

            {toolbarLeftExtra}
          </div>

          {busy && (stopHandler || canSteer) ? (
            <div className="flex items-center gap-1.5">
              {canSteer && (
                <Tooltip content="在当前运行中插入纠偏指令">
                  <button type="button" aria-label="运行中插话" disabled={!canSubmitSteer} onClick={() => void submitSteer()} className={cn("inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-meta font-medium transition-colors max-sm:min-h-10", canSubmitSteer ? "border-line-accent bg-accent-tint text-accent-ink hover:bg-hover" : "border-line bg-inset text-ink-4")}>
                    <PaperPlaneTilt size={12.5} /><span>{steeringBusy ? "发送中…" : "插话"}</span>
                  </button>
                </Tooltip>
              )}
              {stopHandler && (
                <Tooltip content="停止生成">
                  <button type="button" aria-label="停止生成" onClick={stopHandler} className="flex size-8 items-center justify-center rounded-full bg-ink text-surface shadow-send transition-[background-color,color,transform] duration-fast active:scale-[0.94] max-sm:min-h-10 max-sm:min-w-10">
                    <Stop size={13.5} weight="fill" />
                  </button>
                </Tooltip>
              )}
            </div>
          ) : (
            <Tooltip content="发送 (Enter)">
              <button type="button" aria-label="发送" disabled={!canSend} onClick={() => void submitNow()} className={cn("flex size-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast enabled:active:scale-[0.94] max-sm:min-h-10 max-sm:min-w-10", canSend ? "bg-ink text-surface shadow-send" : "bg-inset text-ink-3")}>
                <ArrowUp size={15} weight="bold" />
              </button>
            </Tooltip>
          )}
        </div>

        {tokenKind && (
          <TokenPopover id={listboxId} placement={placement} kind={tokenKind} mentions={mentionRows} commands={slashRows} activeIdx={activeIdx} onHoverIdx={setActiveIdx} onPickMention={handlePickMention} onPickSlash={handlePickSlash} onClose={() => dismissOverlay("textarea")} />
        )}
      </div>

      {!hideChin && (chinSlot ?? (
        <ComposerChinView
          compact={compact} placement={placement} blindReview={Boolean(persona.blindReview)}
          onExitBlindReview={onSelectPersona ? () => onSelectPersona(defaultPersona) : undefined}
          spaces={spaces} activeSpace={activeSpace} activeSpaceId={activeSpaceId} noteCount={noteCount} mountedFolderCount={folderCount}
          spaceMenuOpen={overlay === "space"} spaceBtnRef={spaceBtnRef}
          onToggleSpaceMenu={() => setOverlay((cur) => (cur === "space" ? null : "space"))}
          onSelectSpace={(id) => { onSelectSpace?.(id); dismissOverlay("space"); }}
          onCloseSpaceMenu={() => dismissOverlay("space")} onOpenDocuments={onOpenDocuments}
          shortcutHint={shortcutHint} statusCopy={statusCopy}
        />
      ))}
    </div>
  );
}
