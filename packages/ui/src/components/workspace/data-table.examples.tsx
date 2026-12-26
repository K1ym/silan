import { DataTable } from "./data-table.tsx";
export function DefaultDataTable() {
  return <DataTable columns={[{ accessorKey: "name", header: "文档" }]} data={[{ name: "今日笔记" }]} />;
}
