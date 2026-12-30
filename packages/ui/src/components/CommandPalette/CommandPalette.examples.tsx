import { CommandPalette } from "./CommandPalette.tsx";

export function CommandPaletteExample() {
  return (
    <CommandPalette
      open={false}
      onOpenChange={() => {}}
      items={[
        {
          id: "1",
          label: "冬季刊封面打样方案",
          subtitle: "动态笔记 · 我的空间",
          group: "成果",
          icon: "fileText",
          onSelect: () => {},
        },
      ]}
    />
  );
}
