import { ProviderGlyph } from "./ProviderGlyph.tsx";

export function ProviderGlyphExample() {
  const providers = ["auto", "openai", "anthropic", "gemini", "deepseek", "qwen", "ollama", "custom"];
  return (
    <div className="flex items-center gap-3 text-ink">
      {providers.map((id) => (
        <ProviderGlyph key={id} provider={id} size={15} />
      ))}
    </div>
  );
}
