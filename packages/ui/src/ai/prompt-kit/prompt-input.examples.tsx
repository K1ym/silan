import { PromptInput, PromptInputActions, PromptInputTextarea } from "./prompt-input.tsx";
export function DefaultPromptInput() {
  return (
    <PromptInput>
      <PromptInputTextarea placeholder="输入消息…" />
      <PromptInputActions />
    </PromptInput>
  );
}
