import { SourceCitations } from "./SourceCitations.tsx";

export function SourceCitationsExample() {
  return (
    <SourceCitations
      items={[
        {
          id: "cit_1",
          title: "常用纸张手感与显色档案",
          scope: "Wiki",
          evidenceQuote: "105g 暖白纯质纸在古典油画印制中暗部不发灰，且翻阅手感轻盈。",
        },
        {
          id: "cit_2",
          title: "印厂邮件外发偏好",
          scope: "长期记忆",
          evidenceQuote: "对外发送给印厂或合作方的邮件一律停在草稿确认前，不自动发送。",
        },
      ]}
    />
  );
}
