import { ChainOfThought, ChainOfThoughtContent, ChainOfThoughtItem, ChainOfThoughtStep, ChainOfThoughtTrigger } from "./chain-of-thought.tsx";
export function DefaultChainOfThought() {
  return (
    <ChainOfThought>
      <ChainOfThoughtStep defaultOpen>
        <ChainOfThoughtTrigger>检索本机文档与历史笔记</ChainOfThoughtTrigger>
        <ChainOfThoughtContent>
          <ChainOfThoughtItem>命中 3 篇相关资料，耗时 0.4s</ChainOfThoughtItem>
        </ChainOfThoughtContent>
      </ChainOfThoughtStep>
    </ChainOfThought>
  );
}
