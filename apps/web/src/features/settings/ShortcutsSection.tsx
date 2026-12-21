import { Hotkey } from "@silan/ui/core";
import { SettingsRow } from "@silan/ui/workspace";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

const MOD = IS_MAC ? "⌘" : "Ctrl";

const SHORTCUT_ROWS: { label: string; keys: string[] }[] = [
  { label: "切换主视图（主页 / Today / 知识 / 协作者 / 流程）", keys: [MOD, "1–5"] },
  { label: "全域瞬切面板（空间 / 笔记 / 记忆）", keys: [MOD, "K"] },
  { label: "新建对话", keys: [MOD, "⇧", "N"] },
  { label: "展开或收起右侧工作面", keys: [MOD, "⇧", "\\"] },
  { label: "打开或关闭设置浮层", keys: [MOD, ","] },
  { label: "打开快捷键说明", keys: [MOD, "/"] },
  { label: "聚焦对话输入框", keys: ["/"] },
  { label: "发送消息（执行中按回车发送插话）", keys: ["⏎"] },
  { label: "输入框内换行", keys: ["⇧", "⏎"] },
  { label: "引用协作者或动态笔记", keys: ["@"] },
  { label: "唤起空间流程或动态笔记插入块", keys: ["/"] },
  { label: "分层关闭当前浮层", keys: ["Esc"] },
];

/**
 * Floating Settings Tab 6 (`快捷键`):
 * Composes `@silan/ui` `SettingsRow` + `Hotkey` keycaps cleanly.
 */
export function ShortcutsSection() {
  return (
    <div className="divide-y divide-line-soft">
      {SHORTCUT_ROWS.map((row) => (
        <SettingsRow
          key={row.label}
          title={row.label}
          control={<Hotkey keys={row.keys} />}
        />
      ))}
    </div>
  );
}
