import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useIsHydrated } from "@base-ui/utils/hydration";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import {
  DragOverlay,
  defaultDropAnimationSideEffects,
  type DraggableAttributes,
  type DraggableSyntheticListeners,
  type DropAnimation,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
  verticalListSortingStrategy,
  type AnimateLayoutChanges,
  defaultAnimateLayoutChanges,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { cn } from "../../lib/utils.ts";
import {
  BOARD_NAME,
  COLUMN_HANDLE_NAME,
  COLUMN_NAME,
  ITEM_HANDLE_NAME,
  ITEM_NAME,
  OVERLAY_NAME,
  getPrefersReducedMotion,
  useKanbanContext,
} from "./kanban-core.tsx";

const KanbanBoardContext = React.createContext<boolean>(false);

export interface KanbanBoardProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  children: React.ReactNode;
}

export function KanbanBoard({ className, render, ...props }: KanbanBoardProps) {
  const context = useKanbanContext(BOARD_NAME);

  const columns = React.useMemo(() => {
    return Object.keys(context.items);
  }, [context.items]);

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        "aria-orientation": context.orientation,
        className: cn(
          "flex size-full gap-4",
          context.orientation === "horizontal" ? "flex-row" : "flex-col",
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "kanban-board",
      orientation: context.orientation,
    },
  });

  return (
    <KanbanBoardContext.Provider value={true}>
      <SortableContext
        items={columns}
        strategy={
          context.orientation === "horizontal"
            ? horizontalListSortingStrategy
            : verticalListSortingStrategy
        }
      >
        {element}
      </SortableContext>
    </KanbanBoardContext.Provider>
  );
}

interface KanbanColumnContextValue {
  id: string;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners | undefined;
  setActivatorNodeRef: (node: HTMLElement | null) => void;
  isDragging?: boolean;
  disabled?: boolean;
}

const KanbanColumnContext =
  React.createContext<KanbanColumnContextValue | null>(null);

function useKanbanColumnContext(consumerName: string) {
  const context = React.useContext(KanbanColumnContext);
  if (!context) {
    throw new Error(
      `\`${consumerName}\` must be used within \`${COLUMN_NAME}\``,
    );
  }
  return context;
}

const animateLayoutChanges: AnimateLayoutChanges = (args) =>
  defaultAnimateLayoutChanges({ ...args, wasDragging: true });

export interface KanbanColumnProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  value: UniqueIdentifier;
  children: React.ReactNode;
  asHandle?: boolean;
  disabled?: boolean;
}

export function KanbanColumn({
  value,
  asHandle,
  disabled,
  className,
  style,
  render,
  ref,
  id: idProp,
  ...props
}: KanbanColumnProps) {
  const instanceId = React.useId();
  const id = idProp ?? instanceId;
  const context = useKanbanContext(COLUMN_NAME);
  const inBoard = React.useContext(KanbanBoardContext);
  const inOverlay = React.useContext(KanbanOverlayContext);

  if (!inBoard && !inOverlay) {
    throw new Error(
      `\`${COLUMN_NAME}\` must be used within \`${BOARD_NAME}\` or \`${OVERLAY_NAME}\``,
    );
  }

  if (value === "") {
    throw new Error(`\`${COLUMN_NAME}\` value cannot be an empty string`);
  }

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: String(value),
    disabled,
    animateLayoutChanges,
  });

  const onNodeRefChange = React.useCallback(
    (node: HTMLElement | null) => {
      setNodeRef(node);
    },
    [setNodeRef],
  );

  const composedRef = useMergedRefs(ref, onNodeRefChange);

  const composedStyle = React.useMemo<React.CSSProperties>(() => {
    return {
      transform: CSS.Transform.toString(transform),
      transition,
      ...style,
    };
  }, [transform, transition, style]);

  const items = React.useMemo(() => {
    const columnItems = context.items[value] ?? [];
    return columnItems.map((item) => context.getItemValue(item));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- whole context would recompute items whenever activeId changes
  }, [context.items, value, context.getItemValue]);

  const columnContext = React.useMemo<KanbanColumnContextValue>(
    () => ({
      id,
      attributes,
      listeners,
      setActivatorNodeRef,
      isDragging,
      disabled,
    }),
    [id, attributes, listeners, setActivatorNodeRef, isDragging, disabled],
  );

  const handleProps =
    asHandle && !disabled ? { ...attributes, ...listeners } : undefined;

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        id,
        ref: composedRef,
        style: composedStyle,
        className: cn(
          "flex size-full flex-col gap-1.5 rounded-lg border bg-muted p-2.5 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:bg-card",
          {
            "touch-none select-none": asHandle,
            "cursor-default": context.flatCursor,
            "data-dragging:cursor-grabbing": !context.flatCursor,
            "cursor-grab": !isDragging && asHandle && !context.flatCursor,
            "opacity-50": isDragging,
            "pointer-events-none opacity-50": disabled,
          },
          className,
        ),
      },
      props,
      handleProps,
    ),
    render,
    state: {
      slot: "kanban-column",
      disabled: !!disabled,
      dragging: isDragging,
    },
  });

  return (
    <KanbanColumnContext.Provider value={columnContext}>
      <SortableContext items={items} strategy={context.strategy}>
        {element}
      </SortableContext>
    </KanbanColumnContext.Provider>
  );
}

