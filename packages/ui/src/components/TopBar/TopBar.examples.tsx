import { Button } from "../Button/Button.tsx";
import { PageHeader, TopBar } from "./TopBar.tsx";

export function DefaultTopBar() {
  return (
    <div className="flex flex-col gap-4">
      <TopBar
        breadcrumbs={[
          { id: "all", label: "全部文档" },
          { id: "travel", label: "秋季京都行程" },
        ]}
        onSearchClick={() => {}}
        right={<Button size="sm">新建文档</Button>}
      />
      <PageHeader
        eyebrow="工作区 / 全部文档"
        title="个人知识与日常空间"
        description="所有文档与合集以本地纯文本优先存储。"
      />
    </div>
  );
}
