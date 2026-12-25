import { useState } from "react";
import { Kbd } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";
import { Field } from "./Field.tsx";
import { Input } from "./Input.tsx";

export function VariantsAndStates() {
  const [query, setQuery] = useState("厨房报价单");
  const [title, setTitle] = useState("");

  return (
    <div style={{ display: "grid", gap: 14, maxWidth: 440 }}>
      <Input
        variant="subtle"
        aria-label="搜索笔记与记录"
        leading={<Icon name="search" size="sm" />}
        trailing={<Kbd>⌘K</Kbd>}
        clearable
        value={query}
        onValueChange={setQuery}
        placeholder="搜索笔记、日程或文件…"
      />

      <Field.Root>
        <Field.Label>动态笔记标题</Field.Label>
        <Input
          value={title}
          onValueChange={setTitle}
          clearable
          placeholder="例如：春季家庭旅行行程安排"
        />
        <Field.Footer>
          <Field.Helper>鼠标聚焦呈现中性微影，键盘聚焦显示霁青蓝外偏环</Field.Helper>
        </Field.Footer>
      </Field.Root>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Input defaultValue="只读路径：~/笔记/春季行程" readOnly aria-label="只读输入" />
        <Input defaultValue="已禁用不可编辑" disabled aria-label="禁用输入" />
      </div>
    </div>
  );
}
