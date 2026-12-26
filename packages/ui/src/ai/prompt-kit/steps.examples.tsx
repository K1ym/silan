import { Steps, StepsContent, StepsItem, StepsTrigger } from "./steps.tsx";
export function DefaultSteps() {
  return (
    <Steps defaultOpen>
      <StepsTrigger>已完成 2 个步骤</StepsTrigger>
      <StepsContent>
        <StepsItem>读取今日笔记</StepsItem>
        <StepsItem>生成行动摘要</StepsItem>
      </StepsContent>
    </Steps>
  );
}
