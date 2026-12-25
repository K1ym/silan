import { useState } from "react";
import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";
import { Menu } from "./Menu.tsx";

export function CommandsSubmenuAndDangerIsolation() {
  const [showArchived, setShowArchived] = useState(false);
  const [sortBy, setSortBy] = useState("updated");
  const [lastAction, setLastAction] = useState("尚未执行操作");

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
      <Menu.Root>
        <Menu.Trigger
          render={
            <Button variant="secondary" trailing={<Icon name="chevron-down" size="xs" />}>
              笔记操作
            </Button>
          }
        />
        <Menu.Portal>
          <Menu.Content align="start">
            <Menu.Group>
              <Menu.Item
                leading={<Icon name="pencil" size="sm" />}
                shortcut="⌘R"
                onSelect={() => setLastAction("重命名标题")}
              >
                重命名标题
              </Menu.Item>
              <Menu.Item
                leading={<Icon name="copy" size="sm" />}
                shortcut="⌘D"
                onSelect={() => setLastAction("创建副本")}
              >
                创建副本
              </Menu.Item>
              <Menu.Sub>
                <Menu.SubTrigger leading={<Icon name="folder" size="sm" />}>
                  移至其他空间
                </Menu.SubTrigger>
                <Menu.SubContent>
                  <Menu.Item onSelect={() => setLastAction("移至：家庭装修")}>家庭装修</Menu.Item>
                  <Menu.Item onSelect={() => setLastAction("移至：读书笔记")}>读书笔记</Menu.Item>
                  <Menu.Item onSelect={() => setLastAction("移至：花店采购")}>花店采购</Menu.Item>
                </Menu.SubContent>
              </Menu.Sub>
            </Menu.Group>

            <Menu.Separator />

            <Menu.Group>
              <Menu.GroupLabel>列表显示</Menu.GroupLabel>
              <Menu.CheckboxItem checked={showArchived} onCheckedChange={setShowArchived}>
                显示已归档条目
              </Menu.CheckboxItem>
              <Menu.RadioGroup value={sortBy} onValueChange={setSortBy}>
                <Menu.RadioItem value="updated">按最近修改排序</Menu.RadioItem>
                <Menu.RadioItem value="title">按标题名称排序</Menu.RadioItem>
              </Menu.RadioGroup>
            </Menu.Group>

            <Menu.Separator />

            <Menu.Item
              tone="danger"
              leading={<Icon name="trash-2" size="sm" />}
              onSelect={() => setLastAction("请求彻底遗忘确认")}
            >
              彻底遗忘此条目
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>最近动作：{lastAction}</span>
    </div>
  );
}
