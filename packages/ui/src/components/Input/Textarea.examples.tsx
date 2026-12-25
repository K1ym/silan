import { useState } from "react";
import { Field } from "./Field.tsx";
import { Textarea } from "./Textarea.tsx";

export function AutoResizeWithCounter() {
  const [note, setNote] = useState("周六上午先去花市看绣球和洋桔梗，下午确认橱柜防潮层报价。");
  const limit = 120;

  return (
    <div style={{ maxWidth: 440 }}>
      <Field.Root invalid={note.length > limit}>
        <Field.Label optionalLabel="选填">补充说明</Field.Label>
        <Textarea
          value={note}
          onValueChange={setNote}
          autoResize
          maxRows={6}
          placeholder="写下背景信息或需要注意的日期…"
        />
        <Field.Footer>
          {note.length > limit ? (
            <Field.Error>补充说明最多 {limit} 字</Field.Error>
          ) : (
            <Field.Helper>自动随内容伸展，超过 6 行切内部滚动</Field.Helper>
          )}
          <Field.Counter current={note.length} max={limit} />
        </Field.Footer>
      </Field.Root>
    </div>
  );
}
