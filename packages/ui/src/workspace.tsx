import type { ReactNode } from "react";
import { cn } from "./lib/cn.ts";

export type SurfaceVariant = "porcelain" | "subtle" | "inset" | "dashed" | "glass";

export type BlockProps = {
  surface?: SurfaceVariant;
  padding?: "none" | "compact" | "default";
  className?: string;
  children?: ReactNode;
};

const SURFACE_CLASSES: Record<SurfaceVariant, string> = {
  porcelain: "mat-card rounded-card",
  subtle: "mat-card-subtle rounded-card",
  inset: "mat-card-inset rounded-card",
  dashed: "mat-card-dashed rounded-card",
  glass: "mat-sheet rounded-card",
};

const PAD_CLASSES = {
  none: "",
  compact: "p-3",
  default: "p-4",
} as const;

/** Anti-card-nesting architectural surface container mapped 1:1 to `materials.css`. */
export function Block({ surface = "porcelain", padding = "default", className, children }: BlockProps) {
  return <div className={cn(SURFACE_CLASSES[surface], PAD_CLASSES[padding], className)}>{children}</div>;
}
