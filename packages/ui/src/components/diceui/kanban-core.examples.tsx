import { Kanban } from "./kanban-core.tsx";
export function DefaultKanbanCore() {
  return <Kanban value={{ todo: [{ id: "1", title: "整理行前清单" }] }} getItemValue={(i) => i.id}><div>看板容器</div></Kanban>;
}
