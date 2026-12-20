/**
 * Scope-, Revision-, & Serialization-Bound Autosave Coordinator (`<= 95 LOC`).
 * Serializes saves per `(spaceId, noteId)` via `pendingSnapshot` and guards monotonic revisions.
 */
export type NoteSaveToken = { spaceId: string; noteId: string; baseRevision: number; nonce: number; editGen: number };
export type PendingNoteSnapshot<T = unknown> = { spaceId: string; noteId: string; snapshot: T; editGen: number; nonce: number };

export function isMonotonicNoteRevision(incomingRevision: number, knownRevision: number): boolean {
  return incomingRevision >= knownRevision;
}
export function mergeMonotonicNote<T extends { id: string; revision: number }>(notes: readonly T[], updated: T): T[] {
  return notes.map((n) => (n.id === updated.id && updated.revision >= n.revision ? updated : n));
}

export class NoteSaveCoordinator<T = unknown> {
  activeSpaceId: string;
  activeNoteId: string;
  nonce = 1;
  editGen = 0;
  dirty = false;
  composing = false;
  inFlightCount = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightByKey = new Map<string, number>();
  private pendingByKey = new Map<string, PendingNoteSnapshot<T>>();
  private latestRevByKey = new Map<string, number>();

  constructor(spaceId: string, noteId: string, initialRevision = 0) {
    this.activeSpaceId = spaceId; this.activeNoteId = noteId;
    if (initialRevision > 0) this.observeRevision(spaceId, noteId, initialRevision);
  }
  private keyOf(spaceId: string, noteId: string): string { return `${spaceId}\0${noteId}`; }
  hasPendingTimer(): boolean { return this.timer !== null; }
  cancelTimer(): void { if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; } }
  markDirty(): number { this.dirty = true; this.editGen += 1; return this.editGen; }
  setComposing(active: boolean): void { this.composing = active; if (active) this.cancelTimer(); }
  isKeyInFlight(spaceId: string, noteId: string): boolean { return (this.inFlightByKey.get(this.keyOf(spaceId, noteId)) ?? 0) > 0; }
  hasPending(spaceId: string, noteId: string): boolean { return this.pendingByKey.has(this.keyOf(spaceId, noteId)); }
  getLatestRevision(spaceId: string, noteId: string): number { return this.latestRevByKey.get(this.keyOf(spaceId, noteId)) ?? 0; }
  observeRevision(spaceId: string, noteId: string, revision: number): boolean {
    const key = this.keyOf(spaceId, noteId);
    if (!isMonotonicNoteRevision(revision, this.latestRevByKey.get(key) ?? 0)) return false;
    this.latestRevByKey.set(key, revision); return true;
  }
  enqueuePending(spaceId: string, noteId: string, snapshot: T, editGen = this.editGen, nonce = this.nonce): void {
    this.pendingByKey.set(this.keyOf(spaceId, noteId), { spaceId, noteId, snapshot, editGen, nonce });
  }
  takePending(spaceId: string, noteId: string): PendingNoteSnapshot<T> | null {
    const key = this.keyOf(spaceId, noteId), entry = this.pendingByKey.get(key) ?? null;
    if (entry) this.pendingByKey.delete(key);
    return entry;
  }
  clearPending(spaceId: string, noteId: string): void { this.pendingByKey.delete(this.keyOf(spaceId, noteId)); }
  switchContext(spaceId: string, noteId: string, initialRevision = 0): number {
    this.cancelTimer(); this.nonce += 1;
    this.activeSpaceId = spaceId; this.activeNoteId = noteId;
    this.editGen = 0; this.dirty = false; this.composing = false;
    if (initialRevision > 0) this.observeRevision(spaceId, noteId, initialRevision);
    return this.nonce;
  }
  isCurrent(token: Pick<NoteSaveToken, "spaceId" | "noteId" | "nonce">): boolean {
    return token.nonce === this.nonce && token.spaceId === this.activeSpaceId && token.noteId === this.activeNoteId;
  }
  canApplyServerDoc(startEditGen: number, startNonce = this.nonce): boolean {
    return startNonce === this.nonce && this.editGen === startEditGen;
  }
  schedule(delayMs: number, baseRevision: number, run: (token: NoteSaveToken) => void): NoteSaveToken {
    this.cancelTimer();
    const token: NoteSaveToken = { spaceId: this.activeSpaceId, noteId: this.activeNoteId, baseRevision, nonce: this.nonce, editGen: this.editGen };
    this.timer = setTimeout(() => { this.timer = null; if (this.isCurrent(token) && !this.composing) run(token); }, delayMs);
    return token;
  }
  beginSave(baseRevision: number, opts?: { spaceId?: string; noteId?: string; editGen?: number; nonce?: number }): NoteSaveToken {
    const spaceId = opts?.spaceId ?? this.activeSpaceId, noteId = opts?.noteId ?? this.activeNoteId;
    if (spaceId === this.activeSpaceId && noteId === this.activeNoteId) this.cancelTimer();
    const key = this.keyOf(spaceId, noteId);
    this.inFlightCount += 1; this.inFlightByKey.set(key, (this.inFlightByKey.get(key) ?? 0) + 1);
    return { spaceId, noteId, baseRevision, nonce: opts?.nonce ?? this.nonce, editGen: opts?.editGen ?? this.editGen };
  }
  finishSave(token: NoteSaveToken, ok: boolean): { accepted: boolean; clearedDirty: boolean } {
    const key = this.keyOf(token.spaceId, token.noteId), next = Math.max(0, (this.inFlightByKey.get(key) ?? 1) - 1);
    if (next === 0) this.inFlightByKey.delete(key); else this.inFlightByKey.set(key, next);
    this.inFlightCount = Math.max(0, this.inFlightCount - 1);
    if (!this.isCurrent(token)) return { accepted: false, clearedDirty: false };
    const clearedDirty = ok && this.editGen === token.editGen && !this.pendingByKey.has(key);
    if (clearedDirty) this.dirty = false;
    return { accepted: true, clearedDirty };
  }
  canApplyExternalUpdate(spaceId: string, noteId: string, incomingRevision: number, currentServerRevision: number): boolean {
    return spaceId === this.activeSpaceId && noteId === this.activeNoteId && incomingRevision > currentServerRevision && !this.dirty && !this.composing && this.inFlightCount === 0 && this.timer === null && !this.hasPending(spaceId, noteId);
  }
  dispose(): void { this.cancelTimer(); this.nonce += 1; }
}
