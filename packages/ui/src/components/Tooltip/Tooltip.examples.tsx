import { Tooltip } from "./Tooltip.tsx";

export function WarmupGroup() {
  return (
    <Tooltip.Provider delay={450} timeout={300}>
      <div style={{ display: "inline-flex", gap: 8 }}>
        <Tooltip content="收起左侧边栏" shortcut="⌘\\">
          <button type="button" style={{ height: 32, padding: "0 12px" }}>
            侧栏
          </button>
        </Tooltip>
        <Tooltip content="快速搜索" shortcut="⌘K">
          <button type="button" style={{ height: 32, padding: "0 12px" }}>
            搜索
          </button>
        </Tooltip>
        <Tooltip content="打开右侧成果区" shortcut="⌘.">
          <button type="button" style={{ height: 32, padding: "0 12px" }}>
            成果区
          </button>
        </Tooltip>
      </div>
    </Tooltip.Provider>
  );
}
