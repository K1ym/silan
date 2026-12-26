import { Editor, EditorContent } from "./editor-core.tsx";
export function DefaultCraftEditor() {
  return (
    <Editor format="markdown" defaultValue="# 今日笔记\n\n输入 / 唤起块菜单，选中文字浮现气泡条。">
      <EditorContent className="silan-editor-prose min-h-32" />
    </Editor>
  );
}
