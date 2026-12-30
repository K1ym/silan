import { ToolTrace } from "./ToolTrace.tsx";

export function ToolTraceExample() {
  return (
    <div className="max-w-md">
      <ToolTrace
        steps={[
          {
            callId: "tc_1",
            toolName: "read_note",
            status: "ok",
            effectClass: "pure_read",
            durationMs: 140,
            arguments: { noteId: "note_proofing" },
            outputPreview: "已读取第 4 版：打样时间已顺延至下周一（11 月 16 日）上午 10:00。",
          },
          {
            callId: "tc_2",
            toolName: "search_memory",
            status: "ok",
            effectClass: "pure_read",
            durationMs: 95,
            arguments: { query: "印厂邮件外发规则" },
            outputPreview: "命中 1 条长期偏好：对外发送给印厂的邮件一律停在草稿确认前。",
          },
          {
            callId: "tc_3",
            toolName: "note_patch_blocks",
            status: "suspended",
            effectClass: "reversible",
            durationMs: 320,
          },
        ]}
      />
    </div>
  );
}
