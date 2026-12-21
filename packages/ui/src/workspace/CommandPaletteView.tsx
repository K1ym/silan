import { useMemo, useState, type ReactNode } from "react";
import { Command } from "cmdk";
import { MagnifyingGlass, X } from "../icons";
import { EmptyStateIllustration } from "../brand/EmptyStateIllustration";
import { OverlayModal } from "../primitives/OverlayModal";
import { Tooltip } from "../primitives/Tooltip";

export type CommandPaletteItem = {
  id: string;
  label: string;
  subtitle?: string;
  meta?: string;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
};

export type CommandPaletteGroup = {
  id?: string;
  heading: string;
  items: readonly CommandPaletteItem[];
};

export type CommandPaletteViewProps = {
  open: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  groups: readonly CommandPaletteGroup[];
  activeValue?: string;
  onActiveValueChange?: (value: string) => void;
  onClose: () => void;
  label?: string;
  placeholder?: string;
  searching?: boolean;
  emptyMessage?: string;
  footerHint?: ReactNode;
  closeOnSelect?: boolean;
  maxWidthClass?: string;
};

/** Early-return wrapper: zero dialog allocation or memo work while closed. */
export function CommandPaletteView(props: CommandPaletteViewProps) {
  if (!props.open) return null;
  return <CommandPaletteDialog {...props} />;
}

function CommandPaletteDialog(p: CommandPaletteViewProps) {
  const [internalSelectedId, setInternalSelectedId] = useState("");
  const dialogLabel = p.label ?? "全局命令与搜索";
  const emptyMessage = p.emptyMessage ?? "未找到匹配内容";
  const closeOnSelect = p.closeOnSelect ?? true;

  const visibleGroups = useMemo(
    () => p.groups.filter((group) => group.items.length > 0),
    [p.groups],
  );

  const renderedIds = useMemo(
    () => visibleGroups.flatMap((group) => group.items.map((item) => item.id)),
    [visibleGroups],
  );

  const requestedValue = p.activeValue ?? internalSelectedId;
  const activeValue = renderedIds.includes(requestedValue) ? requestedValue : (renderedIds[0] ?? "");

  const onActiveValueChange = (next: string) => {
    setInternalSelectedId(next);
    p.onActiveValueChange?.(next);
  };

  return (
    <OverlayModal
      open={p.open}
      label={dialogLabel}
      align="top"
      maxWidthClass={p.maxWidthClass ?? "max-w-[560px]"}
      onClose={p.onClose}
    >
      <Command
        label={dialogLabel}
        shouldFilter={false}
        value={activeValue}
        onValueChange={onActiveValueChange}
        className="silan-cmdk flex flex-col bg-surface"
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-line-soft px-4">
          <MagnifyingGlass size={15.5} className="shrink-0 text-ink-3" />
          <Command.Input
            autoFocus
            value={p.query}
            onValueChange={p.onQueryChange}
            placeholder={p.placeholder ?? "搜索空间、动态笔记正文、记忆、裁决、承诺或协作者…"}
            aria-label="搜索命令或实体"
            className="palette-input min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink-3"
          />
          {p.searching && (
            <span className="shrink-0 text-micro text-ink-3">搜索中…</span>
          )}
          {p.query && (
            <Tooltip content="清空搜索">
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => p.onQueryChange("")}
                className="flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink max-sm:size-10"
              >
                <X size={13.5} />
              </button>
            </Tooltip>
          )}
          <kbd className="rounded-badge bg-page px-1.5 py-0.5 font-mono text-micro text-ink-3 shadow-keycap">
            ESC
          </kbd>
        </div>

        <Command.List className="max-h-[340px] overflow-y-auto bg-surface p-1.5">
          <Command.Empty>
            <div className="flex flex-col items-center gap-1 py-4 text-center">
              <EmptyStateIllustration kind="no-results" compact label={emptyMessage} />
              <span className="text-ui text-ink-3">{emptyMessage}</span>
            </div>
          </Command.Empty>

          {visibleGroups.map((group) => (
            <Command.Group key={group.id ?? group.heading} heading={group.heading}>
              {group.items.map((item) => {
                const detail =
                  item.subtitle && item.meta
                    ? `${item.subtitle} · ${item.meta}`
                    : (item.subtitle ?? item.meta);
                return (
                  <Command.Item
                    key={item.id}
                    value={item.id}
                    disabled={item.disabled}
                    onSelect={() => {
                      item.onSelect();
                      if (closeOnSelect) p.onClose();
                    }}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">
                      {item.label}
                    </span>
                    {detail && (
                      <span className="max-w-[180px] truncate text-meta text-ink-3">
                        {detail}
                      </span>
                    )}
                    {item.shortcut && (
                      <kbd className="shrink-0 rounded-badge bg-page px-1.5 py-0.5 font-mono text-micro text-ink-3 shadow-keycap">
                        {item.shortcut}
                      </kbd>
                    )}
                  </Command.Item>
                );
              })}
            </Command.Group>
          ))}
        </Command.List>

        {p.footerHint && (
          <div className="flex items-center justify-between border-t border-line-soft bg-surface px-4 py-2 text-micro text-ink-3">
            {p.footerHint}
          </div>
        )}
      </Command>
    </OverlayModal>
  );
}
