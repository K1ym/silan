import { ApprovalSlip } from "./ApprovalSlip.tsx";

export function ApprovalSlipExample() {
  return (
    <ApprovalSlip
      id="appr_1"
      title="写入印厂改期回信草稿"
      summary="按周一上午打样档期补写回信段落，完整保留你的手改。"
      scopeText="仅写入本机动态笔记草稿，不会外发邮件。"
      status="pending"
      onApprove={() => {}}
      onReject={() => {}}
    />
  );
}
