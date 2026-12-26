import { Editable, EditableArea, EditablePreview } from "./editable-core.tsx";
import { EditableCancel, EditableInput, EditableSubmit, EditableToolbar, EditableTrigger } from "./editable-controls.tsx";
export function DefaultEditableControls() {
  return (
    <Editable defaultValue="周度生活复盘">
      <EditableArea><EditablePreview /><EditableInput /></EditableArea>
      <EditableTrigger>编辑</EditableTrigger>
      <EditableToolbar><EditableSubmit>保存</EditableSubmit><EditableCancel>取消</EditableCancel></EditableToolbar>
    </Editable>
  );
}
