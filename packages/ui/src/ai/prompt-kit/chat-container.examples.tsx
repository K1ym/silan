import { ChatContainerContent, ChatContainerRoot, ChatContainerScrollAnchor } from "./chat-container.tsx";
export function DefaultChatContainer() {
  return (
    <ChatContainerRoot className="h-32">
      <ChatContainerContent>
        <div>对话内容流</div>
        <ChatContainerScrollAnchor />
      </ChatContainerContent>
    </ChatContainerRoot>
  );
}
