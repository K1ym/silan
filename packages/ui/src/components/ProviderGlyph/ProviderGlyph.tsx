import { cn } from "../../lib/cn.ts";

export type ProviderBrandId =
  | "auto"
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "qwen"
  | "ollama"
  | "relay";

export function resolveProviderBrand(providerId?: string | null): ProviderBrandId {
  const raw = (providerId ?? "").trim().toLowerCase();
  if (!raw || raw === "auto" || raw === "default") return "auto";
  if (raw.includes("openai")) return "openai";
  if (raw.includes("anthropic") || raw.includes("claude")) return "anthropic";
  if (raw.includes("gemini") || raw.includes("google")) return "gemini";
  if (raw.includes("deepseek")) return "deepseek";
  if (raw.includes("qwen") || raw.includes("dashscope") || raw.includes("tongyi")) return "qwen";
  if (raw.includes("ollama")) return "ollama";
  return "relay";
}

export interface ProviderGlyphProps {
  readonly provider?: string | null;
  readonly size?: number;
  readonly className?: string;
}

export function ProviderGlyph({ provider, size = 13, className }: ProviderGlyphProps) {
  const brand = resolveProviderBrand(provider);
  const shared = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    "aria-hidden": true as const,
    className: cn("shrink-0", className),
  };

  switch (brand) {
    case "auto":
      return (
        <svg {...shared}>
          <path
            d="M8 1.5L9.45 5.8L13.75 7.25L9.45 8.7L8 13L6.55 8.7L2.25 7.25L6.55 5.8L8 1.5Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <circle cx="12.75" cy="3.25" r="1" fill="currentColor" />
        </svg>
      );
    case "openai":
      return (
        <svg {...shared}>
          <path
            d="M8 2.1C9.65 2.1 11 3.4 11.05 5.05C12.45 5.5 13.4 6.85 13.25 8.35C13.1 9.85 11.95 11.05 10.45 11.3C9.85 12.65 8.35 13.4 6.85 13C5.4 12.6 4.4 11.3 4.4 9.8C3.05 9.3 2.15 7.95 2.35 6.45C2.55 4.95 3.7 3.85 5.2 3.65C5.75 2.7 6.8 2.1 8 2.1Z"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <polygon
            points="8,5.1 10.5,6.55 10.5,9.45 8,10.9 5.5,9.45 5.5,6.55"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "anthropic":
      return (
        <svg {...shared}>
          <path
            d="M5.6 12.75L8 3.25L10.4 12.75M4.15 10.1H11.85"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M11.3 3.25L13.5 12.75"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </svg>
      );
    case "gemini":
      return (
        <svg {...shared}>
          <path
            d="M8 1.6C8.35 5.15 10.85 7.65 14.4 8C10.85 8.35 8.35 10.85 8 14.4C7.65 10.85 5.15 8.35 1.6 8C5.15 7.65 7.65 5.15 8 1.6Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "deepseek":
      return (
        <svg {...shared}>
          <path
            d="M2.25 9.2C2.8 5.6 5.65 3.4 9.15 3.7C11.55 3.9 13.3 5.45 13.75 7.55C12.35 7.15 11.15 7.45 10.25 8.45C9.3 9.5 8.85 11.2 6.75 11.85C4.65 12.5 2.65 11.35 2.25 9.2Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <circle cx="9.6" cy="6.1" r="0.85" fill="currentColor" />
        </svg>
      );
    case "qwen":
      return (
        <svg {...shared}>
          <polygon
            points="8,2 13.1,4.95 13.1,11.05 8,14 2.9,11.05 2.9,4.95"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.25" />
        </svg>
      );
    case "ollama":
      return (
        <svg {...shared}>
          <path
            d="M5.2 6.1V3.4C5.2 2.75 5.75 2.25 6.35 2.25C6.95 2.25 7.4 2.75 7.4 3.4V5.2H8.6V3.4C8.6 2.75 9.05 2.25 9.65 2.25C10.25 2.25 10.8 2.75 10.8 3.4V6.1C11.95 6.8 12.6 8.05 12.6 9.55C12.6 11.9 10.65 13.65 8 13.65C5.35 13.65 3.4 11.9 3.4 9.55C3.4 8.05 4.05 6.8 5.2 6.1Z"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <circle cx="6.5" cy="8.9" r="0.8" fill="currentColor" />
          <circle cx="9.5" cy="8.9" r="0.8" fill="currentColor" />
        </svg>
      );
    case "relay":
    default:
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.3" />
          <ellipse cx="8" cy="8" rx="2.55" ry="5.75" stroke="currentColor" strokeWidth="1.2" />
          <path d="M2.5 8H13.5" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
  }
}
