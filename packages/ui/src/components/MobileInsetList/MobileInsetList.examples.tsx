import { MobileInsetList } from "./MobileInsetList.tsx";

export function MobileInsetListExample() {
  return (
    <MobileInsetList
      sectionTitle="空间"
      sectionChevron
      items={[
        { id: "w", title: "冬季刊打样", icon: "folder", trailingText: "3", onClick: () => {} },
        { id: "s", title: "海边的周末", icon: "folder", trailingText: "1", onClick: () => {} },
      ]}
    />
  );
}
