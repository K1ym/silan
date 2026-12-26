import { AttachmentGallery, type AttachmentItem } from "./AttachmentGallery.tsx";

const DEMO_ATTACHMENTS: readonly AttachmentItem[] = [
  {
    id: "att-1",
    name: "京都枫叶路线图.png",
    kind: "image",
    sizeLabel: "1.8 MB",
    metaLabel: "2400 × 1600",
    tone: "warm",
    summary: "标注了岚山渡月桥、南禅寺与鸭川步道的清晨错峰路线。",
  },
  {
    id: "att-2",
    name: "秋季出行预算表.xlsx",
    kind: "sheet",
    sizeLabel: "84 KB",
    metaLabel: "3 个工作表",
    tone: "sage",
  },
  {
    id: "att-3",
    name: "机票与酒店确认单.pdf",
    kind: "pdf",
    sizeLabel: "420 KB",
    metaLabel: "4 页 · 本机已索引",
    tone: "mist",
  },
  {
    id: "att-4",
    name: "周日晚间语音复盘.m4a",
    kind: "audio",
    sizeLabel: "3.2 MB",
    metaLabel: "04:18 · 已转写",
    tone: "stone",
  },
];

export function DefaultAttachmentGallery() {
  return <AttachmentGallery items={DEMO_ATTACHMENTS} />;
}
