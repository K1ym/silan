import { create } from "zustand";
import type { AttachedChip } from "@/types/domain";

export type DraftEntry = {
  draft: string; chips: AttachedChip[]; version: number; lastSubmitVersion: number | null; pendingRestoreNonce: number;
};
export const EMPTY_DRAFT_ENTRY: DraftEntry = Object.freeze({
  draft: "", chips: [], version: 0, lastSubmitVersion: null, pendingRestoreNonce: 0,
});
export function draftScopeKey(spaceId: string | null | undefined): string {
  return spaceId ? `space:${spaceId}` : "home";
}
export function shouldClearDraftAfterSubmit(versionAtSubmit: number, currentVersion: number): boolean {
  return versionAtSubmit === currentVersion;
}
export function shouldApplyDraftRestore(p: {
  lastSubmitVersion: number | null; currentVersion: number; currentDraft: string; restoreText: string; currentChipsCount?: number;
}): boolean {
  if (p.lastSubmitVersion !== null && p.currentVersion !== p.lastSubmitVersion) return false;
  if (p.lastSubmitVersion === null && (p.currentChipsCount ?? 0) > 0 && p.currentDraft !== p.restoreText) return false;
  return !(p.currentDraft.trim().length > 0 && p.currentDraft !== p.restoreText);
}

type DraftStoreState = {
  drafts: Record<string, DraftEntry>;
  setDraft: (scopeKey: string, next: string | ((cur: string) => string)) => void;
  setChips: (scopeKey: string, next: AttachedChip[] | ((cur: AttachedChip[]) => AttachedChip[])) => void;
  markSubmitted: (scopeKey: string, version: number) => void;
  clearIfUnchanged: (scopeKey: string, versionAtSubmit: number) => boolean;
  restoreIfUnchanged: (scopeKey: string, versionAtSubmit: number, text: string, chips: AttachedChip[]) => boolean;
  applyRestore: (scopeKey: string, restore: { text: string; chips: AttachedChip[]; nonce: number }) => boolean;
  resetAll: () => void;
};

export const useDraftStore = create<DraftStoreState>((set, get) => ({
  drafts: {},
  setDraft: (scopeKey, next) => set((s) => {
    const cur = s.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    const draft = typeof next === "function" ? next(cur.draft) : next;
    return { drafts: { ...s.drafts, [scopeKey]: { ...cur, draft, version: cur.version + 1 } } };
  }),
  setChips: (scopeKey, next) => set((s) => {
    const cur = s.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    const chips = typeof next === "function" ? next(cur.chips) : next;
    return { drafts: { ...s.drafts, [scopeKey]: { ...cur, chips, version: cur.version + 1 } } };
  }),
  markSubmitted: (scopeKey, version) => set((s) => ({
    drafts: { ...s.drafts, [scopeKey]: { ...(s.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY), draft: "", chips: [], lastSubmitVersion: version } },
  })),
  clearIfUnchanged: (scopeKey, versionAtSubmit) => {
    const cur = get().drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    if (!shouldClearDraftAfterSubmit(versionAtSubmit, cur.version)) return false;
    set((s) => ({ drafts: { ...s.drafts, [scopeKey]: { ...cur, draft: "", chips: [], lastSubmitVersion: null } } }));
    return true;
  },
  restoreIfUnchanged: (scopeKey, versionAtSubmit, text, chips) => {
    const cur = get().drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    if (!shouldClearDraftAfterSubmit(versionAtSubmit, cur.version)) return false;
    set((s) => ({ drafts: { ...s.drafts, [scopeKey]: { ...cur, draft: text, chips, lastSubmitVersion: null } } }));
    return true;
  },
  applyRestore: (scopeKey, restore) => {
    const cur = get().drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    if (restore.nonce <= cur.pendingRestoreNonce) return false;
    const ok = shouldApplyDraftRestore({ lastSubmitVersion: cur.lastSubmitVersion, currentVersion: cur.version, currentDraft: cur.draft, restoreText: restore.text, currentChipsCount: cur.chips.length });
    set((s) => ({ drafts: { ...s.drafts, [scopeKey]: ok ? { ...cur, draft: restore.text, chips: restore.chips, lastSubmitVersion: null, pendingRestoreNonce: restore.nonce } : { ...cur, pendingRestoreNonce: restore.nonce } } }));
    return ok;
  },
  resetAll: () => set({ drafts: {} }),
}));
