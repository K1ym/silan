import type { ComponentStoryEntry, ComponentTier } from "../lib/studioTypes";
import { CORE_BRAND_STORIES } from "./coreBrandStories";
import { AI_WORKSPACE_STORIES } from "./aiWorkspaceStories";

export const TIER_ORDER: readonly ComponentTier[] = ["core", "brand", "ai", "workspace"];

export const ALL_STORIES: readonly ComponentStoryEntry[] = [
  ...CORE_BRAND_STORIES,
  ...AI_WORKSPACE_STORIES,
];

export const STORIES_BY_TIER: Readonly<Record<ComponentTier, readonly ComponentStoryEntry[]>> = {
  core: ALL_STORIES.filter((story) => story.tier === "core"),
  brand: ALL_STORIES.filter((story) => story.tier === "brand"),
  ai: ALL_STORIES.filter((story) => story.tier === "ai"),
  workspace: ALL_STORIES.filter((story) => story.tier === "workspace"),
};

export function findStoryById(id: string): ComponentStoryEntry {
  return ALL_STORIES.find((story) => story.id === id) ?? ALL_STORIES[0]!;
}
