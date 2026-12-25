import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";
import { IconButton } from "../IconButton/IconButton.tsx";
import { Popover } from "./Popover.tsx";

export function SolidCardAndCraftMicroBar() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <Popover.Root>
        <Popover.Trigger
          render={
            <Button variant="secondary" leading={<Icon name="info" size="sm" />}>
              查看记忆引用
            </Button>
          }
        />
        <Popover.Portal>
          <Popover.Content size="md" align="start">
            <Popover.Header>
              <div>
                <Popover.Title>记忆引用 · 5 月 12 日笔记</Popover.Title>
                <Popover.Description>
                  「厨房装修预期在 6 月 15 日前完工，板材优先考虑含防潮层的方案。」
                </Popover.Description>
              </div>
              <Popover.Close
                render={
                  <IconButton aria-label="关闭卡片" size="sm">
                    <Icon name="x" size="xs" />
                  </IconButton>
                }
              />
            </Popover.Header>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
              <Popover.Close render={<Button size="sm" variant="secondary">知道了</Button>} />
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <Popover.Bar aria-label="选中文本微操作栏">
        <IconButton aria-label="加粗" size="sm">
          <Icon name="bold" size="xs" />
        </IconButton>
        <IconButton aria-label="斜体" size="sm">
          <Icon name="italic" size="xs" />
        </IconButton>
        <IconButton aria-label="下划线" size="sm">
          <Icon name="underline" size="xs" />
        </IconButton>
        <Popover.BarSeparator />
        <IconButton aria-label="插入链接" size="sm">
          <Icon name="link" size="xs" />
        </IconButton>
        <IconButton aria-label="等宽代码" size="sm">
          <Icon name="code" size="xs" />
        </IconButton>
      </Popover.Bar>
    </div>
  );
}
