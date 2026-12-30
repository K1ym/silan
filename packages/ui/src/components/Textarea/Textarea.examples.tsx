import { Textarea } from "./Textarea.tsx";

export function TextareaExample() {
  return (
    <div className="space-y-3 max-w-sm">
      <Textarea
        label="备注说明"
        placeholder="记录背景、约束或待确认项…"
        autoGrow
        hint="支持随输入内容自动增高"
      />
    </div>
  );
}
