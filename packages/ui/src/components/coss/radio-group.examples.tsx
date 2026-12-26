import { Radio, RadioGroup } from "./radio-group.tsx";
export function DefaultRadioGroup() {
  return (
    <RadioGroup defaultValue="comfortable">
      <label className="flex items-center gap-2 text-sm"><Radio value="comfortable" /> 标准纸宽</label>
      <label className="flex items-center gap-2 text-sm"><Radio value="wide" /> 宽幅排布</label>
    </RadioGroup>
  );
}
