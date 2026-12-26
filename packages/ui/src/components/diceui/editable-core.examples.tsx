import { Editable, EditableArea, EditableLabel, EditablePreview } from "./editable-core.tsx";
export function DefaultEditableCore() {
  return (
    <Editable defaultValue="京都秋季 5 日行程">
      <EditableLabel>文档标题</EditableLabel>
      <EditableArea><EditablePreview /></EditableArea>
    </Editable>
  );
}
