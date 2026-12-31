import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import type { SilanMentionItem } from "./SilanDock.tsx";

export const MENTION_KIND_META: Readonly<
  Record<SilanMentionItem["kind"], { readonly icon: IconName; readonly typeLabel: string }>
> = {
  note: { icon: "fileText", typeLabel: "笔记" },
  canvas: { icon: "layoutGrid", typeLabel: "画布" },
  file: { icon: "folderOpen", typeLabel: "文件" },
  bot: { icon: "bot", typeLabel: "协作者" },
};

const MENTION_BOUNDARY_RX = /[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef([{「『，。！？、；：]/;

export interface ActiveMentionRange {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export function detectMentionQuery(text: string, cursorPos: number): ActiveMentionRange | null {
  if (!text) return null;
  const clampedCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, clampedCursor);
  const atIdx = before.lastIndexOf("@");
  if (atIdx === -1) return null;

  if (atIdx > 0) {
    const prevChar = before[atIdx - 1] ?? "";
    if (!MENTION_BOUNDARY_RX.test(prevChar)) return null;
  }

  const query = before.slice(atIdx + 1);
  if (/[\s\n@]/.test(query)) return null;

  return {
    start: atIdx,
    end: clampedCursor,
    query,
  };
}

function isFuzzySubsequence(needle: string, haystack: string): boolean {
  let nIdx = 0;
  for (let hIdx = 0; hIdx < haystack.length && nIdx < needle.length; hIdx += 1) {
    if (haystack[hIdx] === needle[nIdx]) nIdx += 1;
  }
  return nIdx === needle.length;
}

export function filterMentionItems(
  items: readonly SilanMentionItem[],
  query: string,
): SilanMentionItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 10);

  const scored: Array<{ readonly item: SilanMentionItem; readonly score: number; readonly idx: number }> = [];
  items.forEach((item, idx) => {
    const labelLower = item.label.toLowerCase();
    const subLower = (item.subtitle ?? "").toLowerCase();
    let score = 0;
    if (labelLower.startsWith(q)) score = 3;
    else if (labelLower.includes(q) || subLower.includes(q)) score = 2;
    else if (isFuzzySubsequence(q, labelLower) || (subLower && isFuzzySubsequence(q, subLower))) {
      score = 1;
    }
    if (score > 0) scored.push({ item, score, idx });
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, 10).map((entry) => entry.item);
}

export interface SilanTurnMentionChip {
  readonly kind: SilanMentionItem["kind"];
  readonly label: string;
  readonly targetId?: string;
}

const MENTION_LABEL_TO_KIND: Readonly<Record<string, SilanMentionItem["kind"]>> = {
  笔记: "note",
  画布: "canvas",
  文件: "file",
  协作者: "bot",
};

const LEADING_MENTION_LINE_RX =
  /^\s*\[引用(笔记|画布|文件|协作者)「([^」]+)」(?:\s*\(id:\s*([^)]+)\))?\]\s*/;

function extractRawMentionTargetId(rawId: string): string | undefined {
  const trimmed = rawId.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^(?:note|canvas|bot|mount|file):/, "").trim() || undefined;
}

export function formatMentionContextPrefix(mentions: readonly SilanMentionItem[]): string {
  if (mentions.length === 0) return "";
  return mentions
    .map((m) => {
      const targetId = extractRawMentionTargetId(m.id);
      const idSuffix = targetId ? ` (id: ${targetId})` : "";
      return `[引用${MENTION_KIND_META[m.kind].typeLabel}「${m.label}」${idSuffix}]`;
    })
    .join("\n");
}

export function parseUserTurnMentions(raw: string): {
  readonly mentions: SilanTurnMentionChip[];
  readonly cleanContent: string;
} {
  if (!raw) return { mentions: [], cleanContent: "" };
  let rest = raw;
  const mentions: SilanTurnMentionChip[] = [];

  while (rest.length > 0) {
    const match = LEADING_MENTION_LINE_RX.exec(rest);
    if (!match) break;
    const kind = MENTION_LABEL_TO_KIND[match[1]!] ?? "note";
    const label = match[2]!.trim();
    const targetId = match[3]?.trim() || undefined;
    if (label) {
      mentions.push({
        kind,
        label,
        ...(targetId ? { targetId } : {}),
      });
    }
    rest = rest.slice(match[0].length);
  }

  const cleanContent = rest.trim();
  return {
    mentions,
    cleanContent: cleanContent.length > 0 ? cleanContent : mentions.length > 0 ? "请阅读所引用的上下文" : raw.trim(),
  };
}

export function rebuildUserTurnWithMentions(
  mentions: readonly SilanTurnMentionChip[],
  cleanContent: string,
): string {
  const body = cleanContent.trim();
  if (mentions.length === 0) return body;
  const header = mentions
    .map((m) => {
      const idSuffix = m.targetId ? ` (id: ${m.targetId})` : "";
      return `[引用${MENTION_KIND_META[m.kind].typeLabel}「${m.label}」${idSuffix}]`;
    })
    .join("\n");
  return body ? `${header}\n${body}` : header;
}

export interface MentionPopoverProps {
  readonly items: readonly SilanMentionItem[];
  readonly activeIndex: number;
  readonly onHoverIndex: (index: number) => void;
  readonly onSelect: (item: SilanMentionItem) => void;
}

export function MentionPopover({
  items,
  activeIndex,
  onHoverIndex,
  onSelect,
}: MentionPopoverProps) {
  return (
    <div
      role="listbox"
      aria-label="引用工作区内容"
      style={{ boxShadow: "var(--shadow-popover)" }}
      className="absolute bottom-full left-0 mb-2 z-30 w-[min(320px,100%)] rounded-control bg-surface p-1 text-ink outline-none"
    >
      <div className="px-2.5 pt-1 pb-1 text-micro font-medium text-ink-muted select-none flex items-center justify-between">
        <span>引用工作区内容</span>
        <span>↑↓ · ↵</span>
      </div>

      {items.length === 0 ? (
        <div className="px-2.5 py-2 text-micro text-ink-muted select-none">
          未找到匹配的笔记、画布、文件或协作者
        </div>
      ) : (
        <div className="max-h-52 overflow-y-auto space-y-0.5">
          {items.map((item, idx) => {
            const meta = MENTION_KIND_META[item.kind];
            const active = idx === activeIndex;
            return (
              <button
                key={`${item.kind}:${item.id}`}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(item)}
                className={cn(
                  "w-full h-7 px-2.5 rounded-sm flex items-center justify-between gap-2 text-left transition-colors cursor-pointer select-none",
                  active
                    ? "bg-surface-hover text-ink"
                    : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon name={meta.icon} size="sm" className="text-accent shrink-0" />
                  <span className="text-caption font-medium text-ink truncate">{item.label}</span>
                </span>
                <span className="text-micro text-ink-muted shrink-0 truncate max-w-[104px]">
                  {item.subtitle ?? meta.typeLabel}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
