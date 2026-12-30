import { Icon } from "./Icon.tsx";

export function IconSetExample() {
  return (
    <div className="flex items-center gap-3 text-ink-secondary">
      <Icon name="folder" />
      <Icon name="fileText" />
      <Icon name="layoutGrid" />
      <Icon name="calendar" />
      <Icon name="shield" />
    </div>
  );
}
