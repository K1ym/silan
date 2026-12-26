import { Kanban } from "./kanban-core.tsx";
import { KanbanBoard, KanbanColumn, KanbanItem } from "./kanban-parts.tsx";
export function DefaultKanbanParts() {
  return (
    <Kanban value={{ todo: [{ id: "1", title: "整理行前清单" }] }} getItemValue={(i) => i.id}>
      <KanbanBoard>
        <KanbanColumn value="todo"><KanbanItem value="1">整理行前清单</KanbanItem></KanbanColumn>
      </KanbanBoard>
    </Kanban>
  );
}
