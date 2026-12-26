import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useControlled } from "@base-ui/utils/useControlled";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import { useStableCallback } from "@base-ui/utils/useStableCallback";
import { useTimeout } from "@base-ui/utils/useTimeout";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import { cn } from "../../lib/utils.ts";
import * as React from "react";

import { VisuallyHiddenInput } from "./visually-hidden-input.tsx";
import { useDirection } from "@base-ui/react/direction-provider";

const ROOT_NAME = "Editable";
const LABEL_NAME = "EditableLabel";
const AREA_NAME = "EditableArea";
const PREVIEW_NAME = "EditablePreview";
export const INPUT_NAME = "EditableInput";
export const TRIGGER_NAME = "EditableTrigger";
export const TOOLBAR_NAME = "EditableToolbar";
export const CANCEL_NAME = "EditableCancel";
export const SUBMIT_NAME = "EditableSubmit";

type Direction = "ltr" | "rtl";

type RootElement = HTMLDivElement;
type PreviewElement = HTMLDivElement;
type SubmitElement = HTMLButtonElement;
type InputElement = HTMLInputElement;

export function isEditableControl(
  root: RootElement | null,
  target: EventTarget | null,
) {
  return (
    target instanceof HTMLElement &&
    Boolean(root?.contains(target)) &&
    Boolean(
      target.closest(`[data-slot="editable-input"]`) ||
      target.closest(`[data-slot="editable-trigger"]`) ||
      target.closest(`[data-slot="editable-cancel"]`) ||
      target.closest(`[data-slot="editable-submit"]`),
    )
  );
}

export function createSyntheticKeyboardEvent(
  target: InputElement,
  nativeEvent: KeyboardEvent,
): React.KeyboardEvent<InputElement> {
  let propagationStopped = false;

  return {
    nativeEvent,
    currentTarget: target,
    target,
    bubbles: nativeEvent.bubbles,
    cancelable: nativeEvent.cancelable,
    get defaultPrevented() {
      return nativeEvent.defaultPrevented;
    },
    eventPhase: nativeEvent.eventPhase,
    isTrusted: nativeEvent.isTrusted,
    preventDefault() {
      nativeEvent.preventDefault();
    },
    isDefaultPrevented() {
      return nativeEvent.defaultPrevented;
    },
    stopPropagation() {
      propagationStopped = true;
      nativeEvent.stopPropagation();
    },
    isPropagationStopped() {
      return propagationStopped;
    },
    persist() {},
    timeStamp: nativeEvent.timeStamp,
    type: nativeEvent.type,
    detail: nativeEvent.detail,
    view: (nativeEvent.view ??
      target.ownerDocument.defaultView) as unknown as React.AbstractView,
    altKey: nativeEvent.altKey,
    charCode: nativeEvent.charCode,
    ctrlKey: nativeEvent.ctrlKey,
    code: nativeEvent.code,
    getModifierState: (key) => nativeEvent.getModifierState(key),
    key: nativeEvent.key,
    keyCode: nativeEvent.keyCode,
    locale: "",
    location: nativeEvent.location,
    metaKey: nativeEvent.metaKey,
    repeat: nativeEvent.repeat,
    shiftKey: nativeEvent.shiftKey,
    which: nativeEvent.which,
  };
}

interface StoreState {
  value: string;
  editing: boolean;
}

interface StoreContextValue {
  state: StoreState;
  setValue: (value: string) => void;
  setEditing: (editing: boolean) => void;
}

const StoreContext = React.createContext<StoreContextValue | null>(null);

