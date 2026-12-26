import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "./toolbar.tsx";
export function DefaultToolbar() {
  return (
    <Toolbar>
      <ToolbarGroup>
        <ToolbarButton>加粗</ToolbarButton>
        <ToolbarButton>斜体</ToolbarButton>
      </ToolbarGroup>
      <ToolbarSeparator />
      <ToolbarButton>引用</ToolbarButton>
    </Toolbar>
  );
}
