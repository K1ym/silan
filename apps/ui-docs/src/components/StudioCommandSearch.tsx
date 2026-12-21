import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Hotkey } from "@silan/ui/core";
import { Columns, Compass, Plug, SlidersHorizontal } from "@silan/ui/icons";
import { CommandPaletteView, type CommandPaletteGroup } from "@silan/ui/workspace";

export interface StudioSearchTarget {
  id: string;
  group: "组件" | "交互体验" | "开源试验" | "工作台操作";
  label: string;
  subtitle: string;
  keywords?: readonly string[];
  onSelect: () => void;
}

export interface StudioCommandSearchProps {
  open: boolean;
  onClose: () => void;
  targets: readonly StudioSearchTarget[];
}

const GROUP_ORDER: readonly StudioSearchTarget["group"][] = [
  "组件",
  "交互体验",
  "开源试验",
  "工作台操作",
];

function renderGroupIcon(group: StudioSearchTarget["group"]): ReactNode {
  switch (group) {
    case "组件":
      return <Columns size={15} className="shrink-0 text-ink-3" />;
    case "交互体验":
      return <Compass size={15} className="shrink-0 text-ink-3" />;
    case "开源试验":
      return <Plug size={15} className="shrink-0 text-ink-3" />;
    case "工作台操作":
      return <SlidersHorizontal size={15} className="shrink-0 text-ink-3" />;
  }
}

export function StudioCommandSearch({
  open,
  onClose,
  targets,
}: StudioCommandSearchProps) {
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState("");

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveValue("");
    }
  }, [open]);

  const { groups, renderedIds, totalMatches } = useMemo(() => {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const matched =
      tokens.length === 0
        ? targets
        : targets.filter((target) => {
            const haystack = [
              target.label,
              target.subtitle,
              target.group,
              ...(target.keywords ?? []),
            ]
              .join(" ")
              .toLowerCase();
            return tokens.every((token) => haystack.includes(token));
          });

    const grouped: CommandPaletteGroup[] = [];
    const ids: string[] = [];

    for (const groupName of GROUP_ORDER) {
      const items = matched
        .filter((target) => target.group === groupName)
        .map((target) => {
          ids.push(target.id);
          return {
            id: target.id,
            label: target.label,
            subtitle: target.subtitle,
            icon: renderGroupIcon(target.group),
            onSelect: () => {
              target.onSelect();
              onClose();
            },
          };
        });

      if (items.length > 0) {
        grouped.push({
          id: groupName,
          heading: `${groupName} · ${items.length}`,
          items,
        });
      }
    }

    return {
      groups: grouped,
      renderedIds: ids,
      totalMatches: matched.length,
    };
  }, [targets, query, onClose]);

  const resolvedActiveValue = renderedIds.includes(activeValue)
    ? activeValue
    : (renderedIds[0] ?? "");

  return (
    <CommandPaletteView
      open={open}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        setActiveValue("");
      }}
      groups={groups}
      activeValue={resolvedActiveValue}
      onActiveValueChange={setActiveValue}
      onClose={onClose}
      closeOnSelect={false}
      label="Silan UI Studio 全局命令检索"
      placeholder="检索组件、交互体验、开源试验或工作台操作…"
      emptyMessage={
        query.trim()
          ? `未找到与「${query.trim()}」匹配的条目`
          : "暂无可检索条目"
      }
      footerHint={
        <>
          <span className="font-mono text-micro text-ink-3">
            {totalMatches} / {targets.length} 项
          </span>
          <span className="inline-flex items-center gap-2.5 text-micro text-ink-3">
            <span className="inline-flex items-center gap-1">
              <Hotkey keys={["↑", "↓"]} size="xs" />
              <span>选择</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Hotkey keys="↵" size="xs" />
              <span>跳转</span>
            </span>
          </span>
        </>
      }
    />
  );
}
