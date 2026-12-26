import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle, SheetTrigger } from "./sheet.tsx";
export function DefaultSheet() {
  return (
    <Sheet>
      <SheetTrigger>打开侧滑抽屉</SheetTrigger>
      <SheetPopup>
        <SheetHeader>
          <SheetTitle>文档属性</SheetTitle>
          <SheetDescription>查看创建时间、所属空间与权限记录。</SheetDescription>
        </SheetHeader>
      </SheetPopup>
    </Sheet>
  );
}
