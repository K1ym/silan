import { useEffect, useRef, useState } from "react";
import { ArrowsClockwise, ArrowUp, Key, ShieldCheck, UsersThree } from "@/ui/icons";
import { Button } from "@/ui/Button";
import type { SharedSpace } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

const AVATAR_TONES = [
  "bg-accent-tint text-accent-ink",
  "bg-green-tint text-green",
  "bg-inset text-ink-2",
  "bg-amber-tint text-amber",
  "bg-hover-2 text-ink",
] as const;

export function memberInitial(name: string): string {
  const clean = name.trim();
  return clean ? (Array.from(clean)[0] ?? "成") : "成";
}

export type SharedSpaceHeaderChromeProps = {
  space: SpaceItem;
  sharedSpace: SharedSpace | null;
  membersOpen: boolean;
  syncing: boolean;
  onToggleMembers: () => void;
  onOpenModeB: () => void;
  onOpenInvite: () => void;
  onSyncPull: () => void;
};

/**
 * Calm header chrome rendered ONLY inside active shared spaces:
 * - 3–5 member avatar stack opening the binary Host/Member drawer
 * - Click-only "个人私密记忆已隔离" boundary seal popover (never CSS :hover)
 * - Mode B excerpt share, Invite member, and manual incremental sync pull
 */
export function SharedSpaceHeaderChrome({
  space, sharedSpace, membersOpen, syncing, onToggleMembers, onOpenModeB, onOpenInvite, onSyncPull,
}: SharedSpaceHeaderChromeProps) {
  const [sealOpen, setSealOpen] = useState(false);
  const sealRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sealOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (sealRef.current && !sealRef.current.contains(e.target as Node)) setSealOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setSealOpen(false); } };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [sealOpen]);

  const activeMembers = (sharedSpace?.members ?? []).filter((m) => m.status === "active");
  const maxMembers = sharedSpace?.maxMembers ?? 5;
  const keyEpoch = sharedSpace?.keyEpoch ?? 1;

  return (
    <div data-shared-header-chrome={space.id} className="relative z-30 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-page px-4 py-2 md:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex h-6 items-center gap-1 rounded-badge bg-accent-tint px-2 text-micro font-medium text-accent-ink">
          <UsersThree size={12} />
          <span>共享空间</span>
          <span className="font-mono tabular-nums">· #{keyEpoch}</span>
        </span>

        <button
          type="button"
          onClick={() => { setSealOpen(false); onToggleMembers(); }}
          aria-expanded={membersOpen}
          aria-label={`打开成员名册（${activeMembers.length}/${maxMembers} 人）`}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface pr-2.5 pl-1 text-meta text-ink-2 transition-colors hover:border-line-strong hover:bg-hover",
            membersOpen && "border-line-strong bg-hover-2 text-ink",
          )}
        >
          <span className="inline-flex items-center">
            {activeMembers.length > 0 ? activeMembers.slice(0, 5).map((m, idx) => (
              <span
                key={m.pubId} title={m.displayName}
                className={cn("inline-flex size-5 items-center justify-center rounded-full border border-page text-micro font-medium", idx > 0 && "-ml-1.5", AVATAR_TONES[idx % AVATAR_TONES.length])}
              >
                {memberInitial(m.displayName)}
              </span>
            )) : (
              <span className="inline-flex size-5 items-center justify-center rounded-full bg-accent-tint text-micro font-medium text-accent-ink">
                <UsersThree size={11} />
              </span>
            )}
          </span>
          <span className="font-mono text-micro tabular-nums text-ink-3">{activeMembers.length}/{maxMembers}</span>
        </button>

        <div ref={sealRef} className="relative">
          <button
            type="button" aria-expanded={sealOpen} aria-haspopup="dialog"
            onClick={() => setSealOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-green-tint px-2.5 text-meta font-medium text-green transition-opacity hover:opacity-90"
          >
            <ShieldCheck size={13.5} />
            <span>个人私密记忆已隔离</span>
          </button>

          {sealOpen && (
            <div role="dialog" aria-label="个人私密记忆隔离边界说明" className="mat-glass-chrome anim-pop-in absolute top-full left-0 z-[60] mt-2 w-80 max-w-[86vw] rounded-card p-3.5 text-left shadow-overlay">
              <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                <ShieldCheck size={14} className="text-green" />
                <span>个人私密记忆严格隔离</span>
              </div>
              <ul className="mt-2 flex flex-col gap-1.5 text-meta leading-relaxed text-ink-2">
                <li>· 个人空间、个人长期记忆、密钥库与个人协作者记忆均不参与本共享空间的读取或同步。</li>
                <li>· 需要引用个人结论时，仅通过「从个人空间摘录分享」经你逐字核对后单向发布。</li>
              </ul>
              <div className="mt-2.5 flex items-center justify-between border-t border-line-soft pt-2 text-micro text-ink-3">
                <span className="inline-flex items-center gap-1 font-mono"><Key size={11} /><span>密钥代次 #{keyEpoch}</span></span>
                <span>端到端隔离生效中</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button variant="primary" size="xs" onClick={onOpenModeB}>
          <ArrowUp size={12.5} />
          <span>从个人空间摘录分享</span>
        </Button>
        <Button variant="secondary" size="xs" onClick={onOpenInvite}>邀请成员</Button>
        <Button variant="quiet" size="xs" disabled={syncing} onClick={onSyncPull}>
          <ArrowsClockwise size={12.5} className={syncing ? "animate-spin" : undefined} />
          <span>{syncing ? "同步中…" : "同步增量"}</span>
        </Button>
      </div>
    </div>
  );
}