export interface KanbanColumnHandleProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function KanbanColumnHandle({
  disabled,
  className,
  render,
  ref,
  ...props
}: KanbanColumnHandleProps) {
  const context = useKanbanContext(COLUMN_NAME);
  const columnContext = useKanbanColumnContext(COLUMN_HANDLE_NAME);

  const isDisabled = disabled ?? columnContext.disabled;

  const { setActivatorNodeRef } = columnContext;

  const onActivatorNodeRef = React.useCallback(
    (node: HTMLElement | null) => {
      if (isDisabled) return;
      setActivatorNodeRef(node);
    },
    [isDisabled, setActivatorNodeRef],
  );

  const composedRef = useMergedRefs(ref, onActivatorNodeRef);

  const handleProps = isDisabled
    ? undefined
    : { ...columnContext.attributes, ...columnContext.listeners };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        type: "button",
        "aria-controls": columnContext.id,
        ref: composedRef,
        disabled: isDisabled,
        className: cn(
          "select-none disabled:pointer-events-none disabled:opacity-50",
          context.flatCursor
            ? "cursor-default"
            : "cursor-grab data-dragging:cursor-grabbing",
          className,
        ),
      },
      props,
      handleProps,
    ),
    render,
    state: {
      slot: "kanban-column-handle",
      disabled: !!isDisabled,
      dragging: !!columnContext.isDragging,
    },
  });
}

interface KanbanItemContextValue {
  id: string;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners | undefined;
  setActivatorNodeRef: (node: HTMLElement | null) => void;
  isDragging?: boolean;
  disabled?: boolean;
}

const KanbanItemContext = React.createContext<KanbanItemContextValue | null>(
  null,
);

function useKanbanItemContext(consumerName: string) {
  const context = React.useContext(KanbanItemContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ITEM_NAME}\``);
  }
  return context;
}

export interface KanbanItemProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  value: UniqueIdentifier;
  asHandle?: boolean;
  disabled?: boolean;
}

