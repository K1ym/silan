import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "./sidebar.tsx";
export function DefaultSidebar() {
  return (
    <SidebarProvider contained enableShortcut={false}>
      <Sidebar contained collapsible="icon">
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>工作空间</SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem><SidebarMenuButton isActive><span>全部文档</span></SidebarMenuButton></SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <SidebarInset><div className="p-4 text-sm">主内容区</div></SidebarInset>
    </SidebarProvider>
  );
}
