import { Sortable, SortableContent, SortableItem } from "./sortable.tsx";
export function DefaultSortable() {
  const items = [{ id: "1", label: "整理周报" }, { id: "2", label: "核对报价" }];
  return (
    <Sortable value={items} getItemValue={(item) => item.id}>
      <SortableContent>
        {items.map((item) => (
          <SortableItem key={item.id} value={item.id}>{item.label}</SortableItem>
        ))}
      </SortableContent>
    </Sortable>
  );
}
