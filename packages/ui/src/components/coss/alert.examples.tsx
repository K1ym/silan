import { Alert, AlertDescription, AlertTitle } from "./alert.tsx";
export function DefaultAlert() {
  return (
    <Alert variant="info">
      <AlertTitle>同步已完成</AlertTitle>
      <AlertDescription>今日的 3 篇动态笔记已在本地完成校验。</AlertDescription>
    </Alert>
  );
}
