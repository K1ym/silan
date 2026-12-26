import { Drawer, DrawerDescription, DrawerHeader, DrawerPanel, DrawerPopup, DrawerTitle, DrawerTrigger } from "./drawer.tsx";
export function DefaultDrawer() {
  return (
    <Drawer>
      <DrawerTrigger>打开抽屉</DrawerTrigger>
      <DrawerPopup>
        <DrawerHeader>
          <DrawerTitle>快速归档</DrawerTitle>
          <DrawerDescription>选择目标个人空间。</DrawerDescription>
        </DrawerHeader>
        <DrawerPanel>正文内容</DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
