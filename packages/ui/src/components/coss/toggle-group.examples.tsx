import { ToggleGroup, ToggleGroupItem } from "./toggle-group.tsx";
export function DefaultToggleGroup() {
  return (
    <ToggleGroup defaultValue={["grid"]}>
      <ToggleGroupItem value="grid">网格</ToggleGroupItem>
      <ToggleGroupItem value="list">列表</ToggleGroupItem>
    </ToggleGroup>
  );
}
