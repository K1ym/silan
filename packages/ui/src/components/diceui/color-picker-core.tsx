import { useDirection } from "@base-ui/react/direction-provider";
import { mergeProps } from "@base-ui/react/merge-props";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { useRender } from "@base-ui/react/use-render";
import { NOOP } from "@base-ui/utils/empty";
import { ReactStore, useStore } from "@base-ui/utils/store";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useMergedRefs } from "@base-ui/utils/useMergedRefs";
import * as React from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "../coss/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../coss/popover.tsx";
import { VisuallyHiddenInput } from "./visually-hidden-input.tsx";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type Direction = "ltr" | "rtl";

export const ROOT_NAME = "ColorPicker";
export const ROOT_IMPL_NAME = "ColorPickerImpl";
export const TRIGGER_NAME = "ColorPickerTrigger";
export const CONTENT_NAME = "ColorPickerContent";
export const AREA_NAME = "ColorPickerArea";
export const HUE_SLIDER_NAME = "ColorPickerHueSlider";
export const ALPHA_SLIDER_NAME = "ColorPickerAlphaSlider";
export const SWATCH_NAME = "ColorPickerSwatch";
export const EYE_DROPPER_NAME = "ColorPickerEyeDropper";
export const FORMAT_SELECT_NAME = "ColorPickerFormatSelect";
export const INPUT_NAME = "ColorPickerInput";

export interface DivProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {}

type RootElement = HTMLDivElement;
type AreaElement = HTMLDivElement;
type InputElement = HTMLInputElement;

type PopoverChangeEventDetails = PopoverPrimitive.Root.ChangeEventDetails;

import {
  type ColorFormat,
  type ColorValue,
  type HSVColorValue,
  colorToString,
  hsvToRgb,
  isSameColor,
  parseColorValue,
  rgbCssString,
  rgbaCssString,
  rgbToHex,
  rgbToHsv,
} from "./color-picker-math.ts";

export interface ColorPickerState {
  color: ColorValue;
  hsv: HSVColorValue;
  open: boolean;
  format: ColorFormat;
}

export interface ColorPickerStoreContext {
  isValueControlled: boolean;
  isOpenControlled: boolean;
  isFormatControlled: boolean;
  onValueChange: (value: string) => void;
  onOpenChange: (
    open: boolean,
    eventDetails?: PopoverChangeEventDetails,
  ) => void;
  onFormatChange: (format: ColorFormat) => void;
  readOnly: boolean;
}

export const selectors = {
  color: (state: ColorPickerState) => state.color,
  hex: (state: ColorPickerState) => rgbToHex(state.color),
  hsv: (state: ColorPickerState) => state.hsv,
  open: (state: ColorPickerState) => state.open,
  format: (state: ColorPickerState) => state.format,
};

type ColorPickerStore = ReturnType<typeof createColorPickerStore>;

