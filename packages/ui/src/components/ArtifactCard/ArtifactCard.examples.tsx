import { ArtifactCard } from "./ArtifactCard.tsx";

export function ArtifactCardExample() {
  return (
    <div className="max-w-xs">
      <ArtifactCard
        title="冬季刊封面打样方案"
        snippet="优先坚持 250g 哑光美术纸，打样已改至周一上午。"
        kindLabel="动态笔记"
        rimTone="sky"
        statusLabel="等待确认"
        statusTone="confirm"
        updatedLabel="刚刚"
        onClick={() => {}}
      />
    </div>
  );
}
