import { ColorPicker } from "./color-picker-core.tsx";
import { ColorPickerFormatSelect, ColorPickerInput } from "./color-picker-inputs.tsx";
export function DefaultColorPickerInputs() {
  return <ColorPicker defaultValue="#0066D6"><ColorPickerFormatSelect /><ColorPickerInput /></ColorPicker>;
}
