import { BotAvatar } from "./BotAvatar.tsx";

export function BotAvatarGalleryExample() {
  return (
    <div className="flex items-center gap-4">
      <BotAvatar role="core" size={56} status="idle" label="Silan 核心" />
      <BotAvatar role="researcher" size={44} status="running" label="研究整理" />
      <BotAvatar role="writer" size={44} status="waiting" label="编辑润色" />
      <BotAvatar role="planner" size={44} status="done" label="日程统筹" />
      <BotAvatar role="verifier" size={24} decorative />
      <BotAvatar role="coder" size={24} decorative />
    </div>
  );
}
