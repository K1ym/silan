import { Button } from "./button.tsx";
import { Group, GroupSeparator } from "./group.tsx";
export function DefaultGroup() {
  return (
    <Group>
      <Button variant="outline">上一页</Button>
      <GroupSeparator />
      <Button variant="outline">下一页</Button>
    </Group>
  );
}
