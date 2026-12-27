import { ThinkingLoader } from "./ThinkingLoader.tsx";

export function ThinkingLoaderActiveExample() {
  return <ThinkingLoader status="thinking" />;
}

export function ThinkingLoaderSettledExample() {
  return <ThinkingLoader status="settled" elapsedSeconds={2} />;
}
