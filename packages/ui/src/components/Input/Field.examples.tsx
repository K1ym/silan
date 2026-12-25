import { useState } from "react";
import { Field } from "./Field.tsx";
import { Input } from "./Input.tsx";

export function LabelHelperErrorAndCounter() {
  const [name, setName] = useState("客厅装修预算与灯具采购对比清单（2026 年春季修订版）");
  const max = 24;
  const over = name.length > max;

  return (
    <div style={{ maxWidth: 420 }}>
      <Field.Root invalid={over}>
        <Field.Label optionalLabel="必填">空间名称</Field.Label>
        <Input value={name} onValueChange={setName} clearable placeholder="输入空间名称…" />
        <Field.Footer>
          {over ? (
            <Field.Error>名称最多 {max} 个字，请精简后再保存</Field.Error>
          ) : (
            <Field.Helper>随时可在空间设置中重命名</Field.Helper>
          )}
          <Field.Counter current={name.length} max={max} />
        </Field.Footer>
      </Field.Root>
    </div>
  );
}
