import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { AttachedChip } from "@/types/domain";

const SUPPORTS_FIELD_SIZING =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

export function usePromptComposer({
  mode, busy, focusTrigger, draftRestore, onClearDraftRestore, onNotify, onSubmit, onSubmitted,
}: {
  mode: "hero" | "docked";
  busy: boolean;
  focusTrigger?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  onNotify?: (message: string) => void;
  onSubmit: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
  onSubmitted?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [chips, setChips] = useState<AttachedChip[]>([]);
  const [secretHintCount, setSecretHintCount] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  const lastRestoreNonceRef = useRef(0);
  const restoredPendingEditRef = useRef(false);
  const heightRafRef = useRef(0);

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
    return () => {
      ro.disconnect();
      if (heightRafRef.current) window.cancelAnimationFrame(heightRafRef.current);
    };
  }, [syncTextareaHeight]);

  useEffect(() => { syncTextareaHeight(); }, [draft, mode, syncTextareaHeight]);
  useEffect(() => { if (focusTrigger && focusTrigger > 0) textareaRef.current?.focus(); }, [focusTrigger]);

  useEffect(() => {
    if (!draftRestore || draftRestore.nonce <= lastRestoreNonceRef.current) return;
    lastRestoreNonceRef.current = draftRestore.nonce;
    restoredPendingEditRef.current = true;
    setDraft(draftRestore.text);
    setCaret(draftRestore.text.length);
    setChips(draftRestore.chips);
  }, [draftRestore]);

  const consumeDraftRestore = useCallback(() => {
    if (!restoredPendingEditRef.current) return;
    restoredPendingEditRef.current = false;
    onClearDraftRestore?.();
  }, [onClearDraftRestore]);

  const applySecretGuard = useCallback((nextText: string): { text: string; redacted: number } => {
    const { cleaned, redactedCount } = redactAllSecrets(nextText);
    if (redactedCount > 0) {
      setSecretHintCount((c) => c + redactedCount);
      setChips((cur) =>
        cur.some((c) => c.secret) ? cur : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }],
      );
      onNotify?.("已自动拦截明文凭据并替换为占位符");
      return { text: cleaned, redacted: redactedCount };
    }
    return { text: nextText, redacted: 0 };
  }, [onNotify]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>, onResetDismissed: () => void) => {
    const text = e.clipboardData.getData("text/plain");
    const { cleaned, redactedCount } = redactAllSecrets(text);
    if (redactedCount > 0) {
      e.preventDefault();
      consumeDraftRestore();
      const el = e.currentTarget;
      const start = el.selectionStart ?? draft.length;
      const end = el.selectionEnd ?? draft.length;
      setDraft(`${draft.slice(0, start)}${cleaned}${draft.slice(end)}`);
      setCaret(start + cleaned.length);
      onResetDismissed();
      setSecretHintCount((c) => c + redactedCount);
      setChips((cur) =>
        cur.some((c) => c.secret) ? cur : [...cur, { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }],
      );
      onNotify?.("已于粘贴边界拦截明文凭据并替换为占位符");
    }
  }, [consumeDraftRestore, draft, onNotify]);

  const handleChange = useCallback((val: string, nextCaret: number, onResetDismissed: () => void) => {
    consumeDraftRestore();
    onResetDismissed();
    const { text, redacted } = applySecretGuard(val);
    setDraft(text);
    setCaret(redacted > 0 ? text.length : nextCaret);
  }, [applySecretGuard, consumeDraftRestore]);

  const removeChip = useCallback((chip: AttachedChip) => {
    consumeDraftRestore();
    setChips((cur) => cur.filter((x) => x.id !== chip.id));
    if (chip.secret) setSecretHintCount(0);
  }, [consumeDraftRestore]);

  const noteChips = chips.filter((c) => !c.secret);
  const canSend = (draft.trim().length > 0 || noteChips.length > 0) && !busy;

  const submitNow = useCallback(async () => {
    if (!canSend || submittingRef.current) return;
    const { text: guardedText, redacted } = applySecretGuard(draft);
    if (redacted > 0) { setDraft(guardedText); setCaret(guardedText.length); return; }
    if (!guardedText.trim() && noteChips.length === 0) return;
    submittingRef.current = true;
    try {
      const accepted = await onSubmit({ text: guardedText, chips });
      if (accepted === false) return;
      setDraft(""); setCaret(0); setChips([]); setSecretHintCount(0);
      onSubmitted?.();
    } finally {
      submittingRef.current = false;
    }
  }, [applySecretGuard, canSend, chips, draft, noteChips.length, onSubmit, onSubmitted]);

  return {
    draft, setDraft, caret, setCaret, chips, setChips, secretHintCount,
    textareaRef, canSend, handlePaste, handleChange, removeChip, submitNow,
  };
}
