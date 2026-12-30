import { Button } from "./Button.tsx";

export function ButtonVariantsExample() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary">更新行程</Button>
      <Button variant="solid">新建</Button>
      <Button variant="secondary">保留原安排</Button>
      <Button variant="ghost">收起</Button>
      <Button variant="danger">彻底遗忘</Button>
    </div>
  );
}
