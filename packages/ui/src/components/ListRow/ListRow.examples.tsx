import { useState } from "react";
import { Icon } from "../Icon/Icon.tsx";
import { IconButton } from "../IconButton/IconButton.tsx";
import { ListRow } from "./ListRow.tsx";

export function CompactNavComfortableSwapAndCraftCard() {
  const [activeNav, setActiveNav] = useState("kitchen");

  return (
    <div style={{ display: "grid", gap: 20, maxWidth: 480 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <ListRow
          density="compact"
          current={activeNav === "today"}
          actionLabel="切换到今天"
          onSelect={() => setActiveNav("today")}
          leading={<Icon name="calendar" size="sm" />}
          meta="4"
        >
          <ListRow.Content>
            <ListRow.Title>今天</ListRow.Title>
          </ListRow.Content>
        </ListRow>
        <ListRow
          density="compact"
          current={activeNav === "kitchen"}
          actionLabel="切换到厨房装修"
          onSelect={() => setActiveNav("kitchen")}
          leading={<Icon name="folder" size="sm" weight={activeNav === "kitchen" ? "solid" : "outline"} />}
          meta="12"
        >
          <ListRow.Content>
            <ListRow.Title>厨房装修与报价对比</ListRow.Title>
          </ListRow.Content>
        </ListRow>
        <ListRow
          density="compact"
          current={activeNav === "flowers"}
          actionLabel="切换到花店采购"
          onSelect={() => setActiveNav("flowers")}
          leading={<Icon name="folder" size="sm" weight={activeNav === "flowers" ? "solid" : "outline"} />}
          meta="7"
        >
          <ListRow.Content>
            <ListRow.Title>本周花材进货核价</ListRow.Title>
          </ListRow.Content>
        </ListRow>
      </div>

      <div>
        <ListRow
          density="comfortable"
          actionLabel="打开厨房报价对比"
          onSelect={() => {}}
          meta="5 分钟前"
          actions={
            <>
              <IconButton aria-label="置顶此笔记" size="sm">
                <Icon name="pin" size="xs" />
              </IconButton>
              <IconButton aria-label="更多操作" size="sm">
                <Icon name="more-horizontal" size="xs" />
              </IconButton>
            </>
          }
        >
          <ListRow.Thumb>
            <Icon name="file-text" size="sm" />
          </ListRow.Thumb>
          <ListRow.Content>
            <ListRow.Title>四家橱柜板材防潮层与工期综合对比表（2026 春季修订）</ListRow.Title>
            <ListRow.Subtitle>总价区间 ¥18,400–¥22,900 · 含旧橱柜拆除费提醒</ListRow.Subtitle>
          </ListRow.Content>
        </ListRow>
        <ListRow.InsetSeparator />
        <ListRow
          density="comfortable"
          selected
          actionLabel="打开水电预埋验收清单"
          onSelect={() => {}}
          meta="昨天 19:40"
          actions={
            <IconButton aria-label="更多操作" size="sm">
              <Icon name="more-horizontal" size="xs" />
            </IconButton>
          }
        >
          <ListRow.Thumb>
            <Icon name="check-circle" size="sm" />
          </ListRow.Thumb>
          <ListRow.Content>
            <ListRow.Title>水电预埋现场拍照验收清单</ListRow.Title>
            <ListRow.Subtitle>14 项已核对 · 2 项待周五复测</ListRow.Subtitle>
          </ListRow.Content>
        </ListRow>
      </div>

      <ListRow
        surface="card"
        actionLabel="打开内嵌动态笔记：安吉周末行程"
        onSelect={() => {}}
        meta="5 月 18 日"
      >
        <ListRow.Thumb>
          <Icon name="book-open" size="sm" />
        </ListRow.Thumb>
        <ListRow.Content>
          <ListRow.Title>安吉两日短途行程与民宿清单</ListRow.Title>
          <ListRow.Subtitle>动态笔记 · 3 处新更新</ListRow.Subtitle>
        </ListRow.Content>
      </ListRow>
    </div>
  );
}
