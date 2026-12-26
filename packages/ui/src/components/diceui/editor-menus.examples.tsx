import { Editor, EditorContent } from "./editor-core.tsx";
import { EditorMark } from "./editor-controls.tsx";
import { EditorBubbleMenu, EditorSlashMenu } from "./editor-menus.tsx";
export function DefaultEditorMenus() {
  return (
    <Editor format="markdown" defaultValue="输入 / 或划选文字体验浮层菜单。">
      <EditorContent className="silan-editor-prose min-h-24" />
      <EditorBubbleMenu>
        <EditorMark mark="bold" />
        <EditorMark mark="italic" />
      </EditorBubbleMenu>
      <EditorSlashMenu />
    </Editor>
  );
}
