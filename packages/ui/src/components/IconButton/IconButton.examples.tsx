import { useState } from "react";
import { Icon } from "../Icon/Icon.tsx";
import { Tooltip } from "../Tooltip/Tooltip.tsx";
import { IconButton } from "./IconButton.tsx";

export function SizesAndVariants() {
  const [starred, setStarred] = useState(true);
  const [pinned, setPinned] = useState(false);

  return (
    <Tooltip.Provider delay={450} timeout={300}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <IconButton aria-label="更多操作" size="sm" tooltip="更多操作">
          <Icon name="more-horizontal" size="xs" />
        </IconButton>
        <IconButton aria-label="收起侧栏" size="md" tooltip="收起左侧边栏" shortcut="⌘\\">
          <Icon name="panel-left" size="sm" />
        </IconButton>
        <IconButton aria-label="打开设置" size="lg" variant="secondary" tooltip="偏好设置" shortcut="⌘,">
          <Icon name="settings" size="md" />
        </IconButton>
        <IconButton
          aria-label={starred ? "取消收藏" : "加入收藏"}
          pressed={starred}
          accentToggle
          tooltip={starred ? "已收藏" : "收藏此笔记"}
          onClick={() => setStarred((v) => !v)}
        >
          <Icon name="star" size="sm" weight={starred ? "solid" : "outline"} />
        </IconButton>
        <IconButton
          aria-label={pinned ? "取消置顶" : "置顶"}
          pressed={pinned}
          tooltip={pinned ? "已置顶" : "置顶到顶部"}
          onClick={() => setPinned((v) => !v)}
        >
          <Icon name="pin" size="sm" weight={pinned ? "solid" : "outline"} />
        </IconButton>
        <IconButton aria-label="发送指令" variant="primary" shape="circle" tooltip="发送" shortcut="↵">
          <Icon name="arrow-up" size="sm" />
        </IconButton>
        <IconButton aria-label="移除条目" variant="danger-ghost" tooltip="移除">
          <Icon name="trash-2" size="sm" />
        </IconButton>
      </div>
    </Tooltip.Provider>
  );
}
