import { Combobox } from "./Combobox.tsx";

export function ComboboxExample() {
  return (
    <div className="max-w-sm">
      <Combobox
        label="模型标识"
        defaultValue="claude-sonnet-4-6"
        clearable
        prefixIcon="cpu"
        placeholder="输入自定义模型或选择建议…"
        options={[
          { value: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: "均衡推理与写作" },
          { value: "gpt-5.4", label: "GPT-5.4", description: "通用多模态" },
          { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro", description: "长上下文分析" },
        ]}
      />
    </div>
  );
}
