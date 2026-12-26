import { SystemMessage } from "./system-message.tsx";
export function DefaultSystemMessage() {
  return <SystemMessage variant="action" fill>本机索引已更新，离线状态下也可检索全部历史笔记。</SystemMessage>;
}
