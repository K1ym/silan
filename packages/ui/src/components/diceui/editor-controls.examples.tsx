import { Editor, EditorContent } from "./editor-core.tsx";
import { EditorMark, EditorToolbar } from "./editor-controls.tsx";
export function DefaultEditorControls() {
  return (
    <Editor format="markdown" defaultValue="选中文字测试格式控制。">
      <EditorToolbar>
        <EditorMark mark="bold" />
        <EditorMark mark="italic" />
      </EditorToolbar>
      <EditorContent className="silan-editor-prose min-h-24" />
    </Editor>
  );
}
