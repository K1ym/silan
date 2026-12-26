import { TagsInput, TagsInputInput, TagsInputItem, TagsInputList } from "./tags-input.tsx";
export function DefaultTagsInput() {
  return (
    <TagsInput defaultValue={["设计系统", "Craft 纸面"]}>
      <TagsInputList>
        <TagsInputItem value="设计系统">设计系统</TagsInputItem>
        <TagsInputInput placeholder="添加标签…" />
      </TagsInputList>
    </TagsInput>
  );
}
