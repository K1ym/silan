import type { ComponentCategory, ComponentStoryEntry } from "../lib/studioTypes";
import { CATEGORY_ORDER } from "../lib/studioTypes";
import { FOUNDATION_STORIES } from "./foundationStories";
import { AI_A2UI_BRAND_STORIES } from "./aiA2uiBrandStories";
import { WORKSPACE_AND_CHAT_STORIES } from "./workspaceStories";

const DESIGN_TOKENS_STORY: ComponentStoryEntry<Record<string, never>> = {
  id: "design-tokens",
  name: "Design Tokens",
  titleZh: "视觉与材质规范板",
  category: "tokens",
  importPath: "@silan/ui/tokens",
  summary:
    "Silan 单一真源 CSS 变量规范板：勿忘我钴蓝与矿物语义色、瓷白/曜石双极灰阶、高级磨砂与日光折射材质、同心圆角、字栈字重与原屏刷新率 VSync 动效。",
  keywords: [
    "tokens",
    "design tokens",
    "规范板",
    "色板",
    "钴蓝",
    "瓷白",
    "曜石",
    "圆角",
    "磨砂玻璃",
    "光感",
    "折射",
    "字体",
    "vsync",
    "动效",
  ],
  isTokensBoard: true,
  initialProps: {},
  controls: [],
  api: [],
  renderPreview: () => null,
  renderMatrix: () => [],
  buildCode: () =>
    [
      'import "@silan/ui/tokens/tokens.css";',
      'import "@silan/ui/tokens/materials.css";',
      'import "@silan/ui/tokens/base.css";',
      'import "@silan/ui/tokens/components.css";',
    ].join("\n"),
};

export { CATEGORY_ORDER };
export const TIER_ORDER = CATEGORY_ORDER;

export const ALL_STORIES: readonly ComponentStoryEntry[] = [
  DESIGN_TOKENS_STORY as unknown as ComponentStoryEntry,
  ...FOUNDATION_STORIES,
  ...AI_A2UI_BRAND_STORIES,
  ...WORKSPACE_AND_CHAT_STORIES,
];

export const STORIES_BY_CATEGORY: Readonly<
  Record<ComponentCategory, readonly ComponentStoryEntry[]>
> = CATEGORY_ORDER.reduce(
  (acc, category) => {
    acc[category] = ALL_STORIES.filter((story) => story.category === category);
    return acc;
  },
  {} as Record<ComponentCategory, readonly ComponentStoryEntry[]>,
);

export const STORIES_BY_TIER = STORIES_BY_CATEGORY;

export function findStoryById(id: string): ComponentStoryEntry {
  return ALL_STORIES.find((story) => story.id === id) ?? ALL_STORIES[0]!;
}
