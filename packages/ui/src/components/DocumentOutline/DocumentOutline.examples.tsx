import { DocumentOutline } from "./DocumentOutline.tsx";

export function DefaultDocumentOutline() {
  return (
    <DocumentOutline
      activeId="sec-2"
      items={[
        { id: "sec-1", label: "一、本周目标与复盘", level: 1 },
        { id: "sec-2", label: "二、出行预算与路线", level: 1 },
        { id: "sec-2-1", label: "岚山清晨步行方案", level: 2 },
        { id: "sub-1", label: "京都咖啡馆清单", level: 2, kind: "subpage", meta: "子页" },
      ]}
    />
  );
}
