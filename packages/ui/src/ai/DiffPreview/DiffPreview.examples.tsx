import { DiffPreview } from "./DiffPreview.tsx";

export function DefaultDiffPreview() {
  return (
    <DiffPreview
      title="京都行程 · 冲突修订合并"
      hunks={[
        {
          id: "h-1",
          heading: "第二天上午 · 岚山路线",
          beforeLines: ["09:30 从市区出发，乘坐岚电前往渡月桥。"],
          afterLines: ["07:15 搭乘早班岚电避开人潮，先逛竹林小径再在河畔喝咖啡。"],
        },
      ]}
    />
  );
}
