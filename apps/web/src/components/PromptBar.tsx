import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowUp, CaretDown, PaperPlaneTilt, Plus, Stop } from "@/ui/icons";
import { AttachedChipRow } from "@/components/AttachedChipRow";
import { ComposerChin } from "@/components/ComposerChin";
import { buildMaskedSecretPreview, formatRedactedPasteInsertion, PasteSecretCard, type PendingSecretMeta } from "@/components/PasteSecretCard";
import { PersonaMenu, PROMPT_TEMPLATES, TokenPopover, type RealMentionItem } from "@/components/PromptMenus";
import { ThinkingEffortPopover } from "@/components/ThinkingEffortPopover";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import { usePromptComposer, type InterceptedSecretPaste } from "@/hooks/usePromptComposer";
import { scrubSteerMessageFixpoint } from "@/api/s2SteerApi";
import { parseTokenAtCaret } from "@/lib/promptHelpers";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { PromptSteeringProps } from "@/lib/v055Contracts";
import { draftScopeKey } from "@/stores/useDraftStore";
import { MAIN_BRAIN_PERSONA, type AttachedChip, type BotRecord, type Persona, type SpaceItem, type SpaceNote, type VaultKeyRecord } from "@/types/domain";
import { Tooltip } from "@/ui/Tooltip";
import { cn } from "@/lib/cn";

export type { AttachedChip };

type OverlayKind = "at" | "slash" | "persona" | "space" | "thinking" | null;

