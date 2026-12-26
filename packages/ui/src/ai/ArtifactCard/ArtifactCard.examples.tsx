import { ArtifactCard } from "./ArtifactCard.tsx";

export function DefaultArtifactCard() {
  return (
    <ArtifactCard
      title="京都 5 日错峰行程与预算清单"
      kind="plan"
      statusLabel="v2 草稿"
      updatedLabel="已同步至本地笔记"
      excerpt="涵盖岚山清晨步行、南禅寺红叶动线与 4 晚町屋住宿费用拆解，可直接转入日程。"
      onOpen={() => {}}
    />
  );
}