export function createColorPickerStore(state: ColorPickerState) {
  const store = new ReactStore<
    ColorPickerState,
    ColorPickerStoreContext,
    typeof selectors
  >(
    state,
    {
      isValueControlled: false,
      isOpenControlled: false,
      isFormatControlled: false,
      onValueChange: NOOP,
      onOpenChange: NOOP,
      onFormatChange: NOOP,
      readOnly: false,
    },
    selectors,
  );

  let controlledValue: string | undefined;
  let pendingHsv: HSVColorValue | null = null;

  function setContext(context: Partial<ColorPickerStoreContext>) {
    Object.assign(store.context, context);
  }

  function syncValue(value: string) {
    controlledValue = value;
    const color = parseColorValue(value, store.state.color.a);
    if (isSameColor(color, store.state.color)) return;
    const hsv =
      pendingHsv && isSameColor(hsvToRgb(pendingHsv), color)
        ? pendingHsv
        : rgbToHsv(color);
    pendingHsv = null;
    store.update({ color, hsv });
  }

  function setColor(color: ColorValue, hsv: HSVColorValue) {
    const { state, context } = store;
    if (context.readOnly) return;
    if (!isSameColor(state.color, color)) {
      context.onValueChange(colorToString(color, state.format));
    }
    // Changes a controlled value can't express, like hex alpha, stay local.
    if (
      context.isValueControlled &&
      controlledValue !== undefined &&
      !isSameColor(parseColorValue(controlledValue, color.a), color)
    ) {
      pendingHsv = hsv;
      return;
    }
    store.update({ color, hsv });
  }

  function setOpen(open: boolean, eventDetails?: PopoverChangeEventDetails) {
    if (store.state.open === open) return;
    store.context.onOpenChange(open, eventDetails);
    if (!store.context.isOpenControlled) store.set("open", open);
  }

  function setFormat(format: ColorFormat) {
    if (store.state.format === format) return;
    store.context.onFormatChange(format);
    if (!store.context.isFormatControlled) store.set("format", format);
  }

  return Object.assign(store, {
    setContext,
    syncValue,
    setColor,
    setOpen,
    setFormat,
  });
}

export const StoreContext = React.createContext<ColorPickerStore | null>(null);

