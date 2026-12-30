import { useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { BaseDialog } from "../../primitives/BaseDialog.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export interface CommandPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly group: string;
  readonly icon: IconName;
  readonly onSelect: () => void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: readonly CommandPaletteItem[];
  readonly placeholder?: string;
  readonly onQueryChange?: (query: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = "搜索成果、空间、记忆或指令…",
  onQueryChange,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) {
      setQuery("");
      onQueryChange?.("");
    }
  }, [open, onQueryChange]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false) ||
        item.group.toLowerCase().includes(q),
    );
  }, [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, CommandPaletteItem[]>();
    for (const item of filtered) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <BaseDialog
      open={open}
      onOpenChange={onOpenChange}
      title="全局搜索与指令"
      panelClassName="fixed left-1/2 top-[12%] z-50 w-[min(560px,calc(100%-24px))] -translate-x-1/2 rounded-card bg-surface overflow-hidden flex flex-col max-h-[72%]"
    >
      <div className="flex items-center gap-3 px-4 h-12 border-b border-hairline shrink-0">
        <Icon name="search" size="md" className="text-ink-muted" />
        <input
          type="text"
          value={query}
          autoFocus
          onChange={(e) => {
            setQuery(e.target.value);
            onQueryChange?.(e.target.value);
          }}
          placeholder={placeholder}
          className="flex-1 min-w-0 bg-transparent text-ui text-ink placeholder:text-ink-muted outline-none"
        />
        <span className="text-micro text-ink-muted px-2 py-1 rounded-sm bg-recessed">Esc</span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
        {grouped.length === 0 ? (
          <div className="py-12 text-center text-caption text-ink-muted">未找到匹配的成果或操作</div>
        ) : (
          grouped.map(([groupName, groupItems]) => (
            <div key={groupName} className="space-y-1">
              <div className="px-3 py-1 text-micro font-medium text-ink-muted">{groupName}</div>
              {groupItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    item.onSelect();
                  }}
                  className={cn(
                    "w-full flex items-center gap-3 px-3 py-2 rounded-sm text-left transition-colors cursor-pointer",
                    "hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent",
                  )}
                >
                  <Icon name={item.icon} size="md" className="text-ink-muted shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-caption font-medium text-ink truncate">{item.label}</div>
                    {item.subtitle ? (
                      <div className="text-micro text-ink-muted truncate">{item.subtitle}</div>
                    ) : null}
                  </div>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </BaseDialog>
  );
}
