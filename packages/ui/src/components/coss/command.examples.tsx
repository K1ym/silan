import { Command, CommandInput, CommandItem, CommandList, CommandPanel } from "./command.tsx";
export function DefaultCommand() {
  const items = [{ value: "new", label: "新建文档" }, { value: "today", label: "打开今日笔记" }];
  return (
    <Command items={items}>
      <CommandInput placeholder="快速打开或执行命令…" />
      <CommandPanel>
        <CommandList>
          {(item: { value: string; label: string }) => <CommandItem key={item.value} value={item}>{item.label}</CommandItem>}
        </CommandList>
      </CommandPanel>
    </Command>
  );
}
