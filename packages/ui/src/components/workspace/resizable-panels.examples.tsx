import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./resizable-panels.tsx";
export function DefaultResizablePanels() {
  return (
    <ResizablePanelGroup orientation="horizontal" className="h-40 rounded-xl border">
      <ResizablePanel defaultSize={35}>侧栏</ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel defaultSize={65}>主文档</ResizablePanel>
    </ResizablePanelGroup>
  );
}
