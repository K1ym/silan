import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        {
          text: [
            "paper-title",
            "display",
            "title",
            "heading",
            "body",
            "ui",
            "caption",
            "micro",
          ],
        },
      ],
      rounded: [
        {
          rounded: [
            "xs",
            "sm",
            "md",
            "control",
            "card",
            "sheet",
            "composer",
            "frame",
            "island",
            "pill",
          ],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
