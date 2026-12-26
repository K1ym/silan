import { Tool } from "./tool.tsx";
export function DefaultTool() {
  return (
    <Tool
      toolPart={{
        type: "search_notes",
        state: "output-available",
        input: { query: "春季报价" },
        output: { matches: 3 },
      }}
    />
  );
}
