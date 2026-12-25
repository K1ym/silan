import { Kbd } from "./Kbd.tsx";

export function KeycapVariants() {
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Kbd>⌘K</Kbd>
      <Kbd>⌘\</Kbd>
      <Kbd>Esc</Kbd>
      <Kbd>↵</Kbd>
      <Kbd>⇧⌘P</Kbd>
    </div>
  );
}
