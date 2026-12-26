import { Reasoning, ReasoningContent, ReasoningTrigger } from "./reasoning.tsx";
export function DefaultReasoning() {
  return (
    <Reasoning>
      <ReasoningTrigger>思考过程</ReasoningTrigger>
      <ReasoningContent>先核对本地目录，再生成摘要。</ReasoningContent>
    </Reasoning>
  );
}
