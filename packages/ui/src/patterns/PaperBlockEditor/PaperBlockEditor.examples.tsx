import { PaperBlockEditor } from "./PaperBlockEditor.tsx";

export function PaperBlockEditorExample() {
  return (
    <PaperBlockEditor
      title="冬季刊封面打样方案"
      onTitleChange={() => {}}
      blocks={[
        {
          id: "b1",
          kind: "paragraph",
          headingLevel: null,
          content: "优先坚持 250g 哑光美术纸，打样日期改至周一上午。",
          author: "user",
        },
        {
          id: "b2",
          kind: "table",
          headingLevel: null,
          content: "| 印厂 | 纸张 | 交期 |\n| --- | --- | --- |\n| 印厂甲 | 250g 哑光 | 周一下午 |",
          author: "silan",
        },
      ]}
      onChangeBlock={() => {}}
      onAddBlock={() => {}}
      onDeleteBlock={() => {}}
    />
  );
}
