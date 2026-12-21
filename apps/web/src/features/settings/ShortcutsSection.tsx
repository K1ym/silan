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
 * Floating Settings Tab 5 (`快捷键`):
 * Clean 2-column hairline keycap reference table.
 */
export function ShortcutsSection() {
  return (
    <div className="divide-y divide-line-soft">
      {SHORTCUT_ROWS.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-4 py-3.5">
          <span className="text-base text-ink">{row.label}</span>
          <div className="inline-flex shrink-0 items-center gap-1">
            {row.keys.map((k, idx) => (
              <kbd
                key={`${row.label}-${idx}`}
                className="inline-flex h-6 min-w-6 items-center justify-center rounded-control border border-line-strong bg-canvas px-1.5 font-mono text-micro text-ink-2"
              >
                {k}
              </kbd>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
