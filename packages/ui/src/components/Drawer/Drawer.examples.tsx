import { Drawer } from "./Drawer.tsx";

export function DrawerExample() {
  return (
    <Drawer open={false} onOpenChange={() => {}} side="bottom" title="面板抽屉">
      <div className="p-4 text-sm text-ink">原生手势抽屉内容</div>
    </Drawer>
  );
}
