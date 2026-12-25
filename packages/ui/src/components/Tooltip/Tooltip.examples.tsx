import { Button } from "../Button/Button.tsx";
import { Tooltip } from "./Tooltip.tsx";

export function WarmupGroup() {
  return (
    <Tooltip.Provider delay={450} timeout={300}>
      <div style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
        <Tooltip content="收起左侧边栏" shortcut="⌘\">
          <Button variant="secondary">侧栏</Button>
        </Tooltip>
        <Tooltip content="快速搜索" shortcut="⌘K">
          <Button variant="secondary">搜索</Button>
        </Tooltip>
        <Tooltip content="打开右侧成果区" shortcut="⌘.">
          <Button variant="secondary">成果区</Button>
        </Tooltip>
      </div>
    </Tooltip.Provider>
  );
}
