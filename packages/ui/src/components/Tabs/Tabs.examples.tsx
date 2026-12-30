import { Tabs } from "./Tabs.tsx";

export function TabsExample() {
  return (
    <div className="space-y-4">
      <Tabs
        defaultValue="add"
        variant="underline"
        ariaLabel="画布检查器标签"
        items={[
          { value: "add", label: "添加", icon: "plus" },
          { value: "nodes", label: "节点", count: 6 },
          { value: "style", label: "样式" },
        ]}
      />
      <Tabs
        defaultValue="chat"
        variant="pill"
        ariaLabel="对话与队列切换"
        items={[
          { value: "chat", label: "对话" },
          { value: "queue", label: "工作队列", count: 2 },
        ]}
      />
    </div>
  );
}
