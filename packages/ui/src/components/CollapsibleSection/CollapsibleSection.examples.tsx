import { CollapsibleSection } from "./CollapsibleSection.tsx";

export function CollapsibleSectionExample() {
  return (
    <CollapsibleSection defaultOpen trigger={<span className="text-xs font-medium text-ink-muted">空间</span>}>
      <div className="pt-1 text-xs text-ink">知识库 · 冬季刊打样</div>
    </CollapsibleSection>
  );
}
