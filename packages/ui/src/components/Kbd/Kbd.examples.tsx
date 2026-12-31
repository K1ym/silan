import { Kbd } from "./Kbd.tsx";

export function KbdExample() {
  return (
    <div className="flex items-center gap-3">
      <Kbd>F2</Kbd>
      <Kbd keys={["Ctrl", "K"]} />
      <Kbd>Esc</Kbd>
    </div>
  );
}
