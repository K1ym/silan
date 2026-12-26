import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table.tsx";
export function DefaultTable() {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>名称</TableHead>
          <TableHead>状态</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>今日日程</TableCell>
          <TableCell>已同步</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}
