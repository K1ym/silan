import { ChatContainerRoot } from "./chat-container.tsx";
import { ScrollButton } from "./scroll-button.tsx";
export function DefaultScrollButton() {
  return (
    <ChatContainerRoot className="h-24">
      <ScrollButton />
    </ChatContainerRoot>
  );
}
