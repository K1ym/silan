import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import * as React from "react";
import { cn } from "../../lib/utils.ts";
import {
  CANCEL_NAME,
  INPUT_NAME,
  SUBMIT_NAME,
  TOOLBAR_NAME,
  TRIGGER_NAME,
  createSyntheticKeyboardEvent,
  isEditableControl,
  useEditable,
  useEditableContext,
  useStoreContext,
} from "./editable-core.tsx";

type InputElement = HTMLInputElement;
type SubmitElement = HTMLButtonElement;

export interface EditableInputProps
  extends React.ComponentProps<"input">, useRender.ComponentProps<"input"> {
  maxLength?: number;
}

export function EditableInput({
  onBlur: onBlurProp,
  onChange: onChangeProp,
  onKeyDown: onKeyDownProp,
  className,
  disabled,
  readOnly,
  required,
  maxLength,
  render,
  ref,
  ...props
}: EditableInputProps) {
  const context = useEditableContext(INPUT_NAME);
  const store = useStoreContext(INPUT_NAME);
  const value = useEditable((state) => state.value);
  const editing = useEditable((state) => state.editing);
  const inputRef = React.useRef<InputElement>(null);
  const composedRef = useMergedRefs(ref, inputRef);

  const propsRef = useValueAsRef({
    onBlur: onBlurProp,
    onChange: onChangeProp,
    onKeyDown: onKeyDownProp,
  });

  const isDisabled = disabled || context.disabled;
  const isReadOnly = readOnly || context.readOnly;
  const isRequired = required || context.required;

  const onAutosize = React.useCallback(
    (target: HTMLInputElement | HTMLTextAreaElement) => {
      if (!context.autosize) return;

      if (target instanceof HTMLTextAreaElement) {
        target.style.height = "0";
        target.style.height = `${target.scrollHeight}px`;
      } else {
        target.style.width = "0";
        target.style.width = `${target.scrollWidth + 4}px`;
      }
    },
    [context.autosize],
  );

  const onBlur = React.useCallback(
    (event: React.FocusEvent<InputElement>) => {
      if (isDisabled || isReadOnly) return;

      propsRef.current.onBlur?.(event);
      if (event.defaultPrevented) return;

      if (!isEditableControl(context.rootRef.current, event.relatedTarget)) {
        context.onSubmit(value);
      }
    },
    [value, context, propsRef, isDisabled, isReadOnly],
  );

  const onChange = React.useCallback(
    (event: React.ChangeEvent<InputElement>) => {
      if (isDisabled || isReadOnly) return;

      propsRef.current.onChange?.(event);
      if (event.defaultPrevented) return;

      store.setValue(event.target.value);
      onAutosize(event.target);
    },
    [store, propsRef, onAutosize, isDisabled, isReadOnly],
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<InputElement>) => {
      if (isDisabled || isReadOnly) return;

      propsRef.current.onKeyDown?.(event);
      if (event.defaultPrevented) return;

      if (event.key === "Enter") {
        context.onSubmit(value, { restoreFocus: true });
      }
    },
    [value, context, propsRef, isDisabled, isReadOnly],
  );

  // Capture Escape on window so outer dialogs do not dismiss before edit mode cancels.
  React.useEffect(() => {
    if (!editing || isDisabled || isReadOnly) return;
    const input = inputRef.current;
    if (!input) return;
    const ownerWindow = input.ownerDocument.defaultView;
    if (!ownerWindow) return;

    function onWindowKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }

      const target = event.target;
      const isInputTarget = target === inputRef.current;
      if (
        !isInputTarget &&
        !(target instanceof Node && context.rootRef.current?.contains(target))
      ) {
        return;
      }

      if (isInputTarget && inputRef.current && propsRef.current.onKeyDown) {
        propsRef.current.onKeyDown(
          createSyntheticKeyboardEvent(inputRef.current, event),
        );
        if (event.defaultPrevented) {
          event.stopPropagation();
          return;
        }
      }

      if (context.onEscapeKeyDown) {
        context.onEscapeKeyDown(event);
        if (event.defaultPrevented) {
          event.stopPropagation();
          return;
        }
      }

      event.preventDefault();
      event.stopPropagation();
      context.onCancel({ restoreFocus: true });
    }

    ownerWindow.addEventListener("keydown", onWindowKeyDown, { capture: true });
    return () => {
      ownerWindow.removeEventListener("keydown", onWindowKeyDown, {
        capture: true,
      });
    };
  }, [editing, isDisabled, isReadOnly, context, propsRef]);

  useIsoLayoutEffect(() => {
    if (!editing || isDisabled || isReadOnly || !inputRef.current) return;

    inputRef.current.focus();
    inputRef.current.select();
    onAutosize(inputRef.current);
  }, [editing, onAutosize, isDisabled, isReadOnly]);

  const element = useRender({
    defaultTagName: "input",
    ref: composedRef,
    props: {
      ...mergeProps<"input">(
        {
          id: context.inputId,
          "aria-labelledby": context.labelId,
          "aria-required": isRequired,
          "aria-invalid": context.invalid,
          dir: context.dir,
          disabled: isDisabled,
          readOnly: isReadOnly,
          required: isRequired,
          maxLength: maxLength ?? context.maxLength,
          placeholder: context.placeholder,
          value: value,
          className: cn(
            "flex rounded-lg border border-input bg-transparent py-1 text-base transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
            context.autosize ? "w-auto" : "w-full",
            className,
          ),
        },
        props,
      ),
      onBlur,
      onChange,
      onKeyDown,
    },
    render,
    state: {
      slot: "editable-input",
    },
  });

  if (!editing && !isReadOnly) return null;

  return element;
}

