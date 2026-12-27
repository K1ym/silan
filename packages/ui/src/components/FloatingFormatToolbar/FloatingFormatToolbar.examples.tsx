import { useState } from "react";
import { FloatingFormatToolbar } from "./FloatingFormatToolbar.tsx";

export function FloatingFormatToolbarDefault() {
  const [activeIds, setActiveIds] = useState<string[]>(["bold"]);

  const toggle = (id: string) => {
    setActiveIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <FloatingFormatToolbar
      activeIds={activeIds}
      onAction={toggle}
      onAskSilan={() => undefined}
    />
  );
}