export function KanbanItem({
  value,
  style,
  asHandle,
  disabled,
  className,
  render,
  ref,
  id: idProp,
  ...props
}: KanbanItemProps) {
  const instanceId = React.useId();
  const id = idProp ?? instanceId;
  const context = useKanbanContext(ITEM_NAME);
  const inBoard = React.useContext(KanbanBoardContext);
  const inOverlay = React.useContext(KanbanOverlayContext);

  if (!inBoard && !inOverlay) {
    throw new Error(`\`${ITEM_NAME}\` must be used within \`${BOARD_NAME}\``);
  }

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: value, disabled });

  if (value === "") {
    throw new Error(`\`${ITEM_NAME}\` value cannot be an empty string`);
  }

  // Kept stable so React doesn't detach and reattach dnd-kit's node ref on
  // every render, which retriggers droppable measuring during a drag.
  const onNodeRef = React.useCallback(
    (node: HTMLElement | null) => {
      setNodeRef(node);
    },
    [setNodeRef],
  );

  const composedRef = useMergedRefs(ref, onNodeRef);

  const composedStyle = React.useMemo<React.CSSProperties>(() => {
    return {
      transform: CSS.Transform.toString(transform),
      transition,
      ...style,
    };
  }, [transform, transition, style]);

  const itemContext = React.useMemo<KanbanItemContextValue>(
    () => ({
      id,
      attributes,
      listeners,
      setActivatorNodeRef,
      isDragging,
      disabled,
    }),
    [id, attributes, listeners, setActivatorNodeRef, isDragging, disabled],
  );

  const handleProps =
    asHandle && !disabled ? { ...attributes, ...listeners } : undefined;

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        id,
        ref: composedRef,
        style: composedStyle,
        className: cn(
          "focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-hidden",
          {
            "touch-none select-none": asHandle,
            "cursor-default": context.flatCursor,
            "data-dragging:cursor-grabbing": !context.flatCursor,
            "cursor-grab": !isDragging && asHandle && !context.flatCursor,
            "opacity-50": isDragging,
            "pointer-events-none opacity-50": disabled,
          },
          className,
        ),
      },
      props,
      handleProps,
    ),
    render,
    state: {
      slot: "kanban-item",
      disabled: !!disabled,
      dragging: isDragging,
    },
  });

  return (
    <KanbanItemContext.Provider value={itemContext}>
      {element}
    </KanbanItemContext.Provider>
  );
}

export interface KanbanItemHandleProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function KanbanItemHandle({
  disabled,
  className,
  render,
  ref,
  ...props
}: KanbanItemHandleProps) {
  const context = useKanbanContext(ITEM_HANDLE_NAME);
  const itemContext = useKanbanItemContext(ITEM_HANDLE_NAME);

  const isDisabled = disabled ?? itemContext.disabled;

  const { setActivatorNodeRef } = itemContext;

  const onActivatorNodeRef = React.useCallback(
    (node: HTMLElement | null) => {
      if (isDisabled) return;
      setActivatorNodeRef(node);
    },
    [isDisabled, setActivatorNodeRef],
  );

  const composedRef = useMergedRefs(ref, onActivatorNodeRef);

  const handleProps = isDisabled
    ? undefined
    : { ...itemContext.attributes, ...itemContext.listeners };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        type: "button",
        "aria-controls": itemContext.id,
        ref: composedRef,
        disabled: isDisabled,
        className: cn(
          "select-none disabled:pointer-events-none disabled:opacity-50",
          context.flatCursor
            ? "cursor-default"
            : "cursor-grab data-dragging:cursor-grabbing",
          className,
        ),
      },
      props,
      handleProps,
    ),
    render,
    state: {
      slot: "kanban-item-handle",
      disabled: !!isDisabled,
      dragging: !!itemContext.isDragging,
    },
  });
}

const KanbanOverlayContext = React.createContext(false);

const dropAnimation: DropAnimation = {
  sideEffects: defaultDropAnimationSideEffects({
    styles: {
      active: {
        opacity: "0.4",
      },
    },
  }),
};

export interface KanbanOverlayProps extends Omit<
  React.ComponentProps<typeof DragOverlay>,
  "children"
> {
  container?: Element | DocumentFragment | null;
  children?:
    | React.ReactNode
    | ((params: {
        value: UniqueIdentifier;
        variant: "column" | "item";
      }) => React.ReactNode);
}

export function KanbanOverlay({
  container: containerProp,
  children,
  ...props
}: KanbanOverlayProps) {
  const context = useKanbanContext(OVERLAY_NAME);

  const mounted = useIsHydrated();

  const container =
    containerProp ?? (mounted && typeof document !== "undefined" ? document.body : null);

  if (!container) return null;

  const variant =
    context.activeId && context.activeId in context.items ? "column" : "item";

  return ReactDOM.createPortal(
    <DragOverlay
      dropAnimation={getPrefersReducedMotion() ? null : dropAnimation}
      modifiers={context.modifiers}
      className={cn(!context.flatCursor && "cursor-grabbing")}
      {...props}
    >
      <KanbanOverlayContext.Provider value={true}>
        {context.activeId && children
          ? typeof children === "function"
            ? children({
                value: context.activeId,
                variant,
              })
            : children
          : null}
      </KanbanOverlayContext.Provider>
    </DragOverlay>,
    container,
  );
}

