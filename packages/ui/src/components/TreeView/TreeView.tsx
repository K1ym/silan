import { ChevronRight, FileText, Folder, MoreHorizontal, Plus } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";

export interface TreeNode {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly badge?: string;
  readonly children?: readonly TreeNode[];
}

export interface TreeViewProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> {
  nodes: readonly TreeNode[];
  selectedId?: string;
  defaultSelectedId?: string;
  onSelect?: (id: string) => void;
  expandedIds?: readonly string[];
  defaultExpandedIds?: readonly string[];
  onExpandedChange?: (ids: string[]) => void;
  onAddChild?: (parentId: string) => void;
  onMoreAction?: (nodeId: string) => void;
  "aria-label"?: string;
}

export function TreeView({
  nodes,
  selectedId: controlledSelected,
  defaultSelectedId,
  onSelect,
  expandedIds: controlledExpanded,
  defaultExpandedIds = [],
  onExpandedChange,
  onAddChild,
  onMoreAction,
  "aria-label": ariaLabel = "空间目录树",
  className,
  ...rest
}: TreeViewProps) {
  const [uncontrolledSelected, setUncontrolledSelected] = useState<string | undefined>(defaultSelectedId);
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState<string[]>([...defaultExpandedIds]);

  const activeId = controlledSelected !== undefined ? controlledSelected : uncontrolledSelected;
  const expanded = controlledExpanded !== undefined ? controlledExpanded : uncontrolledExpanded;

  const selectNode = (id: string) => {
    if (controlledSelected === undefined) setUncontrolledSelected(id);
    onSelect?.(id);
  };

  const toggleExpand = (id: string) => {
    const next = expanded.includes(id)
      ? expanded.filter((item) => item !== id)
      : [...expanded, id];
    if (controlledExpanded === undefined) setUncontrolledExpanded(next);
    onExpandedChange?.(next);
  };

  const renderNodes = (list: readonly TreeNode[], depth: number): ReactNode => (
    <ul
      role={depth === 0 ? "tree" : "group"}
      aria-label={depth === 0 ? ariaLabel : undefined}
      className="m-0 flex list-none flex-col gap-0.5 p-0"
    >
      {list.map((node) => {
        const hasChildren = Boolean(node.children && node.children.length > 0);
        const isExpanded = hasChildren && expanded.includes(node.id);
        const isSelected = activeId === node.id;

        return (
          <li key={node.id} role="treeitem" aria-expanded={hasChildren ? isExpanded : undefined} aria-selected={isSelected}>
            <div
              data-slot="tree-row"
              data-active={isSelected ? "true" : undefined}
              style={{ paddingLeft: `${depth * 14 + 6}px` }}
              className={cn(
                "group/tree flex h-8 items-center gap-1 rounded-[7px] pr-1.5 text-[13px] transition-colors",
                isSelected
                  ? "bg-fill-active font-medium text-foreground"
                  : "font-normal text-foreground/85 hover:bg-accent/55 hover:text-foreground",
              )}
            >
              <button
                type="button"
                aria-label={hasChildren ? (isExpanded ? `收起 ${node.label}` : `展开 ${node.label}`) : undefined}
                tabIndex={hasChildren ? 0 : -1}
                onClick={(e) => {
                  e.stopPropagation();
                  if (hasChildren) toggleExpand(node.id);
                }}
                className={cn(
                  "inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground transition-colors",
                  hasChildren ? "cursor-pointer hover:bg-accent hover:text-foreground" : "pointer-events-none opacity-0",
                )}
              >
                <ChevronRight
                  className={cn("size-3.5 transition-transform duration-150", isExpanded && "rotate-90")}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                onClick={() => selectNode(node.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 text-left outline-none focus-visible:underline"
              >
                <span className={cn("inline-flex shrink-0", isSelected ? "text-foreground" : "text-muted-foreground")}>
                  {node.icon ?? (hasChildren ? <Folder className="size-3.5" aria-hidden="true" /> : <FileText className="size-3.5" aria-hidden="true" />)}
                </span>
                <span className="truncate">{node.label}</span>
              </button>

              {node.badge ? (
                <span
                  data-slot="tree-badge"
                  className={cn(
                    "shrink-0 pr-1 font-mono text-[11px] tabular-nums text-muted-foreground",
                    (onAddChild || onMoreAction) &&
                      "group-hover/tree:hidden group-focus-within/tree:hidden",
                  )}
                >
                  {node.badge}
                </span>
              ) : null}

              {onAddChild || onMoreAction ? (
                <div className="hidden shrink-0 items-center gap-0.5 group-hover/tree:flex group-focus-within/tree:flex">
                  {onAddChild ? (
                    <button
                      type="button"
                      aria-label={`在 ${node.label} 下新建子页`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddChild(node.id);
                      }}
                      className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                  {onMoreAction ? (
                    <button
                      type="button"
                      aria-label={`${node.label} 更多操作`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoreAction(node.id);
                      }}
                      className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <MoreHorizontal className="size-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {hasChildren && isExpanded && node.children ? renderNodes(node.children, depth + 1) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div data-slot="tree-view" className={cn("w-full select-none", className)} {...rest}>
      {renderNodes(nodes, 0)}
    </div>
  );
}
