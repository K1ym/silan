import { CodeBlock, CodeBlockCode } from "./code-block.tsx";
export function DefaultCodeBlock() {
  return (
    <CodeBlock>
      <CodeBlockCode code="const ready = true;" language="ts" />
    </CodeBlock>
  );
}
