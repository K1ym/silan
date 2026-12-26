import { FilterBar, type FilterField } from "./FilterBar.tsx";

const DEMO_FIELDS: readonly FilterField[] = [
  {
    key: "space",
    label: "空间",
    options: [
      { value: "travel", label: "旅行计划" },
      { value: "reading", label: "阅读摘录" },
      { value: "finance", label: "家庭预算" },
    ],
  },
  {
    key: "status",
    label: "状态",
    options: [
      { value: "active", label: "进行中" },
      { value: "archived", label: "已归档" },
    ],
  },
];

export function DefaultFilterBar() {
  return (
    <FilterBar
      fields={DEMO_FIELDS}
      defaultValue={[{ key: "space", value: "travel" }]}
    />
  );
}
