import { InlineRenameInput } from "./InlineRenameInput.tsx";

export function InlineRenameInputExample() {
  return (
    <div className="max-w-xs">
      <InlineRenameInput
        value="冬季刊封面打样"
        onCommit={() => {}}
        onCancel={() => {}}
      />
    </div>
  );
}