export function PromptBar({
  mode, persona, spaces, activeSpaceId, activeSpaceNotes, bots, busy = false,
  activeRunId = null, steeringBusy = false, onSteerRun,
  focusTrigger, dismissOverlaySignal, draftRestore = null, onClearDraftRestore,
  thinkingCapability = null, thinkingEffort, onChangeThinkingEffort, onStopGeneration, vaultKeys, onRefreshVault,
  onSelectPersona, onSelectSpace, onOpenDocuments, onOverlayChange, onNotify, onSubmit,
}: PromptSteeringProps & {
  mode: "hero" | "docked";
  persona: Persona;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  activeSpaceNotes: SpaceNote[];
  bots: BotRecord[];
  busy?: boolean;
  focusTrigger?: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  vaultKeys?: VaultKeyRecord[];
  onRefreshVault?: () => Promise<boolean>;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenDocuments: () => void;
  onOverlayChange?: (open: boolean) => void;
  onNotify?: (message: string) => void;
  onSubmit: (payload: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) => Promise<boolean> | boolean | void;
}) {
  const [overlay, setOverlay] = useState<OverlayKind>(null);
  const [tokenDismissed, setTokenDismissed] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pendingSecret, setPendingSecret] = useState<PendingSecretMeta | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const personaBtnRef = useRef<HTMLButtonElement>(null);
  const spaceBtnRef = useRef<HTMLButtonElement>(null);
  const thinkingBtnRef = useRef<HTMLButtonElement>(null);
  const pendingSecretRawRef = useRef("");

  const clearPendingSecret = useCallback(() => { pendingSecretRawRef.current = ""; setPendingSecret(null); }, []);
  const consumeRawSecret = useCallback(() => { const raw = pendingSecretRawRef.current; pendingSecretRawRef.current = ""; return raw; }, []);

  useEffect(() => () => { pendingSecretRawRef.current = ""; }, []);
  useEffect(() => { clearPendingSecret(); }, [activeSpaceId, clearPendingSecret]);

  useEffect(() => {
    if (!thinkingEffort || !onChangeThinkingEffort) return;
    if (!thinkingCapability?.supportsThinking || (thinkingEffort !== "off" && !thinkingCapability.availableEfforts.includes(thinkingEffort))) {
      onChangeThinkingEffort(undefined);
    }
  }, [onChangeThinkingEffort, thinkingCapability, thinkingEffort]);

  const handleSubmitted = useCallback(() => { setOverlay(null); setTokenDismissed(false); clearPendingSecret(); }, [clearPendingSecret]);
  const resetDismissed = useCallback(() => setTokenDismissed(false), []);
  const handleInterceptSecretPaste = useCallback((p: InterceptedSecretPaste) => {
    pendingSecretRawRef.current = p.rawText;
    setPendingSecret({ maskedHint: buildMaskedSecretPreview(p.rawText, p.cleanedText), redactedCount: p.redactedCount, cleanedText: p.cleanedText, start: p.start, end: p.end, prevDraft: p.prevDraft });
  }, []);
  const handleComposerSubmit = useCallback(
    (payload: { text: string; chips: AttachedChip[] }) => {
      const effort = thinkingCapability?.supportsThinking ? thinkingEffort : undefined;
      return onSubmit(effort ? { ...payload, thinkingEffort: effort } : payload);
    },
    [onSubmit, thinkingCapability?.supportsThinking, thinkingEffort],
  );

  const composer = usePromptComposer({
    mode, scopeKey: draftScopeKey(activeSpaceId), busy, focusTrigger, draftRestore, onClearDraftRestore,
    onNotify, onInterceptSecretPaste: handleInterceptSecretPaste, onSubmit: handleComposerSubmit, onSubmitted: handleSubmitted,
  });

  const activeSpace = spaces.find((s) => s.id === activeSpaceId) ?? null;
  const activePersonas = useMemo<Persona[]>(() => {
    const peerBots = bots.filter((b) => !b.isMainBrain && b.lifecycleState !== "archived").map(botRecordToPersona);
    return [MAIN_BRAIN_PERSONA, ...peerBots];
  }, [bots]);

  const mentionPool = useMemo<RealMentionItem[]>(() => {
    const botItems: RealMentionItem[] = bots
      .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived")
      .map((b) => ({
        id: `bot-${b.id}`, label: b.handle, hint: `${b.name} · ${b.disclosureLabel}`,
        group: "协作者", insertText: `${b.handle} `, persona: botRecordToPersona(b),
      }));
    const noteItems: RealMentionItem[] = activeSpaceNotes.map((n) => ({
      id: `note-${n.id}`, label: n.title, hint: `v${n.revision} · ${n.wordCount}`, group: "动态笔记", noteId: n.id,
    }));
    return [...botItems, ...noteItems];
  }, [bots, activeSpaceNotes]);

  const placement: "below" | "above" = mode === "hero" ? "below" : "above";
  const token = overlay === null && !tokenDismissed ? parseTokenAtCaret(composer.draft, composer.caret) : null;
  const tokenKind: "at" | "slash" | null = overlay === "at" || overlay === "slash" ? overlay : token?.kind ?? null;
  const tokenQuery = overlay === "at" || overlay === "slash" ? "" : token?.query ?? "";

  const mentionRows = tokenKind === "at"
    ? mentionPool.filter((m) => !tokenQuery || m.label.toLowerCase().includes(tokenQuery.toLowerCase()) || m.hint.toLowerCase().includes(tokenQuery.toLowerCase()))
    : [];
  const slashRows = tokenKind === "slash"
    ? PROMPT_TEMPLATES.filter((c) => !tokenQuery || c.cmd.toLowerCase().includes(tokenQuery.toLowerCase()) || c.hint.toLowerCase().includes(tokenQuery.toLowerCase()))
    : [];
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
    else if (restoreTo === "textarea") composer.textareaRef.current?.focus();
  }, [composer.textareaRef, token]);

  useEffect(() => {
    if (!hasOverlay) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismissOverlay("textarea"); }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [hasOverlay, dismissOverlay]);

  const spliceToken = (replacement: string) => {
    if (token) {
      const next = `${composer.draft.slice(0, token.start)}${replacement}${composer.draft.slice(token.end)}`;
      const nextCaret = token.start + replacement.length;
      composer.setDraft(next);
      composer.setCaret(nextCaret);
      requestAnimationFrame(() => { composer.textareaRef.current?.focus(); composer.textareaRef.current?.setSelectionRange(nextCaret, nextCaret); });
    } else {
      const next = replacement ? `${composer.draft}${composer.draft && !composer.draft.endsWith(" ") ? " " : ""}${replacement}` : composer.draft;
      composer.setDraft(next);
      composer.setCaret(next.length);
      requestAnimationFrame(() => composer.textareaRef.current?.focus());
    }
    setOverlay(null);
    setTokenDismissed(false);
  };

  const handlePickMention = (item: RealMentionItem) => {
    if (item.insertText && activeSpaceId) { spliceToken(item.insertText); return; }
    if (item.persona) { onSelectPersona(item.persona); spliceToken(""); return; }
    composer.setChips((cur) => (cur.some((c) => c.id === item.id) ? cur : [...cur, { id: item.id, label: item.label, noteId: item.noteId }]));
    spliceToken("");
  };

  const canSteer = Boolean(busy && activeRunId && onSteerRun);
  const canSubmitSteer = canSteer && !steeringBusy && composer.draft.trim().length > 0;
  const submitSteer = useCallback(async () => {
    if (!onSteerRun || !activeRunId || steeringBusy) return;
    const raw = composer.draft.trim();
    if (!raw) return;
    const { cleaned, redactedCount } = scrubSteerMessageFixpoint(raw);
    if (redactedCount > 0) composer.markSecretRedacted(redactedCount);
    if (!cleaned.trim()) {
      onNotify?.("检测到疑似明文凭据，已拦截插话发送");
      return;
    }
    try {
      const res = await onSteerRun(cleaned);
      if (res?.queued) {
        composer.setDraft("");
        composer.setCaret(0);
        handleSubmitted();
        onNotify?.(res.detail || "已将插话加入当前执行队列");
      } else if (res?.detail) {
        onNotify?.(res.detail);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "运行中插话发送失败");
    }
  }, [activeRunId, composer, handleSubmitted, onNotify, onSteerRun, steeringBusy]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (tokenKind) {
      if (e.key === "ArrowDown" && tokenCount > 0) { e.preventDefault(); setActiveIdx((i) => (i + 1) % tokenCount); return; }
      if (e.key === "ArrowUp" && tokenCount > 0) { e.preventDefault(); setActiveIdx((i) => (i - 1 + tokenCount) % tokenCount); return; }
      if ((e.key === "Enter" || e.key === "Tab") && tokenCount > 0) {
        e.preventDefault();
        if (tokenKind === "at") handlePickMention(mentionRows[activeIdx]);
        else spliceToken(slashRows[activeIdx].insert);
        return;
      }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismissOverlay("textarea"); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (canSteer) void submitSteer(); else void composer.submitNow(); }
  };

  const applyInterceptReplacement = (meta: PendingSecretMeta, replacement: string) => {
    const next = `${meta.prevDraft.slice(0, meta.start)}${replacement}${meta.prevDraft.slice(meta.end)}`;
    const nextCaret = meta.start + replacement.length;
    clearPendingSecret();
    composer.setDraft(next);
    composer.setCaret(nextCaret);
    requestAnimationFrame(() => { composer.textareaRef.current?.focus(); composer.textareaRef.current?.setSelectionRange(nextCaret, nextCaret); });
  };

  const compact = mode === "docked";

  return (
    <div ref={rootRef} className="relative w-full">
      <PasteSecretCard
        intercept={pendingSecret} activeSpaceId={activeSpaceId} vaultKeys={vaultKeys}
        consumeRawSecret={consumeRawSecret} onRefreshVault={onRefreshVault} onNotify={onNotify}
        onInsertVaultRef={(name, meta) => applyInterceptReplacement(meta, `{{secret:${name}}}`)}
        onInsertRedacted={(meta) => {
          applyInterceptReplacement(meta, formatRedactedPasteInsertion(meta.cleanedText));
          composer.markSecretRedacted(meta.redactedCount);
          onNotify?.("已于粘贴边界脱敏明文凭据并替换为占位符");
        }}
        onCancel={() => { clearPendingSecret(); requestAnimationFrame(() => composer.textareaRef.current?.focus()); }}
      />

      <div className={cn("mat-composer relative z-10 flex flex-col", compact ? "px-3.5 pt-3 pb-2.5" : "px-4 pt-3.5 pb-2.5")}>
          <AttachedChipRow chips={composer.chips} secretHintCount={composer.secretHintCount} onRemoveChip={composer.removeChip} />

          <textarea
            ref={composer.textareaRef}
            rows={compact ? 1 : 2}
            value={composer.draft}
            onPaste={(e) => composer.handlePaste(e, resetDismissed)}
            onChange={(e) => composer.handleChange(e.target.value, e.target.selectionStart ?? e.target.value.length, resetDismissed)}
            onClick={(e) => { const next = e.currentTarget.selectionStart ?? composer.draft.length; composer.setCaret((cur) => (cur === next ? cur : next)); }}
            onKeyUp={(e) => { const next = e.currentTarget.selectionStart ?? composer.draft.length; composer.setCaret((cur) => (cur === next ? cur : next)); }}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded={tokenKind !== null}
            aria-controls={tokenKind ? "silan-token-listbox" : undefined}
            aria-activedescendant={tokenKind && tokenCount > 0 ? `silan-token-listbox-opt-${activeIdx}` : undefined}
            aria-autocomplete="list"
            placeholder={persona.isRole ? `直接向 ${persona.name} 提问…` : activeSpace ? `在「${activeSpace.name}」里发问，输入 @ 召唤协作者，/ 调用指令…` : "直接提问，或输入 @ 选择专属协作者…"}
            aria-label="输入给 Silan 的消息"
            className={cn("composer-textarea w-full resize-none bg-transparent text-read leading-6 text-ink placeholder:text-ink-3 max-sm:text-subhead", compact ? "min-h-[26px]" : "min-h-[54px]")}
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="-ml-1.5 flex items-center gap-0.5">
              <Tooltip content="引用协作者或动态笔记 (@)">
                <button type="button" aria-label="引用协作者或动态笔记" aria-expanded={overlay === "at"} onClick={() => setOverlay((cur) => (cur === "at" ? null : "at"))} className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10 max-sm:min-w-10">
                  <Plus size={16} />
                </button>
              </Tooltip>

              <div className="relative">
                <button ref={personaBtnRef} type="button" aria-haspopup="menu" aria-expanded={overlay === "persona"} onClick={() => setOverlay((cur) => (cur === "persona" ? null : "persona"))} className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-ui font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10">
                  {persona.blindReview && <span className="size-1.5 rounded-full bg-amber" />}
                  <span>{persona.name}</span>
                  <CaretDown size={11.5} className="text-ink-3" />
                </button>
                {overlay === "persona" && (
                  <PersonaMenu placement={placement} personas={activePersonas} currentId={persona.id} onSelect={(p) => { onSelectPersona(p); dismissOverlay("persona"); }} onClose={() => dismissOverlay("persona")} />
                )}
              </div>

              <ThinkingEffortPopover
                capability={thinkingCapability} value={thinkingEffort} placement={placement} triggerRef={thinkingBtnRef}
                open={overlay === "thinking"} onChange={(next) => onChangeThinkingEffort?.(next)}
                onToggle={() => setOverlay((cur) => (cur === "thinking" ? null : "thinking"))} onClose={(restore) => dismissOverlay(restore ? "thinking" : undefined)}
              />
            </div>

            {busy && (onStopGeneration || canSteer) ? (
              <div className="flex items-center gap-1.5">
                {canSteer && (
                  <Tooltip content="在当前运行中插入纠偏指令">
                    <button type="button" aria-label="运行中插话" disabled={!canSubmitSteer} onClick={() => void submitSteer()} className={cn("inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-meta font-medium transition-colors max-sm:min-h-10", canSubmitSteer ? "border-line-accent bg-accent-tint text-accent-ink hover:bg-hover" : "border-line bg-inset text-ink-4")}>
                      <PaperPlaneTilt size={12.5} /><span>{steeringBusy ? "发送中…" : "插话"}</span>
                    </button>
                  </Tooltip>
                )}
                {onStopGeneration && (
                  <Tooltip content="停止生成">
                    <button type="button" aria-label="停止生成" onClick={onStopGeneration} className="flex size-8 items-center justify-center rounded-full bg-ink text-surface shadow-send transition-[background-color,color,transform] duration-fast active:scale-[0.94] max-sm:min-h-10 max-sm:min-w-10">
                      <Stop size={13.5} weight="fill" />
                    </button>
                  </Tooltip>
                )}
              </div>
            ) : (
              <Tooltip content="发送 (Enter)">
                <button type="button" aria-label="发送" disabled={!composer.canSend} onClick={() => void composer.submitNow()} className={cn("flex size-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast enabled:active:scale-[0.94] max-sm:min-h-10 max-sm:min-w-10", composer.canSend ? "bg-ink text-surface shadow-send" : "bg-inset text-ink-3")}>
                  <ArrowUp size={15} weight="bold" />
                </button>
              </Tooltip>
            )}
          </div>

          {tokenKind && (
            <TokenPopover
              placement={placement} kind={tokenKind} mentions={mentionRows} commands={slashRows}
              activeIdx={activeIdx} onHoverIdx={setActiveIdx} onPickMention={handlePickMention} onPickSlash={spliceToken}
              onClose={() => dismissOverlay("textarea")}
            />
          )}
      </div>

      <ComposerChin
        compact={compact} placement={placement} persona={persona} spaces={spaces} activeSpace={activeSpace}
        activeSpaceId={activeSpaceId} noteCount={activeSpaceNotes.length} mountedFolderCount={activeSpace?.mountedFolders.length ?? 0}
        spaceMenuOpen={overlay === "space"} spaceBtnRef={spaceBtnRef} onSelectPersona={onSelectPersona}
        onToggleSpaceMenu={() => setOverlay((cur) => (cur === "space" ? null : "space"))}
        onSelectSpace={(id) => { onSelectSpace(id); dismissOverlay("space"); }}
        onCloseSpaceMenu={() => dismissOverlay("space")} onOpenDocuments={onOpenDocuments}
      />
    </div>
  );
}
