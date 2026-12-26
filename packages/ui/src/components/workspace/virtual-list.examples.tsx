import { VirtualList } from "./virtual-list.tsx";
export function DefaultVirtualList() {
  return <VirtualList items={["条目 1", "条目 2"]} estimateSize={36} className="h-24" renderItem={(item) => <div>{item}</div>} />;
}