export interface EditableTriggerProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {
  forceMount?: boolean;
}

export function EditableTrigger({
  forceMount = false,
  render,
  ref,
  ...props
}: EditableTriggerProps) {
  const context = useEditableContext(TRIGGER_NAME);
  const editing = useEditable((state) => state.editing);
  const composedRef = useMergedRefs(ref, context.triggerRef);

  const onTrigger = React.useCallback(() => {
    if (context.disabled || context.readOnly) return;
    context.onEdit();
  }, [context]);

  const element = useRender({
    defaultTagName: "button",
    ref: composedRef,
    props: mergeProps<"button">(
      {
        type: "button",
        "aria-controls": context.rootId,
        "aria-disabled": context.disabled || context.readOnly,
        onClick: context.triggerMode === "click" ? onTrigger : undefined,
        onDoubleClick:
          context.triggerMode === "dblclick" ? onTrigger : undefined,
      },
      props,
    ),
    render,
    state: {
      slot: "editable-trigger",
      disabled: context.disabled,
      readonly: context.readOnly,
    },
  });

  if (!forceMount && (editing || context.readOnly)) return null;

  return element;
}

export interface EditableToolbarProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  orientation?: "horizontal" | "vertical";
}

export function EditableToolbar({
  className,
  orientation = "horizontal",
  render,
  ref,
  ...props
}: EditableToolbarProps) {
  const context = useEditableContext(TOOLBAR_NAME);

  return useRender({
    defaultTagName: "div",
    ref,
    props: mergeProps<"div">(
      {
        role: "toolbar",
        "aria-controls": context.rootId,
        "aria-orientation": orientation,
        dir: context.dir,
        className: cn(
          "flex items-center gap-1.5",
          orientation === "vertical" && "flex-col",
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "editable-toolbar",
    },
  });
}

export interface EditableCancelProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function EditableCancel({
  onBlur: onBlurProp,
  onClick: onClickProp,
  onMouseDown: onMouseDownProp,
  render,
  ref,
  ...props
}: EditableCancelProps) {
  const context = useEditableContext(CANCEL_NAME);
  const value = useEditable((state) => state.value);
  const editing = useEditable((state) => state.editing);

  const propsRef = useValueAsRef({
    onBlur: onBlurProp,
    onClick: onClickProp,
    onMouseDown: onMouseDownProp,
  });

  const onBlur = React.useCallback(
    (event: React.FocusEvent<HTMLButtonElement>) => {
      if (context.disabled || context.readOnly) return;

      propsRef.current.onBlur?.(event);
      if (event.defaultPrevented) return;

      if (!isEditableControl(context.rootRef.current, event.relatedTarget)) {
        context.onSubmit(value);
      }
    },
    [propsRef, context, value],
  );

  const onMouseDown = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      propsRef.current.onMouseDown?.(event);
      if (event.defaultPrevented) return;

      event.preventDefault();
    },
    [propsRef],
  );

  const onClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (context.disabled || context.readOnly) return;

      propsRef.current.onClick?.(event);
      if (event.defaultPrevented) return;

      context.onCancel({ restoreFocus: true });
    },
    [propsRef, context],
  );

  const element = useRender({
    defaultTagName: "button",
    ref,
    props: {
      ...mergeProps<"button">(
        {
          type: "button",
          "aria-controls": context.rootId,
        },
        props,
      ),
      onBlur,
      onClick,
      onMouseDown,
    },
    render,
    state: {
      slot: "editable-cancel",
    },
  });

  if (!editing && !context.readOnly) return null;

  return element;
}

export interface EditableSubmitProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function EditableSubmit({
  onBlur: onBlurProp,
  onClick: onClickProp,
  onMouseDown: onMouseDownProp,
  render,
  ref,
  ...props
}: EditableSubmitProps) {
  const context = useEditableContext(SUBMIT_NAME);
  const value = useEditable((state) => state.value);
  const editing = useEditable((state) => state.editing);

  const propsRef = useValueAsRef({
    onBlur: onBlurProp,
    onClick: onClickProp,
    onMouseDown: onMouseDownProp,
  });

  const onBlur = React.useCallback(
    (event: React.FocusEvent<SubmitElement>) => {
      if (context.disabled || context.readOnly) return;

      propsRef.current.onBlur?.(event);
      if (event.defaultPrevented) return;

      if (!isEditableControl(context.rootRef.current, event.relatedTarget)) {
        context.onSubmit(value);
      }
    },
    [propsRef, context, value],
  );

  const onMouseDown = React.useCallback(
    (event: React.MouseEvent<SubmitElement>) => {
      propsRef.current.onMouseDown?.(event);
      if (event.defaultPrevented) return;

      event.preventDefault();
    },
    [propsRef],
  );

  const onClick = React.useCallback(
    (event: React.MouseEvent<SubmitElement>) => {
      if (context.disabled || context.readOnly) return;

      propsRef.current.onClick?.(event);
      if (event.defaultPrevented) return;

      context.onSubmit(value, { restoreFocus: true });
    },
    [propsRef, context, value],
  );

  const element = useRender({
    defaultTagName: "button",
    ref,
    props: {
      ...mergeProps<"button">(
        {
          type: "button",
          "aria-controls": context.rootId,
        },
        props,
      ),
      onBlur,
      onClick,
      onMouseDown,
    },
    render,
    state: {
      slot: "editable-submit",
    },
  });

  if (!editing && !context.readOnly) return null;

  return element;
}

