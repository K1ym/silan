import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from "./card.tsx";
export function DefaultCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>空间摘要</CardTitle>
        <CardDescription>记录本周待办与引用来源</CardDescription>
      </CardHeader>
      <CardPanel>已完成冷链供应商对比与附件归档。</CardPanel>
    </Card>
  );
}
