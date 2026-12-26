import { Stepper } from "./Stepper.tsx";

export function DefaultStepper() {
  return (
    <Stepper
      activeIndex={1}
      steps={[
        { id: "s1", title: "选择备份位置", description: "本机目录或加密归档" },
        { id: "s2", title: "校验快照完整性", description: "核对哈希与文档清单" },
        { id: "s3", title: "完成恢复", description: "自动保留原版本回滚点" },
      ]}
    />
  );
}
