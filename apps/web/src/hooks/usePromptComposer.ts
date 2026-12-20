import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type SetStateAction } from "react";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { EMPTY_DRAFT_ENTRY, shouldApplyDraftRestore, shouldClearDraftAfterSubmit, useDraftStore } from "@/stores/useDraftStore";
import type { AttachedChip } from "@/types/domain";

export { shouldApplyDraftRestore, shouldClearDraftAfterSubmit };

const SUPPORTS_FIELD_SIZING = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

export type InterceptedSecretPaste = {
  rawText: string; cleanedText: string; redactedCount: number; start: number; end: number; prevDraft: string;
};

export function usePromptComposer({
  mode, scopeKey = "home", busy, focusTrigger, draftRestore, onClearDraftRestore, onNotify, onInterceptSecretPaste, onSubmit, onSubmitted,
}: {
  mode: "hero" | "docked";
  scopeKey?: string;
  busy: boolean;
  focusTrigger?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  onNotify?: (message: string) => void;
  onInterceptSecretPaste?: (payload: InterceptedSecretPaste) => void;
  onSubmit: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
  onSubmitted?: () => void;
}) {
  const entry = useDraftStore((s) => s.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY);
  const draft = entry.draft;
  const chips = entry.chips;

  const [caret, setCaret] = useState(draft.length);
  const [secretHintCount, setSecretHintCount] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  const restoredPendingEditRef = useRef(false);
  const heightRafRef = useRef(0);

  const setDraft = useCallback((next: SetStateAction<string>) => { useDraftStore.getState().setDraft(scopeKey, next); }, [scopeKey]);
  const setChips = useCallback((next: SetStateAction<AttachedChip[]>) => { useDraftStore.getState().setChips(scopeKey, next); }, [scopeKey]);

  const syncTextareaHeight = useCallback(() => {
    if (SUPPORTS_FIELD_SIZING) return;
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

  useEffect(() => {
    if (!draftRestore) return;
    const store = useDraftStore.getState();
    const cur = store.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    if (draftRestore.nonce <= cur.pendingRestoreNonce) return;
    const applied = store.applyRestore(scopeKey, draftRestore);
    if (!applied) { onClearDraftRestore?.(); return; }
    restoredPendingEditRef.current = true;
    setCaret(draftRestore.text.length);
  }, [draftRestore, onClearDraftRestore, scopeKey]);

  const consumeDraftRestore = useCallback(() => {
    if (!restoredPendingEditRef.current) return;
    restoredPendingEditRef.current = false;
    onClearDraftRestore?.();
  }, [onClearDraftRestore]);

  const markSecretRedacted = useCallback((count: number) => {
    setSecretHintCount((c) => c + count);
    setChips((cur) => cur.some((c) => c.secret) ? cur : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }]);
  }, [setChips]);

  const applySecretGuard = useCallback((nextText: string): { text: string; redacted: number } => {
    const { cleaned, redactedCount } = redactAllSecrets(nextText);
    if (redactedCount > 0) {
      markSecretRedacted(redactedCount);
      onNotify?.("已自动拦截明文凭据并替换为占位符");
      return { text: cleaned, redacted: redactedCount };
    }
    return { text: nextText, redacted: 0 };
  }, [markSecretRedacted, onNotify]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>, onResetDismissed: () => void) => {
    const text = e.clipboardData.getData("text/plain");
    const { cleaned, redactedCount } = redactAllSecrets(text);
    if (redactedCount > 0) {
      e.preventDefault();
      consumeDraftRestore();
      const start = e.currentTarget.selectionStart ?? draft.length;
      const end = e.currentTarget.selectionEnd ?? draft.length;
      onResetDismissed();
      if (onInterceptSecretPaste) {
        onInterceptSecretPaste({ rawText: text, cleanedText: cleaned, redactedCount, start, end, prevDraft: draft });
        return;
      }
      setDraft(`${draft.slice(0, start)}${cleaned}${draft.slice(end)}`);
      setCaret(start + cleaned.length);
      markSecretRedacted(redactedCount);
      onNotify?.("已于粘贴边界拦截明文凭据并替换为占位符");
    }
  }, [consumeDraftRestore, draft, markSecretRedacted, onInterceptSecretPaste, onNotify, setDraft]);

  const handleChange = useCallback((val: string, nextCaret: number, onResetDismissed: () => void) => {
    consumeDraftRestore();
    onResetDismissed();
    const { text, redacted } = applySecretGuard(val);
    setDraft(text);
    setCaret(redacted > 0 ? text.length : nextCaret);
  }, [applySecretGuard, consumeDraftRestore, setDraft]);

  const removeChip = useCallback((chip: AttachedChip) => {
    consumeDraftRestore();
    setChips((cur) => cur.filter((x) => x.id !== chip.id));
    if (chip.secret) setSecretHintCount(0);
  }, [consumeDraftRestore, setChips]);

  const noteChips = chips.filter((c) => !c.secret);
  const canSend = (draft.trim().length > 0 || noteChips.length > 0) && !busy;

  const submitNow = useCallback(async () => {
    if (!canSend || submittingRef.current) return;
    const { text: guardedText, redacted } = applySecretGuard(draft);
    if (redacted > 0) { setDraft(guardedText); setCaret(guardedText.length); return; }
    if (!guardedText.trim() && noteChips.length === 0) return;
    const frozenChips = [...chips];
    const store = useDraftStore.getState();
    const versionAtSubmit = (store.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY).version;
    store.markSubmitted(scopeKey, versionAtSubmit);
    setCaret(0);
    setSecretHintCount(0);
    submittingRef.current = true;
    try {
      const accepted = await onSubmit({ text: guardedText, chips: frozenChips });
      if (accepted === false) {
        useDraftStore.getState().restoreIfUnchanged(scopeKey, versionAtSubmit, guardedText, frozenChips);
        return;
      }
      useDraftStore.getState().clearIfUnchanged(scopeKey, versionAtSubmit);
      onSubmitted?.();
    } catch (err) {
      useDraftStore.getState().restoreIfUnchanged(scopeKey, versionAtSubmit, guardedText, frozenChips);
      throw err;
    } finally {
      submittingRef.current = false;
    }
  }, [applySecretGuard, canSend, chips, draft, noteChips.length, onSubmit, onSubmitted, scopeKey, setDraft]);

  return {
    draft, setDraft, caret, setCaret, chips, setChips, secretHintCount, markSecretRedacted,
    textareaRef, canSend, handlePaste, handleChange, removeChip, submitNow,
  };
}
