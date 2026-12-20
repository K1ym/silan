/**
 * Scope- & Revision-Bound Autosave Coordinator (`<= 95 LOC`).
 * Binds scheduled 800ms flushes & async write completions to originating
 * `(spaceId, noteId, baseRevision, nonce)` and ignores stale completions on switch.
 */
export type NoteSaveToken = {
  spaceId: string;
  noteId: string;
  baseRevision: number;
  nonce: number;
  editGen: number;
};

export class NoteSaveCoordinator {
  activeSpaceId: string;
  activeNoteId: string;
  nonce = 1;
  editGen = 0;
  dirty = false;
  composing = false;
  inFlightCount = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(spaceId: string, noteId: string) {
    this.activeSpaceId = spaceId;
    this.activeNoteId = noteId;
  }

  hasPendingTimer(): boolean { return this.timer !== null; }
  cancelTimer(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
  }
  markDirty(): number {
    this.dirty = true;
    this.editGen += 1;
    return this.editGen;
  }
  setComposing(active: boolean): void {
    this.composing = active;
    if (active) this.cancelTimer();
  }

  switchContext(spaceId: string, noteId: string): number {
    this.cancelTimer();
    this.nonce += 1;
    this.activeSpaceId = spaceId;
    this.activeNoteId = noteId;
    this.editGen = 0;
    this.dirty = false;
    this.composing = false;
    return this.nonce;
  }

  isCurrent(token: Pick<NoteSaveToken, "spaceId" | "noteId" | "nonce">): boolean {
    return token.nonce === this.nonce && token.spaceId === this.activeSpaceId && token.noteId === this.activeNoteId;
  }

  private snapshotToken(baseRevision: number): NoteSaveToken {
    return { spaceId: this.activeSpaceId, noteId: this.activeNoteId, baseRevision, nonce: this.nonce, editGen: this.editGen };
  }

  schedule(delayMs: number, baseRevision: number, run: (token: NoteSaveToken) => void): NoteSaveToken {
    this.cancelTimer();
    const token = this.snapshotToken(baseRevision);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.isCurrent(token) && !this.composing) run(token);
    }, delayMs);
    return token;
  }

  beginSave(baseRevision: number): NoteSaveToken {
    this.cancelTimer();
    this.inFlightCount += 1;
    return this.snapshotToken(baseRevision);
  }

  finishSave(token: NoteSaveToken, ok: boolean): { accepted: boolean; clearedDirty: boolean } {
    this.inFlightCount = Math.max(0, this.inFlightCount - 1);
    if (!this.isCurrent(token)) return { accepted: false, clearedDirty: false };
    const clearedDirty = ok && this.editGen === token.editGen;
    if (clearedDirty) this.dirty = false;
    return { accepted: true, clearedDirty };
  }

  canApplyExternalUpdate(spaceId: string, noteId: string, incomingRevision: number, currentServerRevision: number): boolean {
    if (spaceId !== this.activeSpaceId || noteId !== this.activeNoteId) return false;
    return incomingRevision > currentServerRevision && !this.dirty && !this.composing && this.inFlightCount === 0 && this.timer === null;
  }

  dispose(): void { this.cancelTimer(); this.nonce += 1; }
}
