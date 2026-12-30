import { Button } from "../Button/Button.tsx";
import { Toaster, toast } from "./Toast.tsx";

export function ToastExample() {
  return (
    <Toaster position="bottom-center">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => toast("已保存到本地工作区")}
        >
          普通通知
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() =>
            toast({
              title: "已同步画布更新",
              description: "第 4 版已写入本地记录",
              tone: "success",
            })
          }
        >
          成功通知
        </Button>
      </div>
    </Toaster>
  );
}