export function useStoreContext(consumerName: string) {
  const context = React.useContext(StoreContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export function useEditable<T>(selector: (state: StoreState) => T): T {
  return selector(useStoreContext("useEditable").state);
}

interface EditableContextValue {
  rootId: string;
  inputId: string;
  labelId: string;
  rootRef: React.RefObject<RootElement | null>;
  previewRef: React.RefObject<PreviewElement | null>;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  skipNextFocusTriggerRef: React.RefObject<boolean>;
  defaultValue: string;
  onCancel: (options?: { restoreFocus?: boolean }) => void;
  onEdit: () => void;
  onSubmit: (value: string, options?: { restoreFocus?: boolean }) => void;
  onEnterKeyDown?: (event: KeyboardEvent) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  dir?: Direction;
  maxLength?: number;
  placeholder?: string;
  triggerMode: "click" | "dblclick" | "focus";
  autosize: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  invalid?: boolean;
}

const EditableContext = React.createContext<EditableContextValue | null>(null);

export function useEditableContext(consumerName: string) {
  const context = React.useContext(EditableContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export interface EditableProps extends Omit<
  React.ComponentProps<"div"> & useRender.ComponentProps<"div">,
  "onSubmit"
> {
  id?: string;
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  defaultEditing?: boolean;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onCancel?: () => void;
  onEdit?: () => void;
  onSubmit?: (value: string) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onEnterKeyDown?: (event: KeyboardEvent) => void;
  dir?: Direction;
  maxLength?: number;
  name?: string;
  placeholder?: string;
  triggerMode?: EditableContextValue["triggerMode"];
  autosize?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  invalid?: boolean;
}

export function Editable({
  value: valueProp,
  defaultValue = "",
  defaultEditing,
  editing: editingProp,
  onValueChange,
  onEditingChange,
  onCancel: onCancelProp,
  onEdit: onEditProp,
  onSubmit: onSubmitProp,
  onEscapeKeyDown,
  onEnterKeyDown,
  dir: dirProp,
  maxLength,
  name,
  placeholder,
  triggerMode = "click",
  render,
  autosize = false,
  disabled,
  required,
  readOnly,
  invalid,
  className,
  id,
  ref,
  ...props
}: EditableProps) {
  const instanceId = React.useId();
  const rootId = id ?? instanceId;

  const inputId = React.useId();
  const labelId = React.useId();

  const contextDir = useDirection();
  const dir = dirProp ?? contextDir;

  const previousValueRef = React.useRef(valueProp ?? defaultValue);
  const rootRef = React.useRef<RootElement>(null);
  const previewRef = React.useRef<PreviewElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const restoreFocusRef = React.useRef(false);
  const skipNextFocusTriggerRef = React.useRef(false);
  const clearRestoreFocusTimeout = useTimeout();

  const [formTrigger, setFormTrigger] = React.useState<RootElement | null>(
    null,
  );
  const composedRef = useMergedRefs(ref, rootRef, (node) =>
    setFormTrigger(node),
  );
  const isFormControl = formTrigger ? !!formTrigger.closest("form") : true;

  const [value, setValueState] = useControlled({
    controlled: valueProp,
    default: defaultValue,
    name: ROOT_NAME,
    state: "value",
  });
  const [editing, setEditingState] = useControlled({
    controlled: editingProp,
    default: defaultEditing ?? false,
    name: ROOT_NAME,
    state: "editing",
  });

  const propsRef = useValueAsRef({
    onCancel: onCancelProp,
    onEdit: onEditProp,
    onSubmit: onSubmitProp,
  });

  const setValue = useStableCallback((nextValue: string) => {
    if (nextValue === value) return;
    onValueChange?.(nextValue);
    setValueState(nextValue);
  });

  const setEditing = useStableCallback((nextEditing: boolean) => {
    if (nextEditing === editing) return;
    if (nextEditing) previousValueRef.current = value;
    onEditingChange?.(nextEditing);
    setEditingState(nextEditing);
  });

  const storeContextValue = React.useMemo<StoreContextValue>(
    () => ({ state: { value, editing }, setValue, setEditing }),
    [value, editing, setValue, setEditing],
  );

  const scheduleRestoreFocus = React.useCallback(
    (shouldRestore: boolean) => {
      restoreFocusRef.current = shouldRestore;
      if (shouldRestore) {
        clearRestoreFocusTimeout.start(0, () => {
          restoreFocusRef.current = false;
        });
      } else {
        clearRestoreFocusTimeout.clear();
      }
    },
    [clearRestoreFocusTimeout],
  );

  const onCancel = React.useCallback(
    (options?: { restoreFocus?: boolean }) => {
      scheduleRestoreFocus(Boolean(options?.restoreFocus));
      setValue(previousValueRef.current);
      setEditing(false);
      propsRef.current.onCancel?.();
    },
    [scheduleRestoreFocus, setValue, setEditing, propsRef],
  );

  const onEdit = React.useCallback(() => {
    setEditing(true);
    propsRef.current.onEdit?.();
  }, [setEditing, propsRef]);

  const onSubmit = React.useCallback(
    (newValue: string, options?: { restoreFocus?: boolean }) => {
      scheduleRestoreFocus(Boolean(options?.restoreFocus));
      setValue(newValue);
      setEditing(false);
      if (newValue === previousValueRef.current) return;
      propsRef.current.onSubmit?.(newValue);
    },
    [scheduleRestoreFocus, setValue, setEditing, propsRef],
  );

  useIsoLayoutEffect(() => {
    if (editing) {
      restoreFocusRef.current = false;
      clearRestoreFocusTimeout.clear();
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    clearRestoreFocusTimeout.clear();

    const target = previewRef.current ?? triggerRef.current;
    if (!target) return;

    skipNextFocusTriggerRef.current = true;
    target.focus();
    skipNextFocusTriggerRef.current = false;
  }, [editing, clearRestoreFocusTimeout]);

  const contextValue = React.useMemo<EditableContextValue>(
    () => ({
      rootId,
      inputId,
      labelId,
      rootRef,
      previewRef,
      triggerRef,
      skipNextFocusTriggerRef,
      defaultValue,
      onSubmit,
      onEdit,
      onCancel,
      onEscapeKeyDown,
      onEnterKeyDown,
      dir,
      maxLength,
      placeholder,
      triggerMode,
      autosize,
      disabled,
      readOnly,
      required,
      invalid,
    }),
    [
      rootId,
      inputId,
      labelId,
      defaultValue,
      onSubmit,
      onCancel,
      onEdit,
      onEscapeKeyDown,
      onEnterKeyDown,
      dir,
      maxLength,
      placeholder,
      triggerMode,
      autosize,
      disabled,
      required,
      readOnly,
      invalid,
    ],
  );

  const element = useRender({
    defaultTagName: "div",
    ref: composedRef,
    props: mergeProps<"div">(
      {
        id,
        className: cn("flex min-w-0 flex-col gap-1.5", className),
      },
      props,
    ),
    render,
    state: {
      slot: "editable",
    },
  });

  return (
    <StoreContext.Provider value={storeContextValue}>
      <EditableContext.Provider value={contextValue}>
        {element}
        {isFormControl && (
          <VisuallyHiddenInput
            type="hidden"
            control={formTrigger}
            name={name}
            value={value}
            disabled={disabled}
            readOnly={readOnly}
            required={required}
          />
        )}
      </EditableContext.Provider>
    </StoreContext.Provider>
  );
}

export interface EditableLabelProps
  extends React.ComponentProps<"label">, useRender.ComponentProps<"label"> {}

export function EditableLabel({
  className,
  children,
  render,
  ref,
  ...props
}: EditableLabelProps) {
  const context = useEditableContext(LABEL_NAME);

  return useRender({
    defaultTagName: "label",
    ref,
    props: mergeProps<"label">(
      {
        id: context.labelId,
        htmlFor: context.inputId,
        className: cn("text-sm leading-none font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70 data-required:after:ml-0.5 data-required:after:text-destructive data-required:after:content-['*']", className),
        children,
      },
      props,
    ),
    render,
    state: {
      slot: "editable-label",
      disabled: context.disabled,
      invalid: context.invalid,
      required: context.required,
    },
  });
}

export interface EditableAreaProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {}

export function EditableArea({ className, render, ref, ...props }: EditableAreaProps) {
  const context = useEditableContext(AREA_NAME);
  const editing = useEditable((state) => state.editing);

  return useRender({
    defaultTagName: "div",
    ref,
    props: mergeProps<"div">(
      {
        role: "group",
        dir: context.dir,
        className: cn("relative inline-block min-w-0 data-disabled:cursor-not-allowed data-disabled:opacity-50", className),
      },
      props,
    ),
    render,
    state: {
      slot: "editable-area",
      disabled: context.disabled,
      editing: editing,
    },
  });
}

export interface EditablePreviewProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {}

export function EditablePreview({
  onClick: onClickProp,
  onDoubleClick: onDoubleClickProp,
  onFocus: onFocusProp,
  onKeyDown: onKeyDownProp,
  className,
  children,
  render,
  ref,
  ...props
}: EditablePreviewProps) {
  const context = useEditableContext(PREVIEW_NAME);
  const value = useEditable((state) => state.value);
  const editing = useEditable((state) => state.editing);
  const composedRef = useMergedRefs(ref, context.previewRef);

  const propsRef = useValueAsRef({
    onClick: onClickProp,
    onDoubleClick: onDoubleClickProp,
    onFocus: onFocusProp,
    onKeyDown: onKeyDownProp,
  });

  const onTrigger = React.useCallback(() => {
    if (context.disabled || context.readOnly) return;
    context.onEdit();
  }, [context]);

  const onClick = React.useCallback(
    (event: React.MouseEvent<PreviewElement>) => {
      propsRef.current.onClick?.(event);
      if (event.defaultPrevented || context.triggerMode !== "click") return;

      onTrigger();
    },
    [propsRef, onTrigger, context.triggerMode],
  );

  const onDoubleClick = React.useCallback(
    (event: React.MouseEvent<PreviewElement>) => {
      propsRef.current.onDoubleClick?.(event);
      if (event.defaultPrevented || context.triggerMode !== "dblclick") return;

      onTrigger();
    },
    [propsRef, onTrigger, context.triggerMode],
  );

  const onFocus = React.useCallback(
    (event: React.FocusEvent<PreviewElement>) => {
      propsRef.current.onFocus?.(event);
      if (
        event.defaultPrevented ||
        context.skipNextFocusTriggerRef.current ||
        context.triggerMode !== "focus"
      ) {
        return;
      }

      onTrigger();
    },
    [propsRef, onTrigger, context.skipNextFocusTriggerRef, context.triggerMode],
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<PreviewElement>) => {
      propsRef.current.onKeyDown?.(event);
      if (event.defaultPrevented) return;

      if (event.key === "Enter") {
        const nativeEvent = event.nativeEvent;
        if (context.onEnterKeyDown) {
          context.onEnterKeyDown(nativeEvent);
          if (nativeEvent.defaultPrevented) return;
        }
        onTrigger();
      }
    },
    [propsRef, onTrigger, context],
  );

  const element = useRender({
    defaultTagName: "div",
    ref: composedRef,
    props: {
      ...mergeProps<"div">(
        {
          role: "button",
          tabIndex: context.disabled || context.readOnly ? undefined : 0,
          className: cn("cursor-text truncate rounded-md border border-transparent py-1 text-base focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden data-empty:text-muted-foreground data-readonly:cursor-default md:text-sm data-disabled:cursor-not-allowed data-disabled:opacity-50", className),
          children: children ?? (value || context.placeholder),
        },
        props,
      ),
      onClick,
      onDoubleClick,
      onFocus,
      onKeyDown,
    },
    render,
    state: {
      slot: "editable-preview",
      disabled: context.disabled,
      readonly: context.readOnly,
      empty: !value,
    },
  });

  if (editing || context.readOnly) return null;

  return element;
}

