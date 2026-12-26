import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHueSlider, ColorPickerSwatch, ColorPickerTrigger } from "./color-picker-core.tsx";
export function DefaultColorPickerCore() {
  return (
    <ColorPicker defaultValue="#0066D6">
      <ColorPickerTrigger><ColorPickerSwatch /></ColorPickerTrigger>
      <ColorPickerContent><ColorPickerArea /><ColorPickerHueSlider /></ColorPickerContent>
    </ColorPicker>
  );
}
