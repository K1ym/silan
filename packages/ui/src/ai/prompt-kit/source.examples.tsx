import { Source, SourceContent, SourceTrigger } from "./source.tsx";
export function DefaultSource() {
  return (
    <Source href="https://example.com/guide">
      <SourceTrigger label="1" />
      <SourceContent title="参考资料" description="本地归档的对比记录摘要。" />
    </Source>
  );
}