export function useStoreContext(consumerName: string) {
  const context = React.useContext(StoreContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export function useColorPicker<U>(selector: (state: ColorPickerState) => U): U {
  const store = useStoreContext("useColorPicker");
  return useStore(store, selector);
}

export interface ColorPickerContextValue {
  dir: Direction;
  disabled?: boolean;
  inline?: boolean;
  readOnly?: boolean;
  required?: boolean;
}

export const ColorPickerContext = React.createContext<ColorPickerContextValue | null>(
  null,
);

export function useColorPickerContext(consumerName: string) {
  const context = React.useContext(ColorPickerContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export interface ColorPickerProps
  extends
    Omit<DivProps, "onValueChange">,
    Partial<
      Pick<
        React.ComponentProps<typeof Popover>,
        "defaultOpen" | "open" | "modal"
      >
    > {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onOpenChange?: (
    open: boolean,
    eventDetails?: PopoverChangeEventDetails,
  ) => void;
  dir?: Direction;
  format?: ColorFormat;
  defaultFormat?: ColorFormat;
  onFormatChange?: (format: ColorFormat) => void;
  name?: string;
  disabled?: boolean;
  inline?: boolean;
  readOnly?: boolean;
  required?: boolean;
}

export function ColorPicker({
  value: valueProp,
  defaultValue = "#000000",
  onValueChange,
  format: formatProp,
  defaultFormat = "hex",
  onFormatChange,
  defaultOpen,
  open: openProp,
  onOpenChange,
  name,
  disabled,
  inline,
  readOnly,
  required,
  ...props
}: ColorPickerProps) {
  const [store] = React.useState(() => {
    const color = parseColorValue(valueProp ?? defaultValue, 1);

    return createColorPickerStore({
      color,
      hsv: rgbToHsv(color),
      open: openProp ?? defaultOpen ?? false,
      format: formatProp ?? defaultFormat,
    });
  });

  const isValueControlled = valueProp !== undefined;
  const isOpenControlled = openProp !== undefined;
  const isFormatControlled = formatProp !== undefined;

  useIsoLayoutEffect(() => {
    store.setContext({
      isValueControlled,
      isOpenControlled,
      isFormatControlled,
      onValueChange: onValueChange ?? NOOP,
      onOpenChange: onOpenChange ?? NOOP,
      onFormatChange: onFormatChange ?? NOOP,
      readOnly: !!readOnly,
    });
  });

  useIsoLayoutEffect(() => {
    if (valueProp === undefined) return;
    store.syncValue(valueProp);
  }, [store, valueProp]);

  useIsoLayoutEffect(() => {
    if (openProp === undefined) return;
    store.set("open", openProp);
  }, [store, openProp]);

  useIsoLayoutEffect(() => {
    if (formatProp === undefined) return;
    store.set("format", formatProp);
  }, [store, formatProp]);

  return (
    <StoreContext.Provider value={store}>
      <ColorPickerImpl
        {...props}
        defaultOpen={defaultOpen}
        name={name}
        disabled={disabled}
        inline={inline}
        readOnly={readOnly}
        required={required}
      />
    </StoreContext.Provider>
  );
}

export interface ColorPickerImplProps extends Omit<
  ColorPickerProps,
  | "value"
  | "defaultValue"
  | "onValueChange"
  | "open"
  | "onOpenChange"
  | "format"
  | "defaultFormat"
  | "onFormatChange"
> {}

export function ColorPickerImpl({
  dir: dirProp,
  defaultOpen,
  name,
  ref,
  render,
  disabled,
  inline,
  modal,
  readOnly,
  required,
  ...props
}: ColorPickerImplProps) {
  const store = useStoreContext(ROOT_IMPL_NAME);

  const contextDir = useDirection();
  const dir = dirProp ?? contextDir;

  const [formTrigger, setFormTrigger] = React.useState<RootElement | null>(
    null,
  );
  const composedRef = useMergedRefs(ref, (node) => setFormTrigger(node));
  const isFormControl = formTrigger ? !!formTrigger.closest("form") : true;

  const contextValue = React.useMemo<ColorPickerContextValue>(
    () => ({
      dir,
      disabled,
      inline,
      readOnly,
      required,
    }),
    [dir, disabled, inline, readOnly, required],
  );

  const value = useStore(store, selectors.hex);
  const open = useStore(store, selectors.open);

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">({ ref: composedRef }, props),
    render,
    state: {
      slot: "color-picker",
    },
  });

  if (inline) {
    return (
      <ColorPickerContext.Provider value={contextValue}>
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
      </ColorPickerContext.Provider>
    );
  }

  return (
    <ColorPickerContext.Provider value={contextValue}>
      <Popover
        defaultOpen={defaultOpen}
        open={open}
        onOpenChange={(open, eventDetails) => store.setOpen(open, eventDetails)}
        modal={modal}
      >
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
      </Popover>
    </ColorPickerContext.Provider>
  );
}

export function ColorPickerTrigger({
  disabled,
  render,
  nativeButton,
  ...props
}: React.ComponentProps<typeof PopoverTrigger>) {
  const context = useColorPickerContext(TRIGGER_NAME);

  const isDisabled = disabled || context.disabled;

  const usesButton =
    !render || (React.isValidElement(render) && render.type === Button);

  return (
    <PopoverTrigger
      disabled={isDisabled}
      nativeButton={nativeButton ?? usesButton}
      data-slot="color-picker-trigger"
      render={render ?? <Button />}
      {...props}
    />
  );
}

export function ColorPickerContent({
  className,
  children,
  style,
  render,
  ...props
}: React.ComponentProps<typeof PopoverContent>) {
  const context = useColorPickerContext(CONTENT_NAME);

  if (context.inline) {
    return (
      <div
        data-slot="color-picker-content"
        {...props}
        style={typeof style === "function" ? undefined : style}
        className={cn("flex w-85 flex-col gap-4 p-4", className)}
      >
        {children}
      </div>
    );
  }

  return (
    <PopoverContent
      data-slot="color-picker-content"
      {...props}
      style={style}
      render={render}
      className={cn("flex w-85 flex-col gap-4 p-4", className)}
    >
      {children}
    </PopoverContent>
  );
}

export function ColorPickerArea({
  onPointerDown: onPointerDownProp,
  onPointerMove: onPointerMoveProp,
  onPointerUp: onPointerUpProp,
  className,
  ref,
  render,
  ...props
}: DivProps) {
  const context = useColorPickerContext(AREA_NAME);
  const store = useStoreContext(AREA_NAME);

  const hsv = useStore(store, selectors.hsv);

  const isDraggingRef = React.useRef(false);
  const areaRef = React.useRef<HTMLDivElement>(null);
  const composedRef = useMergedRefs(ref, areaRef);

  const updateColorFromPosition = React.useCallback(
    (clientX: number, clientY: number) => {
      if (!areaRef.current) return;

      const rect = areaRef.current.getBoundingClientRect();
      const x = clamp((clientX - rect.left) / rect.width, 0, 1);
      const y = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);

      const newHsv: HSVColorValue = {
        h: hsv?.h ?? 0,
        s: Math.round(x * 100),
        v: Math.round(y * 100),
        a: hsv?.a ?? 1,
      };

      store.setColor(hsvToRgb(newHsv), newHsv);
    },
    [hsv, store],
  );

  const onPointerDown = React.useCallback(
    (event: React.PointerEvent<AreaElement>) => {
      if (context.disabled) return;
      onPointerDownProp?.(event);
      if (event.defaultPrevented) return;

      isDraggingRef.current = true;
      areaRef.current?.setPointerCapture(event.pointerId);
      updateColorFromPosition(event.clientX, event.clientY);
    },
    [context.disabled, updateColorFromPosition, onPointerDownProp],
  );

  const onPointerMove = React.useCallback(
    (event: React.PointerEvent<AreaElement>) => {
      onPointerMoveProp?.(event);
      if (event.defaultPrevented) return;

      if (isDraggingRef.current) {
        updateColorFromPosition(event.clientX, event.clientY);
      }
    },
    [updateColorFromPosition, onPointerMoveProp],
  );

  const onPointerUp = React.useCallback(
    (event: React.PointerEvent<AreaElement>) => {
      onPointerUpProp?.(event);
      if (event.defaultPrevented) return;

      isDraggingRef.current = false;
      areaRef.current?.releasePointerCapture(event.pointerId);
    },
    [onPointerUpProp],
  );

  const hue = hsv?.h ?? 0;
  const backgroundHue = hsvToRgb({ h: hue, s: 100, v: 100, a: 1 });

  return useRender({
    defaultTagName: "div",
    props: {
      ...mergeProps<"div">(
        {
          ref: composedRef,
          className: cn(
            "relative h-40 w-full cursor-crosshair touch-none rounded-md border",
            context.disabled && "pointer-events-none opacity-50",
            className,
          ),
          children: (
            <>
              <div className="absolute inset-0 overflow-hidden rounded-md">
                <div
                  className="silan-cp-bg absolute inset-0"
                  style={{
                    "--tw-cp-bg": rgbCssString(backgroundHue) } as React.CSSProperties}
                />
                <div className="silan-cp-sat absolute inset-0" />
                <div className="silan-cp-val absolute inset-0" />
              </div>
              <div
                className="pointer-events-none absolute size-3 -translate-1/2 rounded-full border-2 border-white shadow-sm"
                style={{
                  left: `clamp(6px, ${hsv?.s ?? 0}%, calc(100% - 6px))`,
                  top: `clamp(6px, ${100 - (hsv?.v ?? 0)}%, calc(100% - 6px))`,
                }}
              />
            </>
          ),
        },
        props,
      ),
      onPointerDown,
      onPointerMove,
      onPointerUp,
    },
    render,
    state: {
      slot: "color-picker-area",
    },
  });
}

export function ColorPickerHueSlider({
  className,
  onValueChange: onValueChangeProp,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root>) {
  const context = useColorPickerContext(HUE_SLIDER_NAME);
  const store = useStoreContext(HUE_SLIDER_NAME);

  const hsv = useStore(store, selectors.hsv);

  const onValueChange = React.useCallback<
    NonNullable<
      React.ComponentProps<typeof SliderPrimitive.Root>["onValueChange"]
    >
  >(
    (value, eventDetails) => {
      onValueChangeProp?.(value, eventDetails);
      if (eventDetails.isCanceled) return;

      const values = Array.isArray(value) ? value : [value];
      const newHsv: HSVColorValue = {
        h: values[0] ?? 0,
        s: hsv?.s ?? 0,
        v: hsv?.v ?? 0,
        a: hsv?.a ?? 1,
      };
      store.setColor(hsvToRgb(newHsv), newHsv);
    },
    [hsv, store, onValueChangeProp],
  );

  return (
    <SliderPrimitive.Root
      data-slot="color-picker-hue-slider"
      {...props}
      max={360}
      step={1}
      className={cn("relative flex w-full touch-none items-center select-none", className)}
      value={[hsv?.h ?? 0]}
      onValueChange={onValueChange}
      disabled={context.disabled}
    >
      <SliderPrimitive.Control className="relative flex w-full items-center">
        <SliderPrimitive.Track className="relative h-3 w-full grow overflow-hidden rounded-full silan-cp-hue" />
        <SliderPrimitive.Thumb className="block size-3 rounded-full border border-primary/50 bg-background shadow transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50" />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export function ColorPickerAlphaSlider({
  className,
  onValueChange: onValueChangeProp,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root>) {
  const context = useColorPickerContext(ALPHA_SLIDER_NAME);
  const store = useStoreContext(ALPHA_SLIDER_NAME);

  const color = useStore(store, selectors.color);
  const hsv = useStore(store, selectors.hsv);

  const onValueChange = React.useCallback<
    NonNullable<
      React.ComponentProps<typeof SliderPrimitive.Root>["onValueChange"]
    >
  >(
    (value, eventDetails) => {
      onValueChangeProp?.(value, eventDetails);
      if (eventDetails.isCanceled) return;

      const values = Array.isArray(value) ? value : [value];
      const alpha = (values[0] ?? 0) / 100;
      const newColor = { ...color, a: alpha };
      const newHsv = { ...hsv, a: alpha };
      store.setColor(newColor, newHsv);
    },
    [color, hsv, store, onValueChangeProp],
  );

  const gradientColor = rgbCssString(color);

  return (
    <SliderPrimitive.Root
      data-slot="color-picker-alpha-slider"
      {...props}
      max={100}
      step={1}
      disabled={context.disabled}
      className={cn("relative flex w-full touch-none items-center select-none", className)}
      value={[Math.round((color?.a ?? 1) * 100)]}
      onValueChange={onValueChange}
    >
      <SliderPrimitive.Control className="relative flex w-full items-center">
        <SliderPrimitive.Track className="silan-cp-checker relative h-3 w-full grow overflow-hidden rounded-full">
          <div className="silan-cp-alpha absolute inset-0 rounded-full" style={{ "--tw-cp-bg": gradientColor } as React.CSSProperties} />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb className="block size-3 rounded-full border border-primary/50 bg-background shadow transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50" />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export function ColorPickerSwatch({ className, render, ...props }: DivProps) {
  const context = useColorPickerContext(SWATCH_NAME);
  const store = useStoreContext(SWATCH_NAME);

  const color = useStore(store, selectors.color);
  const format = useStore(store, selectors.format);

  const swatchCssVar = rgbaCssString(color);

  const ariaLabel = !color
    ? "No color selected"
    : `Current color: ${colorToString(color, format)}`;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        role: "img",
        "aria-label": ariaLabel,
        className: cn(
          "silan-cp-checker relative box-border size-8 shrink-0 overflow-hidden rounded-sm border shadow-sm",
          context.disabled && "opacity-50",
          className,
        ),
        style: {
          "--tw-cp-bg": swatchCssVar,
          forcedColorAdjust: "none",
        } as React.CSSProperties,
        children: (
          <span
            aria-hidden="true"
            className="silan-cp-bg pointer-events-none absolute inset-0"
          />
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "color-picker-swatch",
    },
  });
}

