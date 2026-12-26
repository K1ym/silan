import { Mention, MentionContent, MentionInput, MentionItem } from "./mention.tsx";
export function DefaultMention() {
  return (
    <Mention>
      <MentionInput placeholder="输入 @ 提及文档…" />
      <MentionContent>
        <MentionItem value="today">今日笔记</MentionItem>
      </MentionContent>
    </Mention>
  );
}
