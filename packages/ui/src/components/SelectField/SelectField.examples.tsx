import { SelectField } from "./SelectField.tsx";

export function SelectFieldExample() {
  return (
    <SelectField
      value="anthropic"
      onValueChange={() => {}}
      ariaLabel="选择模型供应商"
      options={[
        { value: "anthropic", label: "Anthropic" },
        { value: "openai", label: "OpenAI" },
      ]}
    />
  );
}
