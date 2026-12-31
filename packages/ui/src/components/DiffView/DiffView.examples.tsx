import { DiffView } from "./DiffView.tsx";

export function DiffViewExample() {
  return (
    <div className="space-y-4 max-w-2xl">
      <DiffView
        beforeLabel="原稿第 3 版"
        afterLabel="建议修改"
        before={"纸张：200g 铜版纸\n打样日期：周五下午\n印数：500 册"}
        after={"纸张：250g 哑光美术纸\n打样日期：周一上午 10:00\n印数：500 册"}
      />
      <DiffView
        title="notes/proofing.md"
        unifiedDiff={"@@ -1,2 +1,3 @@\n 纸张：250g 哑光美术纸\n-打样日期：周五\n+打样日期：周一上午\n+联系人：王工"}
      />
    </div>
  );
}
